import { MAINNET } from "@/lib/mainnet";
import { siteUrl } from "@/lib/site";

// "Add to calendar" on /mainnet: one event at the moment real money goes live.
export const dynamic = "force-static";

const stamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

export function GET() {
  const start = stamp(MAINNET.at);
  const end = stamp(new Date(Date.parse(MAINNET.at) + 30 * 60_000).toISOString());
  const url = siteUrl("/mainnet");
  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Rivaly//Mainnet//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    "UID:mainnet@rivaly.fun",
    `DTSTAMP:${start}`,
    `DTSTART:${start}`,
    `DTEND:${end}`,
    "SUMMARY:Real money kicks off on Rivaly",
    `DESCRIPTION:Rivaly goes live with real money. Pick a side\\, someone takes the other\\, and the winner is paid in USDC. ${url}`,
    `URL:${url}`,
    "BEGIN:VALARM",
    "TRIGGER:-PT15M",
    "ACTION:DISPLAY",
    "DESCRIPTION:Rivaly goes live in 15 minutes",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
  return new Response(ics, {
    headers: { "content-type": "text/calendar; charset=utf-8", "content-disposition": 'inline; filename="rivaly-mainnet.ics"' },
  });
}
