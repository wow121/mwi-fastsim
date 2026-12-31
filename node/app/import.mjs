// Game data -> player configs. Port of the combat-sim site's import path (CombatHeader `hu`, `q0`
// current character, `U0` shared profile, `qr` normalization) applied to the envelope our
// userscript builds on the game page (same shape as the site's data bridge: members[]).
import { t } from "./lang.mjs"
import { combatLevel as combatLevelOf, normalizeConditions } from "./model.mjs"

const LEVEL_KEYS = ["stamina", "intelligence", "attack", "melee", "defense", "ranged", "magic"]
const SLOT_KEYS = ["head", "body", "legs", "feet", "hands", "weapon", "off_hand", "pouch", "neck", "earrings", "ring", "back", "charm", "trinket", "belt"]
const TALISMAN_SLOTS = 3
const NON_WEAPON = SLOT_KEYS.filter(s => s !== "weapon")
const WEAPON_LOCATIONS = new Set(["/item_locations/main_hand", "/item_locations/two_hand"])
const ABILITY_SLOTS = 5
const SPECIAL = 0
const FIRST_NORMAL = 1
const COMBAT = "/action_types/combat"
const ABILITY_ALIASES = {
  "/abilities/aqua_aura": "/abilities/mystic_aura",
  "/abilities/flame_aura": "/abilities/mystic_aura",
  "/abilities/sylvan_aura": "/abilities/mystic_aura",
  "/abilities/arcane_reflection": "/abilities/retribution",
}

const num = (e, t = 0) => (Number.isFinite(Number(e)) ? Number(e) : t)
const clone = v => JSON.parse(JSON.stringify(v))
const nonNeg = e => Math.max(0, Math.floor(num(e, 0)))
const alias = h => ABILITY_ALIASES[String(h || "")] || String(h || "")
const list = e => (Array.isArray(e) ? e : e && typeof e === "object" ? Object.values(e) : [])
const has = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k)

/** `ar`: empty player config. */
export function emptyPlayer(id, maps) {
  return {
    id: String(id),
    name: `Player ${id}`,
    selected: Number(id) === 1,
    levels: Object.fromEntries(LEVEL_KEYS.map(k => [k, 1])),
    equipment: Object.fromEntries(SLOT_KEYS.map(k => [k, { itemHrid: "", enhancementLevel: 0 }])),
    food: ["", "", ""],
    drinks: ["", "", ""],
    abilities: Array.from({ length: 5 }, () => ({ abilityHrid: "", level: 1 })),
    abilityLevelMap: {},
    talismans: [null, null, null],
    triggerMap: {},
    houseRooms: Object.fromEntries(Object.keys(maps.houseRoomDetailMap || {}).map(k => [k, 0])),
    guildBuffs: Object.fromEntries(combatGuildBuffs(maps).map(k => [k, 0])),
    achievements: {},
  }
}

function combatGuildBuffs(maps) {
  return Object.values(maps.guildBuffDetailMap || {})
    .filter(g => g?.isCombat === true && g.hrid)
    .sort((a, b) => num(a.sortIndex) - num(b.sortIndex))
    .map(g => g.hrid)
}

/** `VI` */
function guildBuffMaxLevel(maps, hrid) {
  const g = maps.guildBuffDetailMap?.[hrid]
  if (!g || g.isCombat !== true) return 0
  const shrine = num(maps.guildShrineDetailMap?.[g.shrineHrid]?.maxLevel, 0)
  const costs = Math.max(0, ...Object.keys(g.levelCosts || {}).map(k => num(k, 0)))
  return Math.max(0, Math.min(shrine || costs, costs || shrine))
}

/** `A5` */
function normalizeGuildBuffs(maps, source, base = {}) {
  const s = source && typeof source === "object" && !Array.isArray(source) ? source : {}
  return Object.fromEntries(combatGuildBuffs(maps).map(h => {
    const max = guildBuffMaxLevel(maps, h)
    const o = has(s, h) ? s[h] : base[h]
    const v = Math.floor(Number(o?.level ?? o))
    return [h, !Number.isFinite(v) || v <= 0 ? 0 : Math.min(v, Math.max(0, max))]
  }))
}

/** `vs`: item location hrid -> config slot key. */
function slotOf(maps, loc) {
  const t = String(loc || "").trim()
  if (!t) return ""
  const r = maps.itemLocationDetailMap?.[t]
  if (!r || String(r.type || "") !== "/item_location_types/equipment") return ""
  if (WEAPON_LOCATIONS.has(t)) return "weapon"
  if (!t.startsWith("/item_locations/")) return ""
  const n = t.slice("/item_locations/".length)
  return n === "trinket" || NON_WEAPON.includes(n) ? n : ""
}

/** `Cl` */
function skillKey(h) {
  const t = String(h || "").trim()
  if (!t.startsWith("/skills/")) return ""
  const r = t.slice(8)
  return r === "power" ? "melee" : LEVEL_KEYS.includes(r) ? r : ""
}

