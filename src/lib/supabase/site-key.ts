// Tells the database that a signed-out read comes from our own server
// (supabase/migrations/*_site_reads.sql). Server only: the key has no
// NEXT_PUBLIC_ prefix, so it never reaches a browser.

export function siteHeaders(): Record<string, string> {
  const key = process.env.SITE_READ_KEY?.trim();
  return key ? { "x-site-key": key } : {};
}
