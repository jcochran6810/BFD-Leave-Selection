// The original page's error report, run as a browser would run it.
import { describe, expect, it } from "vitest";
import { ORIGINAL_PAGE_WATCH } from "./original-page";
import { reducedFrames } from "./error-shape";

function run() {
  const handlers: Record<string, (e: unknown) => void> = {};
  const posts: { url: string; body: Record<string, unknown> }[] = [];
  new Function("addEventListener", "fetch", "navigator", ORIGINAL_PAGE_WATCH)(
    (name: string, fn: (e: unknown) => void) => { handlers[name] = fn; },
    (url: string, init: { body: string }) => { posts.push({ url, body: JSON.parse(init.body) }); return Promise.resolve(); },
    { onLine: true },
  );
  return { handlers, posts };
}

describe("the original page", () => {
  it("reports the kind and code positions once, never the words", () => {
    const { handlers, posts } = run();
    const error = new TypeError("Jane Smith A shift");
    error.stack = "TypeError: Jane Smith A shift\n    at draw (https://site.example/js/app.js?v=2:10:20)\n    at Jane Smith";
    handlers.error!({ error });
    handlers.error!({ error });
    handlers.error!({ error: null });
    expect(posts).toEqual([{ url: "/api/client-errors", body: { route: "/", name: "TypeError", frames: ["draw /js/app.js:10:20"] } }]);
    expect(reducedFrames(posts[0]!.body.frames)).toHaveLength(1);
  });

  it("does not report lost signal", () => {
    const { handlers, posts } = run();
    handlers.unhandledrejection!({ reason: new TypeError("Failed to fetch") });
    expect(posts).toHaveLength(0);
  });
});