/** `P0` */
function abilityEntry(maps, e) {
  if (!e || typeof e !== "object") return null
  const h = alias(e.abilityHrid || e.ability?.abilityHrid || e.ability || "")
  if (!h) return null
  const slot = Math.floor(num(e.slotNumber ?? e.slot ?? e.slotIndex ?? e.position, NaN))
  return {
    abilityHrid: h,
    level: Math.max(1, Math.floor(num(e.level ?? e.abilityLevel, 1))),
    isSpecial: maps.abilityDetailMap?.[h]?.isSpecialAbility === true,
    slot,
    hasSlot: Number.isFinite(slot),
  }
}

/** `N0` */
function slotScheme(normals, specials) {
  const s = specials.map(a => a.slot).filter(Number.isFinite)
  if (s.some(a => a <= 0)) return "zero-based-all-slots"
  if (s.length > 0) return "one-based-all-slots"
  const n = normals.map(a => a.slot).filter(Number.isFinite)
  if (!n.length) return "one-based-standard-slots"
  const lo = Math.min(...n)
  const hi = Math.max(...n)
  return lo <= 0 ? (hi <= ABILITY_SLOTS - 2 ? "zero-based-standard-slots" : "zero-based-all-slots") : hi >= ABILITY_SLOTS || lo >= FIRST_NORMAL + 1 ? "one-based-all-slots" : "one-based-standard-slots"
}

/** `x0` */
function slotIndex(e, scheme) {
  if (!Number.isFinite(e)) return null
  if (scheme === "zero-based-all-slots") return e
  if (scheme === "zero-based-standard-slots") return e + 1
  if (scheme === "one-based-all-slots") return e - 1
  return e
}

/** `Fl`: equipped abilities -> 5 slots (0 = special). */
function equippedAbilities(maps, src) {
  const out = Array.from({ length: ABILITY_SLOTS }, () => ({ abilityHrid: "", level: 1 }))
  const all = list(src).map(e => abilityEntry(maps, e)).filter(Boolean)
  const specSlot = all.filter(a => a.isSpecial && a.hasSlot)
  const specFree = all.filter(a => a.isSpecial && !a.hasSlot)
  const normSlot = all.filter(a => !a.isSpecial && a.hasSlot)
  const normFree = all.filter(a => !a.isSpecial && !a.hasSlot)
  if (specSlot.length) out[SPECIAL] = { abilityHrid: specSlot.at(-1).abilityHrid, level: specSlot.at(-1).level }
  else if (specFree.length) out[SPECIAL] = { abilityHrid: specFree[0].abilityHrid, level: specFree[0].level }
  const scheme = slotScheme(normSlot, specSlot)
  for (const a of normSlot) {
    const i = slotIndex(a.slot, scheme)
    if (!Number.isFinite(i) || i < FIRST_NORMAL || i >= ABILITY_SLOTS) {
      normFree.push(a)
      continue
    }
    out[i] = { abilityHrid: a.abilityHrid, level: a.level }
  }
  let s = FIRST_NORMAL
  for (const a of normFree) {
    while (s < ABILITY_SLOTS && String(out[s]?.abilityHrid || "").trim()) s++
    if (s >= ABILITY_SLOTS) break
    out[s] = { abilityHrid: a.abilityHrid, level: a.level }
    s++
  }
  return out
}

/** `Pl`: learned ability levels. */
function abilityLevels(maps, ...sources) {
  const out = {}
  for (const src of sources)
    for (const i of list(src)) {
      const o = i?.currentAbility && typeof i.currentAbility === "object" ? i.currentAbility : i
      const h = alias(o?.abilityHrid || o?.hrid || o?.ability || "")
      if (!h || !maps.abilityDetailMap?.[h]) continue
      out[h] = Math.max(1, Math.floor(num(o?.level ?? o?.abilityLevel, 1)))
    }
  return out
}

/** `fu` */
function combatSlots(map) {
  const t = Array.isArray(map?.[COMBAT]) ? map[COMBAT] : []
  return [0, 1, 2].map(r => {
    const e = t[r]
    return !e ? "" : typeof e === "string" ? e : String(e.itemHrid || e.hrid || "")
  })
}

/** `T0` */
function equipmentFromItems(maps, items) {
  const out = Object.fromEntries(SLOT_KEYS.map(k => [k, { itemHrid: "", enhancementLevel: 0 }]))
  for (const n of list(items)) {
    const i = n?.currentItem && typeof n.currentItem === "object" ? n.currentItem : n?.item && typeof n.item === "object" ? n.item : n
    const loc = String(i?.itemLocationHrid || n?.itemLocationHrid || "").trim()
    const hrid = String(i?.itemHrid || i?.hrid || "").trim()
    if (!loc || !hrid) continue
    const s = slotOf(maps, loc)
    if (s) out[s] = { itemHrid: hrid, enhancementLevel: nonNeg(i?.enhancementLevel ?? n?.enhancementLevel) }
  }
  return out
}

/** One talisman as the config keeps it: { id, typeHrid, modifiers: [{ hrid, grade }] }. */
function talismanEntry(x) {
  const modifiers = list(x?.modifiers)
    .map(m => ({ hrid: String(m?.hrid || ""), grade: Math.floor(num(m?.grade, 0)) }))
    .filter(m => m.hrid && m.grade >= 1)
  if (!modifiers.length) return null
  return { id: x?.id ?? null, typeHrid: String(x?.talismanTypeHrid || x?.typeHrid || ""), modifiers }
}

