// Userscript version: header = the constant it reports, both copies alike, the tool's minimum is released, notice rules.
//   node test-script-version.mjs
import assert from "node:assert/strict"
import fs from "node:fs"
import { MIN_SCRIPT, older, scriptNotice } from "../web/src/script-version.js"

for (const f of ["mwi-fastsim", "mwi-fastsim-ironcow"]) {
  const s = fs.readFileSync(new URL(`../userscript/${f}.user.js`, import.meta.url), "utf8")
  const head = /^\/\/ @version\s+(\S+)/m.exec(s)[1]
  assert.equal(/const SCRIPT_VERSION = "([^"]+)"/.exec(s)?.[1], head, `${f}: SCRIPT_VERSION differs from @version`)
  assert.ok(!older(head, MIN_SCRIPT), `${f}: older than MIN_SCRIPT`)
}
assert.ok(older("0.5.9", "0.5.10") && older("0.5", "0.5.1") && older("0", "0.5.5") && !older("0.6.0", "0.5.5") && !older("0.5.5", "0.5.5"))
const n = (script, capture) => scriptNotice({ script, capture }, "0.5.5")
assert.deepEqual([n(null, null), n("0", "0"), n("0", null), n("0.5.5", "0"), n("0.5.5", "0.5.5"), n("0.5.5", null), n("0.6.0", "0.5.5")], [null, "update", "update", "resync", null, null, null])
process.stdout.write("script version: ok\n")
