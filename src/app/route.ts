// The leave selection site itself: the original page (public/index.html), drawn only
// for a signed-in member of a department Leave Selection serves. Who they are (their
// own roster record, and whether they administer) is written into the page for the
// site's store; the database re-checks it on every request anyway.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { gate } from "@/lib/leave";
import { stationInsightUrl } from "@/lib/env";
import { ORIGINAL_PAGE_WATCH } from "@/lib/monitoring/original-page";
import { APP_VERSION, reportProblemHref } from "@/lib/version";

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

// "Report a problem", which copy this is, and the error report, for the original page (the React pages get them
// from components/). Added here, so the original file stays as it is.
const attribute = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const withReport = (h: string) =>
  h.replace(
    BOOT,
    `<footer class="wrap"><p class="muted small"><a href="${attribute(reportProblemHref())}" target="_blank" rel="noreferrer">Report a problem</a> · Version ${attribute(APP_VERSION)}</p></footer>\n<script>${ORIGINAL_PAGE_WATCH}</script>\n${BOOT}`,
  );

/** JSON that is safe inside a <script> element. */
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");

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
    withReport(await html()).replace(BOOT, `<script type="application/json" id="si-boot">${scriptJson(boot)}</script>`),
  );
  return new NextResponse(body, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store, private" },
  });
}
