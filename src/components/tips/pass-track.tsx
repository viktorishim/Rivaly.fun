"use client";

import { useEffect, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { haptic } from "@/lib/haptics";
import { Face } from "./face";
import type { TipFor } from "@/lib/tips/store";

const KNOB = 60;
const INSET = 6;

/**
 * Sending a tip: your face slides across to theirs. Let go early and it comes
 * back, nothing sent; a plain click only nudges it. Enter works from the
 * keyboard. The parent gives it a new `key` to put the face back.
 */
export function PassTrack({ label, me, them, busy, onPass }: { label: string; me: TipFor; them: TipFor; busy: boolean; onPass: () => void }) {
  const track = useRef<HTMLDivElement>(null);
  const knob = useRef<HTMLButtonElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const drag = useRef<{ from: number; max: number; x: number; moved: boolean } | null>(null);
  const frame = useRef(0);
  const armed = useRef(false);
  const done = useRef(false);

  const travel = () => Math.max(1, (track.current?.clientWidth ?? 0) - KNOB - INSET * 2);
  // Written straight to the page, once a frame, so the face stays under the finger.
  function paint(x: number, settle: boolean) {
    const t = settle ? "transform 320ms var(--ease-out), opacity 320ms var(--ease-out)" : "none";
    if (knob.current) Object.assign(knob.current.style, { transition: t, transform: `translate3d(${x}px,0,0)` });
    if (text.current) Object.assign(text.current.style, { transition: t, opacity: String(Math.max(0, 1 - (x / travel()) * 1.8)) });
  }
  // On its way: the words come back while the face waits at the far end.
  useEffect(() => {
    if (busy && text.current) text.current.style.opacity = "1";
  }, [busy]);
  function pass() {
    if (done.current || busy) return;
    done.current = true;
    paint(travel(), true);
    haptic("medium");
    onPass();
  }
  function onDown(e: PointerEvent<HTMLButtonElement>) {
    if (done.current || busy || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { from: e.clientX, max: travel(), x: 0, moved: false };
    armed.current = false;
  }
  function onMove(e: PointerEvent<HTMLButtonElement>) {
    const d = drag.current;
    if (!d) return;
    d.x = Math.max(0, Math.min(d.max, e.clientX - d.from));
    if (Math.abs(e.clientX - d.from) > 4) d.moved = true;
    const there = d.x >= d.max * 0.9;
    if (there !== armed.current) {
      armed.current = there;
      if (there) haptic("tick");
    }
    if (!frame.current)
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        if (drag.current) paint(drag.current.x, false);
      });
  }
  function onEnd(e: PointerEvent<HTMLButtonElement>) {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (armed.current && e.type === "pointerup") return pass();
    if (d.moved || e.type !== "pointerup") return paint(0, true);
    // Only pressed: a short hop shows which way it goes.
    paint(28, true);
    window.setTimeout(() => !drag.current && !done.current && paint(0, true), 260);
  }
  // Screen readers press buttons without a pointer.
  function onClick(e: MouseEvent<HTMLButtonElement>) {
    if (e.detail === 0) pass();
  }
  function onKey(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    pass();
  }

  return (
    <div ref={track} data-vaul-no-drag className="relative h-18 w-full select-none rounded-full bg-surface-elevated edge-strong">
      <span aria-hidden className="absolute inset-x-20 top-1/2 border-t-2 border-dashed border-line-strong" />
      <span aria-hidden className="absolute right-1.5 top-1.5 flex h-15 w-15 items-center justify-center rounded-full border-2 border-dashed border-line-strong">
        <Face name={them.name} avatar={them.avatar} size={52} inset />
      </span>
      <span className="pointer-events-none absolute inset-0 flex items-center justify-center" role="status">
        <span ref={text} className="bg-surface-elevated px-3 text-body-lg font-semibold text-foreground">
          {label}
        </span>
      </span>
      <button
        ref={knob}
        type="button"
        aria-label={`${label}. Slide to send, or press Enter.`}
        aria-disabled={busy}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onEnd}
        onPointerCancel={onEnd}
        onKeyDown={onKey}
        onClick={onClick}
        // A mouse would otherwise drag the photo itself and cancel the slide.
        onDragStart={(e) => e.preventDefault()}
        className="absolute left-1.5 top-1.5 flex h-15 w-15 cursor-grab items-center justify-center rounded-full bg-foreground will-change-transform focus-visible:outline-2 focus-visible:outline-offset-2 active:cursor-grabbing"
        // Inline: every button gets touch-action: manipulation from globals.css, and the phone would take the drag as a scroll.
        style={{ touchAction: "none" }}
      >
        <Face name={me.name} avatar={me.avatar} size={52} inset />
      </button>
    </div>
  );
}
