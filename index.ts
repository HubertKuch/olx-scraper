import fs from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import cron from "node-cron";
import signale from "signale";
import { alertPushes, filterOffers, findAlerts, summaryPush } from "./alerts.ts";
import { fetchOffers, proxyCount } from "./olx.ts";
import { requireTopic, sendPush } from "./push.ts";
import { CONFIG_FILE, loadConfig, loadState, saveState } from "./storage.ts";
import type { Search } from "./types.ts";

const logger = new signale.Signale();
const failing = new Set<string>();
let checking = false;
let checkAgain = false;

/** Stan zapisuje dopiero po wysłaniu, żeby błąd ntfy nie zgubił oferty. */
async function checkSearch(search: Search) {
  const state = loadState();
  const offers = filterOffers(search, await fetchOffers(search));
  const known = state.watches[search.name];
  const { alerts, watch } = findAlerts(search, offers, known ?? { since: Date.now(), seen: {} });

  const pushes = known ? alertPushes(search.name, alerts) : [summaryPush(search.name, offers)];
  for (const push of pushes) await sendPush(push);

  state.watches[search.name] = watch;
  saveState(state);
  logger.info(`${search.name}: ${offers.length} ofert, wysłane powiadomienia: ${pushes.length}`);
}

function forgetRemoved(searches: Search[]) {
  const state = loadState();
  const names = new Set(searches.map((s) => s.name));
  const removed = Object.keys(state.watches).filter((name) => !names.has(name));
  if (!removed.length) return;
  for (const name of removed) delete state.watches[name];
  saveState(state);
}

async function checkAll() {
  const { searches } = loadConfig();
  forgetRemoved(searches);
  if (!searches.length) logger.warn("Nic nie obserwujesz. Dodaj coś do data/config.json");

  for (const search of searches) {
    try {
      await checkSearch(search);
      failing.delete(search.name);
    } catch (error) {
      const { message } = error as Error;
      logger.error(`${search.name}: ${message}`);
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
  startCheck();
} catch (error) {
  logger.fatal((error as Error).message);
  process.exit(1);
}
