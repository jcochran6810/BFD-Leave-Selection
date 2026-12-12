// The three settings this application reads. All are safe to show a browser:
// Leave Selection holds no service-role key (same rule as Map Testing).
export function supabaseUrl(): string {
  const v = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!v) throw new Error("NEXT_PUBLIC_SUPABASE_URL is not set");
  return v;
}
export function supabaseKey(): string {
  const v = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!v) throw new Error("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY is not set");
  return v;
}
/** Station Insight, which signs people in. */
export function stationInsightUrl(): string {
  return (process.env.NEXT_PUBLIC_STATION_INSIGHT_URL ?? "https://www.stationinsight.com").replace(/\/$/, "");
}
