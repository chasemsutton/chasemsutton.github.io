// Game events with dates: the banner, Reference's discounts and the plan all read this list.
// A discount counts for upgrades that start during the event. Add an event as soon as its dates
// are known. It shows up in plans right away, and its banner on the day it starts.
// start and end are inclusive. YYYY-MM-DD is the visitor's own day; for an exact cut-off use a
// time such as 2026-11-15T08:00:00Z. costMultiplier/timeMultiplier (0.5 = 50% off) are the share
// paid, for the "categories" (ids from data/categories.json). Omit all three for other events.
globalThis.GAME_EVENTS = [
  {"name": "Hammer Jam", "start": "2026-11-01", "end": "2026-11-15", "costMultiplier": 0.5, "timeMultiplier": 0.5,
   "categories": ["elixir", "dark", "super", "espells", "dspells", "siege", "heroes", "pets", "squads", "defenses", "traps", "army", "resource", "walls", "townhall"],
   "banner": "Hammer Jam (Nov 1–15): 50% off upgrade costs & times in the Home Village."}
];
