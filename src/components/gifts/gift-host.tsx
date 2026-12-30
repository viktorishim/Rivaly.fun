"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { useCurrentUser } from "../current-user-provider";
import { closeGift, giftOpened, loadGift, openGift, useGift } from "@/lib/gifts/store";
import { track } from "@/lib/analytics/track";
import { GiftSheet } from "./gift-sheet";

// Loads the gift and shows it by itself once per visit until it's been opened,
// on Home only: never over a room, a stake or the wallet.
const SHOWN_KEY = "rivaly-gift-shown";

export function GiftHost() {
  const me = useCurrentUser()?.id ?? null;
  const pathname = usePathname();
  const { gift, open } = useGift();
  const waiting = gift !== null && !gift.opened;

  useEffect(() => {
    void loadGift(me);
  }, [me]);

  useEffect(() => {
    if (pathname !== "/home" || !gift) return;
    const asked = new URLSearchParams(window.location.search).has("gift");
    let shown = true; // storage blocked: it stays in the top bar instead
    try {
      shown = sessionStorage.getItem(SHOWN_KEY) === "1";
    } catch {}
    if (!asked && (!waiting || shown)) return;
    const t = window.setTimeout(() => {
      try {
        sessionStorage.setItem(SHOWN_KEY, "1");
      } catch {}
      if (asked) window.history.replaceState(null, "", "/home");
      openGift();
    }, 700);
    return () => window.clearTimeout(t);
    // Once per arrival on Home, not again when the gift is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname, gift !== null]);

  return (
    <GiftSheet
      gift={gift}
      open={open}
      onClose={closeGift}
      onOpened={() => {
        track("gift_opened");
        giftOpened();
      }}
    />
  );
}
