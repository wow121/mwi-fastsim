// Party / roster operations shared by the right sidebar (RosterPanel.vue) and the character dialog (CharacterDialog.vue).
import { reactive } from "vue"
import { ElMessage, ElMessageBox } from "element-plus"
import { clone, saveTeam, store } from "./api.js"
import { dateTime, t, tk } from "./i18n.js"

export const MAX_PARTY = 5
export const SOURCE = { game: tk("游戏"), site: tk("模拟网站"), paste: tk("粘贴"), edit: tk("手动修改"), team: tk("原有队伍") }

const sortKeys = v => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])])) : v)
/** A member config without what only places it in a team (id, selected), for comparing. */
export function configKey(c) {
  const { id, selected, ...rest } = c || {}
  return JSON.stringify(sortKeys(rest))
}
export const nameKey = n => String(n || "").trim().toLowerCase()
export const memberByName = n => store.team.members.find(m => nameKey(m.name) === nameKey(n))
export const isSelected = m => !!m && store.team.selected.includes(String(m.id))
export const partyMembers = () => store.team.selected.map(id => store.team.members.find(m => String(m.id) === String(id))).filter(Boolean)

async function persist() {
  try {
    await saveTeam()
  } catch (e) {
    ElMessage.error(e.message)
  }
}
/** Selects `m` (placed before the member with id `before`, else last); false when the party is full. */
function select(m, before = null) {
  const id = String(m.id)
  const sel = store.team.selected.filter(x => x !== id)
  if (!store.team.selected.includes(id) && sel.length >= MAX_PARTY) {
    ElMessage.warning(t("最多 5 人"))
    return false
  }
  const at = before == null ? -1 : sel.indexOf(String(before))
  if (at < 0) sel.push(id)
  else sel.splice(at, 0, id)
  store.team.selected = sel
  return true
}
function uniqueId(id, list) {
  const used = new Set(list.map(m => String(m.id)))
  if (!used.has(String(id))) return String(id)
  for (let i = 2; ; i++) if (!used.has(`${id}-${i}`)) return `${id}-${i}`
}
/** Moves a party member before another one (`before` = id). */
export async function reorder(m, before) {
  if (String(m.id) !== String(before) && select(m, before)) await persist()
}
/**
 * Puts a character into the party: its team config, or `entry` ({ at, config }, one of its roster configs,
 * which replaces the team's config of that character after a confirmation). Rejects when cancelled.
 * Returns the team member.
 */
export async function addToParty(name, entry = null, before = null, latest = null) {
  const cur = memberByName(name)
  if (cur && (!entry || configKey(cur) === configKey(entry.config))) {
    if (select(cur, before)) await persist()
    return cur
  }
  const use = entry?.config || latest
  if (!use) return null
  if (cur) {
    if (!isSelected(cur) && partyMembers().length >= MAX_PARTY) return ElMessage.warning(t("最多 5 人")), null
    await ElMessageBox.confirm(t("用 {time} 的配置替换 {name} 在队伍里的当前配置？", { time: dateTime(entry.at), name }), t("替换配置"), { type: "warning" })
    const i = store.team.members.indexOf(cur)
    store.team.members[i] = { ...clone(use), id: cur.id, selected: true }
    select(store.team.members[i], before)
    await persist()
    return store.team.members[i]
  }
  if (partyMembers().length >= MAX_PARTY) return ElMessage.warning(t("最多 5 人")), null
  const m = { ...clone(use), id: uniqueId(use.id || nameKey(name), store.team.members), selected: true }
  store.team.members.push(m)
  select(m, before)
  await persist()
  return m
}
export async function removeFromParty(m) {
  store.team.selected = store.team.selected.filter(x => x !== String(m.id))
  await persist()
}

// ---- the character dialog (CharacterDialog.vue): which character is shown, opened from the sidebar
// m: a team member's id (editable copy); c + at: one of a roster character's saved configs (read only).
export const charView = reactive({ open: false, m: null, c: null, at: null, dirty: false })
/** True when nothing unsaved would be lost (asks first). */
async function leaveDraft() {
  if (!charView.open || !charView.dirty) return true
  try {
    await ElMessageBox.confirm(t("这个角色有未保存的修改，放弃吗？"), t("未保存的修改"), { type: "warning", confirmButtonText: t("放弃修改"), cancelButtonText: t("继续编辑") })
    charView.dirty = false
    return true
  } catch {
    return false
  }
}
export async function openMember(id) {
  if (charView.open && charView.c == null && String(charView.m) === String(id)) return
  if (await leaveDraft()) Object.assign(charView, { open: true, m: String(id), c: null, at: null, dirty: false })
}
export async function openSaved(key, at) {
  if (await leaveDraft()) Object.assign(charView, { open: true, m: null, c: String(key), at, dirty: false })
}
export async function closeView() {
  if (await leaveDraft()) Object.assign(charView, { open: false, dirty: false })
}
