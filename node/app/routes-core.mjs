// Request handling shared by the local server (server.mjs) and the browser build
// (web/src/local/api.js). `st` is the engine context: { m, book, ev }.
import { profit } from "./metrics.mjs"
import { seedList, SPREAD_KEYS, spread } from "./evaluator.mjs"
import { importExported, importTeam } from "./import.mjs"
import { memberPool, presets } from "./skill-pools.mjs"
import { zh } from "./i18n.mjs"
import { SEP, t, tk } from "./lang.mjs"
import { optimizeSkills } from "./opt-skills.mjs"
import { optimizeConsumables } from "./opt-consumables.mjs"
import { adviseUpgrades } from "./opt-upgrades.mjs"
import { planGoal } from "./opt-goal.mjs"
import { recommendZones, runQueue } from "./opt-zones.mjs"
import { optimizeLabyrinth } from "./opt-labyrinth.mjs"
import { gearCost } from "./gear-cost.mjs"
import { statValue } from "./opt-statvalue.mjs"
import { scrollValue } from "./opt-scrolls.mjs"
import { planTalisman } from "./opt-talisman.mjs"
import { BUILDS, rankCompositions } from "./opt-comp.mjs"
import { EMPTY_IRONCOW_TEAM, IRONCOW_JOBS, ironcowRoutes } from "./ironcow/jobs.mjs"
import { countRuns } from "./job-progress.mjs"

export { BUILDS, EMPTY_IRONCOW_TEAM, gearCost, ironcowRoutes }

export const JOB_TYPES = {
  skills: { title: tk("整队技能与触发优化"), run: optimizeSkills },
  consumables: { title: tk("药水触发优化"), run: optimizeConsumables },
  upgrades: { title: tk("整队提升规划"), run: adviseUpgrades },
  goal: { title: tk("目标区域提升"), run: planGoal },
  zones: { title: tk("刷图推荐"), run: recommendZones },
  queue: { title: tk("批量队列"), run: runQueue },
  labyrinth: { title: tk("迷宫配置推荐"), run: optimizeLabyrinth },
  statvalue: { title: tk("属性价值"), run: statValue },
  scrolls: { title: tk("卷轴价值"), run: scrollValue },
  talisman: { title: tk("符石洗练"), run: planTalisman },
  comp: { title: tk("配队排行"), run: rankCompositions },
  ...IRONCOW_JOBS,
}

export function targetOf(s = {}) {
  if (s.mode === "labyrinth") return { kind: "labyrinth", labyrinthHrid: s.labyrinthHrid, roomLevel: Number(s.roomLevel || 100), crates: [] }
  return { kind: "zone", zoneHrid: s.useDungeon ? s.dungeonHrid : s.zoneHrid, difficultyTier: Number(s.difficultyTier || 0) }
}

export function selectedMembers(team, ids) {
  const want = (ids?.length ? ids : team.selected || []).map(String)
  return want.map(id => team.members.find(p => String(p.id) === id)).filter(Boolean)
}

/** First group (multi-monster) zone, for when no target has been chosen yet. */
export function defaultZone(m) {
  return Object.values(m.$e.actionDetailMap)
    .filter(a => a.type === "/action_types/combat" && !a.combatZoneInfo?.isDungeon && Number(a.combatZoneInfo?.fightInfo?.randomSpawnInfo?.maxSpawnCount || 0) > 1)
    .sort((a, b) => (a.sortIndex ?? 0) - (b.sortIndex ?? 0))[0]?.hrid
}

/** Team from the combat-sim site's "simulator" store (userscript "同步" on the site). */
export function teamFromSite(body) {
  const players = (body.store?.players || []).filter(pl => Object.values(pl.equipment || {}).some(e => e?.itemHrid))
  return {
    members: players,
    selected: players.filter(pl => pl.selected).map(pl => String(pl.id)),
    settings: body.store?.simulationSettings || {},
    syncedAt: Date.now(),
  }
}

