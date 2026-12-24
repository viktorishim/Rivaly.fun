import type { ReactNode } from "react";
import { MARK_PATHS } from "@/lib/brand";
import { cloudinaryBannerUrl } from "@/lib/cloudinary";

/** Icon buttons that sit on a cover photo: readable on any picture. */
export const ON_COVER = "!bg-black/55 !text-white";

/** The cover: their photo, or the two halves cropped large on their own colour. Edge to edge on phones. */
export function Cover({ url, color, children }: { url: string | null; color: string; children: ReactNode }) {
  return (
    <div className={`relative -mx-4 overflow-hidden md:mx-0 md:rounded-card ${url ? "h-32 md:h-52" : "h-24 md:h-36"}`} style={{ background: color }}>
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={cloudinaryBannerUrl(url, 1200)} alt="" className="absolute inset-0 h-full w-full object-cover" />
      ) : (
        <svg aria-hidden viewBox="0 0 120 120" className="absolute -right-6 top-1/2 h-80 w-80 -translate-y-1/2">
          <path d={MARK_PATHS.main.left} fill="var(--rival-blue)" opacity=".55" />
          <path d={MARK_PATHS.main.right} fill="var(--rival-green)" opacity=".55" />
        </svg>
      )}
      <div className="absolute right-4 top-3 flex gap-2">{children}</div>
    </div>
  );
}
