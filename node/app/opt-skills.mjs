// Team skill + trigger optimization. Candidates follow the combat-sim site's skill optimizer:
// class pool (learned abilities plus any the user added with a level), finisher locked last, cast order by class, trigger
// presets per ability; thresholds of "search" presets tuned afterwards (coarse, then fine).
// Coordinate descent over members; successive halving per member.
import { confirmAdaptive, confirmWork, halving, halvingWork, nestedApi, DEFAULT_STAGES } from "./search.mjs"
import { OBJECTIVE_FORMATS, paired, seedList } from "./evaluator.mjs"
import { tierScaling } from "./game.mjs"
import { zh } from "./i18n.mjs"
import { getLang, SEP, t } from "./lang.mjs"
import { optimizeConsumables } from "./opt-consumables.mjs"
import { groups, memberPool, presetVariants, triggerKey } from "./skill-pools.mjs"

const clone = v => JSON.parse(JSON.stringify(v))
const COMMA = () => (getLang() === "en" ? ", " : "，") // i18n-ok
const memberName = (cfg, i) => cfg?.name || t("队员{n}", { n: i + 1 })
const strip = c => ({ dependencyHrid: c.dependencyHrid, conditionHrid: c.conditionHrid, comparatorHrid: c.comparatorHrid, value: Number(c.value || 0) })

const GRID = {
  enemyHp: [500, 1000, 2000, 3000, 5000, 8000, 12000, 20000, 30000],
  missingHp: [200, 500, 1000, 1500, 2500, 4000, 6000],
  percentage: [30, 40, 50, 60, 70, 80, 90],
}

/** Member config with `group` in slots 1..4 (special slot untouched) and the chosen presets. With the game data
 *  (`m`), an ability whose current trigger is equivalent to the preset keeps the current one (no cosmetic change). */
export function applyGroup(members, idx, group, variant, levels, m = null) {
  const prev = members[idx].triggerMap || {}
  const next = clone(members)
  const c = next[idx]
  c.abilities = [c.abilities?.[0] || { abilityHrid: "", level: 1 }]
  for (let i = 0; i < 4; i++) c.abilities.push(group[i] ? { abilityHrid: group[i], level: levels[group[i]] || 1 } : { abilityHrid: "", level: 1 })
  c.abilityLevelMap = { ...(c.abilityLevelMap || {}), ...Object.fromEntries(group.map(h => [h, levels[h] || 1])) }
  c.triggerMap = { ...(c.triggerMap || {}) }
  const search = []
  for (const h of group) {
    const p = variant[h]
    const cur = Object.prototype.hasOwnProperty.call(prev, h) ? prev[h] : m ? (m.$e.abilityDetailMap[h]?.defaultCombatTriggers || []) : null
    if (cur && triggerKey(cur) === triggerKey(p.conditions)) continue // keep the current wording (and its search: none)
    c.triggerMap[h] = p.conditions.map(strip)
    p.conditions.forEach((cd, i) => {
      if (cd.valueMode === "search") search.push({ hrid: h, index: i, kind: cd.searchKind, cond: cd.conditionHrid, dep: cd.dependencyHrid })
    })
  }
  return { members: next, search, presets: Object.fromEntries(group.map(h => [h, variant[h].label])) }
}

/** Comparable form of a member's abilities (slots 1-4, in order, with levels) and their triggers. */
function configKey(m, cfg) {
  return JSON.stringify((cfg.abilities || []).slice(1).map(a => {
    const h = a?.abilityHrid
    if (!h) return null
    const trig = Object.prototype.hasOwnProperty.call(cfg.triggerMap || {}, h) ? cfg.triggerMap[h] : m.$e.abilityDetailMap[h]?.defaultCombatTriggers || []
    return [h, a.level, triggerKey(trig)]
  }))
}

/** Max HP of a monster at a difficulty tier, as the engine computes it (unit.rs: stamina level scaled by the tier;
 *  buffs such as auras left out). */
function monsterHp(m, hrid, tier) {
  const cd = m.$e.combatMonsterDetailMap[hrid]?.combatDetails || {}
  const cs = cd.combatStats || {}
  const st = (1 + tierScaling(m.$e).stamina * tier) * (Number(cd.staminaLevel || 0) + 20 * tier)
  return Math.floor((10 * (10 + st) + Number(cs.maxHitpoints || 0)) * (1 + Number(cs.maxHitpointsRatio || 0)))
}

/** HP scale of a group zone at its tier: { single (average monster), wave (a typical full wave), boss } or null
 *  (other targets keep the fixed grids). */
