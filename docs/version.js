// Which push of the site this device has loaded. Bump n (use the PR number) and at (UTC) in every change
// that goes live, so ☰ → Version on the table and the line under the phone remote show the build.
(function () {
  const V = { n: 39, at: "2026-12-30T22:45:00Z" };
  V.when = function (iso) {
    try { return new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); } catch (e) { return iso; }
  };
  V.label = function () { return "Build " + V.n + ", pushed " + V.when(V.at); };
  // the newest build on the site, read past the browser's cache; null when it can't be read
  V.check = function () {
    return fetch("version.js?x=" + Date.now(), { cache: "no-store" })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error("HTTP " + r.status))))
      .then((t) => { const m = /\bn:\s*(\d+)/.exec(t), a = /\bat:\s*"([^"]+)"/.exec(t); return m ? { n: +m[1], at: a ? a[1] : "" } : null; })
      .catch(() => null);
  };
  window.MTG_VERSION = V;
  function fill() {
    const el = document.getElementById("vtag"); if (!el) return;
    el.textContent = V.label();
    V.check().then((l) => { if (l && l.n > V.n) el.textContent = V.label() + ". Build " + l.n + " is out: close this page and open it again."; });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fill); else fill();
})();
