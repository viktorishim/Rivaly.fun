// A short code for what a Rivaly card shows. It goes in the picture's address,
// so a card that hasn't changed is drawn once and kept, and any new result,
// name or photo has a new address and is drawn fresh.

export interface CardFacts {
  rating?: number | null;
  tier?: string | null;
  played?: number;
  form?: string[];
  attrs?: Record<string, number>;
}

export function cardVersion(name: string, avatarUrl: string | null | undefined, card: CardFacts): string {
  const a = card.attrs ?? {};
  const shown = JSON.stringify([name, avatarUrl ?? "", card.rating ?? null, card.tier ?? null, card.played ?? 0, card.form ?? [], ["acc", "frm", "str", "exp", "win"].map((k) => a[k] ?? 0)]);
  let h = 5381;
  let g = 52711;
  for (let i = 0; i < shown.length; i++) {
    h = (Math.imul(h, 33) ^ shown.charCodeAt(i)) >>> 0;
    g = (Math.imul(g, 31) + shown.charCodeAt(i)) >>> 0;
  }
  return h.toString(36) + g.toString(36);
}
