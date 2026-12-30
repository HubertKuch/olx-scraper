/** Link OLX rozłożony na części: /kategoria/podkategoria/lokalizacja/q-fraza/?filtry */
export interface LinkParts {
  query: string;
  /** Ścieżka kategorii, np. "elektronika/telefony"; pusta = wszystkie. */
  category: string;
  /** Miejscowość albo województwo tak, jak w linku, np. "bielsko-biala". */
  location: string;
  /** Pozostałe filtry, np. ["search[filter_enum_state][0]", "used"]. */
  params: [string, string][];
  minPrice?: number;
  maxPrice?: number;
}

const MIN_PRICE = "search[filter_float_price:from]";
const MAX_PRICE = "search[filter_float_price:to]";
const IGNORED_PARAMS = new Set(["page", "search[order]"]); // ustawia je buildUrl

/** "Bielsko-Biała" → "bielsko-biala" */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replaceAll("ł", "l")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9_]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function buildLink({ query, category, location, params }: LinkParts): string {
  const slug = query.trim().replace(/[\s/]+/g, "-");
  const path = [category || "oferty", location, slug && `q-${encodeURIComponent(slug)}`].filter(Boolean).join("/");
  const url = new URL(`https://www.olx.pl/${path}/`);
  for (const [key, value] of params) url.searchParams.append(key, value);
  return url.href;
}

/** null, gdy to nie jest zwykły link do wyników (np. strona sprzedawcy). Takiego lepiej nie ruszać. */
export function readLink(link: string, categories: Set<string>): LinkParts | null {
  const url = new URL(link);
  const segments = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (segments[0] === "d") segments.shift();
  if (segments[0] === "oferty") segments.shift();

  const query = segments.at(-1)?.startsWith("q-") ? segments.pop()!.slice(2).replaceAll("-", " ") : "";
  let depth = segments.length;
  while (depth && !categories.has(segments.slice(0, depth).join("/"))) depth--;
  const [location = "", ...unknown] = segments.slice(depth);
  if (unknown.length) return null;

  const price = (key: string) => (url.searchParams.get(key) ? Number(url.searchParams.get(key)) : undefined);
  return {
    query,
    category: segments.slice(0, depth).join("/"),
    location,
    params: [...url.searchParams].filter(([key]) => !IGNORED_PARAMS.has(key) && key !== MIN_PRICE && key !== MAX_PRICE),
    minPrice: price(MIN_PRICE),
    maxPrice: price(MAX_PRICE),
  };
}
