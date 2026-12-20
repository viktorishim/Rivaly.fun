"use client";

import { useEffect, useState } from "react";
import { closeBetaSheet, useBetaSheetOpen } from "@/lib/beta/sheet-store";
import { SOCIALS } from "@/lib/socials";
import { Button } from "../ui/button";
import { Sheet } from "../ui/sheet";
import { BetaCodeForm } from "./beta-code-form";

const GROUP = SOCIALS.find((s) => s.key === "telegram")!.href;

// The access code, asked for wherever someone is about to stake. It opens over
// what they were doing, so the side and the amount they picked are still there.
export function BetaSheet() {
  const open = useBetaSheetOpen();
  const [done, setDone] = useState(false);
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => !next && closeBetaSheet()}
      title={done ? "You\u2019re in" : "Enter your access code"}
      description={done ? "You can stake now." : "It works once and stays with your account."}
    >
      {open && <Body done={done} setDone={setDone} />}
    </Sheet>
  );
}

function Body({ done, setDone }: { done: boolean; setDone: (done: boolean) => void }) {
  // Each opening starts at the code, not on the last "You're in".
  useEffect(() => () => setDone(false), [setDone]);
  if (done) {
    return (
      <div className="pb-2">
        <Button variant="primary" size="cta" onClick={closeBetaSheet}>
          Continue
        </Button>
      </div>
    );
  }
  return (
    <div className="pb-2">
      <BetaCodeForm onDone={() => setDone(true)} />
      <NoCode />
    </div>
  );
}

/** For someone without a code: where they come from, and that they're never sold. */
export function NoCode() {
  return (
    <p className="mt-4 text-center text-caption text-secondary">
      No code? They&rsquo;re free, and shared in{" "}
      <a href={GROUP} target="_blank" rel="noopener noreferrer" className="text-foreground underline underline-offset-2">
        our Telegram group
      </a>
      .
    </p>
  );
}
