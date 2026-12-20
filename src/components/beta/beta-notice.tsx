"use client";

import { openBetaSheet } from "@/lib/beta/sheet-store";
import { useCurrentUser } from "../current-user-provider";
import { Button, ButtonLink } from "../ui/button";
import { useBeta } from "./beta-provider";

/** Says a code is needed, up front, with the way to enter it. Nothing for people who are in. */
export function BetaNotice({ from, children, className = "" }: { from: string; children: React.ReactNode; className?: string }) {
  const me = useCurrentUser();
  const { needsCode } = useBeta();
  if (!needsCode) return null;
  return (
    <div className={`flex items-center justify-between gap-4 rounded-card bg-surface px-4 py-3 edge ${className}`}>
      <div className="min-w-0">
        <p className="text-label font-semibold text-foreground">Private beta</p>
        <p className="mt-0.5 text-caption text-secondary">{children}</p>
      </div>
      {me ? (
        <Button size="md" className="shrink-0" onClick={() => openBetaSheet(from)}>
          Enter code
        </Button>
      ) : (
        <ButtonLink size="md" className="shrink-0" href="/beta">
          I have a code
        </ButtonLink>
      )}
    </div>
  );
}