export function zoneHpScale(m, target) {
  if (target?.kind !== "zone") return null
  const info = m.$e.actionDetailMap[target.zoneHrid]?.combatZoneInfo
  const sp = info?.fightInfo?.randomSpawnInfo
  if (!sp || info.isDungeon) return null
  const tier = Number(target.difficultyTier || 0)
  const spawns = (sp.spawns || []).filter(x => Number(x.difficultyTier || 0) <= tier)
  if (!spawns.length) return null
  const avg = a => a.reduce((x, y) => x + y, 0) / a.length
  const single = avg(spawns.map(x => monsterHp(m, x.combatMonsterHrid, tier)))
  const strength = avg(spawns.map(x => Number(x.strength || 0)))
  const count = Math.max(1, Math.min(Number(sp.maxSpawnCount || 1), strength > 0 ? Math.floor(Number(sp.maxTotalStrength || 0) / strength) : 1))
  const bosses = (info.fightInfo.bossSpawns || []).map(x => monsterHp(m, x.combatMonsterHrid, tier))
  return { single, wave: single * count, boss: bosses.length ? Math.max(...bosses) : 0 }
}

const r50 = v => Math.max(1, Math.round(v / 50) * 50)

/** Coarse and fine HP thresholds for an enemy HP condition: fractions of a single monster (targeted enemy) or of a
 *  full wave (all enemies, summed), from the zone's monsters; the fixed grid when the scale is unknown. */
function hpValues(scale, dep, few = false) {
  if (!scale) return { coarse: few ? [1000, 3000, 8000] : GRID.enemyHp, step: v => v * 0.15 }
  const target = String(dep).endsWith("/targeted_enemy")
  const base = target ? scale.single : scale.wave
  const fr = few ? [0.25, 0.5, 0.8] : [0.1, 0.25, 0.4, 0.55, 0.7, 0.85]
  const extra = few ? [] : target ? [0.5, 0.8].map(f => f * scale.boss) : [0.5, 1].map(f => f * scale.single)
  return { coarse: [...new Set([...fr.map(f => f * base), ...extra].filter(v => v > 0).map(r50))].sort((a, b) => a - b), step: () => base * 0.05 }
}

function gridFor(s, scale) {
  if (s.kind === "percentage") return GRID.percentage
  if (s.cond.endsWith("missing_hp")) return GRID.missingHp
  return hpValues(scale, s.dep).coarse
}

/** The member's class pool and candidate configurations (the current one first); `cands` is null when the class is
 *  unknown. */
function memberCands(m, members, idx, params) {
  const cfg = members[idx]
  const mp = memberPool(m, cfg, { crossElement: !!params.crossElement })
  if (!mp.cls) return { mp, cands: null }
  const excluded = new Set(params.exclude?.[idx] || [])
  const added = Object.fromEntries(Object.entries(params.add?.[idx] || {}).filter(([h, l]) => mp.pool.some(p => p.hrid === h) && Number(l) > 0).map(([h, l]) => [h, Math.floor(Number(l))]))
  const pool = mp.pool.filter(p => (p.learned || added[p.hrid]) && !excluded.has(p.hrid)).map(p => p.hrid)
  const levels = { ...Object.fromEntries(mp.pool.map(p => [p.hrid, p.level])), ...added }
  const cands = [{ key: "current", members: clone(members), incumbent: true, search: [] }]
  const seen = new Set([configKey(m, cfg)])
  for (const g of groups(pool, mp.slots, mp.cls))
    for (const v of presetVariants(m, g, !params.allPresets)) {
      const a = applyGroup(members, idx, g, v, levels, m)
      // skip variants that are the current configuration (or another candidate) in other words
      const k = configKey(m, a.members[idx])
      if (seen.has(k)) continue
      seen.add(k)
      cands.push({ key: `${g.join("|")}#${JSON.stringify(a.presets)}`, members: a.members, search: a.search, presets: a.presets })
    }
  return { mp, pool, cands }
}

// ------------------------------------------------------------------------- work estimates (sim-hours)

const FINAL = 24 * 32 // baseline / final evaluate
const PICK_ITEMS = 2 // thresholds to tune on the best preset group, before it is known
const CONSUMABLES_PER_MEMBER = 10000 // rough: ~5 slots x (item + trigger halvings) in optimizeConsumables
const tuneStages = stages => (stages.length > 1 ? stages.slice(1) : stages)
/** tune over n items: coarse + fine halving of ~5 values each. */
const tuneWork = (n, stages) => n * 2 * halvingWork(5, tuneStages(stages))
/** improveCurrent from the member's current configuration: ~2 steps over its neighbours, then its thresholds tuned. */
function improveWork(m, members, idx, scale, stages) {
  const mat = materialize(m, members, idx)
  return 2 * halvingWork(neighbors(m, mat, idx, scale).length + 1, stages) + tuneWork(currentItems(m, mat[idx], scale).length, stages)
}