/**
 * Talismans of a character (init_character_data `characterTalismans`, a shared profile's
 * `slottedTalismans` (only the slotted ones); slotIndex 0 = not slotted,
 * 1..3 = belt slot) -> { slotted: [entry | null] × 3, library: combat talismans the character owns }.
 */
function talismansFrom(src) {
  const all = list(src?.characterTalismans ?? src?.slottedTalismans ?? src?.talismans ?? src?.equippedTalismans)
  if (!all.length && !has(src, "characterTalismans")) return undefined
  const slotted = Array.from({ length: TALISMAN_SLOTS }, () => null)
  const library = []
  for (const x of all) {
    const e = talismanEntry(x)
    if (!e) continue
    const i = Math.floor(num(x?.slotIndex, 0))
    if (i >= 1 && i <= TALISMAN_SLOTS) slotted[i - 1] = e
    if (!e.typeHrid || e.typeHrid === "/talisman_types/combat") library.push(e)
  }
  return { slotted, library }
}

/** Every equipment item the character owns (worn or in the inventory), merged by hrid + level. */
function ownedEquipment(maps, items) {
  const out = new Map()
  for (const n of list(items)) {
    const i = n?.currentItem && typeof n.currentItem === "object" ? n.currentItem : n?.item && typeof n.item === "object" ? n.item : n
    const hrid = String(i?.itemHrid || i?.hrid || "").trim()
    if (maps.itemDetailMap?.[hrid]?.categoryHrid !== "/item_categories/equipment") continue
    const lvl = nonNeg(i?.enhancementLevel ?? n?.enhancementLevel)
    const k = `${hrid}#${lvl}`
    const c = out.get(k) || { itemHrid: hrid, enhancementLevel: lvl, count: 0 }
    c.count += Math.max(1, nonNeg(i?.count ?? n?.count ?? 1))
    out.set(k, c)
  }
  return [...out.values()]
}

/** characterInfo.labyrinth*Level -> { attackSpeed, castSpeed, combatDamage, criticalRate, experience }. */
export const LABYRINTH_UPGRADE_KEYS = ["attackSpeed", "castSpeed", "combatDamage", "criticalRate", "experience"]
function labyrinthUpgrades(info) {
  if (!info || typeof info !== "object") return undefined
  const out = {}
  for (const k of LABYRINTH_UPGRADE_KEYS) {
    const v = info[`labyrinth${k[0].toUpperCase()}${k.slice(1)}Level`]
    if (v != null && Number.isFinite(Number(v))) out[k] = nonNeg(v)
  }
  return Object.keys(out).length ? out : undefined
}

const pascal = t => String(t || "").split("_").filter(Boolean).map(x => x[0].toUpperCase() + x.slice(1)).join("")
function parseWearable(v) {
  const parts = String(v || "").split("::")
  return parts.length >= 4 && parts[2] ? { itemHrid: parts[2], enhancementLevel: nonNeg(parts[3]) } : null
}

/**
 * Reads the game's loadouts (as the userscript's page snapshot sends them) into config parts:
 * equipment with the highest owned enhancement unless the loadout uses exact levels, abilities at the
 * learned level, triggers (the character's own where the loadout has no trigger config).
 */
function loadoutReader(m, owned, levels, globalTriggers) {
  const maps = m.$e
  const maxEnh = new Map()
  for (const o of owned || []) maxEnh.set(o.itemHrid, Math.max(maxEnh.get(o.itemHrid) ?? -1, o.enhancementLevel))
  const triggersOf = (own, hrids) => {
    // a loadout with its own trigger config: an ability / consumable missing from it has no conditions
    const custom = own && typeof own === "object" && Object.keys(own).length > 0
    const out = {}
    for (const h of hrids) {
      if (!h) continue
      if (custom) out[h] = has(own, h) ? normalizeConditions(m, list(own[h])) : []
      else if (globalTriggers?.[h]) out[h] = globalTriggers[h]
    }
    return out
  }
  const config = (l, skipSlots = []) => {
    const equipment = Object.fromEntries(SLOT_KEYS.map(k => [k, { itemHrid: "", enhancementLevel: 0 }]))
    for (const [loc, v] of Object.entries(l.wearableMap || {})) {
      const w = parseWearable(v)
      const slot = slotOf(maps, loc)
      if (!w || !slot || skipSlots.includes(slot)) continue
      equipment[slot] = { itemHrid: w.itemHrid, enhancementLevel: l.useExactEnhancement || !maxEnh.has(w.itemHrid) ? w.enhancementLevel : maxEnh.get(w.itemHrid) }
    }
    const abilities = Array.from({ length: ABILITY_SLOTS }, (_, i) => {
      const h = alias(l.abilityMap?.[i + 1] ?? l.abilityMap?.[String(i + 1)] ?? "")
      return { abilityHrid: h, level: h ? levels[h] || 1 : 1 }
    })
    return { equipment, abilities, triggerMap: triggersOf(l.abilityCombatTriggersMap, abilities.map(a => a.abilityHrid)) }
  }
  return { config, triggersOf }
}

/**
 * The character's combat loadouts, in the game's order, for the character dialog's "套用配装":
 * { id, name, isDefault, equipment, abilities, triggerMap, food, drinks, talismans }. Older userscripts
 * send no consumables / talismans: those keys are left out then, and applying keeps the current ones.
 */
