// Estimated price of items the market does not trade yet (the test server's new items): what making one costs at
// market prices. Used for the talisman orbs and cores.
//   market ask -> recipe (inputs + the item it upgrades) -> gathering -> shop sell price (a placeholder: runes, boss drops)
// Gathering: a Lv100 action yields the old material for sure and the new one now and then, but less of the old one
// than the Lv80 action; the new material is worth at least the income given up. Artisan tea, gathering buffs and tax are
// left out.

const avg = d => (Number(d.dropRate) || 0) * ((Number(d.minCount) || 0) + (Number(d.maxCount) || 0)) / 2

/** `ask(hrid)`: market ask, 0 = not traded. Returns hrid -> coins. */
export function craftPricer(maps, ask) {
  const actions = Object.values(maps.actionDetailMap)
  const made = new Map()
  for (const a of actions) for (const o of a.outputItems || []) if (!made.has(o.itemHrid)) made.set(o.itemHrid, { a, count: Number(o.count) || 1 })
  const gather = actions.filter(a => a.dropTable?.length && a.baseTimeCost > 0)

  function gathered(h) {
    let best = 0
    for (const a of gather) {
      const got = [...a.dropTable, ...(a.rareDropTable || [])].filter(d => d.itemHrid === h).reduce((s, d) => s + avg(d), 0)
      const old = a.dropTable.find(d => d.itemHrid !== h && ask(d.itemHrid) > 0)
      if (!got || !old) continue
      const perTime = Math.max(0, ...gather.filter(b => b !== a && b.type === a.type).map(b => b.dropTable.filter(d => d.itemHrid === old.itemHrid).reduce((s, d) => s + avg(d), 0) / b.baseTimeCost))
      const v = ((perTime * a.baseTimeCost - avg(old)) * ask(old.itemHrid)) / got
      if (v > 0 && (!best || v < best)) best = v
    }
    return best
  }

  const memo = new Map()
  return function price(h, busy = new Set()) {
    if (memo.has(h)) return memo.get(h)
    let v = ask(h)
    const m = made.get(h)
    if (!(v > 0) && m && !busy.has(h)) {
      const b = new Set(busy).add(h)
      v = [...(m.a.inputItems || []), ...(m.a.upgradeItemHrid ? [{ itemHrid: m.a.upgradeItemHrid, count: 1 }] : [])].reduce((s, i) => s + price(i.itemHrid, b) * i.count, 0) / m.count
    }
    if (!(v > 0)) v = gathered(h)
    if (!(v > 0)) {
      // monster-only material (dragon hide): like the gathered ones it transmutes into
      const like = (maps.itemDetailMap[h]?.alchemyDetail?.transmuteDropTable || []).filter(d => d.itemHrid !== h && !(ask(d.itemHrid) > 0)).map(d => gathered(d.itemHrid)).filter(x => x > 0)
      if (like.length) v = like.reduce((a, b) => a + b, 0) / like.length
    }
    if (!(v > 0)) v = Number(maps.itemDetailMap[h]?.sellPrice) || 0
    if (!busy.size) memo.set(h, v)
    return v
  }
}
