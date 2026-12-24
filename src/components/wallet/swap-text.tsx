"use client";

import { useState } from "react";

/** One line of text that gives way to the next instead of jumping. */
export function SwapText({ children: text }: { children: string }) {
  const [shown, setShown] = useState({ text, before: "", turn: 0 });
  if (shown.text !== text) setShown({ text, before: shown.text, turn: shown.turn + 1 });
  return (
    <span className="grid place-items-center">
      {shown.turn > 0 && (
        <span key={`out-${shown.turn}`} aria-hidden className="swap-out col-start-1 row-start-1">
          {shown.before}
        </span>
      )}
      <span key={shown.turn} className={`col-start-1 row-start-1 ${shown.turn > 0 ? "swap-in" : ""}`}>
        {shown.text}
      </span>
    </span>
  );
}
