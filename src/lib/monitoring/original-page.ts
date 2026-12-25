// The error report for the original page (public/index.html), which is plain JavaScript without a build step. The same
// rules as report-crash.ts: the error's kind and code positions, never its message; the server reduces it all again.
export const ORIGINAL_PAGE_WATCH = `(function () {
  var sent = {};
  function report(error) {
    try {
      if (!error || navigator.onLine === false || error.name === "AbortError") return;
      var frames = [];
      String(error.stack || "").split("\\n").forEach(function (line) {
        var m = /^(?:at (?:([\\w$.<> ]{1,80}) \\()?|([\\w$.<>/]{0,80})@)https?:\\/\\/[^/\\s]*(\\/[\\w./-]{1,120}):(\\d{1,7}):(\\d{1,7})\\)?$/.exec(line.trim().replace(/\\?[^\\s):]*/g, ""));
        if (m && frames.length < 8) frames.push((m[1] || m[2] || "?") + " " + m[3] + ":" + m[4] + ":" + m[5]);
      });
      var key = error.name + "|" + frames[0];
      if (sent[key]) return;
      sent[key] = true;
      fetch("/api/client-errors", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ route: "/", name: error.name, frames: frames }), keepalive: true }).catch(function () {});
    } catch (e) { /* reporting must never cause a second failure */ }
  }
  addEventListener("error", function (e) { report(e.error); });
  addEventListener("unhandledrejection", function (e) {
    var r = e.reason;
    if (r instanceof Error && !(r instanceof TypeError && /fetch|load|network/i.test(r.message))) report(r);
  });
})();`;
