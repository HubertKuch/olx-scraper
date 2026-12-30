import fs from "node:fs";
import os from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import cron from "node-cron";
import signale from "signale";
import { alertPushes, checkResult, findAlerts, summaryPush } from "./alerts.ts";
import { filterOffers } from "./matching.ts";
import { fetchOffers, proxyCount } from "./olx.ts";
import { requireTopic, sendPush } from "./push.ts";
import { CONFIG_FILE, loadConfig, loadResults, loadState, saveResults, saveState } from "./storage.ts";
import type { CheckResult, Search } from "./types.ts";
import { createWebServer, isLocalAddress } from "./web.ts";

const logger = new signale.Signale();
const failing = new Set<string>();
const results = loadResults();
let checking = false;
let checkAgain = false;

function startWeb() {
  const port = Number(process.env.WEB_PORT || 4545);
  createWebServer({ results, isChecking: () => checking, check: startCheck })
    .on("error", (error) => logger.error(`Strona WWW nie działa: ${error.message}`))
    .listen(port, "0.0.0.0", () => {
      const addresses = Object.values(os.networkInterfaces()).flatMap((list) => list ?? []);
      const local = addresses.filter((a) => !a.internal && isLocalAddress(a.address)).map((a) => a.address);
      logger.info(`Strona: ${["localhost", ...local].map((host) => `http://${host}:${port}`).join("  ")}`);
    });
}

function setResult(name: string, result: CheckResult) {
  results.set(name, result);
  saveResults(results);
}

/** Stan zapisuje dopiero po wysłaniu, żeby błąd ntfy nie zgubił oferty. */
async function checkSearch(search: Search) {
  const state = loadState();
  const source = search.url ?? search.query;
  const previous = state.watches[search.name];
  // Po zmianie np. miasta wszystkie oferty byłyby "nowe". Brak source = zapis ze starszej wersji.
  const known = previous && (previous.source ?? source) === source ? previous : undefined;
  const offers = filterOffers(search, await fetchOffers(search));
  setResult(search.name, checkResult(search, offers));
  const { alerts, watch } = findAlerts(search, offers, known ?? { since: Date.now(), seen: {} });

  const pushes = known ? alertPushes(search.name, alerts) : [summaryPush(search.name, offers)];
  for (const push of pushes) await sendPush(push);

  state.watches[search.name] = { ...watch, source };
  saveState(state);
  logger.info(`${search.name}: ${offers.length} ofert, wysłane powiadomienia: ${pushes.length}`);
}

function forgetRemoved(searches: Search[]) {
  const names = new Set(searches.map((s) => s.name));

  const oldResults = [...results.keys()].filter((name) => !names.has(name));
  for (const name of oldResults) results.delete(name);
  if (oldResults.length) saveResults(results);

  const state = loadState();
  const removed = Object.keys(state.watches).filter((name) => !names.has(name));
  if (!removed.length) return;
  for (const name of removed) delete state.watches[name];
  saveState(state);
}

async function checkAll() {
  const { searches } = loadConfig();
  forgetRemoved(searches);
  if (!searches.length) logger.warn("Nic nie obserwujesz. Dodaj coś na stronie albo przez cli.ts");

  for (const search of searches) {
    try {
      await checkSearch(search);
      failing.delete(search.name);
    } catch (error) {
      const { message } = error as Error;
      logger.error(`${search.name}: ${message}`);
      setResult(search.name, { checkedAt: Date.now(), median: null, offers: [], ...results.get(search.name), error: message });
      // Awarię zgłaszamy raz, a nie przy każdym cronie.
      if (!failing.has(search.name)) {
        await sendPush({ title: `⚠️ ${search.name}`, message });
        failing.add(search.name);
      }
    }
    await sleep(1_500);
  }
}

async function startCheck() {
  // Zmiana w trakcie sprawdzania nie może przepaść, więc po nim leci jeszcze jedno.
  if (checking) {
    checkAgain = true;
    return;
  }
  checking = true;
  try {
    do {
      checkAgain = false;
      await checkAll();
    } while (checkAgain);
  } catch (error) {
    logger.error("Sprawdzanie przerwane:", (error as Error).message);
  } finally {
    checking = false;
  }
}

try {
  requireTopic();
  const { cron: schedule } = loadConfig();
  cron.schedule(schedule, startCheck);
  fs.watchFile(CONFIG_FILE, { interval: 2_000 }, startCheck); // nowe wyszukiwanie rusza od razu
  logger.info(`Start, cron: ${schedule}, proxy: ${proxyCount || "brak"}`);
  startWeb();
  startCheck();
} catch (error) {
  logger.fatal((error as Error).message);
  process.exit(1);
}
