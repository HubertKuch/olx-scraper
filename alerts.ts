import type { Push } from "./push.ts";
import type { Alert, CheckResult, Offer, Search, Watch } from "./types.ts";

const MIN_OFFERS_FOR_MEDIAN = 8;
const FORGET_AFTER_MS = 60 * 24 * 60 * 60 * 1000;
// Ogłoszenie pojawia się na liście dopiero po moderacji, z wcześniejszą datą dodania.
const PUBLISH_DELAY_MS = 60 * 60 * 1000;
const MAX_MESSAGE_BYTES = 4000;
const MAX_SINGLE_PUSHES = 10;

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replaceAll("ł", "l")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function requiredWords(search: Search): string[] {
  if (search.strict === false) return [];
  const slug = search.url && new URL(search.url).pathname.match(/\/q-([^/]+)/)?.[1];
  const query = search.query ?? (slug ? decodeURIComponent(slug) : "");
  return normalize(query).split(" ").filter(Boolean);
}

/** OLX przy małej liczbie trafień dorzuca niepasujące oferty, dlatego filtrujemy też u siebie. */
export function filterOffers(search: Search, offers: Offer[]): Offer[] {
  const required = requiredWords(search);
  const excluded = (search.exclude ?? []).map(normalize).filter(Boolean);
  const excludedAnywhere = (search.excludeAnywhere ?? []).map(normalize).filter(Boolean);
  const { minPrice, maxPrice } = search;
  const hasPriceLimit = minPrice !== undefined || maxPrice !== undefined;

  return offers.filter(({ title, description, price }) => {
    const text = ` ${normalize(title)}`;
    if (!required.every((word) => text.includes(word))) return false;
    if (excluded.some((word) => text.includes(` ${word}`))) return false;
    if (excludedAnywhere.length) {
      const fullText = `${text} ${normalize(description)}`;
      if (excludedAnywhere.some((word) => fullText.includes(` ${word}`))) return false;
    }
    if (!hasPriceLimit) return true;
    return price !== null && price >= (minPrice ?? 0) && price <= (maxPrice ?? Infinity);
  });
}

export function medianPrice(offers: Offer[]): number | null {
  const prices = offers
    .map((o) => o.price)
    .filter((p): p is number => p !== null && p > 0)
    .sort((a, b) => a - b);
  if (prices.length < MIN_OFFERS_FOR_MEDIAN) return null;
  const middle = prices.length >> 1;
  return prices.length % 2 ? prices[middle] : (prices[middle - 1] + prices[middle]) / 2;
}

/** O ile % poniżej mediany, albo null, gdy to nie okazja. */
function dealBelowMedian(search: Search, { price }: Offer, median: number | null): number | null {
  if (!median || price === null) return null;
  const below = Math.round((1 - price / median) * 100);
  return below >= (search.dealPercent ?? 25) ? below : null;
}

export function checkResult(search: Search, offers: Offer[]): CheckResult {
  const median = medianPrice(offers);
  return {
    checkedAt: Date.now(),
    median,
    offers: offers
      .toSorted((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity) || b.createdAt - a.createdAt)
      .map(({ description, ...offer }) => ({
        ...offer,
        belowMedian: dealBelowMedian(search, { description, ...offer }, median),
      })),
  };
}

/** Porównuje przefiltrowane oferty z zapamiętanymi. Nie zmienia `watch`. */
export function findAlerts(
  search: Search,
  offers: Offer[],
  watch: Watch,
  now = Date.now(),
): { alerts: Alert[]; watch: Watch } {
  const median = medianPrice(offers);
  const seen = Object.fromEntries(
    Object.entries(watch.seen).filter(([, entry]) => now - entry.lastSeen < FORGET_AFTER_MS),
  );
  const alerts: Alert[] = [];

  for (const offer of offers) {
    const known = watch.seen[offer.id];
    const before = known?.price ?? null;
    const drop = before && offer.price !== null ? (1 - offer.price / before) * 100 : 0;
    const isDrop = drop > 0 && drop >= (search.dropPercent ?? 5);

    // Zbyt mała obniżka nie przesuwa ceny odniesienia, więc kilka małych w końcu da alert.
    const price = drop > 0 && !isDrop ? before : offer.price;
    seen[offer.id] = { price, lastSeen: now };

    if (known && !isDrop) continue;
    // OLX losuje stare ogłoszenia promowane, więc "niewidziane" nie znaczy "nowe".
    if (!known && offer.createdAt < watch.since - PUBLISH_DELAY_MS) continue;

    const belowMedian = dealBelowMedian(search, offer, median);
    if (search.onlyDeals && belowMedian === null) continue;

    alerts.push({ offer, previousPrice: known ? before : null, belowMedian });
  }

  return { alerts, watch: { since: watch.since, seen } };
}

