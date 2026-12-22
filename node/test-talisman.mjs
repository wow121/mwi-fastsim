// Talisman reroll planner: engine rules of the "any n good modifiers" goal, the search (no local optimum) and the
// recipe prices.   node test-talisman.mjs [old engine exe: goals without a pool must give identical results]
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { craftPricer } from "./app/craft-price.mjs"
import { exportGameData } from "./app/engine-core.mjs"
import { Game } from "./app/game.mjs"
import { ORBS, planTalisman, talismanModel } from "./app/opt-talisman.mjs"
import { RustEngine } from "./rust-client.mjs"

const here = path.dirname(fileURLToPath(import.meta.url))
const env = JSON.parse(fs.readFileSync(path.join(here, "../web/public/data/gamedata-test.json"), "utf8"))
const game = new Game(env), maps = game.$e
const gd = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tal-")), "gd.json")
fs.writeFileSync(gd, JSON.stringify(exportGameData(game)))
const exe = path.join(here, "../engine/target/release", process.platform === "win32" ? "mwi-fastsim.exe" : "mwi-fastsim")
const threads = Number(process.env.THREADS || os.cpus().length)
const rust = new RustEngine(exe, gd, threads)
let fail = 0
const check = (name, ok, more = "") => { console.log(ok ? "ok  " : "FAIL", name, more); if (!ok) fail++ }
const M = v => `${(v / 1e6).toFixed(0)}M`
const H = h => `/talisman_modifiers/${h}`
const MAGE = ["magic_damage", "cast_speed", "ability_damage", "max_hitpoints", "elemental_amplify", "critical_rate", "elemental_penetration", "smite", "echo", "fortify", "shatter"].map(H)

// recipe prices with a fixed little market
const market = { holy_milk: 960, arcane_log: 850, radiant_fiber: 1040, star_fragment: 15000, mirror_of_protection: 8.5e6, sunstone: 412000, philosophers_stone: 498e6, pearl: 12950, amber: 20320, garnet: 27400, jade: 27500, amethyst: 27400, moonstone: 40480 }
const price = craftPricer(maps, h => market[h.replace("/items/", "")] || 0)
const prices = Object.fromEntries(Object.values(ORBS).map(h => [h, Math.round(price(h))]))
console.log(Object.entries(ORBS).map(([k, h]) => `${k} ${(prices[h] / 1e6).toFixed(1)}M`).join(", "))
const milk = ((2 / 30) * 45 - 1) * 960 / 0.15
check("eternal milk = income given up", Math.abs(price("/items/eternal_milk") - milk) < 1, `${price("/items/eternal_milk").toFixed(0)}`)
check("binding orb above its philosopher's stone", prices[ORBS.bind] > 498e6 && prices[ORBS.bind] < 700e6)

// one engine job, against numbers worked out by hand / an own little simulation
const model = talismanModel(maps)
const at = h => model.types.findIndex(x => x.hrid === h)
const order = ["reshape", "reforge", "mutate", "focus", "attune", "exchange", "bind", "core1", "core2", "core3"]
const job = (r, extra) => r.run({ talisman: {
  model: { types: model.types, focusWeight: model.focusWeight, focusPickLimit: model.focusPickLimit, maxGrade: 6, maxLines: 4, caps: model.caps, mutateLines: 2, attuneDown: 0.65, attuneUp: 0.15, gradeWeights: model.gradeWeights,
    addCost: { 2: { item: 7, count: 5 }, 3: { item: 8, count: 1 }, 4: { item: 9, count: 1 } } },
  start: { lines: [], lock: -1 }, target: [], prices: order.map(k => prices[ORBS[k]]), runs: 64, seed: 7, maxCost: 1e12, ...extra } }, { attacks: false }).then(x => x.result)
