// Awards & changes (/admin/awards) and My leave (/my-leave): React pages that look like the
// original site, with the original site's own stylesheet (public/style.css, unchanged) and a
// few additions of this project's own (site.css; card-fold.css, shared with the original page).
import type { ReactNode } from "react";
import { ReportProblem } from "@/components/report-problem";
import "../../../public/style.css";
import "../../../public/card-fold.css";
import "./site.css";

export default function SiteLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <a className="skip-link" href="#main">Skip to the page</a>
      {children}
      <footer className="wrap"><ReportProblem /></footer>
    </>
  );
}
