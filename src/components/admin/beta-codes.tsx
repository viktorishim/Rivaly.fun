"use client";

import { useState, useTransition } from "react";
import type { ActionResult } from "@/app/admin/actions";
import type { CodeState } from "@/lib/beta/code";
import { ActionButton, SmallAction } from "./admin-forms";
import { Section } from "./ui";

// Admin → Settings → Private beta, top to bottom in the order it's used: make
// codes, the ones still waiting, the people who are in, and last the one-time
// switch that opens staking to everyone.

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
/** Someone who can stake, and how they got in. */
export interface BetaPerson {
  id: string;
  username: string;
  how: string;
}
export type MakeCodesResult = { ok: true; codes: { code: string; link: string }[] } | { ok: false; error: string };

const input = "mt-1 block h-10 w-full rounded-control border border-line bg-background px-3 text-label text-foreground outline-none focus:border-line-strong";
const btn = "h-10 rounded-control bg-foreground px-4 text-label font-semibold text-background transition-opacity disabled:opacity-40";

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

export function PrivateBeta({
  limited,
  people,
  codes,
  setLimited,
  addPerson,
  removePerson,
  makeCodes,
  cancelCode,
}: {
  limited: boolean;
  people: BetaPerson[];
  codes: BetaCodeRow[];
  setLimited: (v: { on: boolean; confirm: string; reason: string }) => Promise<ActionResult>;
  addPerson: (username: string) => Promise<ActionResult>;
  removePerson: (userId: string) => Promise<ActionResult>;
  makeCodes: (v: { count: number; days: number; note: string }) => Promise<MakeCodesResult>;
  cancelCode: (id: string) => Promise<ActionResult>;
}) {
  const waiting = codes.filter((c) => c.state === "unused");
  const past = codes.filter((c) => c.state !== "unused");
  return (
    <div className="max-w-2xl">
      <Section title="Make codes" hint="One code lets in one person">
        <MakeCodes makeCodes={makeCodes} />
      </Section>

      <Section title={`Waiting to be used · ${waiting.length}`}>
        {waiting.length === 0 ? (
          <p className="text-label text-secondary">No codes waiting.</p>
        ) : (
          <List>
            {waiting.map((c) => (
              <Row key={c.id} title={c.code} sub={[c.note, c.when]}>
                <CopyButton text={inviteMessage(c)} label="Copy invite" />
                <SmallAction label="Cancel" action={() => cancelCode(c.id)} />
              </Row>
            ))}
          </List>
        )}
      </Section>

      <Section title={`People in · ${people.length}`}>
        {people.length > 0 && (
          <List>
            {people.map((p) => (
              <Row key={p.id} title={`@${p.username}`} sub={[p.how]}>
                <SmallAction label="Remove" action={() => removePerson(p.id)} />
              </Row>
            ))}
          </List>
        )}
        <AddPerson addPerson={addPerson} spaced={people.length > 0} />
      </Section>

      {past.length > 0 && (
        <details className="mb-8">
          <summary className="cursor-pointer text-label text-secondary hover:text-foreground">Past codes · {past.length}</summary>
          <div className="mt-3">
            <List>
              {past.map((c) => (
                <Row
                  key={c.id}
                  title={c.code}
                  sub={[
                    c.state === "used" ? `Used by ${c.usedBy ? `@${c.usedBy}` : "a deleted account"}, ${c.when}` : c.state === "expired" ? `Expired ${c.when}` : `Cancelled ${c.when}`,
                    c.note,
                  ]}
                />
              ))}
            </List>
          </div>
        </details>
      )}

      <Section title="Who can stake">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-card bg-surface p-4 edge">
          <div>
            <p className="text-body font-semibold text-foreground">{limited ? "Only people you let in" : "Everyone"}</p>
            <p className="mt-0.5 text-caption text-secondary">Anyone can always watch and withdraw.</p>
          </div>
          {limited ? (
            <ActionButton key="open" label="Open to everyone" danger confirmWord="EVERYONE" action={(reason) => setLimited({ on: false, confirm: "EVERYONE", reason })} />
          ) : (
            <ActionButton key="limit" label="Make it private" action={(reason) => setLimited({ on: true, confirm: "", reason })} />
          )}
        </div>
      </Section>
    </div>
  );
}

