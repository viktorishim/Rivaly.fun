"use client";

import Image from "next/image";
import Link from "next/link";
import coin from "@/components/holders/coin-face.webp";
import { useWearers } from "@/components/holders/holder-coin";
import { usePathname } from "next/navigation";
import { HomeIcon, SearchIcon, ColosseumIcon, ChevronIcon, PersonIcon, XIcon, TiktokIcon, LinkedInIcon, GitHubIcon, TelegramIcon } from "./icons";
import { RivalyMark, RivalyWordmark } from "./rivaly-wordmark";
import { SOCIALS } from "@/lib/socials";
import { COMPANY_TABS } from "@/lib/company";
import { Avatar } from "./avatar";
import { useCurrentUser } from "./current-user-provider";
import { useSidebarCollapsed, setSidebarCollapsed } from "@/lib/use-sidebar-collapsed";

// Desktop-only (hidden md:flex) collapsible left rail — fixed positioned,
// deliberately not a flex sibling of <main>, so it can never reintroduce
// the body-flex overflow bug documented in layout.tsx. Expanded by default;
// state lives in the `.sidebar-collapsed` class on <html> (see
// use-sidebar-collapsed.ts) so width, icons-vs-labels, and the collapse
// arrow all read off one source of truth. What shows in each state is pure
// CSS (.sb-full / .sb-mini in globals.css), not React, so the first paint
// is right before hydration: the server can't know the saved state.
//
// Wallet's balance/deposit/withdraw now lives on Profile too (see
// profile-pnl.tsx), so this last slot points at Profile instead of the
// standalone /wallet page — the small avatar stands in for its icon, same
// "this one is you" convention the mobile top bar already uses. Built
// per-render below (not a module-level constant) now that who's signed in
// is real, not a hardcoded stand-in.
// Same icons as the mobile tab bar: Rooms wears the Rivaly mark (greyed until
// active), Arena is the Colosseum.
const baseLinks = [
  { href: "/home", label: "Home", Icon: HomeIcon },
  { href: "/search", label: "Search", Icon: SearchIcon },
  { href: "/rooms", label: "Rooms", Icon: null, mark: true },
  { href: "/arena", label: "Arena", Icon: ColosseumIcon },
];

const SOCIAL_ICONS = { x: XIcon, telegram: TelegramIcon, tiktok: TiktokIcon, linkedin: LinkedInIcon, github: GitHubIcon } as const;

export function Sidebar() {
  const holdersOpen = useWearers().open;
  const pathname = usePathname();
  const collapsed = useSidebarCollapsed();
  const currentUser = useCurrentUser();

  const links = [
    ...baseLinks,
    currentUser
      ? { href: `/profile/${currentUser.username}`, label: "Profile", Icon: null, mark: false }
      : { href: "/login", label: "Sign in", Icon: PersonIcon, mark: false },
  ];

  return (
    <aside
      className="sidebar-shell fixed inset-y-0 left-0 z-20 hidden flex-col border-r border-line bg-background md:flex"
      aria-label="Primary"
    >
      {/* The logo's mark sits on the same centre line as the nav icons
          below it (px-6). Collapsed, the mark alone. */}
      <Link href="/home" aria-label="Rivaly home" className="flex h-16 shrink-0 items-center px-6">
        <span className="sb-mini"><RivalyMark height={30} /></span>
        <span className="sb-full"><RivalyWordmark height={30} /></span>
      </Link>

      <nav className="flex flex-1 flex-col gap-1 px-3">
        {links.map(({ href, label, Icon, mark }) => {
          const active = pathname === href || pathname.startsWith(`${href}/`);
          return (
            <Link
              key={href}
              href={href}
              aria-label={label}
              className={`flex h-10 items-center gap-3 rounded-control px-3 text-label transition-colors duration-100 ${active ? "bg-surface text-foreground" : "text-secondary hover:bg-overlay-1 hover:text-foreground"}`}
            >
              <span className="shrink-0">
                {mark ? (
                  <span className="flex h-[19px] w-[19px] items-center justify-center">
                    <RivalyMark height={16} />
                  </span>
                ) : Icon ? (
                  <Icon />
                ) : currentUser ? (
                  <Avatar name={currentUser.displayName} size={18} imageUrl={currentUser.avatarUrl} />
                ) : null}
              </span>
              <span className="sb-full truncate">{label}</span>
            </Link>
          );
        })}
        {/* The holders' page sits under the app's own places, a step apart: it's never needed to play. */}
        {holdersOpen && (
          <Link
            href="/holders"
            aria-label="Holders"
            aria-current={pathname === "/holders" ? "page" : undefined}
            className={`mt-3 flex h-10 items-center gap-3 rounded-control px-3 text-label transition-colors duration-100 ${pathname === "/holders" ? "bg-surface text-foreground" : "text-secondary hover:bg-overlay-1 hover:text-foreground"}`}
          >
            <span className="flex h-[19px] w-[19px] shrink-0 items-center justify-center">
              <Image src={coin} alt="" sizes="24px" className="h-6 w-6 max-w-none" />
            </span>
            <span className="sb-full truncate">Holders</span>
          </Link>
        )}
      </nav>

      <nav aria-label="Company" className="sb-full flex shrink-0 flex-wrap gap-x-3 gap-y-1 px-5 pb-3 text-caption text-tertiary">
        {COMPANY_TABS.map((l) => (
          <Link key={l.href} href={l.href} className="transition-colors duration-100 hover:text-secondary">
            {l.label}
          </Link>
        ))}
      </nav>

      <div className="sb-full flex shrink-0 items-center gap-1 px-4 pb-2">
        {SOCIALS.map(({ key, label, href }) => {
          const SocialIcon = SOCIAL_ICONS[key];
          return (
            <a
              key={key}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Rivaly on ${label}`}
              title={`Rivaly on ${label}`}
              className="flex h-9 w-9 items-center justify-center rounded-control text-secondary transition-colors duration-100 hover:bg-overlay-1 hover:text-foreground [&>svg]:h-[18px] [&>svg]:w-[18px]"
            >
              <SocialIcon />
            </a>
          );
        })}
      </div>

      <div className="shrink-0 px-3 pb-5">
        <button
          onClick={() => setSidebarCollapsed(!collapsed)}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          className="flex h-10 w-full items-center gap-3 rounded-control px-3 text-secondary transition-colors duration-100 hover:text-foreground"
        >
          <span className="sb-chevron shrink-0">
            <ChevronIcon />
          </span>
          <span className="sb-full truncate text-label">Collapse</span>
        </button>
      </div>
    </aside>
  );
}
