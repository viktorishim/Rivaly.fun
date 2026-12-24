// rivaly.fun/testers was the link posted for the testers' sign-up. Testing with
// test money is over, so old posts now lead to the app.
export function GET() {
  return new Response(null, { status: 307, headers: { location: "/home", "cache-control": "public, max-age=300" } });
}
