<script setup>
// Right sidebar: the party (who is simulated, in order) and every character ever imported, each with
// its last configs. Imports never replace the team by themselves: a newly read party waits here until
// the user chooses to use it. Characters are dragged from the list into the party (or the + button).
import { computed, ref } from "vue"
import { ElMessage, ElMessageBox } from "element-plus"
import { call, clone, itemName, loadRoster, loadState, saveTeam, store } from "../api.js"
import { dateTime, joinList, t, tk } from "../i18n.js"

const MAX = 5
const SOURCE = { game: tk("游戏"), site: tk("模拟网站"), edit: tk("手动修改"), team: tk("原有队伍") }
const DND = "application/x-fastsim-roster"

const sortKeys = v => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])])) : v)
function configKey(c) {
  const { id, selected, ...rest } = c || {}
  return JSON.stringify(sortKeys(rest))
}
const nameKey = n => String(n || "").trim().toLowerCase()
const memberByName = n => store.team.members.find(m => nameKey(m.name) === nameKey(n))
const isSelected = m => !!m && store.team.selected.includes(String(m.id))

const party = computed(() => store.team.selected.map(id => store.team.members.find(m => String(m.id) === String(id))).filter(Boolean))
const filter = ref("")
const open = ref({})
// roster characters + team members the roster has never seen (e.g. added from 配队排行)
const chars = computed(() => {
  const list = Object.entries(store.roster?.chars || {}).map(([k, c]) => ({ key: k, name: c.name, updatedAt: c.updatedAt || 0, configs: c.configs || [] }))
  const known = new Set(list.map(c => c.key))
  for (const m of store.team.members) if (!known.has(nameKey(m.name))) list.push({ key: nameKey(m.name), name: m.name || String(m.id), updatedAt: 0, configs: [], teamOnly: true })
  const q = filter.value.trim().toLowerCase()
  return list.filter(c => !q || c.key.includes(q)).sort((a, b) => Number(isSelected(memberByName(b.name))) - Number(isSelected(memberByName(a.name))) || b.updatedAt - a.updatedAt || a.name.localeCompare(b.name))
})
const weapon = c => {
  const w = c?.equipment?.weapon
  return w?.itemHrid ? `${itemName(w.itemHrid)}${w.enhancementLevel ? ` +${w.enhancementLevel}` : ""}` : t("没有武器")
}
const inUse = (c, cfg) => {
  const m = memberByName(c.name)
  return !!m && configKey(m) === configKey(cfg)
}

// ---- pending imported party
const pending = computed(() => store.roster?.pending || null)
const pendingRows = computed(() => {
  const imp = pending.value?.team
  if (!imp) return []
  return imp.selected.map(id => imp.members.find(m => String(m.id) === String(id))).filter(Boolean).map(m => {
    const cur = memberByName(m.name)
    return { name: m.name, state: !cur ? "new" : configKey(cur) !== configKey(m) ? "changed" : isSelected(cur) ? "same" : "out" }
  })
})
const STATE = { new: [tk("新角色"), "success"], changed: [tk("配置有变化"), "warning"], same: [tk("相同"), "info"], out: [tk("未出战"), "info"] }
const busy = ref(false)
async function applyPending() {
  await ElMessageBox.confirm(t("用游戏里读到的队伍替换当前出战队伍？同名角色的配置会被替换（旧配置仍保留在角色列表里），其他角色留在列表中。"), t("替换队伍"), { type: "warning" })
  busy.value = true
  try {
    await call("POST", "/api/roster/apply")
    await loadState()
    ElMessage.success(t("已替换队伍"))
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    busy.value = false
  }
}
async function dismissPending() {
  await call("POST", "/api/roster/dismiss")
  await loadRoster()
}

