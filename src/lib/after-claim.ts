// Where someone goes once they've picked their username.
//
// A new account has a generated name ("user_47d45e7b1d") until then, and its
// Profile tab links there. Tapping it opens the claim page with that address
// as the way back, but claiming a name retires it: going back as-is lands on
// "Rival not found". So the way back to your own old profile becomes your new
// one. Anything that isn't a page on this site goes to Home.
import { localPath } from "./local-path.ts";

const HOME = "/home";

export function afterClaimPath(next: string | null, oldUsername: string | null, newUsername: string): string {
  if (!next || localPath(next, "") !== next) return HOME;
  if (!oldUsername) return next;
  const old = `/profile/${oldUsername}`;
  if (!next.startsWith(old)) return next;
  const rest = next.slice(old.length);
  return rest === "" || /^[/?#]/.test(rest) ? `/profile/${newUsername}${rest}` : next;
}
