import assert from "node:assert/strict";
import { test } from "node:test";
import { alertPushes, findAlerts, medianPrice, parseSearch } from "./alerts.ts";
import { filterOffers } from "./matching.ts";
import { buildLink, readLink, slugify } from "./links.ts";
import { buildUrl, Catalog, parseListing, parseLocation, parseProxies } from "./olx.ts";
import { validateSearch } from "./storage.ts";
import { createWebServer, isLocalAddress, isLocalHost, searchFromForm } from "./web.ts";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Offer, Search } from "./types.ts";

const offer = (id: number, price: number | null, title = "iPhone 13"): Offer => ({
  id: String(id),
  title,
  description: "",
  link: `https://www.olx.pl/d/oferta/${id}.html`,
  price,
  priceLabel: price === null ? "Zamienię" : `${price} zł`,
  city: "Kraków",
  createdAt: Date.now(),
});
const search: Search = { name: "iphone", query: "iphone 13" };
const market = [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000].map((price, i) => offer(100 + i, price));
const since = Date.now();
const marketWatch = {
  since,
  seen: Object.fromEntries(market.map((o) => [o.id, { price: o.price, lastSeen: since }])),
};

test("alert tylko o nowych ofertach", () => {
  const { alerts, watch } = findAlerts(search, [...market, offer(1, 900)], marketWatch);
  assert.deepEqual(alerts.map((a) => a.offer.id), ["1"]);
  assert.equal(findAlerts(search, [...market, offer(1, 900)], watch).alerts.length, 0);
});

test("stara promowana oferta, którą OLX wylosował, nie jest nowa, ale jej obniżka daje alert", () => {
  const old = { ...offer(1, 900), createdAt: since - 24 * 60 * 60 * 1000 };
  const { alerts, watch } = findAlerts(search, [old], marketWatch);
  assert.equal(alerts.length, 0);
  assert.equal(findAlerts(search, [{ ...old, price: 700 }], watch).alerts[0].previousPrice, 900);
});

test("obniżka: małe się sumują, duża daje alert, podwyżka nie", () => {
  const { watch } = findAlerts(search, [offer(1, 1000)], { since, seen: {} });
  let result = findAlerts(search, [offer(1, 970)], watch);
  assert.equal(result.alerts.length, 0);
  result = findAlerts(search, [offer(1, 940)], result.watch);
  assert.equal(result.alerts[0].previousPrice, 1000);
  assert.equal(findAlerts(search, [offer(1, 1200)], result.watch).alerts.length, 0);
});

test("okazja liczona od mediany, onlyDeals wycina resztę", () => {
  const only = { ...search, onlyDeals: true };
  const { alerts } = findAlerts(only, [...market, offer(1, 600), offer(2, 950), offer(3, null)], marketWatch);
  assert.deepEqual(alerts.map((a) => [a.offer.id, a.belowMedian]), [["1", 40]]);
  assert.equal(medianPrice(market.slice(0, 7)), null);
});

test("filtr: słowa frazy, wykluczenia, polskie znaki, cena", () => {
  const titles = (s: Search, offers: Offer[]) => filterOffers(s, offers).map((o) => o.title);
  const offers = [offer(1, 10, "Akordeon Roland"), offer(2, 10, "ROLAND Juno-106"), offer(3, 10, "Pokrowiec Roland Juno 106")];
  assert.deepEqual(titles({ name: "a", query: "roland juno 106", exclude: ["pokrow"] }, offers), ["ROLAND Juno-106"]);
  assert.deepEqual(titles({ name: "a", url: "https://www.olx.pl/oferty/q-roland-juno-106/", exclude: ["pokrow"] }, offers), ["ROLAND Juno-106"]);
  assert.equal(titles({ name: "a", query: "roland juno 106", strict: false }, offers).length, 3);
  assert.equal(titles({ name: "a", query: "łóżko" }, [offer(1, 1, "LOZKO"), offer(2, 1, "ŁÓŻKO")]).length, 2);
  const limits = { name: "a", query: "iphone", minPrice: 500, maxPrice: 700 };
  assert.deepEqual(filterOffers(limits, [offer(1, 499), offer(2, 500), offer(3, 701), offer(4, null)]).map((o) => o.id), ["2"]);
});

