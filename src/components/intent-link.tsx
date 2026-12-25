"use client";

import Link from "next/link";
import { useState, type ComponentProps } from "react";

/**
 * A link that loads its page ahead only once someone reaches for it (hover,
 * touch or keyboard focus), not as soon as it scrolls into view. For links
 * most visitors pass by: footers, wishlists, long lists of people. Room cards
 * and the main tabs use the plain Link, which loads ahead on sight.
 */
export function IntentLink({ onPointerEnter, onTouchStart, onFocus, ...rest }: ComponentProps<typeof Link>) {
  const [reached, setReached] = useState(false);
  return (
    <Link
      {...rest}
      prefetch={reached ? null : false}
      onPointerEnter={(e) => {
        setReached(true);
        onPointerEnter?.(e);
      }}
      onTouchStart={(e) => {
        setReached(true);
        onTouchStart?.(e);
      }}
      onFocus={(e) => {
        setReached(true);
        onFocus?.(e);
      }}
    />
  );
}
