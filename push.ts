import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

const TIMEOUT_MS = 15_000;
const MAX_ATTEMPTS = 3;

export interface Push {
  title: string;
  message: string;
  /** Adres otwierany po stuknięciu w powiadomienie. */
  click?: string;
  /** Wyższy priorytet: głośniejszy dźwięk i wyskakujące okienko. */
  urgent?: boolean;
}

const server = process.env.NTFY_SERVER || "https://ntfy.sh";
const topic = process.env.NTFY_TOPIC ?? "";
const token = process.env.NTFY_TOKEN;

export function requireTopic() {
  if (/^[\w-]{1,64}$/.test(topic)) return;
  // Kto zna nazwę tematu, ten czyta powiadomienia, dlatego podpowiadamy losową.
  throw new Error(`Wpisz do .env: NTFY_TOPIC=olx-${randomBytes(12).toString("hex")}`);
}

export async function sendPush({ title, message, click, urgent }: Push) {
  let lastError = "";

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (attempt > 1) await sleep(5_000 * (attempt - 1));
    try {
      const res = await fetch(server, {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: JSON.stringify({ topic, title, message, click, priority: urgent ? 4 : 3 }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      await res.body?.cancel();
      if (res.ok) return;
      lastError = `ntfy zwróciło ${res.status}`;
      if (res.status !== 429 && res.status < 500) break;
    } catch (error) {
      lastError = `ntfy: ${(error as Error).message}`;
    }
  }

  throw new Error(lastError);
}