test("wykluczenie po opisie łapie odmianę, a zwykłe patrzy tylko na tytuł", () => {
  const flats = [
    { ...offer(1, 1, "Mieszkanie"), description: "Sprzedaje SYNDYKA masy upadłości" },
    offer(2, 1, "Syndyk sprzeda mieszkanie"),
    offer(3, 1, "Mieszkanie"),
  ];
  const ids = (s: Search) => filterOffers(s, flats).map((o) => o.id);
  assert.deepEqual(ids({ ...parseSearch("mieszkanie -opis:syndyk") }), ["3"]);
  assert.deepEqual(ids({ ...parseSearch("mieszkanie -syndyk") }), ["1", "3"]);
});

test("składnia dodaj", () => {
  assert.deepEqual(parseSearch("iphone 13 od:500 do:1500 -etui okazje"), {
    name: "iphone 13", query: "iphone 13", minPrice: 500, maxPrice: 1500, exclude: ["etui"], onlyDeals: true,
  });
  assert.deepEqual(parseSearch("Rowery https://www.olx.pl/sport/ do:2000"), {
    name: "Rowery", url: "https://www.olx.pl/sport/", maxPrice: 2000,
  });
});

test("adres zachowuje filtry z przeglądarki i wymusza sortowanie", () => {
  const url = new URL(buildUrl({ name: "a", url: "https://www.olx.pl/sport/?page=9&search%5Bfilter_enum_state%5D%5B0%5D=used", maxPrice: 100 }, 2));
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    "search[filter_enum_state][0]": "used", "search[order]": "created_at:desc", "search[filter_float_price:to]": "100", page: "2",
  });
  assert.match(buildUrl(search), /\/oferty\/q-iphone-13\/\?/);
});

test("odczyt listy: cena, za darmo, inna waluta, praca", () => {
  const ad = { id: 1, title: 'A "b"', url: "https://x", location: { cityName: "Łódź" }, createdTime: "2026-12-30T19:00:00+01:00" };
  const ads = [
    { ...ad, price: { displayValue: "1 050 zł", regularPrice: { value: 1050, currencyCode: "PLN" } } },
    { ...ad, price: { free: true, displayValue: "Za darmo", regularPrice: null } },
    { ...ad, price: { displayValue: "9 €", regularPrice: { value: 9, currencyCode: "EUR" } } },
    { ...ad, price: null, salary: { from: 7000, to: 9000, currencySymbol: "zł", period: "monthly" } },
    { ...ad, price: null, salary: null },
  ];
  const state = JSON.stringify({ listing: { listing: { ads, totalPages: 3 } } });
  const { offers, totalPages } = parseListing(`<script>window.__PRERENDERED_STATE__= ${JSON.stringify(state)};</script>`);
  assert.equal(totalPages, 3);
  assert.equal(offers[0].createdAt, Date.UTC(2026, 11, 30, 18));
  assert.deepEqual(offers.map((o) => [o.price, o.priceLabel]), [
    [1050, "1 050 zł"], [0, "Za darmo"], [null, "9 €"], [null, "7000–9000 zł/mies."], [null, "brak ceny"],
  ]);
  assert.throws(() => parseListing("<html></html>"), /nie ma listy/);
});

test("proxy: poprawne wpisy, błąd nie zdradza hasła", () => {
  assert.equal(parseProxies(" http://u:p@a:1, http://b:2 ,").length, 2);
  assert.throws(() => parseProxies("socks5://u:tajne@a:1"), (e: Error) => !e.message.includes("tajne"));
});

test("walidacja wyszukiwania", () => {
  assert.throws(() => validateSearch({ name: "a" }), /query albo url/);
  assert.throws(() => validateSearch({ name: "a", url: "https://olx.pl.evil.com/" }), /olx\.pl/);
  assert.throws(() => validateSearch({ name: "a", query: "a", minPrice: 5, maxPrice: 1 }), /większe/);
});

test("powiadomienia: okazja pierwsza i głośna, nadmiar zbiorczo w limicie bajtów", () => {
  const alerts = Array.from({ length: 60 }, (_, i) => ({
    offer: offer(i, 500, "ż".repeat(70)),
    previousPrice: i === 1 ? 900 : null,
    belowMedian: i === 59 ? 40 : null,
  }));
  const pushes = alertPushes("iphone", alerts);
  assert.equal(pushes[0].urgent, true);
  assert.equal(pushes[0].click, "https://www.olx.pl/d/oferta/59.html");
  assert.match(pushes[2].message, /^900 zł → 500 zł · Kraków/);
  assert.equal(pushes.filter((p) => p.click).length, 10);
  assert.ok(pushes.every((p) => Buffer.byteLength(p.message) <= 4096));
  const rest = pushes.filter((p) => !p.click).map((p) => p.message).join();
  assert.equal(rest.match(/https:/g)?.length, 50);
});