function combatLoadouts(m, st, owned, levels, globalTriggers, library) {
  if (!Array.isArray(st?.loadouts)) return undefined
  const read = loadoutReader(m, owned, levels, globalTriggers)
  return st.loadouts.filter(l => l && typeof l === "object")
    .sort((a, b) => num(a.ordinal, 0) - num(b.ordinal, 0) || Number(a.id) - Number(b.id))
    .map(l => {
      const out = { id: Number(l.id), name: String(l.name || ""), isDefault: !!l.isDefault, ...read.config(l) }
      const three = v => [0, 1, 2].map(i => String(v[i] || ""))
      if (l.foodItemHrids) out.food = three(l.foodItemHrids)
      if (l.drinkItemHrids) out.drinks = three(l.drinkItemHrids)
      Object.assign(out.triggerMap, read.triggersOf(l.consumableCombatTriggersMap, [...(out.food || []), ...(out.drinks || [])]))
      if (l.talismanIdMap) out.talismans = Array.from({ length: TALISMAN_SLOTS }, (_, i) => {
        const id = Number(l.talismanIdMap[i + 1]) || 0
        return (id && (library || []).find(x => Number(x.id) === id)) || null
      })
      return out
    })
}

/**
 * Labyrinth settings of the logged-in character (the userscript's snapshot of the page state, as
 * the labyrinth calculator reads it): per labyrinth monster the loadout set for that room type
 * (equipment with the highest owned enhancement unless the loadout uses exact levels, abilities,
 * triggers) and the level setting; the combat level and the selected combat crates.
 */
function labyrinthFromState(m, st, owned, levels, globalTriggers, e, skillLevels) {
  const maps = m.$e
  if (!st || typeof st !== "object") return undefined
  // task badges do nothing in the labyrinth
  const config = l => loadoutReader(m, owned, levels, globalTriggers).config(l, ["trinket"])
  const loadouts = list(st.loadouts).filter(l => l && typeof l === "object").sort((a, b) => Number(a.id) - Number(b.id))
  const setting = st.setting && typeof st.setting === "object" ? st.setting : {}
  const monsters = {}
  for (const mon of Object.values(maps.combatMonsterDetailMap || {})) {
    if (!mon.isLabyrinthMonster) continue
    const key = pascal(mon.hrid.split("/").pop())
    const id = Number(setting[`labyrinthLoadout${key}`] || 0)
    let l = loadouts.find(x => Number(x.id) === id)
    const source = l ? "room" : loadouts.length ? "fallback" : "missing"
    if (!l) l = loadouts[0]
    const skip = Number(setting[`labyrinthSkip${key}`])
    monsters[mon.hrid] = { loadoutId: l ? Number(l.id) : 0, loadoutName: l?.name || "", source, skip: Number.isFinite(skip) ? Math.floor(skip) : null, ...(l ? config(l) : {}) }
  }
  const c = st.crates || {}
  const pick = (a, b) => String(a || b || "")
  const coffee = pick(c.coffee, setting.labyrinthCoffeeCrateHrid)
  const food = pick(c.food, setting.labyrinthFoodCrateHrid)
  const tea = pick(c.tea, setting.labyrinthTeaCrateHrid)
  const crates = [coffee, food].filter(Boolean)
  if (!crates.length && /coffee_crate|food_crate/.test(tea)) crates.push(tea)
  // the game's combat level; the formula from the skill levels as the last resort
  let combatLevel = Number(st.combatLevel) || 0
  if (!combatLevel) for (const f of list(e?.characterSkills)) if (f?.skillHrid === "/skills/combat") combatLevel = Number(f.level) || 0
  if (!combatLevel) combatLevel = Number(e?.combatUnit?.combatDetails?.combatLevel) || Number(e?.combatUnit?.combatLevel) || Number(e?.character?.combatLevel) || 0
  if (!combatLevel) combatLevel = Math.floor(combatLevelOf(skillLevels))
  return { combatLevel, crates: crates.filter(h => maps.labyrinthCrateDetailMap?.[h]), monsters, capturedAt: Date.now() }
}

function normalizeLabyrinthUpgrades(v) {
  const out = {}
  for (const k of LABYRINTH_UPGRADE_KEYS) out[k] = Math.min(12, nonNeg(v?.[k]))
  return out
}

/** `O0` / `H0` */
function triggerMapOf(m, e) {
  const out = {}
  for (const map of [e?.consumableCombatTriggersMap, e?.abilityCombatTriggersMap])
    if (map && typeof map === "object" && !Array.isArray(map))
      for (const [k, v] of Object.entries(map)) {
        const h = String(k || "").trim()
        if (h) out[h] = normalizeConditions(m, list(v))
      }
  return out
}

/** `xl` */
function houseRooms(e, base) {
  if (!has(e, "characterHouseRoomMap") && !has(e, "houseRooms")) return undefined
  const src = e.characterHouseRoomMap && typeof e.characterHouseRoomMap === "object" ? e.characterHouseRoomMap : e.houseRooms && typeof e.houseRooms === "object" ? e.houseRooms : {}
  const out = base?.houseRooms && typeof base.houseRooms === "object" ? clone(base.houseRooms) : {}
  for (const k of Object.keys(out)) out[k] = 0
  for (const [k, a] of Object.entries(src)) {
    const h = String(a?.houseRoomHrid || a?.roomHrid || a?.hrid || k || "").trim()
    if (h) out[h] = Math.max(0, Math.floor(num(a?.level ?? a, 0)))
  }
  return out
}

