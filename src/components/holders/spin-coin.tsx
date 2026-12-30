"use client";

import { useEffect, useRef } from "react";
import face from "./coin-face.webp";
import sheet from "./coin-spin.webp";

// The coin, turning. It's one picture of 60 frames across half a turn (both
// faces read the same, so half a turn loops), drawn to a canvas with the two
// nearest frames blended so a slow turn stays smooth. Push it and it spins,
// then settles back to its own pace.

const FRAMES = 60;
const COLS = 10;
const SIZE = 400;
const STEP = 180 / FRAMES;
/** Degrees a second when nobody is touching it. */
const CRUISE = 26;

export function SpinCoin({ className = "", onPace }: { className?: string; onPace?: (degreesPerSecond: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const pace = useRef(onPace);
  useEffect(() => {
    pace.current = onPace;
  }, [onPace]);

  useEffect(() => {
    const el = box.current;
    const ctx = canvas.current?.getContext("2d");
    if (!el || !ctx) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const img = new Image();
    let angle = 156;
    let speed = still ? 0 : CRUISE;
    let way = 1;
    let held: { id: number; x: number; t: number } | null = null;
    let raf = 0;
    let last = 0;
    let onScreen = false;

    const draw = () => {
      const at = (((angle % 180) + 180) % 180) / STEP;
      const a = Math.floor(at) % FRAMES;
      const mix = at - Math.floor(at);
      ctx.clearRect(0, 0, SIZE, SIZE);
      ctx.globalCompositeOperation = "lighter";
      for (const [f, alpha] of [[a, 1 - mix], [(a + 1) % FRAMES, mix]]) {
        if (alpha < 0.02) continue;
        ctx.globalAlpha = alpha;
        ctx.drawImage(img, (f % COLS) * SIZE, Math.floor(f / COLS) * SIZE, SIZE, SIZE, 0, 0, SIZE, SIZE);
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
    };
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (!held) {
        angle += speed * dt;
        const rest = still ? 0 : CRUISE * way;
        speed += (rest - speed) * Math.min(1, dt * 1.1);
      }
      draw();
      pace.current?.(Math.abs(speed));
      raf = onScreen && (held || Math.abs(speed) > 0.5) ? requestAnimationFrame(tick) : 0;
    };
    const wake = () => {
      if (raf || !img.complete || !img.naturalWidth) return;
      last = performance.now();
      raf = requestAnimationFrame(tick);
    };

    // Dragging moves the front of the coin with the finger.
    const down = (e: PointerEvent) => {
      if (!img.naturalWidth) return;
      held = { id: e.pointerId, x: e.clientX, t: e.timeStamp };
      speed = 0;
      el.setPointerCapture(e.pointerId);
      wake();
    };
    const move = (e: PointerEvent) => {
      if (!held || e.pointerId !== held.id) return;
      const turn = ((e.clientX - held.x) / (el.clientWidth * 0.43)) * 57.3;
      const dt = Math.max(1, e.timeStamp - held.t) / 1000;
      angle += turn;
      speed = Math.max(-1100, Math.min(1100, speed * 0.5 + (turn / dt) * 0.5));
      if (Math.abs(turn) > 0.2) way = Math.sign(turn);
      held = { id: held.id, x: e.clientX, t: e.timeStamp };
    };
    const up = (e: PointerEvent) => {
      if (!held || e.pointerId !== held.id) return;
      if (e.timeStamp - held.t > 90) speed = 0;
      held = null;
      wake();
    };

    const seen = new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting;
      if (onScreen) wake();
    });
    img.onload = () => {
      draw();
      el.dataset.ready = "";
      wake();
    };
    img.src = sheet.src;
    seen.observe(el);
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    return () => {
      cancelAnimationFrame(raf);
      seen.disconnect();
      img.onload = null;
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
  }, []);

  return (
    <div ref={box} role="img" aria-label="The $RIVALY coin, gold with Rivaly’s blue and green halves" className={`group/coin relative aspect-square cursor-grab touch-pan-y select-none active:cursor-grabbing ${className}`}>
      {/* The first frame, until the whole turn has arrived. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={face.src} alt="" draggable={false} className="absolute inset-0 h-full w-full group-data-ready/coin:invisible" />
      <canvas ref={canvas} width={SIZE} height={SIZE} className="absolute inset-0 h-full w-full" />
    </div>
  );
}
