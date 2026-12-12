import Link from "next/link";

export default async function NoAccess({ searchParams }: { searchParams: Promise<{ reason?: string }> }) {
  const { reason } = await searchParams;
  const unavailable = reason === "unavailable";
  return (
    <main>
      <div className="card">
        {unavailable ? (
          <>
            <h1>Leave Selection cannot reach its data right now</h1>
            <p>You are signed in, but Leave Selection could not look up your department. This is a setup or connection problem, not your access.</p>
            <p className="muted">Try again in a minute. If it keeps happening, tell Station Insight support.</p>
            <Link className="button" href="/">Try again</Link>
          </>
        ) : (
          <>
            <h1>Leave Selection is not open to you</h1>
            <p>You are signed in, but Leave Selection is not switched on for your department, or your Station Insight membership is not active.</p>
            <p className="muted">Leave Selection is offered to Baytown Fire Department. If you are a Baytown member, ask a department administrator to check your Station Insight account.</p>
          </>
        )}
        <form action="/api/session/sign-out" method="post"><button type="submit" className="secondary">Sign out</button></form>
      </div>
    </main>
  );
}
