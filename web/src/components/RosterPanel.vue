<script setup>
// Right sidebar: the party (who is simulated, in order), every character ever imported with its last configs,
// and the team loadouts. Imports never replace the team by themselves: a newly read party waits here until the
// user chooses to use it. Characters are dragged from the list into the party (or the + button); clicking a
// character opens all of its settings in a dialog (CharacterDialog.vue) over the current page.
import { computed, ref } from "vue"
import { ElMessage, ElMessageBox } from "element-plus"
import { call, clone, itemName, loadRoster, loadState, saveTeam, store } from "../api.js"
import { dateTime, joinList, t, tk } from "../i18n.js"
import { addToParty, charView, configKey, isSelected, MAX_PARTY as MAX, memberByName, nameKey, openMember as openMemberView, openSaved, partyMembers, removeFromParty, reorder, SOURCE } from "../roster.js"
import { fileStamp, saveJson } from "../export.js"
import PasteImport from "./PasteImport.vue"

const DND = "application/x-fastsim-roster"

const party = computed(() => partyMembers())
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

// ---- open a character's settings (dialog): a team member (editable) or a saved config (read only)
const activeMember = computed(() => (charView.open && charView.c == null ? String(charView.m) : null))
const activeChar = computed(() => (!charView.open ? null : charView.c != null ? charView.c : nameKey(store.team.members.find(m => String(m.id) === activeMember.value)?.name)))
const activeAt = computed(() => (charView.open && charView.c != null ? charView.at : null))
function openMember(m) {
  openMemberView(m.id)
}
function openChar(c) {
  const m = memberByName(c.name)
  if (m) return openMember(m)
  if (c.configs[0]) openConfig(c, c.configs[0])
}
function openConfig(c, x) {
  openSaved(c.key, x.at)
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

async function add(c, x = null, before = null) {
  await addToParty(c.name, x, before, c.configs[0]?.config).catch(() => {})
}

// ---- the party as a JSON file, same shape as the stored team: { members, selected, settings }
function exportParty() {
  const members = clone(party.value)
  saveJson({ format: "mwi-fastsim-team", members, selected: members.map(m => String(m.id)), settings: clone(store.team.settings || {}) }, `mwi-fastsim-team-${fileStamp()}`)
}

// ---- one character from pasted JSON (PasteImport.vue)
const pasteOpen = ref(false)
async function pasted(r) {
  await loadRoster()
  ElMessage.success(r.applied ? t("已导入 {name}，并加入出战队伍", { name: r.name }) : t("已导入 {name}，在角色列表里点 + 加入出战队伍", { name: r.name }))
  if (!r.applied) openSaved(nameKey(r.name), r.at)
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

// ---- team loadouts (the whole team's configs and party, saved under a name)
const showLoadouts = ref(false)
const loadoutName = ref("")
async function saveLoadout() {
  const name = loadoutName.value.trim()
  if (!name) return ElMessage.warning(t("请输入方案名称"))
  const list = store.loadouts.filter(l => l.name !== name)
  list.unshift({ name, savedAt: Date.now(), members: clone(store.team.members), selected: [...store.team.selected] })
  await call("PUT", "/api/loadouts", list)
  store.loadouts = list
  loadoutName.value = ""
  ElMessage.success(t("方案已保存"))
}
async function useLoadout(l) {
  await ElMessageBox.confirm(t("载入方案「{name}」？当前队伍的配置和出战队伍会被替换。", { name: l.name }), t("载入"), { type: "warning" })
  store.team.members = clone(l.members)
  store.team.selected = [...l.selected]
  await saveTeam()
  ElMessage.success(t("已载入"))
}
async function deleteLoadout(l) {
  store.loadouts = store.loadouts.filter(x => x !== l)
  await call("PUT", "/api/loadouts", store.loadouts)
}
const loadoutNames = l => joinList(l.selected.map(id => l.members.find(m => String(m.id) === id)?.name).filter(Boolean))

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
    if (m) await reorder(m, before)
    return
  }
  const c = chars.value.find(x => x.key === nameKey(d.name))
  if (!c) return
  await add(c, d.at != null ? c.configs.find(x => x.at === d.at) : null, before)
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
      <el-button size="small" text type="primary" style="margin-left: auto" :disabled="!party.length" @click="exportParty">{{ t("导出队伍为 JSON") }}</el-button>
    </div>
    <div class="roster-party" :class="{ over: over === 'party' }" @dragover.prevent="over = 'party'" @dragleave="over = null" @drop.prevent="dropParty($event)">
      <div v-for="(m, i) in party" :key="m.id" class="roster-card clickable" :class="{ active: activeMember === String(m.id) }" draggable="true"
        @click="openMember(m)" @dragstart="dragStart($event, { party: m.id })" @dragover.prevent @drop.prevent.stop="dropParty($event, m.id)">
        <span class="muted">{{ i + 1 }}</span>
        <div style="flex: 1; min-width: 0">
          <div class="roster-name">{{ m.name || t("角色{id}", { id: m.id }) }}</div>
          <div class="muted ellipsis">{{ weapon(m) }}</div>
        </div>
        <el-button size="small" text :title="t('移出队伍')" @click.stop="removeFromParty(m)">✕</el-button>
      </div>
      <div v-if="!party.length" class="muted roster-empty">{{ t("把下面的角色拖到这里（最多 5 人）") }}</div>
    </div>
    <div v-if="store.team.sample" class="muted roster-note">{{ t("当前是测试队伍：装好油猴脚本后打开游戏页面，读到的角色会自动导入。") }}</div>
    <div v-if="store.team.source === 'game' && store.team.missing?.length" class="roster-note warn">{{ t("缺少队友数据：{list}。在游戏里点开他们的资料页，脚本会自动补上。", { list: joinList(store.team.missing) }) }}</div>

    <div class="roster-title" style="margin-top: 14px">
      <b>{{ t("角色") }}</b><span class="muted">{{ t("每人保留最近 {n} 份配置", { n: 5 }) }}</span>
      <el-button size="small" text type="primary" style="margin-left: auto" @click="pasteOpen = true">{{ t("粘贴导入") }}</el-button>
    </div>
    <el-input v-model="filter" size="small" clearable :placeholder="t('搜索角色')" style="margin-bottom: 6px" />
    <div class="roster-list" :class="{ over: over === 'list' }" @dragover.prevent="over = 'list'" @dragleave="over = null" @drop.prevent="dropList">
      <div v-for="c in chars" :key="c.key" class="roster-char">
        <div class="roster-card clickable" :class="{ active: activeChar === c.key && activeAt == null }" draggable="true" @click="openChar(c)" @dragstart="dragStart($event, { name: c.name })">
          <span class="roster-caret" :title="t('历史配置')" @click.stop="open[c.key] = !open[c.key]">{{ open[c.key] ? "▾" : "▸" }}</span>
          <div style="flex: 1; min-width: 0">
            <div class="roster-name">
              {{ c.name }}
              <el-tag v-if="isSelected(memberByName(c.name))" size="small" type="success">{{ t("出战") }}</el-tag>
            </div>
            <div class="muted ellipsis">{{ c.teamOnly ? t("只在队伍里") : `${t(SOURCE[c.configs[0]?.source] || "")} · ${dateTime(c.updatedAt)}` }}</div>
          </div>
          <el-button v-if="!isSelected(memberByName(c.name))" size="small" text type="primary" :title="t('加入出战队伍')" @click.stop="add(c)">+</el-button>
        </div>
        <div v-if="open[c.key]" class="roster-configs">
          <div v-for="x in c.configs" :key="x.at" class="roster-card small clickable" :class="{ active: activeChar === c.key && activeAt === x.at }" draggable="true"
            @click="openConfig(c, x)" @dragstart="dragStart($event, { name: c.name, at: x.at })">
            <div style="flex: 1; min-width: 0">
              <div>{{ dateTime(x.at) }} <el-tag size="small" type="info">{{ t(SOURCE[x.source] || x.source) }}</el-tag><el-tag v-if="inUse(c, x.config)" size="small" type="success" style="margin-left: 4px">{{ t("当前") }}</el-tag></div>
              <div class="muted ellipsis">{{ weapon(x.config) }}</div>
            </div>
            <el-button v-if="!inUse(c, x.config) || !isSelected(memberByName(c.name))" size="small" text type="primary" :title="t('用这份配置出战')" @click.stop="add(c, x)">+</el-button>
            <el-button size="small" text type="danger" :title="t('删除这份配置')" @click.stop="deleteConfig(c, x)">✕</el-button>
          </div>
          <div v-if="!c.configs.length" class="muted" style="padding: 4px 8px">{{ t("还没有历史配置") }}</div>
          <el-button v-if="!c.teamOnly" size="small" text type="danger" @click="deleteChar(c).catch(() => {})">{{ t("删除这个角色") }}</el-button>
        </div>
      </div>
      <div v-if="!chars.length" class="muted roster-empty">{{ t("还没有角色：装好油猴脚本后打开游戏页面，读到的角色会出现在这里。") }}</div>
    </div>
    <div class="muted" style="margin-top: 8px">{{ t("点角色查看和修改全部设置。游戏里的队伍变了只会记到这里，不会自动替换出战队伍。把角色拖回列表即移出队伍。") }}</div>

    <div class="roster-title clickable" style="margin-top: 14px" @click="showLoadouts = !showLoadouts">
      <span class="roster-caret">{{ showLoadouts ? "▾" : "▸" }}</span><b>{{ t("配装方案") }}</b><span class="muted">{{ t("保存/切换整队配置") }}</span>
    </div>
    <div v-if="showLoadouts">
      <div class="roster-line">
        <el-input v-model="loadoutName" :placeholder="t('方案名称')" size="small" @keyup.enter="saveLoadout" />
        <el-button size="small" @click="saveLoadout">{{ t("保存") }}</el-button>
      </div>
      <div v-for="l in store.loadouts" :key="l.name" class="roster-card small">
        <div style="flex: 1; min-width: 0">
          <div class="roster-name">{{ l.name }}</div>
          <div class="muted ellipsis" :title="loadoutNames(l)">{{ loadoutNames(l) }}</div>
          <div class="muted">{{ dateTime(l.savedAt) }}</div>
        </div>
        <el-button size="small" text type="primary" @click="useLoadout(l).catch(() => {})">{{ t("载入") }}</el-button>
        <el-button size="small" text type="danger" :title="t('删除')" @click="deleteLoadout(l)">✕</el-button>
      </div>
      <div v-if="!store.loadouts.length" class="muted roster-empty">{{ t("暂无方案") }}</div>
    </div>

    <PasteImport v-model:open="pasteOpen" @imported="pasted" />
  </div>
</template>

<style scoped>
.roster { padding: 26px 12px 12px; font-size: 13px; }
.roster-title { display: flex; align-items: baseline; gap: 8px; margin-bottom: 6px; }
.roster-pending { margin-bottom: 12px; }
.roster-pending :deep(.el-alert__content) { width: 100%; }
.roster-line { display: flex; align-items: center; gap: 6px; margin: 3px 0 6px; }
.roster-party, .roster-list { border: 1px dashed var(--el-border-color); border-radius: 6px; padding: 6px; min-height: 48px; }
.roster-list { border-style: solid; border-color: var(--el-border-color-lighter); }
.roster-party.over, .roster-list.over { border-color: var(--el-color-primary); background: var(--el-color-primary-light-9); }
.roster-card { display: flex; align-items: center; gap: 6px; padding: 5px 6px; border-radius: 4px; background: var(--el-fill-color-light); margin-bottom: 4px; border: 1px solid transparent; }
.roster-card[draggable="true"] { cursor: grab; }
.roster-card.small { background: var(--el-fill-color-lighter); }
.roster-card.clickable:hover { border-color: var(--el-border-color); }
.roster-card.active { border-color: var(--el-color-primary); background: var(--el-color-primary-light-9); }
.roster-card .el-button { font-size: 16px; padding: 2px 6px; margin-left: 0; }
.roster-card:active { cursor: grabbing; }
.clickable { cursor: pointer; }
.roster-name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.roster-caret { width: 12px; cursor: pointer; color: var(--el-text-color-secondary); }
.roster-configs { margin: 0 0 6px 16px; }
.roster-empty { padding: 10px 4px; text-align: center; }
.roster-note { margin-top: 6px; line-height: 1.5; }
.roster-note.warn { color: var(--el-color-warning); }
.ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