const names = (m, cfg) => (cfg.abilities || []).map(a => (a?.abilityHrid ? zh(m.$e, a.abilityHrid) : "—"))

/**
 * params: { members, target, extra, objective, optimize: [idx], exclude: {idx: [hrid]},
 *           add: {idx: {hrid: level}} (abilities not read from the game, e.g. a teammate's unequipped ones),
 *           allPresets, rounds, stages, crossElement (mages also try the other elements' learned abilities),
 *           consumables (then run the food / drink trigger optimizer on the result) }
 */
export async function optimizeSkills(ev, params, api) {
  const { m } = ev.ctx
  const { target, extra, objective = "profit", rounds = 2 } = params
  const stages = params.stages || DEFAULT_STAGES
  let members = clone(params.members)
  const optimize = params.optimize?.length ? params.optimize : members.map((_, i) => i)
  const history = []
  const chosen = {}
  const options = {} // member index -> its best configurations of the latest round, for the team cross check
  // HP thresholds follow the target's monsters (a full wave / a single monster at this tier), not old values
  const scale = zoneHpScale(m, target)
  if (scale) api.log(t("怪物血量（阈值按这个搜）：单只约 {single}，一波约 {wave}", { single: Math.round(scale.single), wave: Math.round(scale.wave) }) + (scale.boss ? t("，Boss {boss}", { boss: scale.boss }) : ""))
  const common = { target, extra, objective, signal: api.signal }
  // 24 h x 32 runs, paired: with 8 runs the noise (deaths come in chains) often hid real gains
  const finalSeeds = seedList(99173, 32)
  // remaining work: the current member's rest `cur` + the members after position i this round + later rounds + tail
  const report = x => api.remaining?.(x)
  const est = {} // member index -> { full: one pass over the member, improve: its improveCurrent }
  const estimate = idx => {
    const { cands } = memberCands(m, members, idx, params)
    const improve = cands ? improveWork(m, members, idx, scale, stages) : 0
    est[idx] = { improve, full: cands ? halvingWork(cands.length, stages) + tuneWork(PICK_ITEMS, stages) + improve + confirmWork(stages, 2) : 0 }
  }
  optimize.forEach(estimate)
  const sumFull = list => list.reduce((s, idx) => s + est[idx].full, 0)
  const afterCross = () => (params.consumables ? 2 * FINAL + CONSUMABLES_PER_MEMBER * optimize.length : 0) + FINAL
  const tail = () => (optimize.length >= 2 ? halvingWork(3 ** optimize.length, stages) + confirmWork(stages, 1) : 0) + afterCross()
  const left = (round, i, cur) => cur + sumFull(optimize.slice(i + 1)) + (rounds - round) * sumFull(optimize) + tail()
  report(FINAL + left(1, -1, 0))
  const baseline = await ev.evaluate(members, target, { hours: 24, seeds: finalSeeds, extra, objective, signal: api.signal })
  api.log(t("基准：{v}", { v: fmt(baseline.value, objective) }))

  for (let round = 1; round <= rounds; round++) {
    let changed = false
    for (const [i, idx] of optimize.entries()) {
      const cfg = members[idx]
      const who = memberName(cfg, idx)
      const { mp, pool, cands } = memberCands(m, members, idx, params)
      if (!cands) {
        api.log(t("{who}：没识别出职业（武器 {weapon}），跳过", { who, weapon: zh(m.$e, cfg.equipment?.weapon?.itemHrid) || t("空") }))
        report(left(round, i, 0))
        continue
      }
      const confirm2 = confirmWork(stages, 2)
      report(left(round, i, halvingWork(cands.length, stages) + tuneWork(PICK_ITEMS, stages) + est[idx].improve + confirm2))
      api.log(t("第 {round} 轮 · {who}（{cls}，{slots} 个技能格，池 {pool} 个）：{n} 个方案", { round, who, cls: mp.className, slots: mp.slots, pool: pool.length, n: cands.length - 1 }))
      let ranked = await halving(ev, cands, {
        ...common,
        stages,
        seedBase: 1000 * round + idx,
        onStage: (s, d, tot) => api.progress(d, tot, t("第 {round} 轮 · {who} · 阶段 {s}/{n}", { round, who, s: s + 1, n: stages.length })),
      })
      // challenger = the candidate most likely better than the current one (highest lower bound of the paired
      // difference), not just the highest mean: with deaths in the mix the top mean is often the noisiest one
      const cur = ranked.find(r => r.incumbent)
      const pick = ranked.filter(r => !r.incumbent).sort((a, b) => b.vsIncumbent.low - a.vsIncumbent.low)[0]
      const tuneCtx = { ev, common, stages, idx, who, api, m, scale }
      report(left(round, i, (pick ? tuneWork(pick.search?.length || 0, stages) : 0) + est[idx].improve + confirm2))
      const challengers = []
      // 1) the best preset group, with its "search" thresholds tuned
      if (pick) {
        const items = (pick.search || []).map(x => {
          const enemyHp = x.kind !== "percentage" && !x.cond.endsWith("missing_hp")
          const st = enemyHp ? hpValues(scale, x.dep).step : null
          return { hrid: x.hrid, index: x.index, coarse: gridFor(x, scale), percentage: x.kind === "percentage", fine: v => (x.kind === "percentage" ? [v - 5, v + 5] : st ? [v - 2 * st(v), v - st(v), v + st(v), v + 2 * st(v)] : [v * 0.75, v * 0.9, v * 1.1, v * 1.25]) }
        })
        challengers.push({ ...(await tune(tuneCtx, { ...pick }, items, r => report(left(round, i, r + est[idx].improve + confirm2)))).best, key: "best", incumbent: false })
        report(left(round, i, est[idx].improve + confirm2))
      }
      // 2) the current abilities and trigger conditions, improved step by step: add / remove one condition at a
      //    time, then tune every numeric threshold
      {
        const imp = await improveCurrent(tuneCtx, cur, round, r => report(left(round, i, r + confirm2)))
        if (imp.changes.length) challengers.push({ ...imp.best, key: "tuned", incumbent: false, tuned: imp.changes, presets: groupLabels(imp.changes) })
      }
      report(left(round, i, challengers.length ? confirmWork(stages, challengers.length) : 0))
      // confirm against the current configuration on fresh seeds: the challengers were picked as the best of many
      // on the search seeds, so those numbers flatter them
      let best = cur
      if (challengers.length) {
        const confirmed = (await confirmAdaptive(ev, common, stages, cur, challengers, { seedBase: 8000 + 100 * round + idx, label: t("{who} · 复核", { who }), api }))
          .sort((a, b) => b.vsIncumbent.low - a.vsIncumbent.low)
        best = confirmed[0]
        ranked = [...confirmed, ...ranked.filter(r => r.key !== pick?.key)]
      }
      options[idx] = ranked.slice(0, 6).map(r => ({ cfg: r.members[idx], label: r.tuned ? t("当前技能，触发改为 {list}", { list: r.tuned.map(c => c.label).join(COMMA()) }) : names(m, r.members[idx]).join(" / ") }))
      history.push({ round, member: idx, top: ranked.slice(0, 5).map(r => ({ abilities: names(m, r.members[idx]), presets: r.presets, value: r.value, deaths: r.mean.deathsPerHour, vs: r.vsIncumbent, confirmed: r.confirmed, tuned: r.tuned?.map(c => c.label) })) })
      if (best.confirmed && best.vsIncumbent?.clearlyBetter) {
        members = best.members
        chosen[idx] = best.presets
        changed = true
        api.log(t("  → 采用 {what}（+{gain}）", { what: best.tuned ? t("当前技能，触发改为 {list}", { list: best.tuned.map(c => c.label).join(COMMA()) }) : names(m, members[idx]).join(" / "), gain: fmt(best.vsIncumbent.mean, objective) }))
      } else api.log(best.confirmed ? t("  → 当前配置已是最好（最有希望的 {what} 复核 {gain} ± {se}，不显著）", { what: best.tuned ? t("当前触发改进 {list}", { list: best.tuned.map(c => c.label).join(COMMA()) }) : names(m, best.members[idx]).join(" / "), gain: (best.vsIncumbent.mean >= 0 ? "+" : "") + fmt(best.vsIncumbent.mean, objective), se: fmt(1.96 * best.vsIncumbent.se, objective) }) : t("  → 当前配置已是最好"))
      api.partial({ members, history, baseline: baseline.mean, objective })
      estimate(idx) // from its new configuration, for the next round
      report(left(round, i, 0))
    }
    if (!changed) break
  }

  // team cross check: each member's top configurations (the current one plus up to 2 others) combined across the
  // team and simulated together, for changes that only pay off together (e.g. who casts the shared debuff)
  report(tail())
  if (optimize.length >= 2) {
    const key = c => configKey(m, c)
    const lists = optimize.map(idx => {
      const seen = new Set()
      return [{ cfg: members[idx], label: t("当前"), current: true }, ...(options[idx] || [])].filter(o => !seen.has(key(o.cfg)) && seen.add(key(o.cfg))).slice(0, 3)
    })
    if (lists.some(l => l.length > 1)) {
      const product = lists.reduce((acc, l) => acc.flatMap(a => l.map(o => [...a, o])), [[]])
      const cands = product.map((combo, k) => {
        const mem = clone(members)
        combo.forEach((o, j) => (mem[optimize[j]] = clone(o.cfg)))
        return { key: `x${k}`, members: mem, combo, incumbent: k === 0 }
      })
      report(halvingWork(cands.length, stages) + confirmWork(stages, 1) + afterCross())
      api.log(t("全队交叉组合：每人前 {top} 名方案互相组合，共 {n} 种", { top: Math.max(...lists.map(l => l.length)), n: cands.length }))
      let ranked = await halving(ev, cands, { ...common, stages, seedBase: 6000, onStage: (s, d, tot) => api.progress(d, tot, t("全队交叉组合 · 阶段 {s}/{n}", { s: s + 1, n: stages.length })) })
      const cur = ranked.find(r => r.incumbent)
      const pick = ranked.filter(r => !r.incumbent).sort((a, b) => b.vsIncumbent.low - a.vsIncumbent.low)[0]
      const comboText = r => r.combo.map((o, j) => t("{who}：{what}", { who: memberName(members[optimize[j]], optimize[j]), what: o.label }))
      if (pick) {
        const [best] = await confirmAdaptive(ev, common, stages, cur, [{ ...pick, key: "best" }], { seedBase: 6500, label: t("全队交叉组合 · 复核"), api })
        ranked = [best, ...ranked.filter(r => r.key !== pick.key)]
        history.push({ title: t("全队交叉组合"), team: true, top: ranked.slice(0, 5).map(r => ({ abilities: comboText(r), value: r.value, deaths: r.mean.deathsPerHour, vs: r.vsIncumbent, confirmed: r.confirmed })) })
        const changedNames = best.combo.map((o, j) => (o.current ? null : optimize[j])).filter(x => x != null)
        if (best.vsIncumbent.clearlyBetter) {
          members = best.members
          for (const idx of changedNames) chosen[idx] ||= {}
          api.log(t("  → 采用 {what}（+{gain}）", { what: comboText(best).filter((_, j) => !best.combo[j].current).join(SEP()), gain: fmt(best.vsIncumbent.mean, objective) }))
        } else api.log(t("  → 不换（最有希望的 {what} 复核 {gain} ± {se}，不显著）", { what: comboText(best).join(SEP()), gain: (best.vsIncumbent.mean >= 0 ? "+" : "") + fmt(best.vsIncumbent.mean, objective), se: fmt(1.96 * best.vsIncumbent.se, objective) }))
        api.partial({ members, history, baseline: baseline.mean, objective })
      }
    }
  }

  report(afterCross())

  // food / drink triggers on top of the new skills (mana use and pacing changed with them)
  let consumableChanges = []
  if (params.consumables) {
    api.log(t("接着优化药水触发"))
    const cr = await optimizeConsumables(ev, { target, extra, objective, members, optimize }, nestedApi(api, FINAL, { partial: () => {} }))
    if (!cr.unchanged) {
      members = cr.members
      consumableChanges = cr.changes
    }
  }

  report(FINAL)
  const final = await ev.evaluate(members, target, { hours: 24, seeds: finalSeeds, extra, objective, signal: api.signal })
  const cmp = paired(final.perSeed, baseline.perSeed)
  // every change was confirmed on its own; the team check is reported, not used to throw them away
  if (!Object.keys(chosen).length && !consumableChanges.length) {
    api.log(t("当前技能配置已是最好"))
    return { members: clone(params.members), history, chosen: {}, baseline: baseline.mean, final: baseline.mean, improvement: { mean: 0, se: 0, low: 0, high: 0 }, objective, unchanged: true }
  }
  restoreDefaults(m, members, params.members)
  api.log(t("完成：{v}（基准 {base}，提升 {gain} ± {se}）", { v: fmt(final.value, objective), base: fmt(baseline.value, objective), gain: fmt(cmp.mean, objective), se: fmt(1.96 * cmp.se, objective) }))
  return { members, history, chosen, consumableChanges, baseline: baseline.mean, final: final.mean, improvement: cmp, objective }
}

