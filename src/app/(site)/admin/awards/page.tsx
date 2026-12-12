// Awards & changes (Leave Selection v2, decisions V1–V7, V9): the administrators' page for
// everything after the annual draw — the selection deadline and its email notice, the
// open-slot round (reselections after a shift change, then late requests), shift changes,
// the awards ledger (add, remove, special instances over the 5 allowed slots), released
// slots, and the Leave Calendar from the ledger. The database checks every change.
import type { Metadata } from "next";
import { pageGate } from "@/lib/page-gate";
import { refusal } from "@/lib/leave";
import { periodLabel } from "@/lib/dates";
import type { AdminState } from "@/lib/v2-types";
import { SiteHeader } from "../../site-header";
import { AwardsAdmin } from "./awards-admin";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Awards & changes · Leave Selection" };

export default async function AwardsPage() {
  const { g, me } = await pageGate();
  if (!me.is_admin) {
    return (
      <>
        <SiteHeader me={me} period="" active="awards" />
        <main className="wrap" id="main">
          <section className="hero"><h1>Awards &amp; changes</h1></section>
          <div className="card narrow"><div className="alert alert-error" role="alert">
            Leave Selection administration is for the Battalion, Division and Assistant Chiefs, the Fire Chief, the South Command captains, Station Insight department administrators and Station Insight managers given Leave Selection. It uses your Station Insight sign-in.
          </div><p><a href="/my-leave">Go to My leave</a></p></div>
        </main>
      </>
    );
  }
  const { data, error } = await g.db.rpc("admin_state", { p_department: g.department.department_id });
  if (error || !data) {
    const r = error ? refusal(error) : { status: 500, body: { error: "" } };
    if (r.status === 500) console.error("admin_state failed", error?.code);
    return (
      <>
        <SiteHeader me={me} period="" active="awards" />
        <main className="wrap" id="main">
          <section className="hero"><h1>Awards &amp; changes</h1></section>
          <div className="alert alert-error" role="alert">{r.status === 500 ? "Leave Selection cannot reach its data right now. Try again in a minute." : r.body.error}</div>
        </main>
      </>
    );
  }
  const state = data as AdminState;
  const period = { start: state.settings.periodStart, end: state.settings.periodEnd };
  return (
    <>
      <SiteHeader me={me} period={periodLabel(period)} active="awards" />
      <main className="wrap" id="main">
        <AwardsAdmin state={state} canWrite={me.tier === "full"} />
      </main>
    </>
  );
}
