"use client";
// Faults outside a page being drawn (a button's handler, a background step) are reported too.
import { useEffect } from "react";
import { isLostSignal, reportCrash } from "@/lib/monitoring/report-crash";

export function ErrorWatch() {
  useEffect(() => {
    // A picture or script that failed to load arrives without an error object: not a fault in the site.
    const onError = (event: ErrorEvent) => { if (event.error) reportCrash(event.error); };
    const onRejection = (event: PromiseRejectionEvent) => {
      if (event.reason instanceof Error && !isLostSignal(event.reason)) reportCrash(event.reason);
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);
  return null;
}