/** Numeric thresholds of a member's current ability triggers (slots 1-4) as tuning items. Enemy HP is tuned on the
 *  zone's grid even at 1 (the game's presets write "HP >= 1" as a placeholder, and the search adds no second HP
 *  condition of the same kind); any other HP / MP condition at 1 or less means "always" and is left alone. */
function currentItems(m, cfg, scale) {
  const maps = m.$e
  const out = []
  for (const a of (cfg.abilities || []).slice(1)) {
    const h = a?.abilityHrid
    if (!h) continue
    ;(cfg.triggerMap?.[h] || []).forEach((c, index) => {
      if (!maps.combatTriggerComparatorDetailMap?.[c.comparatorHrid]?.allowValue) return
      const v = Number(c.value || 0)
      const cond = String(c.conditionHrid || "")
      if (cond.endsWith("number_of_active_units")) out.push({ hrid: h, index, coarse: [1, 2, 3, 4], fine: () => [] })
      else if (cond.endsWith("percentage")) out.push({ hrid: h, index, coarse: [v - 20, v - 10, v + 10, v + 20], fine: x => [x - 5, x + 5], percentage: true })
      else if (cond.endsWith("/current_hp") &&!String(c.dependencyHrid).endsWith("/self") && !String(c.dependencyHrid).endsWith("/all_allies")) {
        // enemy HP: the zone's grid (not multiples of the old value)
        const hv = hpValues(scale, c.dependencyHrid)
        out.push({ hrid: h, index, coarse: hv.coarse, fine: x => [x - 2 * hv.step(x), x - hv.step(x), x + hv.step(x), x + 2 * hv.step(x)] })
      } else if (v > 1) out.push({ hrid: h, index, coarse: [v * 0.25, v * 0.5, v * 0.75, v * 1.5, v * 2, v * 3], fine: x => [x * 0.85, x * 1.15] })
    })
  }
  return out
}

