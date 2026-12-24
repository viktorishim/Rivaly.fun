// The Rivaly logo, drawn from the brand geometry in lib/brand.ts (the mark,
// and the wordmark in Cabinet Grotesk outlines): crisp at every size, and
// the lettering and centre spot follow the text colour, so
// light and dark mode need nothing special. The two halves keep the brand
// blue and green in both themes.

import {
  BRAND_BLUE,
  BRAND_GREEN,
  LOCKUP_VIEWBOX,
  MARK_PATHS,
  MARK_VIEWBOX,
  WORDMARK_D,
  WORDMARK_TRANSFORM,
  cutFor,
  type MarkCut,
} from "@/lib/brand";

function MarkShapes({ cut }: { cut: MarkCut }) {
  const m = MARK_PATHS[cut];
  return (
    <>
      <path fill={BRAND_BLUE} d={m.left} />
      <path fill={BRAND_GREEN} d={m.right} />
      <circle fill="currentColor" cx="60" cy="60" r={m.spot} />
    </>
  );
}

/** Mark and lettering. `height` is the logo's full height in px. */
export function RivalyWordmark({ height = 24 }: { height?: number }) {
  const L = LOCKUP_VIEWBOX;
  return (
    <svg
      role="img"
      aria-label="Rivaly"
      viewBox={`${L.x} ${L.y} ${L.w} ${L.h}`}
      height={height}
      width={(height * L.w) / L.h}
      className="block shrink-0 text-foreground"
      shapeRendering="geometricPrecision"
    >
      {/* The mark is as tall as the lockup, so small app sizes get the
          small cut. */}
      <MarkShapes cut={cutFor(height)} />
      <path fill="currentColor" transform={WORDMARK_TRANSFORM} d={WORDMARK_D} />
    </svg>
  );
}

/**
 * The mark alone, always in brand colour, including as the Rooms icon in the
 * tab bar and sidebar (the brand never goes grey). The
 * tab's label shows whether it's selected.
 */
export function RivalyMark({ height = 18 }: { height?: number }) {
  return (
    <svg aria-hidden viewBox={MARK_VIEWBOX} height={height} width={(height * 94) / 108} className="block shrink-0 text-foreground"
      shapeRendering="geometricPrecision">
      <MarkShapes cut={cutFor(height)} />
    </svg>
  );
}
