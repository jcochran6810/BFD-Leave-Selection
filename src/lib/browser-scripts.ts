// The original site's own scripts, loaded in the browser the way its page loads them:
// public/js/rules.js (window.BFDRules, unchanged) and public/vendor/exceljs.min.js
// (window.ExcelJS). Same site only (the security policy allows nothing else).
import type { Rules } from "@/lib/v2-types";

declare global {
  interface Window { BFDRules?: Rules; ExcelJS?: unknown }
}

const loading = new Map<string, Promise<void>>();
function script(src: string): Promise<void> {
  let p = loading.get(src);
  if (!p) {
    p = new Promise<void>((ok, bad) => {
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.onload = () => ok();
      s.onerror = () => { loading.delete(src); bad(new Error("A part of Leave Selection could not be loaded. Check your connection and try again.")); };
      document.head.appendChild(s);
    });
    loading.set(src, p);
  }
  return p;
}

export async function loadRules(): Promise<Rules> {
  if (!window.BFDRules) await script("/js/rules.js");
  if (!window.BFDRules) throw new Error("The leave rules could not be loaded. Reload the page.");
  return window.BFDRules;
}

export async function loadExcel(): Promise<unknown> {
  if (!window.ExcelJS) await script("/vendor/exceljs.min.js");
  if (!window.ExcelJS) throw new Error("Could not load the Excel library.");
  return window.ExcelJS;
}