/** Team from the game page's envelope (current character + teammates' shared profiles). */
export function teamFromGame(m, envelope, prev) {
  const { players, missing, problems } = importTeam(m, envelope)
  // Belt and talismans set by hand (test-server preview) survive a sync from a game without them:
  // a member whose data has no talismans keeps the previous belt / talismans of the same name.
  for (const pl of players) {
    const old = (prev?.members || []).find(o => o.name === pl.name)
    if (!pl.talismansFromGame && old && !pl.equipment?.belt?.itemHrid) {
      if (old.equipment?.belt?.itemHrid) pl.equipment.belt = { ...old.equipment.belt }
      if (Array.isArray(old.talismans)) pl.talismans = JSON.parse(JSON.stringify(old.talismans))
      if (Array.isArray(old.talismanLibrary) && !pl.talismanLibrary) pl.talismanLibrary = JSON.parse(JSON.stringify(old.talismanLibrary))
    }
    delete pl.talismansFromGame
  }
  if (!players.length) throw new Error(t("没有可导入的角色") + (problems.length ? t("：") + problems.join(SEP()) : ""))
  const team = {
    members: players,
    selected: players.map(pl => String(pl.id)),
    settings: prev?.sample ? {} : prev?.settings || {},
    syncedAt: Date.now(),
    source: "game",
    missing,
    problems,
  }
  return { team, reply: { ok: true, members: players.length, names: players.map(pl => pl.name), missing, problems } }
}

export function skillPools(m, body) {
  return (body.members || []).map(c => {
    const mp = memberPool(m, c)
    return { ...mp, pool: mp.pool.map(a => ({ ...a, name: zh(m.$e, a.hrid), presets: presets(m, a.hrid).map(x => ({ label: x.label, checked: x.checked })) })) }
  })
}

/** Dungeon runs over all seeds: completed / failed counts and the completed runs' shortest / longest / average time (ns);
 *  null outside dungeons or before the engine reported max / total times. */
function dungeonTimes(results) {
  if (!results[0]?.isDungeon || results[0].maxDungeonTime === undefined) return null
  let n = 0, failed = 0, total = 0, min = Infinity, max = 0
  for (const r of results) {
    failed += Number(r.dungeonsFailed || 0)
    const c = Number(r.dungeonsCompleted || 0)
    if (!c) continue
    n += c
    total += Number(r.totalDungeonTime || 0)
    min = Math.min(min, Number(r.minDungenonTime))
    max = Math.max(max, Number(r.maxDungeonTime))
  }
  return n ? { completed: n, failed, min, max, avg: total / n } : { completed: 0, failed }
}

/** /api/simulate: mean metrics over seeds + the first run's detail. */
export async function simulate(st, body) {
  const { members, target, hours = 24, seeds = 4, extra } = body
  const list = seedList(Number(body.seedBase || 20260923), seeds)
  const runs = await Promise.all(list.map((seed, i) => st.ev.runOnce(members, target, { hours, seed, extra, detail: i === 0, keep: true })))
  const per = runs.map(r => r.metrics)
  const avg = get => per.reduce((a, x) => a + get(x), 0) / per.length
  const first = runs[0].result
  return {
    mean: {
      xpPerHour: avg(x => x.xpPerHour),
      profitPerHour: avg(x => x.profitPerHour),
      profitMidpointPerHour: avg(x => x.profitMidpointPerHour),
      deathsPerHour: avg(x => x.deathsPerHour),
      encountersPerHour: avg(x => x.encountersPerHour),
      players: members.map((_, i) => Object.fromEntries(Object.keys(per[0].players[i]).map(k => [k, avg(x => x.players[i][k])]))),
      ci: spread(per, SPREAD_KEYS),
      dungeonTimes: dungeonTimes(runs.map(r => r.result)),
    },
    detail: {
      result: first,
      players: members.map((_, i) => profit(st.book, first, `player${i + 1}`, { dropMode: "bid", consumableMode: "ask" })),
    },
  }
}

