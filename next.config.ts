import type { NextConfig } from "next";

// Security headers for every response. The browser may talk only to this origin,
// Station Insight (which signs people in) and the configured Supabase project.
function origin(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

const supabase = origin(process.env.NEXT_PUBLIC_SUPABASE_URL);
const stationInsight = origin(process.env.NEXT_PUBLIC_STATION_INSIGHT_URL ?? "https://www.stationinsight.com");
const dev = process.env.NODE_ENV !== "production";
const join = (...xs: (string | null | false)[]) => xs.filter(Boolean).join(" ");

const csp = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  // The original site sets inline styles in the HTML it builds; React pages need inline bootstrapping.
  `script-src ${join("'self'", "'unsafe-inline'", dev && "'unsafe-eval'")}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  `connect-src ${join("'self'", supabase, stationInsight, dev && "ws:")}`,
  "font-src 'self'",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // The fingerprint lock on phones asks the browser for a fingerprint on this site's own pages only
  // (public/js/fingerprint-lock.js, STAY_SIGNED_IN.md R4); never from inside another site's frame.
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), publickey-credentials-get=(self)" },
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  productionBrowserSourceMaps: false,
  // "/" reads the original page from public/ at request time.
  outputFileTracingIncludes: { "/": ["./public/index.html"] },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // One click from Station Insight arrives with a one-time code in its address: the page it
      // opens must not be told that address (STAY_SIGNED_IN.md R2b). Later entries win.
      { source: "/api/session/handoff", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] },
    ];
  },
};

export default nextConfig;
