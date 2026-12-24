import qrcode from "qrcode-generator";

// The dots of a deposit QR code. They hold the code, glide into the next one,
// and once money is seen they become it: rings of dots drawn into the Rivaly
// mark at the centre. Drawn on a canvas; the page works the same without it.

/** Version 4 fits every address in use (42 to 44 characters) with room for the mark in the middle. */
const VERSION = 4;
const CELLS = 33;
const MARK_CELLS = 4.4;
const EYES = [[0, 0], [26, 0], [0, 26]] as const;
const RINGS = 6;
const PER_RING = 24;
const RING_OUTER = 100;
const RING_INNER = 38;
/** Seconds the dots take to leave the code and join the rings. */
const JOIN = 0.6;
const INK = 10;

interface Dot {
  x: number;
  y: number;
  r: number;
  tx: number;
  ty: number;
  tr: number;
  /** Its ring (as a share of the way in) and angle, for the dots that become money. */
  ring: number | null;
  angle: number;
}

function codeDots(text: string, size: number): [number, number][] {
  const qr = qrcode(VERSION, "Q");
  qr.addData(text);
  qr.make();
  const cell = size / CELLS;
  const out: [number, number][] = [];
  for (let row = 0; row < CELLS; row++)
    for (let col = 0; col < CELLS; col++) {
      const eye = (row < 7 && (col < 7 || col > 25)) || (row > 25 && col < 7);
      if (eye || Math.hypot(row - 16, col - 16) < MARK_CELLS || !qr.isDark(row, col)) continue;
      out.push([(col + 0.5) * cell - size / 2, (row + 0.5) * cell - size / 2]);
    }
  return out;
}