/** `Bl` */
function achievements(e) {
  if (!has(e, "characterAchievements") && !has(e, "achievements")) return undefined
  const done = a => a === true || a?.isCompleted === true || a?.completed === true
  if (Array.isArray(e.characterAchievements)) {
    const r = {}
    for (const n of e.characterAchievements) {
      const h = String(n?.achievementHrid || "").trim()
      if (h && n?.isCompleted === true) r[h] = true
    }
    return r
  }
  const src = e.characterAchievements && typeof e.characterAchievements === "object" ? e.characterAchievements : e.achievements && typeof e.achievements === "object" ? e.achievements : null
  if (!src) return {}
  const entries = Object.entries(src)
  if (src === e.achievements && entries.every(([k]) => String(k || "").trim().startsWith("/achievements/"))) return clone(src)
  const r = {}
  for (const [k, a] of entries) {
    const h = String(a?.achievementHrid || a?.hrid || k || "").trim()
    if (h && done(a)) r[h] = true
  }
  return r
}

/** A character's own guild buff levels: { hrid: level } from whichever field carries them, or null. */
function personalGuildLevels(e) {
  const out = {}
  let found = false
  const take = (h, v) => {
    h = String(h || "").trim()
    if (!h.startsWith("/guild_buffs/")) return
    const l = Math.floor(num(v?.level ?? v, NaN))
    if (Number.isFinite(l)) { out[h] = Math.max(out[h] || 0, l); found = true }
  }
  // the known field first, then any guild-named field of the profile (teammates' shared profiles)
  const fields = [e?.characterGuildBuffMap]
  for (const src of [e, e?.sharableCharacter]) if (src && typeof src === "object") for (const [k, v] of Object.entries(src)) if (/guild/i.test(k) && !/building/i.test(k) && v !== e?.characterGuildBuffMap) fields.push(v)
  // { hrid: level }, { hrid: { level } }, [{ guildBuffHrid, level }], or one of those a few levels down
  const scan = (f, depth) => {
    if (!f || typeof f !== "object" || depth > 3) return
    for (const [k, v] of Object.entries(f)) {
      const h = String(v?.guildBuffHrid || v?.hrid || k)
      if (h.startsWith("/guild_buffs/")) take(h, v)
      else if (v && typeof v === "object") scan(v, depth + 1)
    }
  }
  for (const f of fields) scan(f, 0)
  return found ? out : null
}

/** `Il`: a member's combat guild buff levels, capped by the guild's shrines when known
 *  (only the logged-in character sees them; a teammate's profile shows just their own levels). */
function guildBuffs(maps, e) {
  const lv = personalGuildLevels(e)
  if (!lv) return has(e, "characterGuildBuffMap") && has(e, "guildBuildingLevelMap") ? normalizeGuildBuffs(maps, {}) : undefined
  const b = has(e, "guildBuildingLevelMap") && e.guildBuildingLevelMap && typeof e.guildBuildingLevelMap === "object" ? e.guildBuildingLevelMap : null
  const out = {}
  for (const h of combatGuildBuffs(maps)) {
    const f = b ? b[maps.guildBuffDetailMap[h].shrineHrid] : null
    const shrine = b ? Math.max(0, Math.floor(num(f?.level ?? f, 0))) : Infinity
    out[h] = Math.min(lv[h] || 0, shrine, guildBuffMaxLevel(maps, h))
  }
  return normalizeGuildBuffs(maps, out)
}

/** Levels of the guild's shrines per combat buff: a member's buff level can't go above them. */
function guildBuffCaps(maps, e) {
  if (!has(e, "guildBuildingLevelMap")) return undefined
  const b = e.guildBuildingLevelMap && typeof e.guildBuildingLevelMap === "object" ? e.guildBuildingLevelMap : {}
  return Object.fromEntries(combatGuildBuffs(maps).map(h => {
    const f = b[maps.guildBuffDetailMap[h].shrineHrid]
    return [h, Math.min(Math.max(0, Math.floor(num(f?.level ?? f, 0))), guildBuffMaxLevel(maps, h))]
  }))
}