const S = { add: "max", typeOp: "reshape", lastTypeOp: "reshape", gradeOp: "reshape", lock: "none", prio: "types" }
{
  // any 1 good line ≥ G4 by reshaping only, from 4 worthless lines: rolls until done vs direct sampling
  const bad = ["threat", "thorns", "melee_damage", "ranged_damage"].map(h => [at(H(h)), 1])
  const outs = await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map(k => job(rust, { start: { lines: bad, lock: -1 }, pool: { types: MAGE.map(at), need: 1, min: 4 }, strategy: S, runs: 1000, seed: k * 77 })))
  const mean = outs.reduce((a, o) => a + o.steps, 0) / 8000
  let hit = 0
  const N = 200000, good = new Set(MAGE.map(at))
  for (let i = 0; i < N; i++) {
    const got = []
    while (got.length < 4) {
      let x = Math.random() * model.types.reduce((a, q) => a + q.weight, 0), k = 0
      while ((x -= model.types[k].weight) >= 0 && k < model.types.length - 1) k++
      if (!got.includes(k)) got.push(k)
    }
    if (got.some(k => good.has(k) && Math.random() < 4 / 60)) hit++
  }
  check("any 1 good line ≥G4 by reshaping: number of orbs", Math.abs(mean / (N / hit) - 1) < 0.05, `${mean.toFixed(1)} vs ${(N / hit).toFixed(1)}`)
  // a pool of one type is the same goal as that type as target
  const a = await job(rust, { target: [[at(H("magic_damage")), 3]], strategy: { ...S, gradeOp: "attune+" }, runs: 300 })
  const b = await job(rust, { pool: { types: [at(H("magic_damage"))], need: 1, min: 3 }, strategy: { ...S, gradeOp: "attune+" }, runs: 300 })
  check("pool of one type = target of that type", JSON.stringify(a) === JSON.stringify(b))
  // the runs end with the goal really met
  const o = await job(rust, { target: [[at(H("magic_damage")), 2]], pool: { types: MAGE.map(at), need: 2, min: 2 }, strategy: { ...S, typeOp: "focus", lastTypeOp: "focus", gradeOp: "attune+", lock: "ok" }, runs: 3, logRun: 1 })
  const last = o.log.filter(x => x.taken).at(-1).lines
  check("mixed goal met at the end", last.some(([t, g]) => t === at(H("magic_damage")) && g >= 2) && last.filter(([t, g]) => t !== at(H("magic_damage")) && good.has(t) && g >= 2).length >= 2, JSON.stringify(last))
}
if (process.argv[2]) {
  const old = new RustEngine(process.argv[2], gd, 2)
  let same = 0, n = 0
  for (const target of [[["magic_damage", 4]], [["magic_damage", 3], ["cast_speed", 4]], [["magic_damage", 2], ["smite", 1], ["armor", 3]]])
    for (const op of ["reforge", "focus", "mutate"]) for (const gradeOp of ["attune", "attune+", "reforge", "mutate"]) for (const lock of ["ok", "type", "none"]) {
      const x = { target: target.map(([h, g]) => [at(H(h)), g]), strategy: { ...S, typeOp: op, lastTypeOp: op, gradeOp, lock, prio: n % 2 ? "ok" : "types" }, runs: 20, maxCost: 2e10, seed: ++n, logRun: 0 }
      const [a, b] = await Promise.all([job(old, x), job(rust, x)])
      if (JSON.stringify(a) === JSON.stringify(b)) same++
    }
  check("goals without a pool: same as the old engine", same === n, `${same}/${n}`)
}

// the search
const ev = { ctx: { m: game, rust } }
const plan = async (target, pool, extra = {}) => {
  const t0 = Date.now()
  const r = await planTalisman(ev, { typeHrid: "/talisman_types/combat", target: target.map(([h, min]) => ({ hrid: H(h), min })), pool, prices, runs: 256, ...extra }, { progress() {} })
  console.log(`     ${JSON.stringify(target)} ${pool ? `+${pool.need} good ≥G${pool.min}` : ""}: ${M(r.best.mean)}, ${((Date.now() - t0) / 1000).toFixed(1)} s | ${r.best.text}`)
  return r
}
const one = []
for (const g of [3, 4, 5, 6]) one.push((await plan([["magic_damage", g]])).best.mean)
check("1 line: a higher grade is never cheaper", one.every((x, i) => !i || x > one[i - 1] * 0.98), one.map(M).join(" < "))
const two = []
for (const g of [4, 5]) two.push((await plan([["magic_damage", g], ["critical_rate", g]])).best.mean)
check("2 lines: a higher grade is never cheaper", two[1] > two[0] * 0.98, two.map(M).join(" < "))
const any = await plan([], { hrids: MAGE, need: 1, min: 4 })
check("any good line is cheaper than a given one", any.best.mean < one[1], `${M(any.best.mean)} < ${M(one[1])}`)
for (const [n, g] of [[1, 5], [2, 3], [2, 4], [3, 3]]) await plan([], { hrids: MAGE, need: n, min: g })
const mix = await plan([["magic_damage", 3]], { hrids: MAGE, need: 1, min: 3 })
check("steps written for a mixed goal", mix.best.plan.length >= 3)
mix.best.plan.forEach(x => console.log("       -", x))
console.log(fail ? `${fail} FAILED` : "all ok")
process.exit(fail ? 1 : 0)
