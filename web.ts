import fs from "node:fs";
import http from "node:http";
import { BlockList, isIPv4 } from "node:net";
import { buildLink, readLink, slugify } from "./links.ts";
import { buildUrl, fetchCatalog, fetchLocation } from "./olx.ts";
import { loadConfig, saveConfig, validateSearch } from "./storage.ts";
import type { CheckResult, Location, Search } from "./types.ts";

const MAX_BODY_BYTES = 100_000;
const PAGE = fs.readFileSync(new URL("./web.html", import.meta.url));

interface Hooks {
  results: Map<string, CheckResult>;
  isChecking: () => boolean;
  check: () => void;
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const localNetwork = new BlockList();
localNetwork.addSubnet("127.0.0.0", 8);
localNetwork.addSubnet("10.0.0.0", 8);
localNetwork.addSubnet("172.16.0.0", 12);
localNetwork.addSubnet("192.168.0.0", 16);
localNetwork.addSubnet("100.64.0.0", 10); // Tailscale

export const isLocalAddress = (address = "") => isIPv4(address) && localNetwork.check(address);

/** Adres IP albo nazwa z sieci lokalnej. Publiczna domena w Host oznacza obcą stronę (DNS rebinding). */
export function isLocalHost(host = ""): boolean {
  const name = host.replace(/:\d+$/, "").toLowerCase();
  return isLocalAddress(name) || /^[a-z0-9-]+(\.(local|lan|home))?$/.test(name);
}

async function readJson(req: http.IncomingMessage): Promise<any> {
  // Wymóg JSON-a blokuje formularze z obcych stron (CSRF): przeglądarka nie wyśle go bez zgody CORS.
  if (!req.headers["content-type"]?.startsWith("application/json")) throw new HttpError(415, "Wymagany JSON");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "Za duże zapytanie");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString()) ?? {};
  } catch {
    throw new HttpError(400, "Niepoprawny JSON");
  }
}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const number = (value: unknown) => (text(value) === undefined ? undefined : Number(text(value)!.replace(",", ".")));
const list = (value: unknown) => {
  const items = (text(value) ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return items.length ? items : undefined;
};

const pairs = (value: unknown): [string, string][] =>
  (Array.isArray(value) ? value : []).filter(
    (pair) => Array.isArray(pair) && pair.length === 2 && pair.every((item) => typeof item === "string" && item),
  );

/** Pola formularza to stringi. Pola, których formularz nie zna (np. pages), zostają z `previous`. */
export function searchFromForm(form: any, previous?: Search): Search {
  const target = text(form.target) ?? "";
  const isUrl = /^https?:\/\//i.test(target);
  const parts = {
    query: target,
    category: text(form.category) ?? "",
    location: slugify(text(form.location) ?? ""),
    params: pairs(form.params),
  };
  const hasFilters = !isUrl && Boolean(parts.category || parts.location || parts.params.length);
  if (!target && !parts.category) throw new Error("Wpisz frazę albo wybierz kategorię");
  return {
    ...previous,
    name: text(form.name) ?? target,
    query: isUrl || hasFilters ? undefined : target,
    url: hasFilters ? buildLink(parts) : isUrl ? target : undefined,
    minPrice: number(form.minPrice),
    maxPrice: number(form.maxPrice),
    exclude: list(form.exclude),
    excludeAnywhere: list(form.excludeAnywhere),
    onlyDeals: form.onlyDeals === true || undefined,
    strict: form.loose === true ? false : undefined,
  };
}

async function findLocation(name: string) {
  const slug = slugify(name);
  const location = slug ? await fetchLocation(slug) : null;
  if (!location) throw new HttpError(400, `OLX nie zna miejsca „${name}”. Wpisz miejscowość albo województwo`);
  return location;
}

/** Promień przy całym województwie psuje stronę OLX, a dzielnica musi być z tego miasta. */
function fitsLocation([key, value]: [string, string], { isRegion, districts }: Location): boolean {
  if (key === "search[dist]") return !isRegion;
  if (key === "search[district_id]") return districts.some((district) => district.value === value);
  return true;
}

async function saveSearch(form: any) {
  const place = text(form.location);
  if (place) {
    // Awaria OLX nie może blokować zapisu; złe miejsce wyjdzie wtedy przy sprawdzaniu.
    const location = await findLocation(place).catch((error) => {
      if (error instanceof HttpError) throw error;
    });
    if (location) form.params = pairs(form.params).filter((pair) => fitsLocation(pair, location));
  }
  const config = loadConfig();
  const index = config.searches.findIndex((s) => s.name === form.original);
  if (form.original && index < 0) throw new HttpError(404, "Tego wyszukiwania już nie ma");
  try {
    const search = searchFromForm(form, config.searches[index]);
    validateSearch(search);
    if (index < 0) config.searches.push(search);
    else config.searches[index] = search;
    saveConfig(config);
  } catch (error) {
    throw new HttpError(400, (error as Error).message);
  }
}

function removeSearch(name: unknown) {
  const config = loadConfig();
  const searches = config.searches.filter((s) => s.name !== name);
  if (searches.length === config.searches.length) throw new HttpError(404, "Tego wyszukiwania już nie ma");
  saveConfig({ ...config, searches });
}

async function handle(req: http.IncomingMessage, hooks: Hooks): Promise<unknown> {
  const { pathname, searchParams } = new URL(req.url!, "http://localhost");
  const param = (name: string) => searchParams.get(name) ?? "";

  switch (`${req.method} ${pathname}`) {
    case "GET /api/searches":
      return {
        checking: hooks.isChecking(),
        searches: loadConfig().searches.map((search) => ({
          search,
          link: buildUrl(search),
          result: hooks.results.get(search.name),
        })),
      };
    case "GET /api/categories":
      return (await fetchCatalog()).categories;
    case "GET /api/filters":
      return (await fetchCatalog()).filtersFor(param("category"));
    case "GET /api/location":
      return findLocation(param("name"));
    case "GET /api/link": {
      const link = param("url");
      if (!URL.canParse(link)) throw new HttpError(400, "To nie jest link");
      return { parts: readLink(link, (await fetchCatalog()).paths) };
    }
    case "POST /api/save":
      return await saveSearch(await readJson(req));
    case "POST /api/remove":
      return removeSearch((await readJson(req)).name);
    case "POST /api/check":
      await readJson(req);
      return hooks.check();
    default:
      throw new HttpError(404, "Nie ma takiej strony");
  }
}

export function createWebServer(hooks: Hooks): http.Server {
  return http.createServer(async (req, res) => {
    const send = (status: number, type: string, body: string | Buffer) =>
      res
        .writeHead(status, {
          "Content-Type": `${type}; charset=utf-8`,
          "Cache-Control": "no-store",
          "X-Frame-Options": "DENY",
          "Referrer-Policy": "no-referrer",
        })
        .end(body);

    try {
      if (!isLocalAddress(req.socket.remoteAddress) || !isLocalHost(req.headers.host)) {
        throw new HttpError(403, "Brak dostępu");
      }
      if (req.method === "GET" && req.url === "/") return send(200, "text/html", PAGE);
      const data = await handle(req, hooks);
      send(200, "application/json", JSON.stringify(data ?? {}));
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      send(status, "application/json", JSON.stringify({ error: (error as Error).message }));
    }
  });
}
