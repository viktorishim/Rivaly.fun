import { formatMoney } from "@/lib/mock-data";

// The gift, opened on the split: blue against red on a slant, a black box with
// a white ribbon, and a ticket that comes up out of it. Three layers, so the
// ticket really is inside: the box's far edge, the ticket, the box's front.
// Motion lives in globals.css (gift-*).

export function GiftStage({ open, cents, ends }: { open: boolean; cents: number; ends: string }) {
  return (
    <span className="gift-stage relative block h-[312px] w-full overflow-hidden" data-open={open || undefined}>
      <span className="absolute left-1/2 top-0 block h-[312px] w-[340px] -translate-x-1/2">
        <svg viewBox="0 0 340 312" className="absolute inset-0" aria-hidden>
          <path d="M44 286h252l22 10H22Z" fill="#000" opacity="0.28" />
          <path d="M50 160h240l16 22H34Z" fill="#050505" />
          <path d="M50 160h240l1.5 2h-243Z" fill="#fff" opacity="0.25" />
        </svg>
        {open && <GiftTicket cents={cents} ends={ends} />}
        <svg viewBox="0 0 340 312" className="absolute inset-0 overflow-visible" aria-hidden>
          <defs>
            <linearGradient id="gift-face" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#2b2b2b" />
              <stop offset="0.55" stopColor="#151515" />
              <stop offset="1" stopColor="#0a0a0a" />
            </linearGradient>
            <linearGradient id="gift-top" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="#454545" />
              <stop offset="1" stopColor="#232323" />
            </linearGradient>
            <linearGradient id="gift-satin" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="#d9d9d4" />
              <stop offset="0.3" stopColor="#ffffff" />
              <stop offset="0.75" stopColor="#f1f1ee" />
              <stop offset="1" stopColor="#c6c6c0" />
            </linearGradient>
            <linearGradient id="gift-loop" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#ffffff" />
              <stop offset="1" stopColor="#cfcfc9" />
            </linearGradient>
            <linearGradient id="gift-light" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="#fff" stopOpacity="0" />
              <stop offset="0.6" stopColor="#fff" stopOpacity="0.32" />
              <stop offset="1" stopColor="#fff" stopOpacity="0" />
            </linearGradient>
            <clipPath id="gift-front">
              <path d="M34 182h272v98a8 8 0 0 1-8 8H42a8 8 0 0 1-8-8Z" />
            </clipPath>
            <clipPath id="gift-lid">
              <path d="M46 130h248l28 24v32a6 6 0 0 1-6 6H24a6 6 0 0 1-6-6v-32Z" />
            </clipPath>
          </defs>
          <g clipPath="url(#gift-front)">
            <path d="M34 182h272v106H34Z" fill="url(#gift-face)" />
            <path d="M34 182h272v1.5H34Z" fill="#fff" opacity="0.3" />
            <path d="M152 182h36v106h-36Z" fill="url(#gift-satin)" />
            <path className="gift-shade" d="M34 182h272v18H34Z" fill="#000" opacity="0.4" />
          </g>
          <g className="gift-lid">
            <g clipPath="url(#gift-lid)">
              <path d="M46 130h248l28 24H18Z" fill="url(#gift-top)" />
              <path d="M18 154h304v38H18Z" fill="url(#gift-face)" />
              <path d="M18 154h304v1.5H18Z" fill="#fff" opacity="0.35" />
              <path d="M155 130h30l5 24h-40Z" fill="#fff" />
              <path d="M150 154h40v38h-40Z" fill="url(#gift-satin)" />
              <path className="gift-shine" d="M-90 120h64v80h-64Z" fill="url(#gift-light)" />
            </g>
            <path d="M164 134c-14 6-34 14-40 30l14-3 6 11c4-16 14-28 26-36ZM176 134c14 6 34 14 40 30l-14-3-6 11c-4-16-14-28-26-36Z" fill="#d6d6d0" />
            <path d="M170 132C140 134 98 122 100 92c2-24 38-22 54 4 8 13 13 25 16 36Z" fill="url(#gift-loop)" />
            <path d="M170 132c30 2 72-10 70-40-2-24-38-22-54 4-8 13-13 25-16 36Z" fill="url(#gift-loop)" />
            <path d="M164 126c-18-3-44-12-43-30 1-11 18-9 27 6 6 9 12 17 16 24ZM176 126c18-3 44-12 43-30-1-11-18-9-27 6-6 9-12 17-16 24Z" fill="#a5a59e" />
            <rect x="156" y="114" width="28" height="24" rx="8" fill="#fff" />
            <path d="M176 114a8 8 0 0 1 8 8v8a8 8 0 0 1-8 8c3-7 3-17 0-24Z" fill="#c6c6c0" />
          </g>
        </svg>
      </span>
    </span>
  );
}

function GiftTicket({ cents, ends }: { cents: number; ends: string }) {
  return (
    <span className="gift-ticket absolute left-1/2 top-7 -ml-[124px] flex h-[172px] w-[248px] overflow-hidden text-left text-[#0a0a0a]">
      <span className="flex flex-1 flex-col pl-5 pt-4">
        <span className="text-label font-semibold">Free stake</span>
        <span className="mt-1 font-display text-[72px] font-extrabold leading-[0.9] tracking-[-0.05em] tabular-nums">{formatMoney(cents)}</span>
        <span className="mt-2 text-caption text-[#57574f]">Ends {ends}</span>
      </span>
      <span className="flex w-[70px] flex-col items-center gap-3 border-l-2 border-dotted border-[#c9c9c3] pt-7 font-display text-title-3 font-extrabold" aria-hidden>
        <span className="text-[#2a4fdb]">YES</span>
        <span className="text-caption font-semibold text-[#8b8b83]">or</span>
        <span className="text-[#dc2626]">NO</span>
      </span>
      <span aria-hidden className="gift-ticket-shine" />
    </span>
  );
}
