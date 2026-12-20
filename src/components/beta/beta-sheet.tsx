"use client";

import { useState } from "react";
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
  return (
    <Sheet open={open} onOpenChange={(next) => !next && closeBetaSheet()} title="Private beta" description="Staking real money is by invitation for now.">
      {/* Mounted per opening, so it never starts on the last "You're in". */}
      {open && <Body />}
    </Sheet>
  );
}

function Body() {
  const [done, setDone] = useState(false);
  if (done) {
    return (
      <div className="pb-2 text-center" role="status">
        <p className="text-title-2 font-display text-foreground">You&rsquo;re in</p>
        <p className="mt-2 text-body text-secondary">Your account can stake now. Carry on where you left off.</p>
        <Button variant="primary" size="cta" className="mt-5" onClick={closeBetaSheet}>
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

/** For someone without a code: what they can do meanwhile, and how not to be cheated. */
export function NoCode() {
  return (
    <p className="mt-4 text-caption text-secondary">
      No code yet? You can still watch public rooms. New codes go out in small groups, and we announce them in{" "}
      <a href={GROUP} target="_blank" rel="noopener noreferrer" className="text-foreground underline underline-offset-2">
        our Telegram group
      </a>
      . A code is always free, so never pay anyone for one.
    </p>
  );
}