export function formatPrice(price: number): string {
  return `${price.toLocaleString("pl-PL", { maximumFractionDigits: 2 })} zł`;
}

function describeAlert({ offer, previousPrice, belowMedian }: Alert): string {
  return [
    previousPrice !== null ? `${formatPrice(previousPrice)} → ${offer.priceLabel}` : offer.priceLabel,
    belowMedian !== null && `🔥 ${belowMedian}% poniżej mediany`,
    offer.city,
  ]
    .filter(Boolean)
    .join(" · ");
}

function icon({ previousPrice }: Alert): string {
  return previousPrice !== null ? "📉" : "🆕";
}

/** Skleja bloki w jak najmniej wiadomości mieszczących się w limicie ntfy (4096 bajtów). */
export function packMessages(blocks: string[]): string[] {
  const messages: string[] = [];
  for (const block of blocks) {
    const joined = messages.length ? `${messages.at(-1)}\n\n${block}` : block;
    if (messages.length && Buffer.byteLength(joined) <= MAX_MESSAGE_BYTES) messages[messages.length - 1] = joined;
    else messages.push(block);
  }
  return messages;
}

/** Okazje idą pierwsze. Nadmiar ląduje w zbiorczych, bo publiczne ntfy.sh ma dzienny limit wiadomości. */
export function alertPushes(name: string, alerts: Alert[]): Push[] {
  const sorted = alerts.toSorted((a, b) => (b.belowMedian ?? 0) - (a.belowMedian ?? 0));
  const single = sorted.slice(0, MAX_SINGLE_PUSHES).map((alert) => ({
    title: `${icon(alert)} ${alert.offer.title}`,
    message: `${describeAlert(alert)}\n${name}`,
    click: alert.offer.link,
    urgent: alert.belowMedian !== null,
  }));
  const rest = sorted
    .slice(MAX_SINGLE_PUSHES)
    .map((alert) => `${icon(alert)} ${alert.offer.title}\n${describeAlert(alert)}\n${alert.offer.link}`);
  return [...single, ...packMessages(rest).map((message) => ({ title: `🔎 ${name}: więcej ofert`, message }))];
}

export function summaryPush(name: string, offers: Offer[]): Push {
  const median = medianPrice(offers);
  const cheapest = offers
    .filter((o) => o.price)
    .sort((a, b) => a.price! - b.price!)
    .slice(0, 5)
    .map((o) => `${o.priceLabel} · ${o.title}\n${o.link}`);
  const intro = `Ofert na start: ${offers.length}${median ? `, mediana ${formatPrice(median)}` : ""}`;
  return { title: `👀 Obserwuję: ${name}`, message: [intro, ...cheapest].join("\n\n") };
}

export function describeSearch(search: Search): string {
  const details = [
    search.minPrice !== undefined && `od ${formatPrice(search.minPrice)}`,
    search.maxPrice !== undefined && `do ${formatPrice(search.maxPrice)}`,
    search.exclude?.length && `bez: ${search.exclude.join(", ")}`,
    search.excludeAnywhere?.length && `bez w tytule i opisie: ${search.excludeAnywhere.join(", ")}`,
    search.onlyDeals && "tylko okazje",
  ].filter(Boolean);
  return search.name + (details.length ? ` (${details.join(", ")})` : "");
}

/** "iphone 13 od:500 do:1500 -etui" albo "Rower https://www.olx.pl/... do:1500" */
export function parseSearch(input: string): Search {
  const words: string[] = [];
  const exclude: string[] = [];
  const excludeAnywhere: string[] = [];
  const search: Search = { name: "" };

  for (const token of input.trim().split(/\s+/).filter(Boolean)) {
    const limit = token.match(/^(od|do):(\d+)$/i);
    if (limit) search[limit[1].toLowerCase() === "od" ? "minPrice" : "maxPrice"] = Number(limit[2]);
    else if (/^okazje$/i.test(token)) search.onlyDeals = true;
    else if (/^https?:\/\//i.test(token)) search.url = token;
    else if (/^-opis:./i.test(token)) excludeAnywhere.push(token.slice(6));
    else if (/^-./.test(token)) exclude.push(token.slice(1));
    else words.push(token);
  }

  const text = words.join(" ");
  if (search.url) search.name = text || search.url;
  else search.name = search.query = text;
  if (exclude.length) search.exclude = exclude;
  if (excludeAnywhere.length) search.excludeAnywhere = excludeAnywhere;
  return search;
}
