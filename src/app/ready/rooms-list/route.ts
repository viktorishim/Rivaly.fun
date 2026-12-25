import { readyPage } from "@/lib/ready-page";

// The rooms list, as every signed-out visitor sees it (lib/ready-page.ts).
export function GET(request: Request) {
  return readyPage(request, "/rooms");
}
