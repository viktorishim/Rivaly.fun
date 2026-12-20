"use client";

import { useState, useTransition } from "react";
import type { ActionResult } from "@/app/admin/actions";
import type { CodeState } from "@/lib/beta/code";
import { SmallAction } from "./admin-forms";

// Admin → Settings → Private beta: make access codes, send each person one,
// see who used which. The message to send carries a link that fills the code in.

export interface BetaCodeRow {
  id: string;
  code: string;
  link: string;
  note: string | null;
  state: CodeState;
  usedBy: string | null;
  /** "used 24 Dec 18:03", "expires 30 Dec 12:00"… already formatted. */
  when: string;
}
export type MakeCodesResult = { ok: true; codes: { code: string; link: string }[] } | { ok: false; error: string };

const input = "rounded-control border border-line bg-background px-3 py-1.5 text-label text-foreground outline-none focus:border-line-strong";
const btn = "h-8 rounded-control bg-foreground px-3 text-caption font-semibold text-background transition-opacity disabled:opacity-40";

export const inviteMessage = (c: { code: string; link: string }) =>
  `You're invited to Rivaly's private beta.\n\nYour access code: ${c.code}\nOpen it here: ${c.link}\n\nIt works once, for one account, so keep it to yourself.`;

function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setState("copied");
        } catch {
          setState("failed");
        }
        window.setTimeout(() => setState("idle"), 2000);
      }}
      className="text-caption font-semibold text-foreground underline underline-offset-2"
    >
      {state === "copied" ? "Copied" : state === "failed" ? "Couldn't copy" : label}
    </button>
  );
}

const STATE: Record<CodeState, { label: string; className: string }> = {
  unused: { label: "Not used", className: "text-foreground" },
  used: { label: "Used", className: "text-money-ink" },
  expired: { label: "Expired", className: "text-tertiary" },
  cancelled: { label: "Cancelled", className: "text-tertiary" },
};

export function BetaCodes({
  rows,
  makeAction,
  cancelAction,
}: {
  rows: BetaCodeRow[];
  makeAction: (v: { count: number; days: number; note: string }) => Promise<MakeCodesResult>;
  cancelAction: (id: string) => Promise<ActionResult>;
}) {
  const [count, setCount] = useState("1");
  const [days, setDays] = useState("7");
  const [note, setNote] = useState("");
  const [made, setMade] = useState<{ code: string; link: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const unused = rows.filter((r) => r.state === "unused").length;
  const used = rows.filter((r) => r.state === "used").length;

  return (
    <div className="flex flex-col gap-4 rounded-card bg-surface p-4 edge">
      <div>
        <p className="text-label font-semibold text-foreground">Access codes</p>
        <p className="mt-1 text-caption text-secondary">
          Each code lets one account stake, once. Send one code to one person. {used} used, {unused} waiting.
        </p>
      </div>

      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (pending) return;
          setError(null);
          start(async () => {
            const r = await makeAction({ count: Number(count), days: Number(days), note });
            if (r.ok) {
              setMade(r.codes);
              setNote("");
            } else setError(r.error);
          });
        }}
      >
        <label className="text-caption text-secondary">
          How many
          <input value={count} onChange={(e) => setCount(e.target.value.replace(/\D/g, "").slice(0, 2))} inputMode="numeric" className={`${input} mt-1 block w-20`} />
        </label>
        <label className="text-caption text-secondary">
          Work for (days)
          <input value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, "").slice(0, 2))} inputMode="numeric" className={`${input} mt-1 block w-24`} />
        </label>
        <label className="text-caption text-secondary">
          Who they&apos;re for (optional)
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={80} placeholder="Telegram testers" className={`${input} mt-1 block w-56`} />
        </label>
        <button type="submit" disabled={pending || !count || !days} className={btn}>
          {pending ? "Making…" : Number(count) === 1 ? "Make a code" : "Make codes"}
        </button>
      </form>
      {error && (
        <p role="alert" className="text-caption text-no-ink">
          {error}
        </p>
      )}

      {made && (
        <div className="rounded-control border border-line bg-background p-3" role="status">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-caption text-secondary">
              {made.length === 1 ? "New code. Copy the message and send it to one person." : `${made.length} new codes. Send each one to a different person.`}
            </p>
            {made.length > 1 && <CopyButton text={made.map((m) => m.code).join("\n")} label="Copy all codes" />}
          </div>
          <ul className="mt-2 flex flex-col gap-2">
            {made.map((m) => (
              <li key={m.code} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <span className="text-label tabular-nums text-foreground">{m.code}</span>
                <span className="flex gap-4">
                  <CopyButton text={m.code} label="Copy code" />
                  <CopyButton text={inviteMessage(m)} label="Copy message" />
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {rows.length > 0 && (
        <ul className="border-t border-line">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line py-2 last:border-0">
              <div className="min-w-0">
                <p className="text-label tabular-nums text-foreground">{r.code}</p>
                <p className="text-caption text-secondary">
                  <span className={STATE[r.state].className}>{STATE[r.state].label}</span>
                  {r.state === "used" && ` by ${r.usedBy ? `@${r.usedBy}` : "a deleted account"}`} · {r.when}
                  {r.note && ` · ${r.note}`}
                </p>
              </div>
              {r.state === "unused" && (
                <span className="flex items-center gap-4 text-caption">
                  <CopyButton text={inviteMessage(r)} label="Copy message" />
                  <SmallAction label="cancel" action={() => cancelAction(r.id)} />
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
