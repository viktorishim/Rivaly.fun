/**
 * Where a link's `next` may send someone: a page on this site, or the
 * fallback. Browsers drop tabs and line breaks from an address and read a
 * backslash as a slash, so those are refused as well.
 */
export function localPath(raw: string | null | undefined, fallback = "/home"): string {
  return raw && /^\/(?![/\\])[^\\\u0000-\u001f\u007f]*$/.test(raw) ? raw : fallback;
}
