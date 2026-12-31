// Which push of the site this device has loaded. In every change that goes live under docs/, bump n (the PR
// number) and at (UTC) here, and the ?v= on the script tags in index.html and remote.html to the same n,
// so ☰ → Version on the table and the line under the phone remote show the build.
(function () {
  const V = { n: 42, at: "2026-12-31T03:53:00Z" };
  V.when = function (iso) {
    const d = new Date(iso);
    return isNaN(d) ? "at an unknown time" : d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  };
  V.label = function () { return "Build " + V.n + ", pushed " + V.when(V.at); };
  V.newer = function (l) { return !!l && (l.n > V.n || (l.n === V.n && !!l.at && l.at !== V.at)); };
  // the newest build on the site, read past the browser's cache; null when it can't be read. One check a minute.
  let last = null, lastAt = 0;
  V.check = function () {
    if (last && Date.now() - lastAt < 60000) return last;
    lastAt = Date.now();
    last = fetch("version.js?x=" + Date.now(), { cache: "no-store" })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error("HTTP " + r.status))))
      .then((t) => { const m = /\bn:\s*(\d+)/.exec(t), a = /\bat:\s*"([^"]+)"/.exec(t); return m ? { n: +m[1], at: a ? a[1] : "" } : null; })
      .catch(() => { lastAt = 0; return null; });
    return last;
  };
  // reopen this page at a new address, so the browser can't hand back its cached copy
  V.reload = function (l) { const u = new URL(location.href); u.searchParams.set("v", (l ? l.n : V.n) + "-" + Date.now()); location.replace(u.href); };
  window.MTG_VERSION = V;
  function fill() {
    const el = document.getElementById("vtag"); if (!el) return;
    el.textContent = V.label();
    V.check().then((l) => {
      if (!V.newer(l)) return;
      el.textContent = V.label() + ". Build " + l.n + " is out. ";
      const b = document.createElement("button"); b.type = "button"; b.className = "vload"; b.textContent = "Load it";
      b.addEventListener("click", () => V.reload(l)); el.appendChild(b);
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fill); else fill();
})();
