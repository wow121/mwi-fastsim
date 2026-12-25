<script setup>
// Paste one character's exported JSON into the roster: from our userscript's button in the game's profile window
// (carries the name), other combat simulators or MWITools (no name: typed in here).
import { ref, watch } from "vue"
import { ElMessage } from "element-plus"
import { call, store } from "../api.js"
import { joinList, t } from "../i18n.js"
import { nameKey } from "../roster.js"

const HINT = '{"player":{"attackLevel":100, …'
const open = defineModel("open", { type: Boolean, default: false })
const emit = defineEmits(["imported"])
const name = ref("")
const text = ref("")
const busy = ref(false)

function freeName() {
  const used = new Set([...Object.keys(store.roster?.chars || {}), ...store.team.members.map(m => nameKey(m.name))])
  for (let n = 1; ; n++) if (!used.has(nameKey(t("导入角色 {n}", { n })))) return t("导入角色 {n}", { n })
}
watch(open, v => {
  if (!v) return
  text.value = ""
  name.value = freeName()
})
watch(text, v => {
  try {
    const e = JSON.parse(v)
    if (e?.format === "mwi-fastsim-character" && e.name) name.value = String(e.name)
  } catch {}
})
async function run() {
  busy.value = true
  try {
    const r = await call("POST", "/api/character", { name: name.value, text: text.value })
    if (r.dropped.length) ElMessage.warning({ message: t("当前游戏数据里没有这些，已跳过：{list}", { list: joinList(r.dropped) }), duration: 8000 })
    open.value = false
    emit("imported", r)
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <el-dialog v-model="open" :title="t('粘贴导入角色')" width="min(560px, 92vw)" append-to-body>
    <div class="muted" style="margin-bottom: 10px">{{ t("在游戏里点开角色资料，点「导出到战斗工具」，再粘贴到这里。也可以粘贴其他战斗模拟器或 MWITools 导出的单个角色数据（JSON）。") }}</div>
    <el-input v-model="name" :placeholder="t('角色名')" maxlength="40" style="margin-bottom: 8px" />
    <el-input v-model="text" type="textarea" :rows="10" spellcheck="false" :placeholder="HINT" />
    <div class="muted" style="margin-top: 8px">
      {{ t("游戏里导出的数据带角色名和公会加成。其他模拟器和 MWITools 的没有：名字在上面填，公会加成按 0 算，导入后可以在角色设置里改。填已有的名字会存成那个角色的一份新配置。") }}
    </div>
    <template #footer>
      <el-button @click="open = false">{{ t("取消") }}</el-button>
      <el-button type="primary" :loading="busy" :disabled="!text.trim() || !name.trim()" @click="run">{{ t("导入") }}</el-button>
    </template>
  </el-dialog>
</template>
