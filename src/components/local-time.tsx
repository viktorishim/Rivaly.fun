"use client";

import { useSyncExternalStore } from "react";

// The server doesn't know anybody's time zone. Anything drawn on the server in
// "local" time disagrees with the phone, and React then throws the page away
// and draws it again. So: UTC first, everywhere, then the person's own time.

const never = () => () => {};

/** False on the server and while the page wakes up in the browser, true from then on. */
export function useAwake(): boolean {
  return useSyncExternalStore(never, () => true, () => false);
}

/** "18:30" in the reader's own time zone. */
export function LocalTime({ iso, date = false }: { iso: string; date?: boolean }) {
  const zone = useAwake() ? undefined : "UTC";
  const at = new Date(iso);
  return (
    <time dateTime={iso}>
      {at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: zone })}
      {date && ` · ${at.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: zone })}`}
    </time>
  );
}
