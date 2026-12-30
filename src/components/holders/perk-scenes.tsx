"use client";

import { useEffect, useId, useState } from "react";
import { teamIdentity } from "@/lib/team-identity";
import face from "./coin-face.webp";

// One drawn scene per perk. Each is a 400×240 picture whose subject sits in
// the middle 240×190, so the same drawing fills a narrow phone tile and a wide
// panel. Teams appear as kit colours and short codes, never club badges.

export interface Pairing {
  home: string;
  away: string;
}
/** Shown until the real fixtures arrive. */
export const EXAMPLES: Pairing[] = [
  { home: "Arsenal", away: "Liverpool" },
  { home: "Barcelona", away: "Real Madrid" },
];

const svg = { viewBox: "0 0 400 240", preserveAspectRatio: "xMidYMid slice", "aria-hidden": true, className: "absolute inset-0 h-full w-full" } as const;
const display = { fontFamily: "var(--font-display)", fontWeight: 800 } as const;

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const lightness = (hex: string) => {
  const [r, g, b] = rgb(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b;
};
/** Two kits that can be told apart: the away side changes when they clash, as real teams do. */
function kits({ home, away }: Pairing) {
  const h = teamIdentity(home);
  const a = teamIdentity(away);
  const [x, y] = [rgb(h.primary), rgb(a.primary)];
  const clash = Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) < 110;
  const awayColor = clash ? a.secondary : a.primary;
  const ink = (c: string) => (lightness(c) > 150 ? "#0a0a0a" : "#ffffff");
  return { h: { code: h.code, color: h.primary, ink: ink(h.primary) }, a: { code: a.code, color: awayColor, ink: ink(awayColor) } };
}