const List = ({ children }: { children: React.ReactNode }) => <ul className="divide-y divide-line overflow-hidden rounded-card bg-surface edge">{children}</ul>;

function Row({ title, sub, children }: { title: string; sub: (string | null)[]; children?: React.ReactNode }) {
  return (
    <li className="flex items-center justify-between gap-4 px-4 py-3">
      <div className="min-w-0">
        <p className="truncate text-label font-semibold tabular-nums text-foreground">{title}</p>
        <p className="mt-0.5 text-caption text-secondary">{sub.filter(Boolean).join(" · ")}</p>
      </div>
      {children && <div className="flex shrink-0 items-center gap-4">{children}</div>}
    </li>
  );
}

function MakeCodes({ makeCodes }: { makeCodes: (v: { count: number; days: number; note: string }) => Promise<MakeCodesResult> }) {
  const [count, setCount] = useState("1");
  const [days, setDays] = useState("7");
  const [note, setNote] = useState("");
  const [made, setMade] = useState<{ code: string; link: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="rounded-card bg-surface p-4 edge">
      <form
        className="grid grid-cols-2 items-end gap-3 sm:grid-cols-[5rem_6rem_1fr_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          if (pending) return;
          setError(null);
          start(async () => {
            const r = await makeCodes({ count: Number(count), days: Number(days), note });
            if (r.ok) {
              setMade(r.codes);
              setNote("");
            } else setError(r.error);
          });
        }}
      >
        <label className="text-caption text-secondary">
          How many
          <input value={count} onChange={(e) => setCount(e.target.value.replace(/\D/g, "").slice(0, 2))} inputMode="numeric" className={input} />
        </label>
        <label className="text-caption text-secondary">
          Days to use it
          <input value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, "").slice(0, 2))} inputMode="numeric" className={input} />
        </label>
        <label className="col-span-2 text-caption text-secondary sm:col-span-1">
          Note to self
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={80} placeholder="Telegram testers" className={input} />
        </label>
        <button type="submit" disabled={pending || !count || !days} className={`${btn} col-span-2 sm:col-span-1`}>
          {pending ? "Making…" : count === "1" ? "Make code" : "Make codes"}
        </button>
      </form>
      {error && (
        <p role="alert" className="mt-3 text-caption text-no-ink">
          {error}
        </p>
      )}
      {made && (
        <div className="mt-4 border-t border-line pt-4" role="status">
          <div className="flex items-baseline justify-between gap-4">
            <p className="text-label font-semibold text-money-ink">{made.length === 1 ? "Code ready" : `${made.length} codes ready`}</p>
            {made.length > 1 && <CopyButton text={made.map((m) => m.code).join("\n")} label="Copy all" />}
          </div>
          <ul className="mt-2">
            {made.map((m) => (
              <li key={m.code} className="flex items-center justify-between gap-4 py-1.5">
                <span className="text-label tabular-nums text-foreground">{m.code}</span>
                <CopyButton text={inviteMessage(m)} label="Copy invite" />
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function AddPerson({ addPerson, spaced }: { addPerson: (username: string) => Promise<ActionResult>; spaced: boolean }) {
  const [username, setUsername] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <form
      className={spaced ? "mt-3" : ""}
      onSubmit={(e) => {
        e.preventDefault();
        if (pending || !username.trim()) return;
        start(async () => {
          const r = await addPerson(username);
          setError(r.ok ? null : r.error);
          if (r.ok) setUsername("");
        });
      }}
    >
      <div className="flex items-end gap-3">
        <label className="w-56 text-caption text-secondary">
          Add someone without a code
          <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="@username" autoCapitalize="none" className={input} />
        </label>
        <button type="submit" disabled={pending || !username.trim()} className={btn}>
          {pending ? "Adding…" : "Add"}
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-caption text-no-ink">
          {error}
        </p>
      )}
    </form>
  );
}
