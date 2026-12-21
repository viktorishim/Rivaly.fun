"use client";

import { useState } from "react";
import { Sheet } from "../ui";

/** On an old room played with test money: a small tag, with the detail one tap away. */
export function TestTag() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-label="Test room. What does this mean?"
        className="press flex h-8 shrink-0 items-center gap-1 rounded-full bg-black/70 pl-2 pr-3 text-caption font-semibold text-white ring-1 ring-white/20 backdrop-blur-sm"
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
          <path d="M6 2h4M6.8 2v4L3.4 12a1.3 1.3 0 0 0 1.1 2h7a1.3 1.3 0 0 0 1.1-2L9.2 6V2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M5 10.4h6l1 1.8a.7.7 0 0 1-.6 1H4.6a.7.7 0 0 1-.6-1l1-1.8Z" fill="currentColor" />
        </svg>
        Test
      </button>
      <Sheet open={open} onOpenChange={setOpen} title="Test room" description="Played with test money, before Rivaly went live.">
        {null}
      </Sheet>
    </>
  );
}
