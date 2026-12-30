// What a balance reads with a free stake in it. The gift is added on top of
// the wallet until it's sent, and it's sent to the wallet a moment before the
// stake takes it. While that happens (`before` is the wallet as the stake
// began), the gift arriving isn't counted a second time.

export function centsWithGift(walletCents: number, gift: { cents: number; inWallet: boolean } | null, before: number | null): number {
  if (!gift || gift.inWallet) return walletCents;
  return (before === null ? walletCents : Math.min(walletCents, before)) + gift.cents;
}
