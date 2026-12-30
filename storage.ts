import fs from "node:fs";
import path from "node:path";
import type { CheckResult, Config, Search, State } from "./types.ts";

export const CONFIG_FILE = "data/config.json";
const STATE_FILE = "data/state.json";
const RESULTS_FILE = "data/results.json";
const DEFAULT_CONFIG: Config = { cron: "0 * * * *", searches: [] };

function readJson(file: string) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
}

// Zapis przez plik tymczasowy, żeby ubicie procesu nie zostawiło uciętego JSON-a.
function writeJson(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  fs.renameSync(`${file}.tmp`, file);
}

function validateNumber(search: Search, key: keyof Search, min: number, max: number) {
  const value = search[key];
  if (value === undefined) return;
  if (typeof value !== "number" || !(value >= min && value <= max)) {
    throw new Error(`"${search.name}": ${key} musi być liczbą od ${min} do ${max}`);
  }
}

export function validateSearch(search: Search) {
  if (!search.name) throw new Error("Każde wyszukiwanie musi mieć name");
  if (!search.query === !search.url) {
    throw new Error(`"${search.name}": podaj query albo url (dokładnie jedno)`);
  }
  if (search.url) {
    const url = URL.canParse(search.url) ? new URL(search.url) : null;
    if (url?.protocol !== "https:" || !/^(www\.|m\.)?olx\.pl$/.test(url.hostname)) {
      throw new Error(`"${search.name}": url musi zaczynać się od https://www.olx.pl/`);
    }
  }
  validateNumber(search, "minPrice", 0, Infinity);
  validateNumber(search, "maxPrice", 0, Infinity);
  validateNumber(search, "dealPercent", 1, 99);
  validateNumber(search, "dropPercent", 0, 99);
  validateNumber(search, "pages", 1, 25);
  if ((search.minPrice ?? 0) > (search.maxPrice ?? Infinity)) {
    throw new Error(`"${search.name}": minPrice jest większe niż maxPrice`);
  }
}

function validateConfig(config: Config) {
  config.searches.forEach(validateSearch);
  const names = config.searches.map((s) => s.name);
  const duplicate = names.find((name, i) => names.indexOf(name) !== i);
  if (duplicate) throw new Error(`Wyszukiwanie "${duplicate}" już istnieje`);
}

export function loadConfig(): Config {
  const config = { ...DEFAULT_CONFIG, ...readJson(CONFIG_FILE) };
  validateConfig(config);
  return config;
}

export function saveConfig(config: Config) {
  validateConfig(config);
  writeJson(CONFIG_FILE, config);
}

export function loadState(): State {
  return { watches: {}, ...readJson(STATE_FILE) };
}

export function saveState(state: State) {
  writeJson(STATE_FILE, state);
}

/** Klucz to nazwa wyszukiwania. */
export function loadResults(): Map<string, CheckResult> {
  return new Map(Object.entries(readJson(RESULTS_FILE)));
}

export function saveResults(results: Map<string, CheckResult>) {
  writeJson(RESULTS_FILE, Object.fromEntries(results));
}
