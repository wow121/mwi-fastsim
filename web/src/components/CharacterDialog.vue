<script setup>
// All settings of one character, in a dialog over whatever page is open (opened from the right sidebar).
// Non-modal: the page and the sidebar stay usable, clicking another character switches the dialog.
// A team member is edited on a copy, written back on "保存修改"; a saved roster config is shown read only.
import { computed, ref, watch } from "vue"
import { ElMessage } from "element-plus"
import { abilityName, clone, itemName, recordRoster, saveTeam, store } from "../api.js"
import { dateTime, t, tk } from "../i18n.js"
import TriggerEditor from "./TriggerEditor.vue"
import { addToParty, charView, closeView, configKey, isSelected, memberByName, openMember, removeFromParty, SOURCE } from "../roster.js"

const SLOTS = [["weapon", tk("武器")], ["off_hand", tk("副手")], ["head", tk("头")], ["body", tk("身体")], ["legs", tk("腿")], ["hands", tk("手")], ["feet", tk("脚")], ["back", tk("背")], ["neck", tk("项链")], ["earrings", tk("耳环")], ["ring", tk("戒指")], ["pouch", tk("袋子")], ["charm", tk("护符")], ["trinket", tk("饰品")], ["belt", tk("腰带")]]
const SKILLS = [["stamina", tk("耐力")], ["intelligence", tk("智力")], ["attack", tk("攻击")], ["melee", tk("近战")], ["defense", tk("防御")], ["ranged", tk("远程")], ["magic", tk("魔法")]]
const o = computed(() => store.options)
// the belt slot only with game data that has belts (test-server data for now)
const slots = computed(() => SLOTS.filter(([s]) => s !== "belt" || o.value.equipment.belt?.length))
const dirty = computed({ get: () => charView.dirty, set: v => (charView.dirty = v) })
const saved = computed(() => {
  const c = charView.c != null && store.roster?.chars?.[charView.c]
  const x = c && (c.configs.find(x => x.at === charView.at) || c.configs[0])
  return x ? { name: c.name, ...x } : null
})
const teamMember = computed(() => (charView.c == null && charView.m != null ? store.team.members.find(m => String(m.id) === String(charView.m)) || null : null))
const readOnly = computed(() => !!saved.value)
// what the form edits: a copy of the team member / of the saved config
const member = ref(null)
const source = computed(() => (saved.value ? saved.value.config : teamMember.value))
watch(() => [charView.open, charView.m, charView.c, charView.at], () => {
  member.value = charView.open && source.value ? clone(source.value) : null
  dirty.value = false
}, { immediate: true })
// the member changed outside (sidebar, an import, an applied optimizer result): follow it unless edited here
watch(() => (source.value ? configKey(source.value) : null), k => {
  if (!charView.open) return
  if (!k) member.value = null
  else if (!dirty.value) member.value = clone(source.value)
})
async function useSaved() {
  const m = await addToParty(saved.value.name, saved.value, null).catch(() => null)
  if (m) openMember(m.id)
}
async function toggleParty() {
  const m = teamMember.value
  if (isSelected(m)) await removeFromParty(m)
  else await addToParty(m.name).catch(() => {})
}
const inTeam = computed(() => (saved.value ? memberByName(saved.value.name) : null))

