/* eslint-disable @next/next/no-html-link-for-pages -- "/" is the original site (public/index.html, served by src/app/route.ts): a full page load on purpose */
// The original site's header (public/index.html + the Station Insight store's additions):
// logo, period, the same links, who is signed in, and Sign out.
import type { Me } from "@/lib/page-gate";

export function SiteHeader({ me, period, active }: { me: Me; period: string; active: "my-leave" | "awards" }) {
  const here = (page: typeof active) => (page === active ? ({ "aria-current": "page" } as const) : {});
  return (
    <header className="topbar">
      <div className="wrap topbar-inner">
        <a className="brand" href="/#/">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="logo" src="/logo.png" alt="Baytown Fire Department logo" />
          <span className="brand-text">
            <span className="brand-name">Baytown Fire Department</span>
            <span className="brand-sub">Annual Leave Selection · {period}</span>
          </span>
        </a>
        <nav aria-label="Leave Selection">
          <a href="/#/">Select leave</a>
          <a href="/#/results">My results</a>
          <a href="/my-leave" {...here("my-leave")}>My leave</a>
          {me.is_admin ? <a href="/#/admin">Admin</a> : null}
          {me.is_admin ? <a href="/admin/awards" {...here("awards")}>Awards &amp; changes</a> : null}
          <span className="si-who" title={`${me.department_name ?? ""}${me.is_admin ? ` · administrator (${me.admin_basis})` : ""}`}>{me.name || "Signed in"}</span>
          <form className="nav-form" action="/api/session/sign-out" method="post"><button type="submit" className="nav-signout">Sign out</button></form>
        </nav>
      </div>
    </header>
  );
}