/** Tunes thresholds one at a time (coarse values, then fine values around the best); a new value is kept when it
 *  beats the running best on the search seeds. Returns { best, changes: [{ hrid, index, from, to, label }] }. */
async function tune({ ev, common, stages, idx, who, api, m }, start, items, onLeft) {
  let best = start
  const at = (c, it) => c.members[idx].triggerMap[it.hrid][it.index]
  const clean = (it, v) => (it.percentage ? Math.min(100, Math.max(1, Math.round(v))) : Math.max(1, Math.round(v)))
  const tryValues = async (it, vals, label) => {
    const cs = [{ ...best, key: "best", incumbent: true }]
    for (const v of new Set(vals.map(x => clean(it, x)))) {
      if (at(best, it).value === v) continue
      const mem = clone(best.members)
      mem[idx].triggerMap[it.hrid][it.index].value = v
      cs.push({ ...best, key: `${v}`, members: mem, incumbent: false })
    }
    if (cs.length === 1) return
    api.progress(0, cs.length, t("{who} · {ability} 阈值{label}", { who, ability: zh(m.$e, it.hrid), label }))
    const r = await halving(ev, cs, { ...common, stages: stages.length > 1 ? stages.slice(1) : stages, seedBase: 7000 + idx })
    if (!r[0].incumbent && r[0].vsIncumbent.mean > 0) best = { ...r[0], incumbent: false }
  }
  for (const [k, it] of items.entries()) {
    await tryValues(it, it.coarse, t("粗搜"))
    await tryValues(it, it.fine(at(best, it).value), t("细搜"))
    onLeft?.(tuneWork(items.length - k - 1, stages))
  }
  const changes = items.map(it => ({ hrid: it.hrid, index: it.index, from: at(start, it).value, to: at(best, it).value }))
    .filter(c => c.from !== c.to)
    .map(c => ({ ...c, label: `${zh(m.$e, c.hrid)} ${c.from}→${c.to}` }))
  return { best, changes }
}

