/** A network's own logo (public/networks). Named when it stands alone; silent beside the network's name. */
export function NetworkLogo({ id, name = "", size }: { id: string; name?: string; size: number }) {
  // eslint-disable-next-line @next/next/no-img-element -- tiny static SVGs, nothing to optimise
  return <img src={`/networks/${id}.svg`} alt={name} width={size} height={size} className="shrink-0 rounded-full" />;
}
