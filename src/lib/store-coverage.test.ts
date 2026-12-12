// The original page (public/js/app.js) calls its data store by name. The Station Insight
// store must answer every name the page uses, or a page action would break. When the
// original author adds a store function (scripts/sync-original.mjs brings it in), this
// test names it.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const root = new URL("../../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), "utf8");
// Used only by the demo tools, which the page shows only when Store.mode === "local".
const DEMO_ONLY = new Set(["addSubmissions", "resetAll"]);

describe("the Station Insight store", () => {
  it("has every function the original page calls", () => {
    const used = new Set([...read("public/js/app.js").matchAll(/\bStore\.(\w+)/g)].map((m) => m[1]!));
    const stub = { classList: { toggle() {} } };
    const window: Record<string, unknown> = { BFD_CONFIG: { backend: "stationinsight" }, BFDRules: { tidyName: (x: unknown) => x } };
    runInNewContext(read("public/js/store-stationinsight.js"), {
      window, fetch: () => Promise.reject(new Error("no network")),
      document: { getElementById: () => null, querySelector: () => null, createElement: () => ({ style: {}, addEventListener() {} }), documentElement: stub },
    });
    const store = window.BFDStore as Record<string, unknown>;
    const missing = [...used].filter((k) => !(k in store) && !DEMO_ONLY.has(k));
    expect(missing, "add these to public/js/store-stationinsight.js").toEqual([]);
  });
});
