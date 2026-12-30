import { setTimeout as sleep } from "node:timers/promises";
import { fetch, ProxyAgent } from "undici";
import { buildLink } from "./links.ts";
import type { Category, Filter, Location, Offer, Search } from "./types.ts";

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
const CATALOG_TTL_MS = 24 * 60 * 60 * 1000;

class OlxError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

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
  let status: number | undefined;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (attempt > 1) await sleep(2_000 * (attempt - 1));

    const proxy = proxies.length ? proxies[nextProxy++ % proxies.length] : undefined;
    const via = proxy ? ` (proxy ${proxy.host})` : "";

    try {
      const res = await requestPage(url, proxy);
      if (res.ok) return await res.text();

      await res.body?.cancel();
      status = res.status;
      lastError = status === 404 ? "OLX nie zna tej kategorii albo miejscowości (404)" : `OLX zwrócił ${status}${via}`;
      const retryable = res.status === 429 || res.status >= 500 || (res.status === 403 && proxy);
      if (!retryable) break;
    } catch (error) {
      const { message, cause } = error as Error;
      status = undefined;
      lastError = `${cause instanceof Error ? cause.message : message}${via}`;
    }
  }

  throw new OlxError(lastError, status);
}

export function buildUrl(search: Search, page = 1): string {
  const url = new URL(
    search.url ?? buildLink({ query: search.query!, category: "", location: "", params: [] }),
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

/** Strona OLX ma swoje dane zapisane jako JSON w stringu JS. */
function parseState(html: string): any {
  const match = html.match(/__PRERENDERED_STATE__\s*=\s*("(?:[^"\\]|\\.)*")/);
  return match ? JSON.parse(JSON.parse(match[1])) : {};
}

export function parseListing(html: string): { offers: Offer[]; totalPages: number } {
  const listing = parseState(html).listing?.listing;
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

const option = ({ label, value }: any) => ({ label: String(label), value: String(value) });

/** Zamienia definicję filtra z OLX na pole formularza. Cena ma w formularzu osobne pola. */
function toFilter(name: string, { type, label, unit, values }: any): Filter | null {
  const base = { param: `search[${name}]`, label, unit: unit ?? undefined };
  if (name === "owner_type") return { ...base, param: "search[private_business]", kind: "one", values: values.map(option) };
  if (type === "checkbox") return { ...base, kind: "one", values: [{ label: "Tak", value: "1" }] };
  if (name.startsWith("filter_float_") && type === "input") return { ...base, kind: "range", values: [] };
  if (name.startsWith("filter_enum_") && /^(select|checkboxes)$/.test(type) && values.length) {
    return { ...base, kind: "many", values: values.map(option) };
  }
  return null;
}

export class Catalog {
  readonly categories: Category[];
  readonly paths: Set<string>;
  private readonly filters: { order: number; ids: Set<number>; filter: Filter }[];

  constructor(html: string) {
    const state = parseState(html);
    const list = state.categories?.list;
    const filters = state.listing?.filters?.data;
    if (!list || !filters) throw new OlxError("OLX nie podał listy kategorii");

    this.categories = Object.values<any>(list).map(({ id, name, path, parentId }) => ({ id, name, path, parentId }));
    this.paths = new Set(this.categories.map((c) => c.path));
    this.filters = Object.entries<any[]>(filters).flatMap(([name, variants]) =>
      variants.flatMap((variant) => {
        const filter = toFilter(name, variant);
        if (!filter) return [];
        return variant.options.map((o: any) => ({ order: o.orderForSearch, ids: new Set(o.categories), filter }));
      }),
    );
  }

  filtersFor(path: string): Filter[] {
    const id = this.categories.find((c) => c.path === path)?.id;
    if (id === undefined) return [];
    return this.filters
      .filter(({ ids }) => ids.has(id))
      .sort((a, b) => a.order - b.order)
      .map(({ filter }) => filter);
  }
}

let catalog: { value: Promise<Catalog>; expires: number } | undefined;

/** Kategorie i ich filtry są na każdej stronie wyników, więc wystarcza jedno zapytanie na dobę. */
export function fetchCatalog(): Promise<Catalog> {
  if (!catalog || catalog.expires < Date.now()) {
    const value = fetchHtml("https://www.olx.pl/oferty/").then((html) => new Catalog(html));
    catalog = { value, expires: Date.now() + CATALOG_TTL_MS };
    value.catch(() => (catalog = undefined)); // następna próba pyta od nowa
  }
  return catalog.value;
}

export function parseLocation(html: string, slug: string): Location | null {
  const metaData = parseState(html).listing?.listing?.metaData;
  const place = metaData?.location;
  if (!place?.region) return null; // np. "praca" to kategoria, a nie miejsce
  return {
    slug,
    label: place.city ? `${place.city}, ${place.region}` : `${place.region} (całe województwo)`,
    isRegion: !place.city,
    districts: (metaData.facets?.district ?? [])
      .map(({ id, label }: any) => ({ label, value: String(id) }))
      .sort((a: any, b: any) => a.label.localeCompare(b.label, "pl")),
  };
}

const locations = new Map<string, Location>();

/** null, gdy OLX nie zna takiego miejsca. */
export async function fetchLocation(slug: string): Promise<Location | null> {
  const known = locations.get(slug);
  if (known) return known;
  try {
    const location = parseLocation(await fetchHtml(`https://www.olx.pl/oferty/${slug}/`), slug);
    if (location) locations.set(slug, location);
    return location;
  } catch (error) {
    if (error instanceof OlxError && error.status === 404) return null;
    throw error;
  }
}
