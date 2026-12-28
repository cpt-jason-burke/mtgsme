/* MTGSME Play: the counters and loss checks shared by the table (play.js) and the phone remote (phone.js). */
(function () {
  "use strict";
  const COLORS = ["#d06a26", "#6f9fc9", "#7cc493", "#a77bd6", "#e2765f", "#d9b84a"];
  // Player counters. "single": only one player can have it; "each": a flag any player can have.
  const COUNTERS = [
    { k: "poison", label: "Poison", icon: "Φ", rule: "704.5c", lose: 10 },
    { k: "tax", label: "Commander tax", icon: "♜", rule: "903.8", step: 2 },
    { k: "energy", label: "Energy", icon: "ϟ", rule: "107.14" },
    { k: "exp", label: "Experience", icon: "✦", rule: "122.1" },
    { k: "treasure", label: "Treasure", icon: "◆", rule: "111.10a" },
    { k: "rad", label: "Rad", icon: "☢︎", rule: "728" },
    { k: "monarch", label: "Monarch", icon: "♛", rule: "725", flag: "single" },
    { k: "initiative", label: "Initiative", icon: "⛨︎", rule: "726", flag: "single" },
    { k: "blessing", label: "City's blessing", icon: "✷", rule: "702.131c", flag: "each" },
  ];
  // Why a player may have lost, with the rule that says so. players: the whole table, to name the commander's owner.
  function losses(p, players) {
    const out = [], c = p.c || {}, cmd = p.cmd || {};
    if (p.life <= 0) out.push(["0 or less life", "704.5a"]);
    if ((c.poison || 0) >= 10) out.push(["10 poison counters", "704.5c"]);
    for (const [from, v] of Object.entries(cmd)) (v || []).forEach((n, i) => {
      if (n >= 21) { const q = (players || []).find((x) => x && x.id === +from); out.push(["21 damage from " + (q ? q.name : "a commander") + (i ? " (partner)" : ""), "903.10a"]); }
    });
    return out;
  }
  window.MTGPlayShared = { COLORS, COUNTERS, losses };
})();