function ensureSlot(m, slot) {
  m.equipment[slot] ||= { itemHrid: "", enhancementLevel: 0 }
  return m.equipment[slot]
}
function trig(m, hrid) {
  return computed({
    get: () => (m.triggerMap && Object.prototype.hasOwnProperty.call(m.triggerMap, hrid) ? m.triggerMap[hrid] : null),
    set: v => {
      m.triggerMap ||= {}
      if (v == null) delete m.triggerMap[hrid]
      else m.triggerMap[hrid] = v
      dirty.value = true
    },
  })
}
const triggerTargets = computed(() => {
  const m = member.value
  if (!m) return []
  const list = [...(m.abilities || []).map(a => a.abilityHrid), ...(m.food || []), ...(m.drinks || [])].filter(Boolean)
  return [...new Set(list)].map(h => ({ hrid: h, name: itemName(h) !== h ? itemName(h) : abilityName(h), model: trig(m, h) }))
})
// Teammates' profiles only show equipped abilities, so every ability stays selectable:
// learned ones first (with their level), the rest at a level the user types in.
const learnedMap = computed(() => {
  const m = member.value
  const map = { ...(m?.abilityLevelMap || {}) }
  for (const a of m?.abilities || []) if (a.abilityHrid) map[a.abilityHrid] ||= a.level
  return map
})
const learned = computed(() => o.value.abilities.filter(a => learnedMap.value[a.hrid]).map(a => ({ ...a, level: learnedMap.value[a.hrid] })))
const abilityOptions = computed(() => [...learned.value, ...o.value.abilities.filter(a => !learnedMap.value[a.hrid]).map(a => ({ ...a, level: 0 }))])
function setAbility(i, hrid) {
  const m = member.value
  const lv = m.abilityLevelMap?.[hrid] || m.abilities[i].level || 1
  m.abilities[i] = { abilityHrid: hrid || "", level: hrid ? lv : 1 }
  if (hrid) m.abilityLevelMap = { ...(m.abilityLevelMap || {}), [hrid]: lv }
  dirty.value = true
}
function setAbilityLevel(a) {
  const m = member.value
  if (a.abilityHrid) m.abilityLevelMap = { ...(m.abilityLevelMap || {}), [a.abilityHrid]: a.level }
  dirty.value = true
}
// ---- talismans: member.talismans[slot - 1] = { modifiers: [{ hrid, grade }] } | null
const GROUPS = [["offense", tk("进攻词条")], ["defense", tk("防御词条")], ["utility", tk("辅助词条")], ["special", tk("特殊词条")]]
const modGroups = computed(() => GROUPS.map(([key, label]) => ({ key, label: t(label), list: (o.value.talismanModifiers || []).filter(x => x.group === key) })).filter(g => g.list.length))
const modInfo = computed(() => Object.fromEntries((o.value.talismanModifiers || []).map(x => [x.hrid, x])))
const belt = computed(() => {
  const e = member.value?.equipment?.belt
  const b = e?.itemHrid ? o.value.belts?.[e.itemHrid] : null
  if (!b) return { slots: 0, power: 0 }
  return { slots: b.slots, power: b.power + b.bonus * (o.value.enhancementBonus?.[e.enhancementLevel || 0] || 0) }
})
const mod = (k, j) => member.value?.talismans?.[k]?.modifiers?.[j] || { hrid: "", grade: 1 }
function setMod(k, j, field, v) {
  const m = member.value
  m.talismans = Array.from({ length: 3 }, (_, i) => m.talismans?.[i] || null)
  const tl = (m.talismans[k] ||= { modifiers: [] })
  const list = tl.modifiers
  if (field === "hrid" && !v) list.splice(j, 1)
  else if (j >= list.length) list.push({ hrid: field === "hrid" ? v : "", grade: field === "grade" ? v : 1 })
  else list[j] = { ...list[j], [field]: v }
  tl.modifiers = list.filter(x => x.hrid)
  if (!tl.modifiers.length) m.talismans[k] = null
  dirty.value = true
}
function pickTalisman(k, i) {
  const m = member.value
  m.talismans = Array.from({ length: 3 }, (_, x) => m.talismans?.[x] || null)
  m.talismans[k] = clone(m.talismanLibrary[i])
  dirty.value = true
}
function clearTalisman(k) {
  const m = member.value
  if (!m.talismans?.[k]) return
  m.talismans = m.talismans.map((x, i) => (i === k ? null : x))
  dirty.value = true
}
// one of the character's loadouts from the game: fills in the draft, "保存修改" keeps it. Parts the
// (older) userscript did not send stay as they are.
function applyLoadout(id) {
  const m = member.value
  const l = m.loadouts?.find(x => x.id === id)
  if (!l) return
  const { equipment, abilities, food, drinks, talismans, triggerMap } = clone(l)
  Object.assign(m, { equipment, abilities }, food && { food }, drinks && { drinks }, talismans && { talismans })
  m.triggerMap = { ...(m.triggerMap || {}), ...triggerMap }
  dirty.value = true
  ElMessage.success(t("已填入配装「{name}」，点「保存修改」生效", { name: l.name }))
}
const fmtMod = (x, v) => (x.isPercent ? `+${(v * 100).toFixed(2).replace(/\.?0+$/, "")}%` : `+${Number(v.toFixed(2))}`)
function modValue(k, j) {
  const m = mod(k, j)
  const x = modInfo.value[m.hrid]
  const v = x?.gradeValues?.[m.grade - 1]
  return x && Number.isFinite(v) ? fmtMod(x, v * (1 + belt.value.power)) : ""
}
const talismanLabel = tl => tl.modifiers.map(m => `${modInfo.value[m.hrid]?.name || m.hrid} G${m.grade}`).join(" / ")
// house rooms / guild buffs: missing keys read as 0, writes create the map
function setHouse(h, v) {
  member.value.houseRooms = { ...(member.value.houseRooms || {}), [h]: Math.max(0, Math.floor(Number(v) || 0)) }
  dirty.value = true
}
function setGuild(h, v) {
  member.value.guildBuffs = { ...(member.value.guildBuffs || {}), [h]: Math.max(0, Math.floor(Number(v) || 0)) }
  dirty.value = true
}
const shrineOf = h => {
  const v = member.value?.guildBuffCaps?.[h]
  return v == null || !Number.isFinite(Number(v)) ? null : Number(v)
}
const houseGroups = computed(() => [[t("战斗房屋"), o.value.houseRooms.filter(h => h.combat)], [t("其他房屋（只加全局经验和稀有发现）"), o.value.houseRooms.filter(h => !h.combat)]])
async function save() {
  const i = store.team.members.findIndex(m => String(m.id) === String(charView.m))
  if (i < 0) return ElMessage.error(t("这个角色已经不在队伍里"))
  store.team.members[i] = clone(member.value)
  dirty.value = false
  await saveTeam()
  // hand-edited configs join the character's recent configs in the right sidebar
  if (!String(member.value.id).startsWith("comp-")) await recordRoster([member.value]).catch(() => {})
  ElMessage.success(t("已保存"))
}
function revert() {
  member.value = clone(source.value)
  dirty.value = false
}
</script>

