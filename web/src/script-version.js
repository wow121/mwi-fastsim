// Whether the installed userscript is too old for this version of the tool.
/**
 * The oldest userscript the tool works fully with. Raise it only when a feature needs the newer script,
 * not on every script release: everyone below it sees a notice.
 * Scripts before 0.5.5 did not send their version ("0" here).
 */
export const MIN_SCRIPT = "0.5.5"

export function older(a, b) {
  const [x, y] = [a, b].map(v => String(v || "0").split(".").map(n => parseInt(n, 10) || 0))
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0)
  return false
}

/**
 * script: version of the running userscript, capture: version that read the game data in use; null = unknown / none.
 * -> "update" (install the new script), "resync" (updated, but the game page still has to be refreshed) or null.
 */
export function scriptNotice({ script = null, capture = null } = {}, min = MIN_SCRIPT) {
  if (script != null && older(script, min)) return "update"
  if (script != null && capture != null && older(capture, min)) return "resync"
  return null
}