// ------------------------------------------------------------------------- trigger condition search

const DEP = e => `/combat_trigger_dependencies/${e}`
const CND = e => `/combat_trigger_conditions/${e}`
const CMP = e => `/combat_trigger_comparators/${e}`
const cnd = (dep, c, cmp, value = 0) => ({ dependencyHrid: DEP(dep), conditionHrid: CND(c), comparatorHrid: CMP(cmp), value })
const CMP_TEXT = { greater_than_equal: () => "≥", less_than_equal: () => "≤", is_active: () => t("生效"), is_inactive: () => t("未生效") }

/** Conditions tried as additions to an ability's trigger (coarse values; the thresholds are tuned afterwards). */
function conditionLibrary(m, hrid, selfBuff, scale) {
  const own = hrid.split("/").at(-1)
  const out = []
  for (const v of [300, 600, 1000]) out.push(cnd("self", "current_mp", "greater_than_equal", v))
  // the ability's own debuff still missing on the target (self buffs already have "self ... inactive")
  if (m.$e.combatTriggerConditionDetailMap?.[CND(own)] && !selfBuff) out.push(cnd("targeted_enemy", own, "is_inactive"))
  out.push(cnd("targeted_enemy", "blind_status", "is_inactive"), cnd("targeted_enemy", "stun_status", "is_inactive"))
  out.push(cnd("targeted_enemy", "boss_status", "is_active"), cnd("targeted_enemy", "boss_status", "is_inactive"))
  for (const v of [2, 3]) out.push(cnd("all_enemies", "number_of_active_units", "greater_than_equal", v))
  out.push(cnd("all_enemies", "number_of_active_units", "less_than_equal", 1))
  for (const dep of ["all_enemies", "targeted_enemy"]) for (const v of hpValues(scale, DEP(dep), true).coarse) out.push(cnd(dep, "current_hp", "greater_than_equal", v))
  for (const v of [20, 50]) out.push(cnd("all_enemies", "lowest_hp_percentage", "greater_than_equal", v))
  return out
}