<template>
  <el-dialog :model-value="charView.open" :before-close="() => closeView()" :modal="false" modal-penetrable :lock-scroll="false" :close-on-click-modal="false"
    draggable append-to-body width="min(1000px, max(640px, calc(100vw - 560px)))" top="6vh" class="char-dialog">
    <template #header>
      <div class="row">
        <b style="font-size: 16px">{{ member ? member.name || t("角色{id}", { id: member.id }) : t("角色") }}</b>
        <template v-if="readOnly">
          <el-tag type="info">{{ t("历史配置（只读）") }}</el-tag>
          <span class="muted">{{ dateTime(saved.at) }} · {{ t(SOURCE[saved.source] || saved.source) }}</span>
          <span style="flex: 1" />
          <el-button v-if="inTeam" size="small" @click="openMember(inTeam.id)">{{ t("看队伍里的当前配置") }}</el-button>
          <el-button size="small" type="primary" @click="useSaved">{{ t("用这份配置出战") }}</el-button>
        </template>
        <template v-else-if="teamMember">
          <el-tag :type="isSelected(teamMember) ? 'success' : 'info'">{{ isSelected(teamMember) ? t("出战") : t("不在出战队伍") }}</el-tag>
          <el-button size="small" text type="primary" @click="toggleParty">{{ isSelected(teamMember) ? t("移出队伍") : t("加入出战队伍") }}</el-button>
          <span style="flex: 1" />
          <el-select v-if="member?.loadouts?.length" :model-value="null" :placeholder="t('套用游戏里的配装')" size="small" style="width: 170px" @update:model-value="applyLoadout">
            <el-option v-for="l in member.loadouts" :key="l.id" :label="l.name || t('配装 {id}', { id: l.id })" :value="l.id" />
          </el-select>
          <el-tag v-if="dirty" type="warning">{{ t("未保存") }}</el-tag>
          <el-button size="small" :disabled="!dirty" @click="revert">{{ t("撤销修改") }}</el-button>
          <el-button size="small" type="primary" :disabled="!dirty" @click="save">{{ t("保存修改") }}</el-button>
        </template>
      </div>
      <div class="muted" style="margin-top: 6px">{{ readOnly ? t("这是角色列表里保存的一份历史配置，不能修改；要用它就点「用这份配置出战」。") : t("改完点「保存修改」。窗口开着时，下面的页面照常可用；在右侧栏点别的角色就切换过去。") }}</div>
    </template>
      <el-empty v-if="!member" :description="t('这个角色已经不在队伍里')" />
      <el-form v-else :disabled="readOnly" @submit.prevent>
      <el-tabs @tab-change="() => {}">
        <el-tab-pane :label="t('装备')">
          <div class="grid" style="grid-template-columns: repeat(auto-fill, minmax(330px, 1fr))">
            <div v-for="[slot, label] in slots" :key="slot" class="row">
              <span style="width: 40px" class="muted">{{ t(label) }}</span>
              <el-select v-model="ensureSlot(member, slot).itemHrid" filterable clearable size="small" style="width: 200px" @change="dirty = true">
                <el-option v-for="it in o.equipment[slot] || []" :key="it.hrid" :label="it.name" :value="it.hrid" />
              </el-select>
              <el-input-number v-model="ensureSlot(member, slot).enhancementLevel" :min="0" :max="o.enhancementCap" size="small" style="width: 80px" @change="dirty = true" />
            </div>
          </div>
        </el-tab-pane>
        <el-tab-pane v-if="o.talismanModifiers?.length" :label="t('符石')">
          <div class="muted" style="margin-bottom: 10px">
            {{ belt.slots ? t("腰带：{n} 个符石槽，符石威力 +{p}%（词条数值 ×{m}）", { n: belt.slots, p: (belt.power * 100).toFixed(1), m: (1 + belt.power).toFixed(3) }) : t("没有装腰带：符石不生效。先在「装备」里选腰带。") }}
          </div>
          <div v-for="k in 3" :key="k" style="margin-bottom: 14px">
            <div class="row" style="margin-bottom: 4px">
              <b>{{ t("符石槽 {i}", { i: k }) }}</b>
              <span v-if="k > belt.slots" class="bad">{{ t("腰带没有这个槽，不生效") }}</span>
              <el-select v-if="member.talismanLibrary?.length" :model-value="null" :placeholder="t('从角色的符石里选')" size="small" style="width: 300px" @update:model-value="v => pickTalisman(k - 1, v)">
                <el-option v-for="(x, i) in member.talismanLibrary" :key="i" :label="talismanLabel(x)" :value="i" />
              </el-select>
              <el-button v-if="member.talismans?.[k - 1]" size="small" text type="danger" @click="clearTalisman(k - 1)">{{ t("清空") }}</el-button>
            </div>
            <div v-for="j in Math.min(o.talismanMaxModifiers, (member.talismans?.[k - 1]?.modifiers?.length || 0) + 1)" :key="j" class="row" style="margin-bottom: 4px">
              <el-select :model-value="mod(k - 1, j - 1).hrid" filterable clearable size="small" style="width: 200px" :placeholder="t('词条')" @update:model-value="v => setMod(k - 1, j - 1, 'hrid', v)">
                <el-option-group v-for="g in modGroups" :key="g.key" :label="g.label">
                  <el-option v-for="x in g.list" :key="x.hrid" :label="x.name" :value="x.hrid" />
                </el-option-group>
              </el-select>
              <span class="muted">{{ t("品级") }}</span>
              <el-input-number :model-value="mod(k - 1, j - 1).grade" :min="1" :max="6" size="small" style="width: 90px" :disabled="!mod(k - 1, j - 1).hrid" @change="v => setMod(k - 1, j - 1, 'grade', v)" />
              <span>{{ modValue(k - 1, j - 1) }}</span>
            </div>
          </div>
          <div class="muted">{{ t("同一属性在几个符石上会直接相加；制裁、破甲、过量伤害、回响、坚守这五个特效不叠加，只算品级最高的那条。特效按游戏里的说明模拟，细节等正式服上线后再核对。") }}</div>
        </el-tab-pane>
        <el-tab-pane :label="t('技能')">
          <div v-for="(a, i) in member.abilities" :key="i" class="row" style="margin-bottom: 6px">
            <span style="width: 70px" class="muted">{{ i === 0 ? t("特殊技能") : t("技能 {i}", { i }) }}</span>
            <el-select :model-value="a.abilityHrid" filterable clearable size="small" style="width: 220px" @update:model-value="v => setAbility(i, v)">
              <el-option v-for="x in abilityOptions.filter(x => (i === 0) === x.isSpecial)" :key="x.hrid" :label="x.level ? `${x.name} Lv.${x.level}` : t('{name}（未读到）', { name: x.name })" :value="x.hrid" />
            </el-select>
            <el-input-number v-model="a.level" :min="1" :max="200" size="small" style="width: 90px" @change="setAbilityLevel(a)" />
            <span v-if="(member.levels?.intelligence ?? 1) < (o.slotRequirements[i + 1] ?? 0)" class="bad">{{ t("智力不足，未解锁") }}</span>
          </div>
          <div class="muted">{{ t("已学技能 {n} 个（来自插件数据）。队友只能读到正在装备的技能，其他技能标“未读到”，选上后填等级即可。", { n: learned.length }) }}</div>
        </el-tab-pane>
        <el-tab-pane :label="t('食物/饮料')">
          <div v-for="(kind, k) in [['food', t('食物'), o.food], ['drinks', t('饮料'), o.drinks]]" :key="k">
            <div v-for="i in 3" :key="i" class="row" style="margin-bottom: 6px">
              <span style="width: 60px" class="muted">{{ kind[1] }} {{ i }}</span>
              <el-select v-model="member[kind[0]][i - 1]" filterable clearable size="small" style="width: 240px" @change="dirty = true">
                <el-option v-for="x in kind[2]" :key="x.hrid" :label="x.name" :value="x.hrid" />
              </el-select>
            </div>
          </div>
        </el-tab-pane>
        <el-tab-pane :label="t('触发条件')">
          <div v-for="tt in triggerTargets" :key="tt.hrid" style="margin-bottom: 12px">
            <b>{{ tt.name }}</b>
            <TriggerEditor v-model="tt.model.value" />
          </div>
        </el-tab-pane>
        <el-tab-pane :label="t('等级#tab')">
          <div class="row">
            <div v-for="[k, label] in SKILLS" :key="k" class="row">
              <span class="muted">{{ t(label) }}</span>
              <el-input-number v-model="member.levels[k]" :min="1" :max="200" size="small" style="width: 90px" @change="dirty = true" />
            </div>
          </div>
        </el-tab-pane>
        <el-tab-pane :label="t('房屋/神龛')">
          <div v-for="[title, rooms] in houseGroups" :key="title" style="margin-bottom: 12px">
            <div class="muted" style="margin-bottom: 6px">{{ title }}</div>
            <div class="grid" style="grid-template-columns: repeat(auto-fill, minmax(210px, 1fr))">
              <div v-for="h in rooms" :key="h.hrid" class="row">
                <span style="width: 90px; white-space: nowrap">{{ h.name }}</span>
                <el-input-number :model-value="Number(member.houseRooms?.[h.hrid] || 0)" :min="0" :max="h.maxLevel" size="small" style="width: 90px" @change="v => setHouse(h.hrid, v)" />
              </div>
            </div>
          </div>
          <div class="muted" style="margin-bottom: 6px">{{ t("公会神龛加成（个人等级）") }}</div>
          <div v-for="g in o.guildBuffs" :key="g.hrid" class="row" style="margin-bottom: 6px">
            <span style="width: 290px; white-space: nowrap">{{ g.shrine }} · {{ g.name }}</span>
            <el-input-number :model-value="Number(member.guildBuffs?.[g.hrid] || 0)" :min="0" :max="g.maxLevel" size="small" style="width: 90px" @change="v => setGuild(g.hrid, v)" />
            <span v-if="shrineOf(g.hrid) != null" class="muted">{{ t("公会神龛 {n} 级", { n: shrineOf(g.hrid) }) }}</span>
            <span v-if="shrineOf(g.hrid) != null && Number(member.guildBuffs?.[g.hrid] || 0) > shrineOf(g.hrid)" class="bad">{{ t("高于公会神龛等级，游戏里只按 {n} 级生效", { n: shrineOf(g.hrid) }) }}</span>
          </div>
          <el-alert v-if="!member.guildBuffCaps" type="info" :closable="false" show-icon style="margin-top: 6px">
            <template #title>{{ t("队友的神龛加成取自队友的个人资料页；资料页看不到公会神龛等级，这里不做限制，按个人等级模拟。如果公会神龛比个人等级低，请手动改小。") }}</template>
          </el-alert>
        </el-tab-pane>
      </el-tabs>
      </el-form>
  </el-dialog>
</template>

<style>
.char-dialog .el-dialog__body { max-height: 72vh; overflow-y: auto; padding-top: 4px; }
.char-dialog .el-dialog__header { padding-right: 40px; }
</style>