test("formularz: puste pola czyszczą filtr, nieznane formularzowi zostają", () => {
  const previous = { name: "a", query: "a", minPrice: 5, pages: 7 };
  const result = searchFromForm({ name: "", target: "https://www.olx.pl/x/", minPrice: "", maxPrice: "10,5", exclude: "a, ,b" }, previous);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    name: "https://www.olx.pl/x/", url: "https://www.olx.pl/x/", maxPrice: 10.5, exclude: ["a", "b"], pages: 7,
  });
  assert.throws(() => validateSearch(searchFromForm({ target: "a", minPrice: "abc" })), /minPrice/);
});

test("strona: obcy Host i zwykły formularz są odrzucane", async (t) => {
  const hooks = { results: new Map(), isChecking: () => false, check: () => {} };
  const status = async (options: http.RequestOptions) => {
    const server = createWebServer(hooks).listen(0, "127.0.0.1");
    t.after(() => server.close());
    await new Promise((resolve) => server.once("listening", resolve));
    return new Promise((resolve) => {
      http
        .request({ port: (server.address() as AddressInfo).port, host: "127.0.0.1", agent: false, ...options }, (res) => {
          res.resume();
          resolve(res.statusCode);
        })
        .end();
    });
  };
  assert.equal(await status({}), 200);
  assert.equal(await status({ headers: { host: "evil.com" } }), 403);
  assert.equal(await status({ method: "POST", path: "/api/check" }), 415);
});

test("strona: wpuszcza sieć lokalną, odrzuca internet", () => {
  assert.deepEqual(["192.168.8.20", "10.0.0.2", "172.16.0.1", "100.106.1.1"].map(isLocalAddress), [true, true, true, true]);
  assert.deepEqual(["8.8.8.8", "172.32.0.1", "", undefined].map(isLocalAddress), [false, false, false, false]);
  assert.deepEqual(["192.168.8.20:4545", "fedora:4545", "fedora.local"].map(isLocalHost), [true, true, true]);
  assert.deepEqual(["evil.com", "192.168.8.20.evil.com", "8.8.8.8", ""].map(isLocalHost), [false, false, false, false]);
});

test("fraza: odmiana, literówki i zapis modelu", () => {
  const matches = (query: string, title: string, description = "") =>
    filterOffers({ name: "a", query }, [{ ...offer(1, 1, title), description }]).length === 1;
  const cases: [string, string, string, boolean][] = [
    ["iphone 13", "I Phone 13 używany", "", true],
    ["iphone 13", "Iphon13 mini", "", true],
    ["iphone 13", "iPhone 14", "zamienię na iPhone 13", false],
    ["iphone 13", "iPhone 6 z 2013", "", false],
    ["ps5", "Konsola PS 5 Slim", "", true],
    ["ps5", "Gra na PS4", "działa na ps5", false],
    ["samsung s21", "Samaung Galaxy S 21 FE", "", true],
    ["samsung s21", "Samsung A21s", "", false],
    ["łóżko dziecięce", "Łóżeczko dla dziecka", "", true],
    ["łóżko dziecięce", "Dywan", "do pokoju, gdzie stoi łóżko dziecięce", false],
    ["krzesło biurowe", "Krzesło obrotowe", "Wygodne krzesło biurowe", true],
    ["krzesło biurowe", "Krzesło ogrodowe", "Na taras", false],
    ["wiertarka makita", "Bateria Makita", "Pasuje do: wiertarka Makita", false],
    ["wiertarka", "Sprzedam wertarkę", "", true],
    ["wertarka", "Wiertarka Makita", "", true],
    ["wiertarka", "WIERTRAKA", "", true],
    ["wiertarka", "Wkrętarka Makita", "", false],
    ["pralka", "Polerka samochodowa", "", false],
    ["lozko dzieciece", "Łóżko dziecięce", "", true],
    ["łóżko", "Drewniane łużko", "", true],
    ["krzesło", "Kszesło", "", true],
    ["krzesło", "Kżesła 4 szt.", "", true],
    ["mieszkanie do remontu", "Mieszkania w kamienicy", "Do generalnego remontu", true],
  ];
  for (const [query, title, description, expected] of cases) {
    assert.equal(matches(query, title, description), expected, `${query} / ${title}`);
  }
});