// ---- party changes (saved right away)
async function persist() {
  try {
    await saveTeam()
  } catch (e) {
    ElMessage.error(e.message)
  }
}
function select(m, before = null) {
  const id = String(m.id)
  const sel = store.team.selected.filter(x => x !== id)
  if (!store.team.selected.includes(id) && sel.length >= MAX) {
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
/** Puts a character into the party: its team config, or `cfg` (one of its roster configs). */
async function addToParty(c, cfg = null, before = null) {
  const cur = memberByName(c.name)
  if (cur && (!cfg || configKey(cur) === configKey(cfg))) {
    if (select(cur, before)) await persist()
    return
  }
  const use = cfg || c.configs[0]?.config
  if (!use) return
  if (cur) {
    if (!isSelected(cur) && party.value.length >= MAX) return ElMessage.warning(t("最多 5 人"))
    await ElMessageBox.confirm(t("用 {time} 的配置替换 {name} 在队伍里的当前配置？", { time: dateTime(c.configs.find(x => x.config === use)?.at || Date.now()), name: c.name }), t("替换配置"), { type: "warning" })
    const i = store.team.members.indexOf(cur)
    store.team.members[i] = { ...clone(use), id: cur.id, selected: true }
    select(store.team.members[i], before)
  } else {
    if (party.value.length >= MAX) return ElMessage.warning(t("最多 5 人"))
    const m = { ...clone(use), id: uniqueId(use.id || nameKey(c.name), store.team.members), selected: true }
    store.team.members.push(m)
    select(m, before)
  }
  await persist()
}
async function removeFromParty(m) {
  store.team.selected = store.team.selected.filter(x => x !== String(m.id))
  await persist()
}
async function deleteChar(c) {
  await ElMessageBox.confirm(t("从角色列表删除 {name} 的全部历史配置？（不影响当前队伍）", { name: c.name }), t("删除"), { type: "warning" })
  await call("POST", "/api/roster/delete", { name: c.name })
  await loadRoster()
}
async function deleteConfig(c, x) {
  await call("POST", "/api/roster/delete", { name: c.name, at: x.at })
  await loadRoster()
}

// ---- drag and drop: { name, at } from the list, { party: id } from the party
const over = ref(null)
function dragStart(e, data) {
  e.dataTransfer.setData(DND, JSON.stringify(data))
  e.dataTransfer.effectAllowed = "move"
}
const payload = e => {
  try {
    return JSON.parse(e.dataTransfer.getData(DND) || "null")
  } catch {
    return null
  }
}
async function dropParty(e, before = null) {
  over.value = null
  const d = payload(e)
  if (!d) return
  if (d.party != null) {
    const m = store.team.members.find(x => String(x.id) === String(d.party))
    if (m && String(m.id) !== String(before) && select(m, before)) await persist()
    return
  }
  const c = chars.value.find(x => x.key === nameKey(d.name)) || chars.value.find(x => x.name === d.name)
  if (!c) return
  const cfg = d.at != null ? c.configs.find(x => x.at === d.at)?.config : null
  await addToParty(c, cfg, before).catch(() => {})
}
async function dropList(e) {
  over.value = null
  const d = payload(e)
  const m = d?.party != null && store.team.members.find(x => String(x.id) === String(d.party))
  if (m) await removeFromParty(m)
}
</script>

<template>
  <div class="roster">
    <el-alert v-if="pending" type="warning" :closable="false" class="roster-pending">
      <template #title>{{ t("{src}读到了新的队伍", { src: t(SOURCE[pending.source] || SOURCE.game) }) }}</template>
      <div class="muted">{{ dateTime(pending.at) }}</div>
      <div v-for="r in pendingRows" :key="r.name" class="roster-line">
        <span class="roster-name">{{ r.name }}</span>
        <el-tag size="small" :type="STATE[r.state][1]">{{ t(STATE[r.state][0]) }}</el-tag>
      </div>
      <div v-if="pending.team.missing?.length" class="muted">{{ t("缺：{list}", { list: joinList(pending.team.missing) }) }}</div>
      <div style="margin-top: 6px">
        <el-button size="small" type="primary" :loading="busy" @click="applyPending">{{ t("替换当前队伍") }}</el-button>
        <el-button size="small" @click="dismissPending">{{ t("忽略") }}</el-button>
      </div>
    </el-alert>

    <div class="roster-title">
      <b>{{ t("出战队伍") }}</b><span class="muted">{{ party.length }}/{{ MAX }}</span>
    </div>
    <div class="roster-party" :class="{ over: over === 'party' }" @dragover.prevent="over = 'party'" @dragleave="over = null" @drop.prevent="dropParty($event)">
      <div v-for="(m, i) in party" :key="m.id" class="roster-card" draggable="true" @dragstart="dragStart($event, { party: m.id })" @dragover.prevent @drop.prevent.stop="dropParty($event, m.id)">
        <span class="muted">{{ i + 1 }}</span>
        <div style="flex: 1; min-width: 0">
          <div class="roster-name">{{ m.name || t("角色{id}", { id: m.id }) }}</div>
          <div class="muted ellipsis">{{ weapon(m) }}</div>
        </div>
        <el-button size="small" text :title="t('移出队伍')" @click="removeFromParty(m)">✕</el-button>
      </div>
      <div v-if="!party.length" class="muted roster-empty">{{ t("把下面的角色拖到这里（最多 5 人）") }}</div>
    </div>

    <div class="roster-title" style="margin-top: 14px">
      <b>{{ t("角色") }}</b><span class="muted">{{ t("每人保留最近 {n} 份配置", { n: 5 }) }}</span>
    </div>
    <el-input v-model="filter" size="small" clearable :placeholder="t('搜索角色')" style="margin-bottom: 6px" />
    <div class="roster-list" :class="{ over: over === 'list' }" @dragover.prevent="over = 'list'" @dragleave="over = null" @drop.prevent="dropList">
      <div v-for="c in chars" :key="c.key" class="roster-char">
        <div class="roster-card" draggable="true" @dragstart="dragStart($event, { name: c.name })">
          <span class="roster-caret" @click="open[c.key] = !open[c.key]">{{ open[c.key] ? "▾" : "▸" }}</span>
          <div style="flex: 1; min-width: 0" @click="open[c.key] = !open[c.key]">
            <div class="roster-name">
              {{ c.name }}
              <el-tag v-if="isSelected(memberByName(c.name))" size="small" type="success">{{ t("出战") }}</el-tag>
            </div>
            <div class="muted ellipsis">{{ c.teamOnly ? t("只在队伍里") : `${t(SOURCE[c.configs[0]?.source] || "")} · ${dateTime(c.updatedAt)}` }}</div>
          </div>
          <el-button v-if="!isSelected(memberByName(c.name))" size="small" text type="primary" :title="t('加入出战队伍')" @click="addToParty(c).catch(() => {})">+</el-button>
        </div>
        <div v-if="open[c.key]" class="roster-configs">
          <div v-for="x in c.configs" :key="x.at" class="roster-card small" draggable="true" @dragstart="dragStart($event, { name: c.name, at: x.at })">
            <div style="flex: 1; min-width: 0">
              <div>{{ dateTime(x.at) }} <el-tag size="small" type="info">{{ t(SOURCE[x.source] || x.source) }}</el-tag><el-tag v-if="inUse(c, x.config)" size="small" type="success" style="margin-left: 4px">{{ t("当前") }}</el-tag></div>
              <div class="muted ellipsis">{{ weapon(x.config) }}</div>
            </div>
            <el-button v-if="!inUse(c, x.config) || !isSelected(memberByName(c.name))" size="small" text type="primary" :title="t('用这份配置出战')" @click="addToParty(c, x.config).catch(() => {})">+</el-button>
            <el-button size="small" text type="danger" :title="t('删除这份配置')" @click="deleteConfig(c, x)">✕</el-button>
          </div>
          <div v-if="!c.configs.length" class="muted" style="padding: 4px 8px">{{ t("还没有历史配置") }}</div>
          <el-button v-if="!c.teamOnly" size="small" text type="danger" @click="deleteChar(c).catch(() => {})">{{ t("删除这个角色") }}</el-button>
        </div>
      </div>
      <div v-if="!chars.length" class="muted roster-empty">{{ t("还没有角色：装好油猴脚本后打开游戏页面，读到的角色会出现在这里。") }}</div>
    </div>
    <div class="muted" style="margin-top: 8px">{{ t("游戏里的队伍变了只会记到这里，不会自动替换出战队伍。把角色拖回列表即移出队伍。") }}</div>
  </div>
</template>

<style scoped>
.roster { padding: 26px 12px 12px; font-size: 13px; }
.roster-title { display: flex; align-items: baseline; gap: 8px; margin-bottom: 6px; }
.roster-pending { margin-bottom: 12px; }
.roster-pending :deep(.el-alert__content) { width: 100%; }
.roster-line { display: flex; align-items: center; gap: 6px; margin: 3px 0; }
.roster-party, .roster-list { border: 1px dashed var(--el-border-color); border-radius: 6px; padding: 6px; min-height: 48px; }
.roster-list { border-style: solid; border-color: var(--el-border-color-lighter); }
.roster-party.over, .roster-list.over { border-color: var(--el-color-primary); background: var(--el-color-primary-light-9); }
.roster-card { display: flex; align-items: center; gap: 6px; padding: 5px 6px; border-radius: 4px; background: var(--el-fill-color-light); margin-bottom: 4px; cursor: grab; }
.roster-card.small { background: var(--el-fill-color-lighter); }
.roster-card .el-button { font-size: 16px; padding: 2px 6px; }
.roster-card:active { cursor: grabbing; }
.roster-name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.roster-caret { width: 12px; cursor: pointer; color: var(--el-text-color-secondary); }
.roster-configs { margin: 0 0 6px 16px; }
.roster-empty { padding: 10px 4px; text-align: center; }
.ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
