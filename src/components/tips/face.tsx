import { RivalCharacter } from "@/components/rival-character";

/** Someone's photo filling the circle, or their character standing in it. */
export function Face({ name, avatar, size, className = "" }: { name: string; avatar: string | null; size: number; className?: string }) {
  return (
    <span className={`flex shrink-0 items-center justify-center overflow-hidden rounded-full ${className}`} style={{ width: size, height: size }}>
      <RivalCharacter name={name} imageUrl={avatar} size={avatar ? size : Math.round(size * 0.8)} />
    </span>
  );
}