/** /api/jobs* routes; returns undefined when the path is not a jobs route. */
export function jobRoutes(jobs, st, method, p, body) {
  if (p === "/api/jobs" && method === "GET") return jobs.list()
  if (p === "/api/jobs" && method === "POST") {
    const jt = JOB_TYPES[body.type]
    if (!jt) throw new Error(`unknown job type ${body.type}`)
    // prices pinned at the start: the market refresh replaces `st.book`, and a job's comparisons
    // must not mix two price lists. The job's own engine handle counts its simulated hours (progress).
    const j = jobs.start(body.type, body.title || jt.title, body.params, (params, a) => {
      const ev = Object.create(st.ev, { ctx: { value: { ...st.ev.ctx, rust: countRuns(st.ev.ctx.rust, a.work) } } })
      return jt.run(ev, params, a)
    })
    return { id: j.id }
  }
  const jm = /^\/api\/jobs\/(\w+)(\/cancel)?$/.exec(p)
  if (!jm) return undefined
  if (method === "GET") {
    const j = jobs.get(jm[1])
    if (!j) throw new Error("no such job")
    const { controller, ...rest } = j
    return rest
  }
  if (method === "POST" && jm[2]) return { ok: jobs.cancel(jm[1]) }
  if (method === "DELETE") return { ok: jobs.remove(jm[1]) }
  return undefined
}

// ------------------------------------------------------------------ character roster
// Imports (game page / sim site) no longer replace the team: every imported character goes into the
// roster (its last ROSTER_KEEP configs), and the imported party waits as `pending` until the user
// chooses to use it. Only an empty (or sample) team takes an import right away.
// Roster shape: { chars: { [lower-case name]: { name, updatedAt, configs: [{ at, source, config }] } }, pending }
// source: "game" | "site" | "paste" (one character's exported JSON) | "edit" (saved on the Team page / applied optimizer result) | "team" (seeded from the old team)
export const ROSTER_KEEP = 5

const sortKeys = v => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])])) : v)
/** A member config without what only places it in a team (id, selected), for comparing. */
function configKey(c) {
  const { id, selected, ...rest } = c || {}
  return JSON.stringify(sortKeys(rest))
}
const nameKey = m => String(m?.name || "").trim().toLowerCase()

export function recordRoster(roster, members, source, at = Date.now()) {
  const r = roster?.chars ? roster : { chars: {}, pending: roster?.pending ?? null }
  for (const m of members || []) {
    const k = nameKey(m)
    if (!k) continue
    const cfg = JSON.parse(JSON.stringify(m))
    delete cfg.selected
    const c = (r.chars[k] ||= { name: String(m.name).trim(), configs: [] })
    c.name = String(m.name).trim()
    const key = configKey(cfg)
    // the same config again moves to the top with the new time
    c.configs = [{ at, source, config: cfg }, ...c.configs.filter(x => configKey(x.config) !== key)].slice(0, ROSTER_KEEP)
    c.updatedAt = at
  }
  return r
}

/** Whether the team's party already is exactly the imported party (same names, same configs). */
function sameParty(team, imported) {
  const a = selectedMembers(team), b = selectedMembers(imported)
  if (a.length !== b.length) return false
  const key = list => list.map(m => `${nameKey(m)}\u0000${configKey(m)}`).sort().join("\u0001")
  return key(a) === key(b)
}

/** An import from the game / sim site: into the roster, and pending unless the team is empty. */
export function receiveImport(roster, team, imported, source) {
  const r = recordRoster(roster, imported.members, source, imported.syncedAt || Date.now())
  if (!team?.members?.length || team.sample) {
    r.pending = null
    return { roster: r, team: imported, applied: true }
  }
  r.pending = sameParty(team, imported) ? null : { at: imported.syncedAt || Date.now(), source, team: imported }
  return { roster: r, team: null, applied: false, same: !r.pending }
}