export class MoneyDots {
  private readonly ctx: CanvasRenderingContext2D | null;
  private dots: Dot[] = [];
  private mode: "code" | "rings" | "leave" = "code";
  private onCard = true;
  /** 1 while the dots are ink on the white card, 0 once they're light on the sheet. */
  private ink = 1;
  private eyes = 0;
  private y: number;
  private targetY: number;
  private turn = 0;
  private speed = 1;
  private since = 0;
  private last = 0;
  private frame = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly opts: { width: number; height: number; code: number; home: number; still: boolean },
  ) {
    this.ctx = canvas.getContext("2d");
    this.y = this.targetY = opts.home;
  }

  /** The QR code for an address. */
  code(text: string) {
    const at = codeDots(text, this.opts.code);
    this.need(at.length);
    this.dots.forEach((d, i) => {
      const p = at[i];
      d.ring = null;
      [d.tx, d.ty] = p ?? [0, 0];
      d.tr = p ? (this.opts.code / CELLS) * 0.53 : 0;
    });
    this.mode = "code";
    this.onCard = true;
    this.targetY = this.opts.home;
    this.go();
  }

  /** Rings moving into the mark: money on its way, or, `onCard`, an address being fetched. */
  rings({ y = this.opts.home, speed = 1, onCard = false } = {}) {
    if (this.mode !== "rings") {
      this.need(RINGS * PER_RING);
      this.turn = 0;
      // The dots nearest the middle take the inner rings, so none cross over.
      [...this.dots]
        .sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y))
        .forEach((d, i) => {
          const ring = Math.floor(i / PER_RING);
          d.ring = ring < RINGS ? 1 - ring / RINGS : null;
          d.angle = ((i % PER_RING) + (ring % 2) / 2) * ((2 * Math.PI) / PER_RING);
          if (d.ring === null) [d.tx, d.ty, d.tr] = [d.x * 0.2, d.y * 0.2, 0];
        });
    }
    this.mode = "rings";
    this.onCard = onCard;
    this.speed = speed;
    this.targetY = y;
    this.go();
  }

  /** Into the mark once the money is in, or away from it when it went back. */
  leave(y: number, into: boolean) {
    for (const d of this.dots) [d.ring, d.tx, d.ty, d.tr] = [null, into ? 0 : d.x * 1.5, into ? 0 : d.y * 1.5, 0];
    this.mode = "leave";
    this.onCard = false;
    this.targetY = y;
    this.go();
  }

  stop() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  private need(count: number) {
    while (this.dots.length < count) this.dots.push({ x: 0, y: 0, r: 0, tx: 0, ty: 0, tr: 0, ring: null, angle: 0 });
  }

  private go() {
    this.since = performance.now();
    if (this.frame) return;
    this.last = this.since;
    this.frame = requestAnimationFrame(this.tick);
  }

  private readonly tick = (now: number) => {
    const { ctx, canvas, opts } = this;
    this.frame = 0;
    if (!ctx) return;
    const { width, height, code, still } = opts;
    const dt = Math.min(0.04, Math.max(0, (now - this.last) / 1000));
    const since = (now - this.since) / 1000;
    this.last = now;
    const isCode = this.mode === "code";
    const toward = (from: number, to: number, rate: number) => (still ? to : from + (to - from) * (1 - Math.exp(-dt * rate)));
    this.ink = toward(this.ink, this.onCard ? 1 : 0, 14);
    this.eyes = toward(this.eyes, isCode ? 1 : 0, isCode ? 10 : 30);
    this.y = toward(this.y, this.targetY, 9);
    let busy = (this.mode === "rings" && !still) || Math.abs(this.y - this.targetY) > 0.1 || Math.abs(this.ink - (this.onCard ? 1 : 0)) > 0.01 || Math.abs(this.eyes - (isCode ? 1 : 0)) > 0.01;

    const scale = Math.min(3, Math.max(2, window.devicePixelRatio || 1));
    if (canvas.width !== width * scale) [canvas.width, canvas.height] = [width * scale, height * scale];
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.translate(width / 2, this.y);
    const text = (getComputedStyle(canvas).color.match(/\d+/g) ?? []).slice(0, 3).map(Number);
    ctx.fillStyle = ctx.strokeStyle = `rgb(${[0, 1, 2].map((i) => Math.round((text[i] ?? 245) + (INK - (text[i] ?? 245)) * this.ink)).join(",")})`;

    if (this.eyes > 0.02) {
      const cell = code / CELLS;
      ctx.globalAlpha = this.eyes;
      ctx.lineWidth = cell;
      for (const [col, row] of EYES) {
        const x = col * cell - code / 2;
        const y = row * cell - code / 2;
        ctx.beginPath();
        ctx.roundRect(x + cell / 2, y + cell / 2, cell * 6, cell * 6, cell * 1.9);
        ctx.stroke();
        ctx.beginPath();
        ctx.roundRect(x + cell * 2, y + cell * 2, cell * 3, cell * 3, cell);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    if (this.mode === "rings" && !still) this.turn += dt * 0.3 * this.speed;
    const rate = isCode ? 13 : 9;
    ctx.beginPath();
    for (const d of this.dots) {
      if (d.ring !== null) {
        const inward = (((d.ring + this.turn) % 1) + 1) % 1;
        const radius = RING_OUTER - (RING_OUTER - RING_INNER) * inward;
        const angle = d.angle + inward * 0.5;
        d.tx = Math.cos(angle) * radius;
        d.ty = Math.sin(angle) * radius;
        d.tr = (1.1 + 1.5 * Math.sin(inward * Math.PI)) * Math.min(1, inward * 5, (1 - inward) * 5);
      }
      if (still || (d.ring !== null && since > JOIN)) [d.x, d.y, d.r] = [d.tx, d.ty, d.tr];
      else {
        const joining = d.ring !== null ? 1 + since * 4 : 1;
        d.x = toward(d.x, d.tx, rate * joining);
        d.y = toward(d.y, d.ty, rate * joining);
        d.r = toward(d.r, d.tr, rate * joining);
        if (Math.abs(d.x - d.tx) + Math.abs(d.y - d.ty) + Math.abs(d.r - d.tr) > 0.05) busy = true;
        else [d.x, d.y, d.r] = [d.tx, d.ty, d.tr];
      }
      if (d.r > 0.35) {
        ctx.moveTo(d.x + d.r, d.y);
        ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
      }
    }
    ctx.fill();
    if (busy) this.frame = requestAnimationFrame(this.tick);
  };
}