const page = (state: unknown) => `<script>window.__PRERENDERED_STATE__= ${JSON.stringify(JSON.stringify(state))};</script>`;

test("link: rozkłada się na pola i składa z powrotem", () => {
  const paths = new Set(["elektronika", "elektronika/telefony"]);
  const link = "https://www.olx.pl/elektronika/telefony/krakow/q-iphone-13/?search%5Bdist%5D=30&search%5Bfilter_enum_state%5D%5B0%5D=used";
  const parts = readLink(`${link}&page=3&search%5Border%5D=x&search%5Bfilter_float_price:to%5D=900`, paths)!;
  assert.deepEqual(parts, {
    query: "iphone 13", category: "elektronika/telefony", location: "krakow", minPrice: undefined, maxPrice: 900,
    params: [["search[dist]", "30"], ["search[filter_enum_state][0]", "used"]],
  });
  assert.equal(buildLink(parts), link);
  assert.equal(readLink("https://www.olx.pl/d/oferty/lodz/", paths)?.location, "lodz");
  assert.equal(readLink("https://www.olx.pl/oferty/uzytkownik/abc/", paths), null);
  assert.deepEqual(["Bielsko-Biała", " Nowa Wieś ", "Łódź", "!"].map(slugify), ["bielsko-biala", "nowa-wies", "lodz", ""]);
});

test("katalog: filtry tylko z wybranej kategorii, bez ceny", () => {
  const variant = (type: string, label: string, categories: number[], values: object[] = []) =>
    ({ type, label, unit: null, values, options: [{ categories, orderForSearch: categories.length }] });
  const catalog = new Catalog(page({
    categories: { list: { 1: { id: 1, name: "Dom", path: "dom", parentId: 0 }, 2: { id: 2, name: "Auta", path: "auta", parentId: 0 } } },
    listing: { filters: { data: {
      filter_enum_state: [variant("select", "Stan", [1, 2], [{ label: "Nowe", value: "new" }]), variant("select", "Inny", [2], [{ label: "x", value: "x" }])],
      filter_float_m: [variant("input", "Metraż", [1])],
      filter_float_price: [variant("price", "Cena", [1])],
      owner_type: [variant("select", "Od kogo", [1, 2, 3], [{ label: "Prywatne", value: "private" }])],
    } } },
  }));
  assert.deepEqual(catalog.filtersFor("dom").map((f) => [f.param, f.kind]), [
    ["search[filter_float_m]", "range"], ["search[filter_enum_state]", "many"], ["search[private_business]", "one"],
  ]);
  assert.deepEqual(catalog.filtersFor("nieznana"), []);
  assert.throws(() => new Catalog("<html></html>"), /kategorii/);
});

test("lokalizacja: miasto, województwo, kategoria to nie miejsce", () => {
  const read = (location: unknown) => parseLocation(page({ listing: { listing: { metaData: { location, facets: { district: [{ id: 5, label: "Oliwa" }] } } } } }), "x");
  assert.equal(read({ city: "Gdańsk", region: "Pomorskie" })?.label, "Gdańsk, Pomorskie");
  assert.deepEqual(read({ city: "Gdańsk", region: "Pomorskie" })?.districts, [{ label: "Oliwa", value: "5" }]);
  assert.equal(read({ city: null, region: "Pomorskie" })?.isRegion, true);
  assert.equal(read(null), null);
});

test("formularz: kategoria i miejsce składają się na link, sama fraza zostaje frazą", () => {
  const form = { name: "a", target: "iphone 13", category: "elektronika", location: "Łódź", params: [["search[dist]", "5"], ["x", ""], "zle"] };
  assert.equal(searchFromForm(form).url, "https://www.olx.pl/elektronika/lodz/q-iphone-13/?search%5Bdist%5D=5");
  assert.equal(searchFromForm(form).query, undefined);
  assert.equal(searchFromForm({ target: "iphone 13" }).query, "iphone 13");
  assert.equal(searchFromForm({ name: "a", category: "elektronika" }).url, "https://www.olx.pl/elektronika/");
  assert.throws(() => searchFromForm({ name: "a", location: "Łódź" }), /frazę albo wybierz kategorię/);
});