/** `qr`: normalize a config against a base config. */
function normalizePlayer(m, e, base) {
  const maps = m.$e
  const n = clone(base)
  const i = e && typeof e === "object" ? e : {}
  const a = clone(n)
  a.id = String(i.id || n.id)
  a.name = String(i.name || n.name || `Player ${a.id}`)
  a.selected = i.selected == null ? n.selected : !!i.selected
  for (const f of LEVEL_KEYS) a.levels[f] = Math.max(1, Math.floor(num(i.levels?.[f], n.levels[f] || 1)))
  for (const f of SLOT_KEYS) {
    const d = i.equipment?.[f] ?? {}
    a.equipment[f] = { itemHrid: String(d.itemHrid || ""), enhancementLevel: nonNeg(d.enhancementLevel) }
  }
  a.food = [0, 1, 2].map(f => String(i.food?.[f] || ""))
  a.drinks = [0, 1, 2].map(f => String(i.drinks?.[f] || ""))
  a.abilities = [0, 1, 2, 3, 4].map(f => {
    const d = i.abilities?.[f] ?? {}
    return { abilityHrid: alias(d.abilityHrid || d.ability || ""), level: Math.max(1, Math.floor(num(d.level, 1))) }
  })
  a.abilityLevelMap = {}
  for (const [f, d] of Object.entries(i.abilityLevelMap && typeof i.abilityLevelMap === "object" ? i.abilityLevelMap : {})) {
    const h = alias(f)
    if (h && maps.abilityDetailMap?.[h]) a.abilityLevelMap[h] = Math.max(1, Math.floor(num(d, 1)))
  }
  for (const f of a.abilities) if (f.abilityHrid) a.abilityLevelMap[f.abilityHrid] = f.level
  const tm = i.triggerMap ?? n.triggerMap ?? {}
  a.triggerMap = Object.fromEntries(Object.entries(tm && typeof tm === "object" ? tm : {}).filter(([k]) => k).map(([k, v]) => [k, normalizeConditions(m, v)]))
  a.houseRooms = i.houseRooms && typeof i.houseRooms === "object" ? clone(i.houseRooms) : clone(n.houseRooms)
  a.guildBuffs = normalizeGuildBuffs(maps, i.guildBuffs, n.guildBuffs)
  const caps = i.guildBuffCaps ?? n.guildBuffCaps
  if (caps && typeof caps === "object") a.guildBuffCaps = normalizeGuildBuffs(maps, caps)
  else delete a.guildBuffCaps
  a.achievements = has(i, "achievements") ? (i.achievements && typeof i.achievements === "object" ? clone(i.achievements) : {}) : clone(n.achievements ?? {})
  const lu = i.labyrinthUpgrades ?? n.labyrinthUpgrades
  if (lu && typeof lu === "object") a.labyrinthUpgrades = normalizeLabyrinthUpgrades(lu)
  const owned = i.ownedEquipment ?? n.ownedEquipment
  if (Array.isArray(owned)) a.ownedEquipment = clone(owned)
  const lab = i.labyrinth ?? n.labyrinth
  if (lab && typeof lab === "object") a.labyrinth = clone(lab)
  const ls = i.loadouts ?? n.loadouts
  if (Array.isArray(ls)) a.loadouts = clone(ls)
  const tl = i.talismans ?? n.talismans
  a.talismans = Array.from({ length: TALISMAN_SLOTS }, (_, k) => (Array.isArray(tl) && tl[k] ? talismanEntry(tl[k]) : null))
  const lib = i.talismanLibrary ?? n.talismanLibrary
  if (Array.isArray(lib)) a.talismanLibrary = lib.map(talismanEntry).filter(Boolean)
  else delete a.talismanLibrary
  return a
}

/** `q0`: the logged-in character (init_character_data). */
function fromCurrentCharacter(m, e, base) {
  const maps = m.$e
  const p = {
    id: base.id,
    name: String(e?.character?.name || base.name),
    levels: Object.fromEntries(LEVEL_KEYS.map(k => [k, 1])),
    equipment: equipmentFromItems(maps, e?.characterItems),
    food: combatSlots(e?.actionTypeFoodSlotsMap),
    drinks: combatSlots(e?.actionTypeDrinkSlotsMap),
    abilities: equippedAbilities(maps, e?.combatUnit?.combatAbilities),
    abilityLevelMap: abilityLevels(maps, e?.characterAbilities, e?.characterAbilityMap, e?.abilityMap, e?.combatAbilityMap, e?.combatUnit?.combatAbilities),
  }
  for (const f of list(e?.characterSkills)) {
    const k = skillKey(f?.skillHrid)
    if (k) p.levels[k] = Math.max(1, Math.floor(num(f?.level, 1)))
    if (k && Number.isFinite(Number(f?.experience))) (p.experience ||= {})[k] = Number(f.experience)
  }
  if (has(e, "consumableCombatTriggersMap") || has(e, "abilityCombatTriggersMap")) p.triggerMap = triggerMapOf(m, e)
  const h = houseRooms(e, base)
  if (h !== undefined) p.houseRooms = h
  const a = achievements(e)
  if (a !== undefined) p.achievements = a
  const g = guildBuffs(maps, e)
  if (g !== undefined) p.guildBuffs = g
  const gc = guildBuffCaps(maps, e)
  if (gc !== undefined) p.guildBuffCaps = gc
  const lu = labyrinthUpgrades(e?.characterInfo)
  if (lu !== undefined) p.labyrinthUpgrades = lu
  if (has(e, "characterItems")) p.ownedEquipment = ownedEquipment(maps, e.characterItems)
  const tl = talismansFrom(e)
  if (tl) {
    p.talismans = tl.slotted
    p.talismanLibrary = tl.library
  }
  const lab = labyrinthFromState(m, e?.labyrinthState, p.ownedEquipment, p.abilityLevelMap, p.triggerMap, e, p.levels)
  if (lab) p.labyrinth = lab
  const ls = combatLoadouts(m, e?.labyrinthState, p.ownedEquipment, p.abilityLevelMap, p.triggerMap, p.talismanLibrary)
  if (ls) p.loadouts = ls
  return { ...normalizePlayer(m, p, base), talismansFromGame: !!tl }
}

