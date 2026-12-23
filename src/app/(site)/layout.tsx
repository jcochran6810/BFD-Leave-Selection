// Awards & changes (/admin/awards) and My leave (/my-leave): React pages that look like the
// original site, with the original site's own stylesheet (public/style.css, unchanged) and a
// few additions of this project's own (site.css; card-fold.css, shared with the original page), and the
// fingerprint lock on phones (./fingerprint-lock.tsx).
import type { ReactNode } from "react";
import "../../../public/style.css";
import "../../../public/card-fold.css";
import "./site.css";
import { FingerprintLock } from "./fingerprint-lock";

export default function SiteLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <FingerprintLock />
      <a className="skip-link" href="#main">Skip to the page</a>
      {children}
    </>
  );
}
