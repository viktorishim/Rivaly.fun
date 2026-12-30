"use client";

import { COMPANY_TABS } from "@/lib/company";
import type { ReactNode } from "react";
import Link from "next/link";
import { AppPreloader } from "./app-preloader";
import { usePathname } from "next/navigation";
import { RivalyMark, RivalyWordmark } from "./rivaly-wordmark";
import { ColosseumIcon, HomeIcon, PersonIcon, SearchIcon } from "./icons";
import { Avatar } from "./avatar";
import { TopBarIcons } from "./top-bar-icons";
import { MobileMoreMenu } from "./mobile-more-menu";
import { HowItWorksHost } from "./how-it-works";
import { GiftHost } from "./gifts/gift-host";
import { Sidebar } from "./sidebar";
import { DesktopHeader } from "./desktop-header";
import { MobileSearchOverlay } from "./mobile-search-overlay";
import { QuickDepositSheet } from "./quick-deposit-sheet";
import { TipHost } from "./tips/tip-sheet";
import { StreakTracker } from "./streak-tracker";
import { useCurrentUser } from "./current-user-provider";
import { useSearchOverlayOpen, openSearchOverlay } from "@/lib/search-overlay-store";
import { openArenaComposer } from "@/lib/arena/composer-store";
import { OfflineBar } from "./offline-bar";
import { ArenaComposerHost } from "./arena/arena-composer-host";
import { useEffect } from "react";
import { useLinkStatus } from "next/link";
import { joinOnline } from "@/lib/online-presence";

// Links only to screens that exist.
//
// Two physically different navs, not one responsive one: 95% of the target
// audience is mobile, so
// mobile keeps its own top bar + bottom tab bar (the one-handed pattern the
// research calls for) untouched, while desktop gets a collapsible left
// sidebar + top header (sidebar.tsx, desktop-header.tsx), not a squeezed-down
// version of the mobile bar.

// Wallet's balance/deposit/withdraw now lives on Profile too (see
// profile-pnl.tsx), so the bottom-nav slot points there instead of at the
// standalone /wallet page — Profile is the one place to reach both your
// identity and your money from nav. /wallet itself still exists as a route.
// The Profile tab's href/label are built per-render below now that who's
// signed in is real (useCurrentUser()), not a hardcoded stand-in — signed
// out, it points at /login instead of a profile that doesn't exist yet.
//
// Icon over label. Rooms wears the Rivaly mark — rooms are
// the product — greyed until active, full brand colour when it is. Arena is
// the Colosseum: where rivals meet in front of a crowd.
type TabKey = "home" | "search" | "rooms" | "arena" | "me";
const baseTabs: { key: TabKey; href: string; label: string }[] = [
  { key: "home", href: "/home", label: "Home" },
  { key: "search", href: "/search", label: "Search" },
  { key: "rooms", href: "/rooms", label: "Rooms" },
  { key: "arena", href: "/arena", label: "Arena" },
];

