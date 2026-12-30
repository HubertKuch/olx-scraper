import { setTimeout as sleep } from "node:timers/promises";
import { fetch, ProxyAgent } from "undici";
import type { Offer, Search } from "./types.ts";

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/116.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "pl,en;q=0.9",
  Referer: "https://www.olx.pl/",
};
const TIMEOUT_MS = 30_000;
const PAGE_DELAY_MS = 1_500;
const MAX_ATTEMPTS = 3;

interface Proxy {
  host: string;
  url: string;
  agent: ProxyAgent;
}

export function parseProxies(value = ""): Proxy[] {
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry, i) => {
      const url = URL.canParse(entry) ? new URL(entry) : null;
      // Bez wypisywania wpisu: może zawierać hasło.
      if (!url || !/^https?:$/.test(url.protocol)) {
        throw new Error(`PROXY_URLS: wpis nr ${i + 1} musi mieć postać http://user:haslo@host:port`);
      }
      return { host: url.host, url: url.href, agent: new ProxyAgent(url.href) };
    });
}

const proxies = parseProxies(process.env.PROXY_URLS);
let nextProxy = 0;

export const proxyCount = proxies.length;

function requestPage(url: string, proxy: Proxy | undefined) {
  // Node używa `dispatcher`, a Bun ignoruje go i czyta `proxy`.
  const options = {
    headers: HEADERS,
    signal: AbortSignal.timeout(TIMEOUT_MS),
    dispatcher: proxy?.agent,
    proxy: proxy?.url,
  };
  return fetch(url, options);
}

/** Każda próba idzie przez kolejne proxy. Gdy proxy są ustawione, nigdy nie łączy się bezpośrednio. */
async function fetchHtml(url: string): Promise<string> {
  let lastError = "";

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (attempt > 1) await sleep(2_000 * (attempt - 1));

    const proxy = proxies.length ? proxies[nextProxy++ % proxies.length] : undefined;
    const via = proxy ? ` (proxy ${proxy.host})` : "";

    try {
      const res = await requestPage(url, proxy);
      if (res.ok) return await res.text();

      await res.body?.cancel();
      lastError = `OLX zwrócił ${res.status}${via}`;
      const retryable = res.status === 429 || res.status >= 500 || (res.status === 403 && proxy);
      if (!retryable) break;
    } catch (error) {
      const { message, cause } = error as Error;
      lastError = `${cause instanceof Error ? cause.message : message}${via}`;
    }
  }

  throw new Error(lastError);
}

export function buildUrl(search: Search, page = 1): string {
  const url = new URL(
    search.url ?? `https://www.olx.pl/oferty/q-${encodeURIComponent(search.query!.trim().replace(/[\s/]+/g, "-"))}/`,
  );
  url.searchParams.set("search[order]", "created_at:desc");
  if (search.minPrice !== undefined) url.searchParams.set("search[filter_float_price:from]", String(search.minPrice));
  if (search.maxPrice !== undefined) url.searchParams.set("search[filter_float_price:to]", String(search.maxPrice));
  url.searchParams.delete("page");
  if (page > 1) url.searchParams.set("page", String(page));
  return url.href;
}

function salaryLabel(salary: any): string {
  const range = [salary.from, salary.to].filter((v) => v != null).join("–");
  const period = { monthly: "/mies.", hourly: "/godz." }[salary.period as string] ?? "";
  return `${range} ${salary.currencySymbol}${period}`;
}

function toOffer(ad: any): Offer {
  const regular = ad.price?.regularPrice;
  let price: number | null = null;
  if (ad.price?.free) price = 0;
  else if (regular?.currencyCode === "PLN") price = regular.value;

  return {
    id: String(ad.id),
    title: ad.title,
    description: (ad.description ?? "").replace(/<[^>]*>/g, " "),
    link: ad.url,
    price,
    priceLabel: ad.salary ? salaryLabel(ad.salary) : (ad.price?.displayValue ?? "brak ceny"),
    city: ad.location?.cityName ?? "",
    createdAt: Date.parse(ad.createdTime),
  };
}

/** Strona OLX ma dane listy zapisane jako JSON w stringu JS. */
export function parseListing(html: string): { offers: Offer[]; totalPages: number } {
  const match = html.match(/__PRERENDERED_STATE__\s*=\s*("(?:[^"\\]|\\.)*")/);
  const listing = match && JSON.parse(JSON.parse(match[1])).listing?.listing;
  if (!Array.isArray(listing?.ads)) {
    throw new Error("Na stronie nie ma listy ofert (zły link albo OLX zmienił format)");
  }
  return { offers: listing.ads.map(toOffer), totalPages: listing.totalPages ?? 1 };
}

export async function fetchOffers(search: Search): Promise<Offer[]> {
  const byId = new Map<string, Offer>();

  for (let page = 1, last = search.pages ?? 2; page <= last; page++) {
    if (page > 1) await sleep(PAGE_DELAY_MS);
    const { offers, totalPages } = parseListing(await fetchHtml(buildUrl(search, page)));
    for (const offer of offers) byId.set(offer.id, offer);
    last = Math.min(last, totalPages);
  }

  return [...byId.values()];
}