/** `w0`: loadouts of a shared profile, most combat-relevant first. */
function loadouts(e) {
  const out = []
  const add = i => {
    if (i && typeof i === "object" && !out.includes(i)) out.push(i)
  }
  add(e?.currentCombatLoadout)
  add(e?.combatLoadout)
  add(e?.currentLoadout)
  add(e?.loadout)
  const score = i => (String(i?.actionTypeHrid || "") === COMBAT ? 8 : 0) + (i?.isDefault === true ? 4 : 0)
    + (Array.isArray(i?.foodItemHrids) ? 2 : 0) + (Array.isArray(i?.drinkItemHrids) ? 2 : 0)
    + (i?.consumableCombatTriggersMap && typeof i.consumableCombatTriggersMap === "object" ? 1 : 0)
    + (i?.abilityCombatTriggersMap && typeof i.abilityCombatTriggersMap === "object" ? 1 : 0)
  const map = e?.characterLoadoutMap && typeof e.characterLoadoutMap === "object"
    ? Object.values(e.characterLoadoutMap).filter(i => i && typeof i === "object").sort((a, b) => score(b) - score(a))
    : []
  for (const i of map) add(i)
  add(e)
  return out
}

/** `R0` / `k0` */
function sharedConsumables(maps, ls, kind) {
  const field = kind === "food" ? "foodItemHrids" : "drinkItemHrids"
  const cat = kind === "food" ? "/item_categories/food" : "/item_categories/drink"
  const alt = kind === "food" ? "foodHrids" : "drinkHrids"
  const byCat = v => {
    if (!Array.isArray(v)) return null
    const r = v.map(n => String(n?.itemHrid || n?.hrid || "").trim()).filter(h => h && maps.itemDetailMap?.[h]?.categoryHrid === cat).slice(0, 3)
    return r.length ? [0, 1, 2].map(i => String(r[i] || "")) : null
  }
  for (const o of ls)
    for (const f of [o => (Array.isArray(o?.[field]) ? o[field] : null), o => (Array.isArray(o?.combatConsumables?.[field]) ? o.combatConsumables[field] : null), o => byCat(o?.combatConsumables), o => (Array.isArray(o?.[alt]) ? o[alt] : null)]) {
      const v = f(o)
      if (v != null) return [0, 1, 2].map(i => String(v[i] || ""))
    }
  return ["", "", ""]
}

/** `$0` / `z0` */
function sharedTriggerMap(m, ls) {
  const out = {}
  let found = false
  for (let l = ls.length - 1; l >= 0; l--) {
    const c = ls[l]
    for (const d of [c?.consumableCombatTriggersMap, c?.abilityCombatTriggersMap, c?.triggerMap, c?.combatConsumables?.consumableCombatTriggersMap, c?.combatAbilities?.abilityCombatTriggersMap]) {
      if (!d || typeof d !== "object" || Array.isArray(d)) continue
      found = true
      for (const [k, v] of Object.entries(d)) {
        const h = String(k || "").trim()
        if (h) out[h] = normalizeConditions(m, list(v))
      }
    }
  }
  return found ? out : undefined
}

/** `U0`: a teammate's shared profile (profile_shared / partyInfo.sharableCharacterMap). */
function fromSharedProfile(m, payload, base) {
  const maps = m.$e
  const e = payload?.profile && typeof payload.profile === "object" && payload.profile.sharableCharacter ? payload.profile : payload
  const ls = loadouts(e)
  const p = {
    id: base.id,
    name: String(e?.sharableCharacter?.name || e?.name || base.name || `Player ${base.id}`),
    levels: Object.fromEntries(LEVEL_KEYS.map(k => [k, 1])),
    equipment: {},
    food: sharedConsumables(maps, ls, "food"),
    drinks: sharedConsumables(maps, ls, "drink"),
    abilities: equippedAbilities(maps, e?.equippedAbilities),
    abilityLevelMap: abilityLevels(maps, e?.characterAbilities, e?.characterAbilityMap, e?.abilityMap, e?.combatAbilityMap, e?.equippedAbilities),
  }
  for (const f of list(e?.characterSkills)) {
    const k = skillKey(f?.skillHrid)
    if (k) p.levels[k] = Math.max(1, Math.floor(num(f?.level, 1)))
    if (k && Number.isFinite(Number(f?.experience))) (p.experience ||= {})[k] = Number(f.experience)
  }
  for (const w of Object.values(e?.wearableItemMap && typeof e.wearableItemMap === "object" ? e.wearableItemMap : {})) {
    const it = w?.currentItem && typeof w.currentItem === "object" ? w.currentItem : w
    const loc = String(it?.itemLocationHrid || "").trim()
    const hrid = String(it?.itemHrid || "").trim()
    if (!loc || !hrid) continue
    const s = slotOf(maps, loc)
    if (s) p.equipment[s] = { itemHrid: hrid, enhancementLevel: nonNeg(it?.enhancementLevel) }
  }
  const tm = sharedTriggerMap(m, ls)
  if (tm !== undefined) p.triggerMap = tm
  const tl = talismansFrom(e)
  if (tl && tl.slotted.some(Boolean)) p.talismans = tl.slotted
  const h = houseRooms(e, base)
  if (h !== undefined) p.houseRooms = h
  const a = achievements(e)
  if (a !== undefined) p.achievements = a
  const g = guildBuffs(maps, e)
  if (g !== undefined) p.guildBuffs = g
  const gc = guildBuffCaps(maps, e)
  if (gc !== undefined) p.guildBuffCaps = gc
  return { ...normalizePlayer(m, p, base), talismansFromGame: !!(tl && tl.slotted.some(Boolean)) }
}