function isActive(key: TabKey, href: string, pathname: string, searchOpen: boolean): boolean {
  if (key === "search") return searchOpen || pathname === "/search";
  if (searchOpen) return false;
  if (key === "home") return pathname === "/home";
  if (key === "rooms") return pathname === "/rooms" || (pathname.startsWith("/rooms/") && pathname !== "/rooms/create");
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function Nav({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const searchOpen = useSearchOverlayOpen();
  const currentUser = useCurrentUser();

  // /admin has its own shell (src/app/admin/layout.tsx).
  const isAdmin = pathname.startsWith("/admin");

  // App-wide "online now" (Arena's Rivals row): join once, as whoever's signed in.
  const onlineMe = currentUser ? `${currentUser.id}|${currentUser.username}|${currentUser.displayName}|${currentUser.avatarUrl ?? ""}` : null;
  useEffect(() => {
    if (pathname.startsWith("/admin")) return;
    const [id, username, name, avatar] = onlineMe ? onlineMe.split("|") : [];
    joinOnline(onlineMe ? { id, username, name, avatar: avatar || null } : null);
  }, [onlineMe, pathname]);

  // Scroll-edge for the top bar (globals.css): its hairline shows once the
  // page has scrolled under it. One passive listener that only touches the
  // DOM when the state actually flips.
  useEffect(() => {
    const root = document.documentElement;
    const update = () => {
      const scrolled = window.scrollY > 4;
      if (scrolled !== root.hasAttribute("data-scrolled")) root.toggleAttribute("data-scrolled", scrolled);
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, [pathname]);

  const tabs = [
    ...baseTabs,
    currentUser
      ? { key: "me" as const, href: `/profile/${currentUser.username}`, label: "Profile" }
      : { key: "me" as const, href: "/login", label: "Sign in" },
  ];

  const icon = (key: TabKey, active: boolean) => {
    switch (key) {
      case "home":
        return <span className="[&>svg]:h-[24px] [&>svg]:w-[24px]"><HomeIcon /></span>;
      case "search":
        return <span className="[&>svg]:h-[22px] [&>svg]:w-[22px]"><SearchIcon /></span>;
      case "rooms":
        return <RivalyMark height={20} />;
      case "arena":
        return <ColosseumIcon size={23} />;
      case "me":
        return currentUser ? (
          <span className={`rounded-full outline outline-[1.5px] outline-offset-0 ${active ? "outline-foreground" : "outline-transparent"}`}>
            <Avatar name={currentUser.displayName} size={22} imageUrl={currentUser.avatarUrl} />
          </span>
        ) : (
          <PersonIcon size={22} />
        );
    }
  };

  if (isAdmin) return <>{children}</>;

  return (
    <>
      {/* Mobile top bar — md:hidden, unaffected by the search overlay (it's
          a fixed sheet layered on top, not a route change — see
          mobile-search-overlay.tsx). */}
      <nav
        className="mobile-topbar sticky top-0 z-10 border-b border-line bg-background/95 backdrop-blur-sm md:hidden"
        style={{ paddingTop: "env(safe-area-inset-top)" }}
      >
        <div className="flex items-center gap-3 py-3 pl-6 pr-4">
          <Link href="/home" className="shrink-0">
            <RivalyWordmark height={30} />
          </Link>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <TopBarIcons walletBordered />
            <MobileMoreMenu />
          </div>
        </div>
      </nav>

      <Sidebar />
      <DesktopHeader
        pathname={pathname}
        selfUsername={currentUser?.username ?? null}
        selfName={currentUser?.displayName ?? null}
        selfAvatarUrl={currentUser?.avatarUrl}
      />
      <MobileSearchOverlay />
      <QuickDepositSheet />
      <TipHost />
      <HowItWorksHost />
      <GiftHost />
      <StreakTracker />
      <AppPreloader />
      <ArenaComposerHost />
      <OfflineBar />

      {/* Fixed positioning throughout (sidebar, header, mobile bars) means
          this wrapper only ever needs padding, never flex, to make room for
          them — see the body comment in layout.tsx for why flex is off the
          table here. */}
      <div className="content-shell md:pl-[var(--sidebar-width)] md:pt-16">{children}</div>

      {/* Floating create button — mobile only, matches the X compose-button
          reference exactly. Sits above the bottom tab bar. Hidden inside a
          room and on the create page, where the page's own primary action
          (join / throw down) is the one thing to press and the "+" would
          only sit on top of it. */}
      {/* On the Arena the same button posts a take — one primary action per
          screen (arena-feed.tsx listens for the event). Signed out, the
          page's own Sign in button is that action. */}
      {pathname === "/arena" && currentUser && (
        <button
          type="button"
          onClick={() => openArenaComposer()}
          aria-label="Post a take"
          className="arena-fab fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] right-5 z-[35] flex h-14 w-14 items-center justify-center rounded-full bg-yes text-white shadow-fab transition-transform duration-100 ease-out active:scale-[0.94] md:hidden"
        >
          <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden>
            <path d="M4 18l1-4L14.5 4.5a2.1 2.1 0 0 1 3 3L8 17l-4 1Z" stroke="currentColor" strokeWidth="1.9" fill="none" strokeLinejoin="round" />
          </svg>
        </button>
      )}
      {/* Not in rooms (the chat box lives there), Arena (its own post button),
          profiles (it sat over the stats and the
          wallet's Deposit/Withdraw) or the company and legal pages, which
          are for reading. */}
      {!pathname.startsWith("/rooms/") && pathname !== "/arena" && !pathname.startsWith("/profile") && pathname !== "/roadmap" && pathname !== "/token" && pathname !== "/holders" && !COMPANY_TABS.some((t) => t.href === pathname) && (
        <Link
          href="/rooms/create"
          prefetch
          aria-label="Create room"
          className="fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] right-5 z-[35] flex h-14 w-14 items-center justify-center rounded-full bg-yes text-white shadow-fab transition-transform duration-100 ease-out active:scale-[0.94] md:hidden"
        >
          <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden>
            <path d="M11 4v14M4 11h14" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
          </svg>
        </Link>
      )}

      {/* Layer 35: above anything sticky in a page (a room's tab bar is 30), below sheets and dialogs (40+). */}
      <nav
        aria-label="Primary"
        className="fixed inset-x-0 bottom-0 z-[35] border-t border-line bg-background/95 backdrop-blur-sm md:hidden"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <div className="mx-auto flex max-w-5xl items-stretch justify-around">
          {tabs.map((tab) => {
            const active = isActive(tab.key, tab.href, pathname, searchOpen);
            const className = "flex flex-1 flex-col items-center pb-3 pt-2 active:opacity-70";
            // Search opens the overlay in place (mobile-search-overlay.tsx)
            // instead of navigating — that's what lets dismissing it drop
            // you back exactly where you were, on whatever page/tab you
            // were already looking at.
            return tab.key === "search" ? (
              <button key={tab.key} type="button" onClick={openSearchOverlay} aria-current={active ? "page" : undefined} className={className}>
                <TabBody active={active} icon={(on) => icon(tab.key, on)} label={tab.label} />
              </button>
            ) : (
              <Link key={tab.key} href={tab.href} aria-current={active ? "page" : undefined} className={className}>
                <LinkTabBody active={active} icon={(on) => icon(tab.key, on)} label={tab.label} />
              </Link>
            );
          })}
        </div>
      </nav>
    </>
  );
}

// One tab's icon + label. Active is white and semibold; the rest are grey.
function TabBody({ active, icon, label }: { active: boolean; icon: (active: boolean) => ReactNode; label: string }) {
  return (
    <span className={`flex flex-col items-center gap-1.5 transition-colors duration-100 ${active ? "text-foreground" : "text-secondary"}`}>
      <span className="flex h-6 items-center justify-center">{icon(active)}</span>
      <span className={`text-micro leading-none ${active ? "font-semibold" : "font-medium"}`}>{label}</span>
    </span>
  );
}

// A tab you just tapped lights up that same frame, before the next page has
// arrived, so the tap always answers at once (tap → response).
function LinkTabBody(props: { active: boolean; icon: (active: boolean) => ReactNode; label: string }) {
  const { pending } = useLinkStatus();
  return <TabBody {...props} active={props.active || pending} />;
}