function condText(m, c) {
  const n = h => { const s = zh(m.$e, h); return s === h ? h.split("/").at(-1) : s }
  const sp = getLang() === "en" ? " " : ""
  const cmp = c.comparatorHrid.split("/").at(-1)
  return [n(c.dependencyHrid), n(c.conditionHrid), CMP_TEXT[cmp]?.() || n(c.comparatorHrid), ["is_active", "is_inactive"].includes(cmp) ? "" : Number(c.value || 0)].filter(x => x !== "").join(sp)
}
const sameKind = (a, b) => a.dependencyHrid === b.dependencyHrid && a.conditionHrid === b.conditionHrid && a.comparatorHrid === b.comparatorHrid

/** Members with the trigger of every ability in slots 1-4 written out (game default when not set). */
function materialize(m, members, idx) {
  const next = clone(members)
  const c = next[idx]
  c.triggerMap = { ...(c.triggerMap || {}) }
  for (const a of (c.abilities || []).slice(1)) {
    const h = a?.abilityHrid
    if (h && !c.triggerMap[h]) c.triggerMap[h] = (m.$e.abilityDetailMap[h]?.defaultCombatTriggers || []).map(strip)
  }
  return next
}

/** Configurations one change away: one condition added to or removed from one ability's trigger (at most 4), or
 *  two neighbouring abilities swapped. Additions also carry `add: { hrid, cond }` so that two can be combined. */
function neighbors(m, members, idx, scale) {
  const cfg = members[idx]
  const out = []
  const slots = cfg.abilities || []
  for (let k = 1; k + 1 < slots.length; k++) {
    const a = slots[k]?.abilityHrid, b = slots[k + 1]?.abilityHrid
    if (!a || !b) continue
    const mem = clone(members)
    ;[mem[idx].abilities[k], mem[idx].abilities[k + 1]] = [mem[idx].abilities[k + 1], mem[idx].abilities[k]]
    out.push({ members: mem, hrid: a, label: t("交换「{a}」和「{b}」的顺序", { a: zh(m.$e, a), b: zh(m.$e, b) }) })
  }
  for (const a of slots.slice(1)) {
    const h = a?.abilityHrid
    if (!h) continue
    const conds = cfg.triggerMap[h] || []
    const name = zh(m.$e, h)
    conds.forEach((c, i) => {
      const mem = clone(members)
      mem[idx].triggerMap[h].splice(i, 1)
      out.push({ members: mem, hrid: h, label: t("{name} 去掉「{cond}」", { name, cond: condText(m, c) }) })
    })
    if (conds.length >= 4) continue
    const selfBuff = conds.some(c => c.dependencyHrid === DEP("self") && c.conditionHrid === CND(h.split("/").at(-1)))
    for (const c of conditionLibrary(m, h, selfBuff, scale)) {
      if (conds.some(x => sameKind(x, c))) continue
      const mem = clone(members)
      mem[idx].triggerMap[h] = [...conds.map(strip), strip(c)]
      out.push({ members: mem, hrid: h, label: t("{name} 加上「{cond}」", { name, cond: condText(m, c) }), add: { hrid: h, cond: strip(c) } })
    }
  }
  return out
}

/** Two additions at once, from the `adds` that did best alone (conditions that may only pay off together). */
function pairNeighbors(members, idx, adds) {
  const out = []
  for (let i = 0; i < adds.length; i++)
    for (let j = i + 1; j < adds.length; j++) {
      const a = adds[i].add, b = adds[j].add
      const mem = clone(members)
      const tm = mem[idx].triggerMap
      if (a.hrid === b.hrid && (sameKind(a.cond, b.cond) || (tm[a.hrid] || []).length + 2 > 4)) continue
      tm[a.hrid] = [...(tm[a.hrid] || []), a.cond]
      tm[b.hrid] = [...(tm[b.hrid] || []), b.cond]
      out.push({ members: mem, hrid: a.hrid, label: t("{a}，同时{b}", { a: adds[i].label, b: adds[j].label }), pair: [adds[i], adds[j]] })
    }
  return out
}