/** Your room at the front of the pack, under the lights. */
export function FeatureScene({ pairing, claim }: { pairing: Pairing; claim?: string }) {
  const id = useId();
  const { h, a } = kits(pairing);
  const call = claim ?? `${pairing.away} to win`;
  return (
    <svg {...svg}>
      <defs>
        <linearGradient id={`${id}b`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.34" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <clipPath id={`${id}c`}>
          <rect x="112" y="60" width="176" height="136" rx="10" />
        </clipPath>
      </defs>
      <rect width="400" height="240" style={{ fill: "var(--yes)" }} />
      <path d="M56 -10H88L152 240H10Z" fill={`url(#${id}b)`} />
      <path d="M312 -10H344L390 240H248Z" fill={`url(#${id}b)`} />
      <g className="perk-fan-l">
        <rect x="118" y="52" width="164" height="126" rx="10" fill="#0b1f66" />
        <path d="M134 74H206M134 90H180" stroke="#fff" strokeOpacity="0.3" strokeWidth="6" strokeLinecap="round" />
      </g>
      <g className="perk-fan-r">
        <rect x="118" y="52" width="164" height="126" rx="10" fill="#132e8f" />
        <path d="M194 74H266M220 90H266" stroke="#fff" strokeOpacity="0.3" strokeWidth="6" strokeLinecap="round" />
      </g>
      <g className="perk-lift">
        <g clipPath={`url(#${id}c)`}>
          <rect x="112" y="60" width="176" height="136" fill="#0d0d10" />
          <path d="M112 60H208L192 122H112Z" fill={h.color} />
          <path d="M208 60H288V122H192Z" fill={a.color} />
          <text x="154" y="100" textAnchor="middle" fontSize="25" fill={h.ink} style={display}>{h.code}</text>
          <text x="245" y="100" textAnchor="middle" fontSize="25" fill={a.ink} style={display}>{a.code}</text>
          <text x="124" y="151" fontSize="14.5" fill="#fff" style={{ ...display, fontWeight: 700 }}>{call.length > 22 ? `${call.slice(0, 21).trimEnd()}…` : call}</text>
          <path d="M124 170H219L214 180H124Z" style={{ fill: "var(--yes)" }} />
          <path d="M222 170H276V180H217Z" style={{ fill: "var(--no)" }} />
        </g>
        <rect x="112.5" y="60.5" width="175" height="135" rx="9.5" fill="none" stroke="#fff" strokeOpacity="0.22" />
        <g transform="translate(224 48)">
          <path d="M5 0H76L71 24H0Z" fill="#fff" />
          <text x="38" y="16.4" textAnchor="middle" fontSize="12" fill="#0a0a0a" style={{ ...display, fontWeight: 700 }}>Featured</text>
        </g>
      </g>
    </svg>
  );
}

/** Two sides in their kits; the coming fixtures take turns. */
export function MatchScene({ pairings, picked }: { pairings: Pairing[]; picked?: Pairing }) {
  const [turn, setTurn] = useState(0);
  const cycling = !picked && pairings.length > 1;
  useEffect(() => {
    if (!cycling || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = window.setInterval(() => !document.hidden && setTurn((n) => n + 1), 3200);
    return () => window.clearInterval(t);
  }, [cycling]);
  const now = picked ?? pairings[turn % pairings.length];
  const { h, a } = kits(now);
  return (
    <svg {...svg}>
      <rect width="400" height="240" fill="#0a0a0a" />
      <g key={`${now.home}${now.away}`}>
        <g className="perk-side-l">
          <path d="M-10 -10H410V103L-10 131Z" fill={h.color} />
          <text x="200" y="98" textAnchor="middle" fontSize="92" letterSpacing="-3" fill={h.ink} transform="rotate(-3.8 200 98)" style={display}>{h.code}</text>
        </g>
        <g className="perk-side-r">
          <path d="M-10 137L410 109V250H-10Z" fill={a.color} />
          <text x="200" y="206" textAnchor="middle" fontSize="92" letterSpacing="-3" fill={a.ink} transform="rotate(-3.8 200 206)" style={display}>{a.code}</text>
        </g>
      </g>
    </svg>
  );
}

/** Out of the tunnel and into the lights. */
export function TunnelScene() {
  const id = useId();
  // The mouth of the tunnel, and where the near end of each wall meets the frame.
  const m = { l: 146, r: 254, t: 62, b: 150 };
  const at = (f: number) => ({ l: m.l * (1 - f) - 60 * f, r: m.r * (1 - f) + 460 * f, t: m.t * (1 - f) - 70 * f, b: m.b * (1 - f) + 300 * f });
  const ribs = [0.1, 0.24, 0.42, 0.66].map(at);
  return (
    <svg {...svg}>
      <defs>
        <linearGradient id={`${id}w`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#0b0d10" />
          <stop offset="0.34" stopColor="#30363d" />
          <stop offset="0.5" stopColor="#59616a" />
          <stop offset="0.66" stopColor="#30363d" />
          <stop offset="1" stopColor="#0b0d10" />
        </linearGradient>
        <linearGradient id={`${id}f`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#dff5e2" stopOpacity="0.95" />
          <stop offset="0.35" stopColor="#6d8f78" stopOpacity="0.55" />
          <stop offset="1" stopColor="#0b0d10" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={`${id}p`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#2fae5c" />
          <stop offset="1" stopColor="#1d8a45" />
        </linearGradient>
        <radialGradient id={`${id}l`}>
          <stop offset="0" stopColor="#fffdf2" />
          <stop offset="0.25" stopColor="#fff6d8" stopOpacity="0.7" />
          <stop offset="1" stopColor="#fff6d8" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="400" height="240" fill={`url(#${id}w)`} />
      {/* Floor and ceiling */}
      <path d={`M${m.l} ${m.b}H${m.r}L460 300H-60Z`} fill="#14181c" />
      <path d={`M${m.l} ${m.t}H${m.r}L460 -70H-60Z`} fill="#0d1013" />
      <path d={`M${m.l + 8} ${m.b}H${m.r - 8}L330 300H70Z`} fill={`url(#${id}f)`} />
      {ribs.map((r, i) => (
        <path key={i} d={`M${r.l} ${r.b}V${r.t}H${r.r}V${r.b}`} fill="none" stroke="#000" strokeOpacity={0.5 - i * 0.08} strokeWidth={1.5 + i * 1.6} />
      ))}
      {/* Strip lights along the ceiling */}
      {[0.03, 0.15, 0.31, 0.52].map((f, i) => {
        const [n, w] = [at(f), at(f + 0.05 + i * 0.03)];
        return (
          <g key={f} fill="#fff8e2" opacity={0.95 - i * 0.12}>
            <path d={`M${n.l + (n.r - n.l) * 0.3} ${n.t}h${(n.r - n.l) * 0.07}L${w.l + (w.r - w.l) * 0.37} ${w.t}h${-(w.r - w.l) * 0.07}Z`} />
            <path d={`M${n.l + (n.r - n.l) * 0.63} ${n.t}h${(n.r - n.l) * 0.07}L${w.l + (w.r - w.l) * 0.7} ${w.t}h${-(w.r - w.l) * 0.07}Z`} />
          </g>
        );
      })}
      {/* The ground outside */}
      <svg x={m.l} y={m.t} width={m.r - m.l} height={m.b - m.t} viewBox="0 0 108 88" preserveAspectRatio="none">
        <rect width="108" height="88" fill="#16305c" />
        <path d="M0 20L108 14V48H0Z" fill="#0f1b33" />
        {Array.from({ length: 5 }, (_, r) =>
          Array.from({ length: 27 }, (_, c) => (
            <circle key={`${r}-${c}`} cx={c * 4 + (r % 2) * 2} cy={24 + r * 5} r="1.5" fill={["#3d6bff", "#e9edf5", "#22ad62", "#8fa3c8", "#3d6bff"][(c * 3 + r * 7) % 5]} opacity={0.6 + ((c * 5 + r) % 4) * 0.1} />
          )),
        )}
        <rect y="47" width="108" height="41" fill={`url(#${id}p)`} />
        <path d="M0 47H18L-6 88H0ZM36 47H54V88H24ZM72 47H90L114 88H84Z" fill="#fff" opacity="0.09" />
        <path d="M54 47V88M0 50H108" stroke="#fff" strokeOpacity="0.8" strokeWidth="1" />
        <ellipse cx="54" cy="68" rx="25" ry="8" fill="none" stroke="#fff" strokeOpacity="0.8" strokeWidth="1" />
      </svg>
      <g className="perk-lamps">
        <circle cx="164" cy="74" r="26" fill={`url(#${id}l)`} />
        <circle cx="236" cy="74" r="26" fill={`url(#${id}l)`} />
      </g>
      {/* The ball, waiting at the threshold */}
      <ellipse cx="200" cy="181" rx="15" ry="3.6" fill="#000" opacity="0.5" />
      <circle cx="200" cy="169" r="12" fill="#f4f6f8" />
      <path d="M200 157A12 12 0 0 1 200 181A20 20 0 0 0 200 157Z" fill="#aeb8c2" opacity="0.7" />
      <path d="M200 164l5 3.6-1.9 5.9h-6.2l-1.9-5.9ZM189 164l3.4-1.4M211 164l-3.4-1.4M193.5 179l1.8-3.4M206.5 179l-1.8-3.4" fill="#14181c" stroke="#14181c" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}

/** A room's chat, with one name in it wearing the coin. */
export function BadgeScene({ name, on = true }: { name: string; on?: boolean }) {
  const short = name.length > 9 ? `${name.slice(0, 8).trimEnd()}…` : name;
  const quiet = (y: number, x: number, w: number, tone: string) => (
    <g>
      <circle cx={x} cy={y} r="13" fill={tone} />
      <rect x={x + 22} y={y - 12} width={w * 0.45} height="8" rx="4" fill="#fff" opacity="0.6" />
      <rect x={x + 22} y={y + 2} width={w} height="8" rx="4" fill="#fff" opacity="0.28" />
    </g>
  );
  return (
    <svg {...svg}>
      <rect width="400" height="240" style={{ fill: "var(--money)" }} />
      <path d="M400 0V240H170L236 0Z" fill="#000" opacity="0.1" />
      {quiet(42, 122, 116, "#0d5c33")}
      {quiet(200, 122, 92, "#0d5c33")}
      <g className="perk-lift">
        <rect x="106" y="80" width="188" height="80" rx="12" fill="#0d0d10" />
        <circle cx="133" cy="120" r="16" style={{ fill: "var(--yes)" }} />
        <text x="133" y="126" textAnchor="middle" fontSize="16" fill="#fff" style={display}>{(name.trim()[0] ?? "Y").toUpperCase()}</text>
        <text x="157" y="117" fontSize="15.5" fill="#fff" style={{ ...display, fontWeight: 700 }}>{short}</text>
        <rect x="157" y="127" width="62" height="7" rx="4" fill="#fff" opacity="0.3" />
        <image href={face.src} x="228" y="66" width="76" height="76" className="perk-coin" style={{ opacity: on ? 1 : 0, transform: on ? "none" : "scale(0.7)" }} />
      </g>
    </svg>
  );
}
