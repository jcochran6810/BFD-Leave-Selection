// The leave selection site itself: the original page (public/index.html), drawn only
// for a signed-in member of a department Leave Selection serves. Who they are (their
// own roster record, and whether they administer) is written into the page for the
// site's store; the database re-checks it on every request anyway.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { gate } from "@/lib/leave";
import { stationInsightUrl } from "@/lib/env";
import { isPhone } from "@/lib/auth/session-length";
import { lockBoot, lockTags, scriptJson } from "@/lib/fingerprint-lock";

export const dynamic = "force-dynamic";

const BOOT = '<script type="application/json" id="si-boot">{}</script>';
let page: Promise<string> | null = null;
const html = () => (page ??= readFile(path.join(process.cwd(), "public", "index.html"), "utf8"));

// Vercel Web Analytics for the original page (the React pages get it from the layout):
// page views only, no cookies, nothing about who is signed in. Served from this site's
// own address, so the page still loads nothing from another site. Only on Vercel.
const ANALYTICS =
  '<script>window.va=window.va||function(){(window.vaq=window.vaq||[]).push(arguments)};</script>' +
  '<script defer src="/_vercel/insights/script.js"></script>';
const withAnalytics = (h: string) => (process.env.VERCEL === "1" ? h.replace("</body>", `${ANALYTICS}</body>`) : h);

// The fingerprint lock (STAY_SIGNED_IN.md R4), first thing in the page so nothing is drawn before it decides.
const withLock = (h: string, userId: string, phone: boolean) => h.replace("<body>", `<body>\n${lockTags(lockBoot(userId, phone))}`);

export async function GET(request: NextRequest) {
  const go = (to: string) => NextResponse.redirect(new URL(to, request.url), 303);
  const g = await gate();
  if (g.kind === "signin") return go("/sign-in");
  if (g.kind === "code") return go("/sign-in/code");
  if (g.kind === "noaccess") return go("/no-access");
  if (g.kind === "unavailable") return go("/no-access?reason=unavailable");

  const { data: me, error } = await g.db.rpc("me", { p_department: g.department.department_id });
  if (error || !me) {
    console.error("me failed", error?.code);
    return go("/no-access?reason=unavailable");
  }
  const boot = { me, stationInsight: stationInsightUrl() };
  const body = withAnalytics(
    withLock(
      (await html()).replace(BOOT, `<script type="application/json" id="si-boot">${scriptJson(boot)}</script>`),
      g.session.userId,
      isPhone(request.headers),
    ),
  );
  return new NextResponse(body, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store, private" },
  });
}
