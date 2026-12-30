import type { Offer, Search } from "./types.ts";

const FILLER_WORDS = new Set(["do", "z", "ze", "na", "w", "we", "i", "dla", "od", "o"]);

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replaceAll("ł", "l")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Fraza wyszukiwania, także wyjęta z linku OLX (".../q-iphone-13/"). */
function queryOf(search: Search): string {
  const slug = search.url && new URL(search.url).pathname.match(/\/q-([^/]+)/)?.[1];
  return (search.query ?? (slug ? decodeURIComponent(slug).replaceAll("-", " ") : "")).trim().replace(/\s+/g, " ");
}

function queryWords(search: Search): string[] {
  const words = normalize(queryOf(search)).split(" ").filter(Boolean);
  const important = words.filter((word) => !FILLER_WORDS.has(word));
  return important.length ? important : words;
}

/** "13" pasuje do "iphone13", ale nie do "2013"; "ps5" pasuje też do "ps 5". */
function modelPattern(word: string): RegExp {
  const parts = word.match(/\d+|\D+/g)!;
  const before = /^\d/.test(word) ? "(?<!\\d)" : "(?<!\\p{L})";
  const after = /\d$/.test(word) ? "(?!\\d)" : "(?!\\p{L})";
  return new RegExp(before + parts.join(" ?") + after, "u");
}

/** Początek słowa bez końcówki, żeby złapać odmianę: "rowery", "dziecięcego". */
function stems(word: string): string[] {
  const { length } = word;
  if (length < 5) return [word];
  const stem = word.slice(0, length < 7 ? length - 1 : Math.max(5, Math.ceil(length * 0.55)));
  // Zdrobnienia: łóżko → łóżeczko, książka → książeczka.
  return /k[oa]$/.test(word) ? [stem, `${word.slice(0, -2)}eczk`] : [stem];
}

/** Zrównuje zapis, który brzmi tak samo: ó/u, rz/ż, ch/h. */
function phonetic(text: string): string {
  return text.replaceAll("rz", "z").replaceAll("ch", "h").replaceAll("u", "o");
}

/** Czy słowa różnią się najwyżej jedną literą: dodaną, zgubioną, inną albo zamienioną z sąsiednią. */
function isOneTypoApart(a: string, b: string): boolean {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [restA, restB] = [a.slice(i), b.slice(i)];
  return (
    restA.slice(1) === restB.slice(1) ||
    restA.slice(1) === restB ||
    restA === restB.slice(1) ||
    (restA[0] === restB[1] && restA[1] === restB[0] && restA.slice(2) === restB.slice(2))
  );
}

/** Porównuje bez ostatniej litery słowa, żeby literówka mogła iść w parze z odmianą: "wertarkę". */
function isMisspelled(token: string, word: string): boolean {
  const a = phonetic(token);
  const b = phonetic(word).slice(0, -1);
  if (a[0] !== b[0]) return false;
  if (a.startsWith(b)) return true;
  if (b.length < 5) return false;
  return [-1, 0, 1].some((diff) => isOneTypoApart(a.slice(0, b.length + diff), b));
}

function hasWord(text: string, word: string): boolean {
  if (/\d/.test(word)) return modelPattern(word).test(text);
  const tokens = text.split(/[^\p{L}]+/u); // cyfry też rozdzielają: "iphone13"
  if (word.length < 4) return tokens.includes(word);
  const prefixes = stems(word);
  return (
    tokens.some((token) => prefixes.some((p) => token.startsWith(p)) || (word.length > 4 && isMisspelled(token, word))) ||
    (word.length > 5 && text.replaceAll(" ", "").includes(word)) // "i phone"
  );
}

/**
 * OLX dorzuca niepasujące oferty, dlatego sprawdzamy frazę u siebie. Oznaczenia z cyframi (13, ps5)
 * i pierwsze słowo, czyli zwykle sam przedmiot, muszą być w tytule. Resztę może mieć opis.
 */
function matchesQuery(words: string[], title: string, description: string): boolean {
  const models = words.filter((word) => /\d/.test(word));
  const [item, ...details] = words.filter((word) => !/\d/.test(word));
  if (!models.every((word) => hasWord(title, word))) return false;
  if (item && !hasWord(title, item)) return false;
  return details.every((word) => hasWord(title, word) || hasWord(description, word));
}

export function filterOffers(search: Search, offers: Offer[]): Offer[] {
  const words = search.strict === false ? [] : queryWords(search);
  const excluded = (search.exclude ?? []).map(normalize).filter(Boolean);
  const excludedAnywhere = (search.excludeAnywhere ?? []).map(normalize).filter(Boolean);
  const { minPrice, maxPrice } = search;
  const hasPriceLimit = minPrice !== undefined || maxPrice !== undefined;

  return offers.filter((offer) => {
    const title = normalize(offer.title);
    const description = normalize(offer.description);
    const contains = (text: string, start: string) => ` ${text}`.includes(` ${start}`);
    if (!matchesQuery(words, title, description)) return false;
    if (excluded.some((start) => contains(title, start))) return false;
    if (excludedAnywhere.some((start) => contains(title, start) || contains(description, start))) return false;
    if (!hasPriceLimit) return true;
    return offer.price !== null && offer.price >= (minPrice ?? 0) && offer.price <= (maxPrice ?? Infinity);
  });
}
