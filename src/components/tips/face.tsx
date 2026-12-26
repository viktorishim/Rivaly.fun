import { RivalCharacter } from "@/components/rival-character";

/** Someone's photo filling the circle, or their character standing in it. */
export function Face({ name, avatar, size, inset = false, className = "" }: { name: string; avatar: string | null; size: number; /** Leaves room around the character, for a face on a coloured disc. */ inset?: boolean; className?: string }) {
  return (
    <span className={`flex shrink-0 items-center justify-center overflow-hidden rounded-full ${className}`} style={{ width: size, height: size }}>
      <RivalCharacter name={name} imageUrl={avatar} size={inset && !avatar ? Math.round(size * 0.78) : size} />
    </span>
  );
}
