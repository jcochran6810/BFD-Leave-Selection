// "Report a problem" and which copy of the site this is. A plain link: Station Insight's help form opens in a new tab.
import { APP_VERSION, reportProblemHref } from "@/lib/version";

export function ReportProblem() {
  return (
    <p className="muted small">
      <a href={reportProblemHref()} target="_blank" rel="noreferrer">Report a problem</a> · Version {APP_VERSION}
    </p>
  );
}
