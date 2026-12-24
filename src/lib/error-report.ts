// What a crash record keeps: enough to find the line, nothing about the person.
// (The tracking endpoint drops anything over 120 characters or like an email.)

const MAX = 120;

/** Links, addresses, ids, emails and long numbers taken out. */
export function scrub(text: string): string {
  return text
    .replace(/https?:\/\/\S+/g, "<link>")
    .replace(/0x[0-9a-f]{8,}/gi, "<address>")
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, "<id>")
    .replace(/\S+@\S+/g, "<email>")
    .replace(/\d{6,}/g, "<number>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX);
}

/** The first places in our own code the error passed through: "file.js:line:column". */
export function whereFrom(stack: string | undefined): string {
  const frames = [...(stack ?? "").matchAll(/([\w.~-]+\.(?:js|mjs|tsx?)):(\d+):(\d+)/g)].map((m) => `${m[1].slice(-28)}:${m[2]}:${m[3]}`);
  let out = "";
  for (const f of [...new Set(frames)]) {
    if ((out ? out.length + 1 : 0) + f.length > MAX) break;
    out = out ? `${out} ${f}` : f;
  }
  return out;
}

/**
 * A browser's page translation (or an extension) moved text React was about to
 * change. Drawing the page again fixes it.
 */
export function isMovedNodeError(e: { name?: string; message?: string }): boolean {
  return e.name === "NotFoundError" && /insertBefore|removeChild|not a child|object can ?not be found/i.test(e.message ?? "");
}
