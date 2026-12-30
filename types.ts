export interface Offer {
  id: string;
  title: string;
  description: string;
  link: string;
  /** Kwota w PLN; null, gdy nie da się jej porównać (praca, zamiana, inna waluta). */
  price: number | null;
  priceLabel: string;
  city: string;
  createdAt: number;
}

export interface Search {
  name: string;
  /** Fraza do wpisania w OLX. Podaj `query` albo `url`. */
  query?: string;
  /** Link skopiowany z przeglądarki, z dowolnymi filtrami OLX. */
  url?: string;
  minPrice?: number;
  maxPrice?: number;
  /** Odrzuca oferty, w których tytule słowo zaczyna się od któregoś z wpisów. */
  exclude?: string[];
  /** Jak `exclude`, ale szuka w tytule i w opisie. */
  excludeAnywhere?: string[];
  /** false = pokazuj wszystko, co zwróci OLX, bez sprawdzania frazy. Domyślnie true. */
  strict?: boolean;
  /** O ile % poniżej mediany cena liczy się jako okazja. Domyślnie 25. */
  dealPercent?: number;
  /** Alerty tylko o okazjach. Domyślnie false. */
  onlyDeals?: boolean;
  /** Od ilu % obniżki wysyłać alert. Domyślnie 5. */
  dropPercent?: number;
  /** Ile stron wyników sprawdzać (ok. 40 ofert na stronę). Domyślnie 2. */
  pages?: number;
}

export interface Category {
  id: number;
  name: string;
  /** Jak w linku, np. "elektronika/telefony". */
  path: string;
  /** 0 = kategoria główna. */
  parentId: number;
}

export interface Option {
  label: string;
  value: string;
}

/** Filtr OLX dostępny w danej kategorii, np. stan albo liczba pokoi. */
export interface Filter {
  /** Nazwa parametru w linku; dla "many" dochodzi [0], [1]..., a dla "range" :from i :to. */
  param: string;
  label: string;
  unit?: string;
  kind: "one" | "many" | "range";
  values: Option[];
}

export interface Location {
  slug: string;
  label: string;
  isRegion: boolean;
  districts: Option[];
}

export interface Config {
  cron: string;
  searches: Search[];
}

export interface SeenOffer {
  /** Cena, względem której liczymy kolejną obniżkę. */
  price: number | null;
  lastSeen: number;
}

export type Seen = Record<string, SeenOffer>;

export interface Watch {
  /** Kiedy zaczęliśmy obserwować. */
  since: number;
  /** Fraza albo link, którego dotyczy `seen`. Po ich zmianie obserwacja rusza od nowa. */
  source?: string;
  seen: Seen;
}

export interface State {
  /** Klucz to nazwa wyszukiwania. */
  watches: Record<string, Watch>;
}

export interface Alert {
  offer: Offer;
  /** Poprzednia cena, jeśli to alert o obniżce; null dla nowej oferty. */
  previousPrice: number | null;
  /** O ile % poniżej mediany, jeśli to okazja. */
  belowMedian: number | null;
}

/** Wynik ostatniego sprawdzenia, pokazywany na stronie WWW. */
export interface CheckResult {
  checkedAt: number;
  error?: string;
  median: number | null;
  offers: (Omit<Offer, "description"> & { belowMedian: number | null })[];
}