/** `hu` for the two bridge formats. */
export function importMember(m, payload, base) {
  const e = payload?.profile && typeof payload.profile === "object" && payload.profile.sharableCharacter ? payload.profile : payload
  if (e?.sharableCharacter && Array.isArray(e.characterSkills)) return fromSharedProfile(m, payload, base)
  if (e?.character && typeof e.character === "object" && Array.isArray(e.characterSkills)) return fromCurrentCharacter(m, e, base)
  throw new Error(t("无法识别的角色数据格式"))
}

/**
 * One pasted character. Ours: { format: "mwi-fastsim-character", name, payload } from the button our userscript
 * adds to the game's profile window (payload = the shared profile, read like a teammate's).
 * Or the older combat simulators' export format (also what MWITools copies):
 * { player: { attackLevel, …, equipment: [{ itemLocationHrid, itemHrid, enhancementLevel }] }, food, drinks,
 *   abilities: [{ abilityHrid, level }], triggerMap, houseRooms, achievements }.
 * which has no name and no guild buffs. Returns { player, dropped }: `dropped` = hrids this game data doesn't know.
 */
export function importExported(m, text) {
  const maps = m.$e
  let e = text
  if (typeof e === "string") {
    try {
      e = JSON.parse(e)
    } catch {
      throw new Error(t("内容不是完整的 JSON，请重新复制全部内容"))
    }
  }
  if (e?.format === "mwi-fastsim-character") {
    const { talismansFromGame, ...player } = importMember(m, e.payload, emptyPlayer(1, maps))
    return { player, dropped: [] }
  }
  if (!e?.player || typeof e.player !== "object" || !Array.isArray(e.player.equipment)) throw new Error(t("无法识别的角色数据格式"))
  const base = emptyPlayer(1, maps)
  const dropped = []
  const known = (map, h) => {
    if (h && !has(map, h)) dropped.push(h)
    return !!h && has(map, h)
  }
  const p = { levels: {}, equipment: {}, food: [], drinks: [], triggerMap: {}, achievements: {} }
  for (const k of LEVEL_KEYS) p.levels[k] = num(e.player[`${k}Level`] ?? (k === "melee" ? e.player.powerLevel : undefined), 1)
  for (const it of e.player.equipment) {
    const s = slotOf(maps, it?.itemLocationHrid)
    const h = String(it?.itemHrid || "")
    if (s && known(maps.itemDetailMap, h)) p.equipment[s] = { itemHrid: h, enhancementLevel: nonNeg(it.enhancementLevel) }
  }
  for (const k of ["food", "drinks"]) p[k] = list(e[k]?.[COMBAT]).slice(0, 3).map(x => String(x?.itemHrid || "")).map(h => (known(maps.itemDetailMap, h) ? h : ""))
  p.abilities = equippedAbilities(maps, list(e.abilities).filter(a => known(maps.abilityDetailMap, alias(a?.abilityHrid))))
  for (const [k, v] of Object.entries(e.triggerMap && typeof e.triggerMap === "object" ? e.triggerMap : {})) {
    const h = alias(k)
    // null = no triggers of its own: the game's default
    if (Array.isArray(v) && (has(maps.itemDetailMap, h) || has(maps.abilityDetailMap, h))) p.triggerMap[h] = v
  }
  const rooms = houseRooms(e, base)
  if (rooms) p.houseRooms = Object.fromEntries(Object.entries(rooms).filter(([h]) => has(maps.houseRoomDetailMap, h)))
  for (const [h, v] of Object.entries(achievements(e) || {})) if (v) p.achievements[h] = true
  return { player: normalizePlayer(m, p, base), dropped: [...new Set(dropped)] }
}

/**
 * The team envelope (members[] from the game page) -> player configs, like the site's
 * "从插件导入": members in party order, ids 1..5, all selected.
 */
export function importTeam(m, envelope) {
  const members = Array.isArray(envelope?.members) && envelope.members.length
    ? envelope.members
    : envelope?.currentCharacter ? [{ payload: envelope.currentCharacter, characterName: "" }] : []
  const players = []
  const problems = []
  members.slice(0, 5).forEach((mem, i) => {
    const base = emptyPlayer(i + 1, m.$e)
    try {
      const p = importMember(m, mem.payload || {}, base)
      p.selected = true
      if (mem.characterName) p.name = mem.characterName
      p.source = mem.isCurrent ? "current" : "shared"
      players.push(p)
    } catch (e) {
      problems.push(`${mem.characterName || t("队员{n}", { n: i + 1 })}: ${e.message}`)
    }
  })
  return { players, missing: envelope?.missingMembers || [], problems }
}
