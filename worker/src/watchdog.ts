// Tells the team's private Telegram chat when the site or the database stops
// answering, and again when it's back. It runs here because this process
// depends on neither of them.
//
// Off unless TELEGRAM_BOT_TOKEN and TELEGRAM_ADMIN_CHAT_ID are set. It never
// falls back to another chat.

const EVERY_MS = 60_000;
/** A page load costs a server call, so a healthy site is checked less often; a failing one every minute. */
const SITE_EVERY_MS = 5 * 60_000;
const TIMEOUT_MS = 15_000;
/** One slow answer isn't an outage. */
const FAILS_TO_ALERT = 2;
const REMIND_MS = 60 * 60_000;

export type Target = { name: string; fails: number; downSince: number | null; alertedAt: number | null; reason: string | null };

export const newTarget = (name: string): Target => ({ name, fails: 0, downSince: null, alertedAt: null, reason: null });

/** Records one check and returns the message to send, if there's something new to say. */
export function record(t: Target, problem: string | null, now: number): string | null {
  if (problem === null) {
    const told = t.alertedAt !== null;
    const minutes = t.downSince === null ? 0 : Math.max(1, Math.round((now - t.downSince) / 60_000));
    Object.assign(t, newTarget(t.name));
    return told ? `✅ ${t.name} is back. It was down for about ${minutes} min.` : null;
  }
  t.fails += 1;
  t.downSince ??= now;
  t.reason = problem;
  if (t.fails < FAILS_TO_ALERT) return null;
  if (t.alertedAt !== null && now - t.alertedAt < REMIND_MS) return null;
  const again = t.alertedAt !== null;
  t.alertedAt = now;
  const since = new Date(t.downSince).toISOString().slice(11, 16);
  return `🚨 ${t.name} is ${again ? "still " : ""}not answering, since ${since} UTC (${problem}).`;
}

/** Whether a check should run now: at its own pace, or right away while it's failing. */
export const isDue = (t: Target, lastAt: number, everyMs: number, now: number): boolean => t.fails > 0 || now - lastAt >= everyMs - 1_000;

export async function probe(url: string, init: RequestInit = {}): Promise<string | null> {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    await res.body?.cancel();
    return res.ok ? null : `error ${res.status}`;
  } catch (e) {
    return (e as Error).name === "TimeoutError" ? `no answer in ${TIMEOUT_MS / 1000}s` : "can't connect";
  }
}

export const watchdogState = { on: false, targets: [] as Target[], lastCheckAt: null as string | null, lastError: null as string | null };

export function startWatchdog(): void {
  const bot = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chat = process.env.TELEGRAM_ADMIN_CHAT_ID?.trim();
  const settleUrl = process.env.SETTLE_URL;
  const dbUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const dbKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!bot || !chat || !settleUrl || !dbUrl || !dbKey) {
    console.log("[watchdog] off — TELEGRAM_BOT_TOKEN, TELEGRAM_ADMIN_CHAT_ID and SETTLE_URL are needed");
    return;
  }
  const checks = [
    { target: newTarget("The site"), everyMs: SITE_EVERY_MS, lastAt: 0, run: () => probe(new URL("/home", settleUrl).toString(), { method: "HEAD" }) },
    {
      target: newTarget("The database"),
      everyMs: EVERY_MS,
      lastAt: 0,
      run: () => probe(`${dbUrl}/rest/v1/tracked_competitions?select=competition_id&limit=1`, { headers: { apikey: dbKey, authorization: `Bearer ${dbKey}` } }),
    },
  ];
  watchdogState.on = true;
  watchdogState.targets = checks.map((c) => c.target);

  const send = async (text: string) => {
    const res = await fetch(`https://api.telegram.org/bot${bot}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text, link_preview_options: { is_disabled: true } }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`telegram ${res.status}`);
  };

  const tick = async () => {
    await Promise.all(
      checks.map(async (check) => {
        const { target, run } = check;
        if (!isDue(target, check.lastAt, check.everyMs, Date.now())) return;
        check.lastAt = Date.now();
        const before = { ...target };
        try {
          const text = record(target, await run(), Date.now());
          if (text) await send(text);
          watchdogState.lastError = null;
        } catch (e) {
          // Not sent: say it on the next check instead of losing it.
          Object.assign(target, before);
          watchdogState.lastError = (e as Error).message;
          console.error("[watchdog]", watchdogState.lastError);
        }
      }),
    );
    watchdogState.lastCheckAt = new Date().toISOString();
    setTimeout(tick, EVERY_MS);
  };
  setTimeout(tick, 20_000);
  console.log("[watchdog] on — database checked every minute, the site every five");
}
