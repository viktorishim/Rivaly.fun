import { readyPage } from "@/lib/ready-page";
import { APP_HOME } from "@/lib/site";

// Home, as every signed-out visitor sees it (lib/ready-page.ts).
export function GET(request: Request) {
  return readyPage(request, APP_HOME);
}