/** From the current configuration: up to 3 steps of the best change (all neighbours through the staged search,
 *  coarse to fine; when none is clearly better, pairs of the 10 best single additions; a step is taken when it is
 *  clearly better on the search seeds), then the numeric thresholds tuned. Returns { best, changes: [{ hrid, label }] }. */
async function improveCurrent(ctx, cur, round, onLeft) {
  const { ev, common, stages, idx, who, api, m } = ctx
  let state = { ...cur, members: materialize(m, cur.members, idx), incumbent: false, presets: {} }
  const changes = []
  for (let step = 1; step <= 3; step++) {
    const nb = neighbors(m, state.members, idx, ctx.scale)
    if (!nb.length) break
    const cands = [{ ...state, key: "state", incumbent: true }, ...nb.map((n, k) => ({ ...state, key: `n${k}`, members: n.members, change: n, incumbent: false }))]
    let first = []
    const r = await halving(ev, cands, {
      ...common, stages, seedBase: 9000 + 100 * round + 10 * idx + step,
      onScored: (s, sc) => { if (s === 0) first = sc },
      onStage: (s, d, tot) => api.progress(d, tot, t("{who} · 触发条件搜索第 {step} 步（{n} 个改法）· 阶段 {s}/{ns}", { who, step, n: nb.length, s: s + 1, ns: stages.length })),
    })
    let top = r.filter(x => !x.incumbent).sort((a, b) => b.vsIncumbent.low - a.vsIncumbent.low)[0]
    // no single change clearly better: pairs of the additions that did best alone in the first stage
    const adds = top && top.vsIncumbent.low > 0 ? [] : first.filter(c => c.change?.add).slice(0, 10).map(c => c.change)
    const pairs = pairNeighbors(state.members, idx, adds)
    if (pairs.length) {
      const r2 = await halving(ev, [{ ...state, key: "state", incumbent: true }, ...pairs.map((n, k) => ({ ...state, key: `p${k}`, members: n.members, change: n, incumbent: false }))], {
        ...common, stages, seedBase: 9500 + 100 * round + 10 * idx + step,
        onStage: (s, d, tot) => api.progress(d, tot, t("{who} · 触发条件搜索第 {step} 步（{n} 种两条组合）· 阶段 {s}/{ns}", { who, step, n: pairs.length, s: s + 1, ns: stages.length })),
      })
      const topPair = r2.filter(x => !x.incumbent).sort((a, b) => b.vsIncumbent.low - a.vsIncumbent.low)[0]
      if (topPair && (!top || topPair.vsIncumbent.low > top.vsIncumbent.low)) top = topPair
    }
    if (!top || !(top.vsIncumbent.low > 0)) break
    api.log(t("  {who} 触发条件第 {step} 步：{what}（搜索时 +{gain}）", { who, step, what: top.change.label, gain: fmt(top.vsIncumbent.mean, common.objective) }))
    for (const c of top.change.pair || [top.change]) changes.push({ hrid: c.hrid, label: c.label })
    state = { ...top, incumbent: false }
    // assume one more step (up to 3), then the thresholds
    if (step < 3) onLeft?.(halvingWork(neighbors(m, state.members, idx, ctx.scale).length + 1, stages) + tuneWork(currentItems(m, state.members[idx], ctx.scale).length, stages))
  }
  const items = currentItems(m, state.members[idx], ctx.scale)
  onLeft?.(tuneWork(items.length, stages))
  const tuned = await tune(ctx, state, items, onLeft)
  return { best: tuned.best, changes: [...changes, ...tuned.changes] }
}

/** { abilityHrid: "change; change" } for the history table. */
function groupLabels(changes) {
  const out = {}
  for (const c of changes) out[c.hrid] = out[c.hrid] ? `${out[c.hrid]}${SEP()}${c.label}` : c.label
  return out
}

/** Trigger entries the search only wrote out (materialize) and left at the game default go back to "not set". */
function restoreDefaults(m, members, original) {
  members.forEach((c, i) => {
    for (const [h, conds] of Object.entries(c.triggerMap || {})) {
      if (Object.prototype.hasOwnProperty.call(original[i]?.triggerMap || {}, h)) continue
      const def = (m.$e.abilityDetailMap[h]?.defaultCombatTriggers || []).map(strip)
      if (JSON.stringify(conds.map(strip)) === JSON.stringify(def)) delete c.triggerMap[h]
    }
  })
}

function fmt(v, objective) {
  if (OBJECTIVE_FORMATS[objective]) return OBJECTIVE_FORMATS[objective](v)
  if (objective === "xp") return t("{v} 经验/小时", { v: Math.round(v).toLocaleString() })
  return t("{v}M/天", { v: (v * 24 / 1e6).toFixed(2) })
}