/** The roster, seeded from the team the first time (data kept before the roster existed). */
function rosterOf(roster, team) {
  if (roster?.chars && (Object.keys(roster.chars).length || roster.seeded)) return roster
  const seedFrom = (team?.sample ? [] : team?.members || []).filter(m => !String(m.id).startsWith("comp-"))
  const r = recordRoster(roster, seedFrom, "team", team?.syncedAt || Date.now())
  r.seeded = true
  return r
}

/**
 * /api/roster*: `io` = { loadTeam, saveTeam, loadRoster, saveRoster } (async or not).
 * Returns undefined for other paths.
 */
export async function rosterRoutes(method, p, body, io) {
  if (!p.startsWith("/api/roster")) return undefined
  const team = await io.loadTeam()
  const roster = rosterOf(await io.loadRoster(), team)
  if (p === "/api/roster" && method === "GET") {
    await io.saveRoster(roster)
    return { ...roster, teamSyncedAt: team.syncedAt || 0 }
  }
  if (p === "/api/roster/apply" && method === "POST") {
    // use the pending imported party as the team (other characters of the team stay, unselected)
    const pend = roster.pending
    if (!pend) throw new Error(t("没有待使用的队伍"))
    const imp = JSON.parse(JSON.stringify(pend.team))
    const names = new Set(imp.members.map(nameKey))
    const kept = (team.sample ? [] : team.members || []).filter(m => !names.has(nameKey(m)))
    const ids = new Set(imp.members.map(m => String(m.id)))
    for (const m of kept) if (ids.has(String(m.id))) m.id = uniqueId(m.id, [...imp.members, ...kept])
    const next = { ...imp, members: [...imp.members, ...kept], selected: imp.selected }
    // the game page carries no sim settings: keep the team's
    if (pend.source === "game") next.settings = team.sample ? {} : team.settings || {}
    roster.pending = null
    await io.saveTeam(next)
    await io.saveRoster(roster)
    return { ok: true }
  }
  if (p === "/api/roster/dismiss" && method === "POST") {
    roster.pending = null
    await io.saveRoster(roster)
    return { ok: true }
  }
  if (p === "/api/roster/record" && method === "POST") {
    await io.saveRoster(recordRoster(roster, body.members, body.source || "edit"))
    return { ok: true }
  }
  if (p === "/api/roster/delete" && method === "POST") {
    const k = String(body.name || "").trim().toLowerCase()
    if (body.at != null && roster.chars[k]) roster.chars[k].configs = roster.chars[k].configs.filter(x => x.at !== body.at)
    if (body.at == null || !roster.chars[k]?.configs.length) delete roster.chars[k]
    await io.saveRoster(roster)
    return { ok: true }
  }
  return undefined
}

/**
 * POST /api/character { name, text }: one character pasted as exported JSON. Kept in the roster under `name`;
 * it is the team right away only when there is none yet.
 */
export async function pasteCharacter(m, body, io) {
  const { player, dropped: unknown } = importExported(m, body.text)
  const dropped = unknown.map(h => zh(m.$e, h))
  const name = String(body.name || "").trim()
  if (!name) throw new Error(t("请输入角色名"))
  const at = Date.now()
  Object.assign(player, { name, selected: true })
  const team = await io.loadTeam()
  const roster = recordRoster(rosterOf(await io.loadRoster(), team), [player], "paste", at)
  const applied = !team?.members?.length || !!team.sample
  if (applied) await io.saveTeam({ members: [player], selected: [player.id], settings: team?.sample ? {} : team?.settings || {}, syncedAt: at, source: "paste" })
  await io.saveRoster(roster)
  return { ok: true, name, at, dropped, applied }
}

/** An id not used by any of `list` (based on `id`). */
export function uniqueId(id, list) {
  const used = new Set(list.map(m => String(m.id)))
  if (!used.has(String(id))) return String(id)
  for (let i = 2; ; i++) if (!used.has(`${id}-${i}`)) return `${id}-${i}`
}
