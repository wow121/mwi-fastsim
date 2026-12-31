// Game loadouts: the userscript's page reader (fake game state) -> importTeam -> member.loadouts.
//   node test-loadouts.mjs
import assert from "node:assert/strict"
import fs from "node:fs"
import { Game } from "./app/game.mjs"
import { importTeam } from "./app/import.mjs"

const m = new Game(JSON.parse(fs.readFileSync(new URL("../web/public/data/gamedata.json", import.meta.url), "utf8")))
const I = h => `/items/${h}`, A = h => `/abilities/${h}`, L = h => `/item_locations/${h}`
const cond = v => [{ dependencyHrid: "/combat_trigger_dependencies/self", conditionHrid: "/combat_trigger_conditions/missing_hp", comparatorHrid: "/combat_trigger_comparators/greater_than_equal", value: v }]
const wear = o => Object.fromEntries(Object.entries(o).map(([loc, [h, n]]) => [L(loc), `1::${L(loc)}::${I(h)}::${n}`]))
const base = { actionTypeHrid: "/action_types/combat", suppressValidation: false }
const dict = {
  7: { ...base, id: 7, ordinal: 2, name: "B", isDefault: true, useExactEnhancement: false, wearableMap: wear({ head: ["magicians_hat_refined", 0], belt: ["talisman_belt", 0], trinket: ["expert_task_badge", 0] }),
    abilityMap: { 1: A("speed_aura"), 2: A("entangle"), 3: "" }, foodItemHrids: [I("spaceberry_donut"), "", ""], drinkItemHrids: [I("lucky_coffee"), "", ""],
    abilityCombatTriggersMap: { [A("entangle")]: cond(5) }, consumableCombatTriggersMap: { [I("spaceberry_donut")]: cond(123) }, talismanIdMap: { 1: 42 } },
  8: { ...base, id: 8, ordinal: 1, name: "A", useExactEnhancement: true, wearableMap: wear({ head: ["magicians_hat_refined", 3] }), abilityMap: {}, foodItemHrids: ["", "", ""], drinkItemHrids: ["", "", ""], abilityCombatTriggersMap: {}, consumableCombatTriggersMap: {}, talismanIdMap: {} },
  9: { ...base, id: 9, actionTypeHrid: "/action_types/milking", name: "milk", wearableMap: {}, abilityMap: {} },
}
// the reader's own source, as the page runs it
const src = fs.readFileSync(new URL("../userscript/mwi-fastsim.user.js", import.meta.url), "utf8")
const from = src.indexOf("  function labyrinthReader(win, doc) {"), to = src.indexOf("\n  }\n", from) + 4
const reader = new Function(`${src.slice(from, to)}; return labyrinthReader`)()
const state = { combatUnit: {}, characterLoadoutDict: dict, characterSetting: { labyrinthLoadoutDryad: 7 } }
const snap = reader({ mwi: { game: { state } } }, { querySelector: () => null, getElementById: () => null })()
assert.deepEqual(snap.loadouts.map(l => l.id), [7, 8], "combat loadouts only")

const talisman = { id: 42, talismanTypeHrid: "/talisman_types/combat", slotIndex: 0, modifiers: [{ hrid: "/talisman_modifiers/echo", grade: 2 }] }
const payload = lab => ({ character: { name: "Me" }, characterSkills: [{ skillHrid: "/skills/magic", level: 100 }], characterAbilities: [{ abilityHrid: A("entangle"), level: 80 }],
  characterItems: [{ itemLocationHrid: L("inventory"), itemHrid: I("magicians_hat_refined"), enhancementLevel: 12, count: 1 }], characterTalismans: [talisman],
  abilityCombatTriggersMap: {}, consumableCombatTriggersMap: { [I("lucky_coffee")]: cond(9) }, labyrinthState: lab })
const load = lab => importTeam(m, { members: [{ characterName: "Me", isCurrent: true, payload: payload(lab) }] }).players[0]
const p = load(snap)
assert.deepEqual(p.loadouts.map(l => l.name), ["A", "B"], "the game's order")
const [a, b] = p.loadouts
assert.equal(b.equipment.head.enhancementLevel, 12, "highest owned enhancement")
assert.equal(a.equipment.head.enhancementLevel, 3, "exact enhancement")
assert.equal(b.equipment.trinket.itemHrid, I("expert_task_badge"))
assert.deepEqual(b.abilities[1], { abilityHrid: A("entangle"), level: 80 })
assert.deepEqual([b.food[0], b.drinks[0], b.isDefault], [I("spaceberry_donut"), I("lucky_coffee"), true])
assert.equal(b.triggerMap[A("entangle")][0].value, 5)
assert.equal(b.triggerMap[I("spaceberry_donut")][0].value, 123)
assert.equal(b.talismans[0].modifiers[0].hrid, "/talisman_modifiers/echo")
assert.deepEqual(a.talismans, [null, null, null])
// the labyrinth still ignores task badges
assert.equal(p.labyrinth.monsters["/monsters/dryad"].loadoutName, "B")
assert.equal(p.labyrinth.monsters["/monsters/dryad"].equipment.trinket.itemHrid, "")
// userscript 0.5.3 and older: no consumables / talismans
const old = load({ ...snap, loadouts: snap.loadouts.map(({ id, name, useExactEnhancement, wearableMap, abilityMap, abilityCombatTriggersMap }) => ({ id, name, useExactEnhancement, wearableMap, abilityMap, abilityCombatTriggersMap })) }).loadouts[0]
assert.ok(!("food" in old) && !("drinks" in old) && !("talismans" in old))
assert.equal(load(null).loadouts, undefined)
process.stdout.write("loadouts: ok\n")
