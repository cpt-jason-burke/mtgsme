// Rulings this table worked out before, in an earlier rules chat, each checked
// against the Comprehensive Rules and the cards' official rulings (Dec 28, 2026).
// The judge reads these before every answer. To add one, follow the same shape:
// a title, the cards it names (the tests check they exist), then the answer
// with rule numbers (the tests check those exist too). Mark a ruling "Unsettled" when
// no official source decides it. Keep this to rules only, with nothing about people.

export const RULINGS_CHECKED = "2026-12-28";

export const RULINGS = [
  {
    title: "Massacre Girl with Flourishing Defenses or Auntie Ool, Cursewretch",
    cards: ["Massacre Girl", "Flourishing Defenses", "Auntie Ool, Cursewretch"],
    text: "Massacre Girl gives creatures -1/-1 until end of turn; it never puts a counter on anything (CR 122.1), so Flourishing Defenses and Auntie Ool, Cursewretch don't trigger from it.",
  },
  {
    title: "Massacre Girl's chain of deaths",
    cards: ["Massacre Girl"],
    text: "Its enters ability gives each other creature -1/-1 and sets up a trigger for the rest of the turn: whenever a creature dies, each creature other than Massacre Girl gets another -1/-1, once for each creature that died. Creatures at 0 toughness die as a state-based action (CR 704.5f), indestructible or not. If nothing reaches 0 toughness, nothing dies and the chain stops. A creature that enters later that turn misses the earlier -1/-1s.",
  },
  {
    title: "Massacre Girl, Known Killer and -1/-1 counters",
    cards: ["Massacre Girl, Known Killer", "Flourishing Defenses", "Auntie Ool, Cursewretch"],
    text: "It gives your creatures wither, so their damage to creatures is dealt as that many -1/-1 counters (CR 702.80a, 120.3d). Those counters trigger Flourishing Defenses once per counter and Auntie Ool, Cursewretch once per creature that got counters. It isn't a board wipe by itself.",
  },
  {
    title: "Blowfly Infestation with Flourishing Defenses",
    cards: ["Blowfly Infestation", "Flourishing Defenses"],
    text: "With a -1/-1 counter to start and at least two other 1-toughness creatures, this loops without end: the counter kills a 1/1, Blowfly Infestation puts a -1/-1 counter on another creature, and Flourishing Defenses makes a new 1/1 Elf Warrior for each counter, which becomes the next target.",
  },
  {
    title: "Spells that put -1/-1 counters on many creatures, with Flourishing Defenses and Auntie Ool, Cursewretch",
    cards: ["Flourishing Defenses", "Auntie Ool, Cursewretch", "Darkness Descends", "Hapatra, Vizier of Poisons"],
    text: "Flourishing Defenses triggers once per counter, so Darkness Descends (two counters on each creature) gives two optional Elf Warriors per creature. Auntie Ool, Cursewretch says \"one or more -1/-1 counters\", so it triggers once per creature, however many counters that creature got (CR 603.2c; the official ruling on Hapatra, Vizier of Poisons, which has the same wording, says the same). Auntie Ool doesn't care whether the creature dies.",
  },
  {
    title: "Killing the only blocker after blocks (Beast Within)",
    cards: ["Beast Within"],
    text: "After blockers are declared, players get priority and can cast instants (CR 509.2). The attacker stays blocked even with no blocker left (CR 509.1h) and deals no combat damage unless it has trample (CR 510.1c, 702.19b). Beast Within's Beast token arrived after blocks, so it isn't blocking. To get the attacker through, remove the blocker before blocks.",
  },
  {
    title: "Avatar Aang: all four kinds of bending in one turn",
    cards: ["Avatar Aang"],
    text: "Avatar Aang looks at the whole turn, so airbend, earthbend, firebend and waterbend can happen in any order (CR 701.65a, 701.66a, 702.189a, 701.67a). Paying a waterbend cost counts as waterbending even if every bit is paid by tapping creatures or artifacts, and summoning-sick creatures can be tapped for it (CR 701.67c). If several of its triggers are waiting, only the first to resolve transforms it; the rest can't turn it back (CR 701.27g).",
  },
  {
    title: "Secure the Wastes with Cathars' Crusade, and Exalted Sunborn",
    cards: ["Secure the Wastes", "Cathars' Crusade", "Exalted Sunborn", "Unbound Flourishing"],
    text: "All the tokens enter at once (CR 111.2) and Cathars' Crusade triggers once for each (CR 603.2c, 603.6a). Each trigger puts a +1/+1 counter on every creature you control, so X = 5 makes five 6/6s. Exalted Sunborn doubles the tokens as a replacement effect (CR 614.1a), so X = 7 makes fourteen 15/15s. Removing a token in response doesn't stop its trigger. Unbound Flourishing copies the instant; it doesn't double X.",
  },
  {
    title: "Chameleon Colossus pumping after blocks",
    cards: ["Chameleon Colossus"],
    text: "Its ability can be activated after blockers are declared (CR 509.2, 117.1b). X is its power when the ability resolves (CR 608.2h), so each activation doubles it: 8/8, 16/16, 32/32. Pump before everyone passes, because combat damage follows with no chance to act in between (CR 510.1, 510.2). It stays blocked, has no trample, and protection from black stops black creatures from blocking it (CR 702.16f).",
  },
  {
    title: "Tempt with Discovery with Field of the Dead (Unsettled)",
    cards: ["Tempt with Discovery", "Field of the Dead"],
    text: "The caster's first land search happens before opponents choose. Opponents' lands go onto their own battlefields and don't count for the caster's Field of the Dead. The official ruling says the caster \"happens again\" searches for each opponent who accepted, but doesn't say whether those extra lands enter one at a time or all together. That changes how many Zombies Field of the Dead makes, since Field checks the land names when each land enters and again when its trigger resolves (CR 603.4). No official source settles it, so the table should agree on a reading.",
  },
  {
    title: "Omen Machine with Teferi's Puzzle Box",
    cards: ["Omen Machine", "Teferi's Puzzle Box"],
    text: "The normal draw doesn't happen, because \"can't draw\" wins (CR 101.2, 504.1). Both trigger at the start of the draw step. If one player controls both, that player orders them (CR 603.3b). If different players control them, they go on the stack in turn order starting with the active player, so the trigger of the player earliest in that order resolves last (CR 603.3b, 101.4). If Puzzle Box resolves first, the hand goes to the bottom and its \"draw that many\" does nothing, then Omen Machine exiles the top card and the player whose draw step it is plays it (a land onto the battlefield, a spell cast for free with X = 0, CR 107.3b). Exiling isn't drawing (CR 121.5).",
  },
  {
    title: "Dáin of the Ancient Halls with double strike",
    cards: ["Dáin of the Ancient Halls"],
    text: "Its attack trigger happens once, and it counts Dwarves when it resolves (CR 608.2h), so with 6 Dwarves it deals 6 damage to each opponent. Double strike adds a first-strike damage step (CR 702.4b, 510.4), so if Dáin is unblocked the attacked player also takes its combat damage twice. If double strike goes away after the first hit, there's no second hit (CR 702.4c).",
  },
  {
    title: "Commander damage from a commander's trigger",
    cards: [],
    text: "Only combat damage dealt by a commander counts as commander damage (CR 903.10a). Damage from a commander's triggered ability is ability damage (CR 120.2b): it costs life but doesn't go on the commander damage tally.",
  },
  {
    title: "Zimone, Infinite Analyst with Open the Way and Unbound Flourishing",
    cards: ["Zimone, Infinite Analyst", "Open the Way", "Unbound Flourishing"],
    text: "X is chosen while casting and can't be more than the number of players (CR 601.2b). Zimone's discount reduces only generic mana (CR 601.2f, 118.7a). Unbound Flourishing copies the sorcery, and the copy keeps X (CR 707.10) but isn't cast, so it doesn't trigger Zimone or Unbound Flourishing again. With 4 players that's 8 tapped lands in all.",
  },
  {
    title: "Toph, the First Metalbender with Panharmonicon and Tannuk, Memorial Ensign",
    cards: ["Toph, the First Metalbender", "Panharmonicon", "Tannuk, Memorial Ensign", "Expedition Map"],
    text: "Toph makes your nontoken artifacts lands too (CR 613.1d). Triggers look at a permanent as it is just after it enters (CR 603.6a, 603.10), so an artifact like Expedition Map entering triggers Tannuk as a land, and Panharmonicon makes it trigger an extra time because an artifact entered (CR 603.2d). Each resolution deals 1 damage to each opponent, and only Tannuk's second resolution that turn draws a card.",
  },
];

// The block added to the judge's instructions. It never changes between questions, so it caches.
export function rulingsBlock() {
  return "Rulings this table worked out before (checked " + RULINGS_CHECKED + "). When a question matches one, use it, still look up the cards, and say it matches an earlier table ruling. If the rules you look up disagree with one, the rules win. Rulings marked Unsettled have no official answer; say so.\n\n" +
    RULINGS.map((r, i) => (i + 1) + ". " + r.title + ": " + r.text).join("\n");
}
