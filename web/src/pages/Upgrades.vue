<script setup>
import { computed, ref, watch } from "vue"
import { ElMessage } from "element-plus"
import { defaultExtra, defaultTarget, int, money, selectedMembers } from "../api.js"
import JobRunner from "../components/JobRunner.vue"
import TargetPicker from "../components/TargetPicker.vue"
import ExtraBuffs from "../components/ExtraBuffs.vue"
import { joinList, t, tk } from "../i18n.js"

const load = (k, d) => {
  try {
    const v = JSON.parse(localStorage.getItem(k))
    return v ?? d
  } catch {
    return d
  }
}
const save = (k, v) => {
  try {
    localStorage.setItem(k, JSON.stringify(v))
  } catch {}
}

const members = computed(() => selectedMembers())
const target = ref(defaultTarget())
const extra = ref(defaultExtra())
const hours = ref(12)
const seeds = ref(16)
const replacements = ref(true)
const optimize = ref(members.value.map((_, i) => i))
const plan = ref(load("fastsim-upgrade-plan", { cash: {}, other: {}, horizons: [30, 60], tax: 4, maxLevelUp: 6, keepEnd: false, houses: true, guild: true, refinedUnrefine: false }))
if (!plan.value.cash) plan.value.cash = {}
if (!plan.value.other) plan.value.other = {}
if (plan.value.houses == null) plan.value.houses = true
if (plan.value.guild == null) plan.value.guild = true
if (plan.value.levels == null) plan.value.levels = true
// charms: off by default (a big share of the run for a small gain); once for saved settings too
if (!plan.value.charmsOff) Object.assign(plan.value, { charms: false, charmsOff: true })
if (!plan.value.objective) plan.value.objective = "wealth"
if (plan.value.paybackDays == null) plan.value.paybackDays = 180
if (!plan.value.buyPrice) plan.value.buyPrice = "ask"
if (!plan.value.sellPrice) plan.value.sellPrice = "bid"
delete plan.value.budget
delete plan.value.otherIncome
watch(plan, v => save("fastsim-upgrade-plan", v), { deep: true })
const result = ref(null)
const OBJECTIVE_TEXT = {
  wealth: tk("期末现金 + 装备、技能、房子能卖的钱最多：只做规划期内能回本的提升"),
  income: tk("期末日利润最高，花的钱要在规划期 + 上面的天数内赚回来"),
  score: tk("期末战斗评分（装备、战斗房子、已装备技能的市价，参照 MWITools，不含公会）涨得最多，评分一样时比总资产"),
}
const kinds = ref([])
const tab = ref("")
// result view: purchase plan / single upgrades / level growth
const view = ref("plan")
// purchase plan: show one member's steps only (plan order kept); "" = everyone
const planMember = ref("")
const planSteps = p => (planMember.value ? p.steps.filter(x => x.memberName === planMember.value) : p.steps)

function params() {
  if (!members.value.length) return ElMessage.warning(t("先在右侧栏把角色拖进出战队伍"))
  if (!plan.value.horizons.length) return ElMessage.warning(t("至少选一个规划天数"))
  const p = plan.value
  return {
    members: members.value, target: target.value, extra: extra.value, hours: hours.value, seeds: seeds.value, replacements: replacements.value, optimize: optimize.value,
    houses: p.houses !== false, guild: p.guild !== false, refinedResale: p.refinedUnrefine ? "unrefine" : "market", budgets: members.value.map(m => (p.cash[m.name] || 0) * 1e6), otherIncomes: members.value.map(m => (p.other[m.name] || 0) * 1e6), horizons: p.horizons, tax: p.tax / 100, maxLevelUp: p.maxLevelUp, keepEnd: p.keepEnd, buyPrice: p.buyPrice, sellPrice: p.sellPrice, objective: p.objective, paybackDays: p.paybackDays, levels: p.levels !== false, charms: p.charms !== false,
  }
}
function onResult(r) {
  result.value = r
  if (!r?.plans?.some(p => String(p.days) === tab.value)) tab.value = String(r?.plans?.at(-1)?.days ?? "")
  if (!r?.names?.includes(planMember.value)) planMember.value = ""
}
const slotNames = computed(() => [...new Set((result.value?.rows || []).map(r => r.slotName))])
const rows = computed(() => (result.value?.rows || []).filter(r => !kinds.value.length || kinds.value.includes(r.slotName)))
const sign = v => (v >= 0 ? "+" : "") + money(v)
// combat score as a plain number (fair value in millions, like MWITools' build score)
const score = v => (v == null || !Number.isFinite(v) ? "—" : (v / 1e6).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 }))
const signScore = v => (v >= 0 ? "+" : "") + score(v)
const day = d => (d < 0.05 ? t("现在") : t("第 {d} 天", { d: d.toFixed(1) }))
// charm per stage and member, with the value of one level of each skill at that stage
const charmRows = computed(() => {
  const st = result.value?.levels?.stages || []
  const prev = {}
  return st.flatMap(g => g.members.map(m => {
    const changed = prev[m.member] !== undefined && prev[m.member] !== m.charm
    prev[m.member] = m.charm
    return { stage: t("第 {a}–{b} 天", { a: g.from, b: g.to }), name: m.name, charm: m.charm, cost: m.cost, changed, values: m.values.slice().sort((a, b) => b.perLevel - a.perLevel).map(v => `${v.name} ${sign(v.perLevel)}`).join(t("，")) || "—" }
  }))
})

// level growth: one row per member and skill, then the team's profit from levels alone
const levelRows = computed(() => {
  const L = result.value?.levels
  if (!L) return []
  const rows = L.members.flatMap(m => m.skills.map(s => ({ member: m.name, ...s })))
  rows.push({ member: t("全队"), name: t("利润/天"), gain: true, at: L.gains.map(g => g.team) })
  return rows
})
</script>

<template>
  <div class="page">
    <h2>{{ t("整队提升规划") }}</h2>
    <el-card>
      <p class="muted" style="margin-top: 0">
        {{ t("先把全队每个位置能到达的状态（当前装备及其精炼版的更高强化等级、按职业的高档换装、技能 +5/+10 级、房子 +1～+3 级）逐个模拟，得到每项每天多赚多少；") }}
        {{ t("队伍越强，单项提升占总利润的比例越小，和模拟误差差不多大，所以初筛之后，可能在规划期内回本的提升（最多 30 项，外加最好那级下面的几个中间级，比如 +14 下面的 +11～+13）会换一组随机种子、用 4 倍时长 × 2 倍次数（最多 48 小时 × 32 次）再模拟一遍，购买计划只用复核过的数字。几百项里挑数字最高的，容易挑到运气好的，所以计划选中的提升还会再换一组种子测一遍、用新数字重新规划；最后把整套提升一起模拟，一起买明显不如逐项相加（提升之间有重叠）时，按实测比例打折再规划一次；") }}
        {{ t("再按你的现金和每天收入排出购买顺序：钱够了就买。目标可选：总资产优先（期末现金 + 身上装备、技能等级、房子等级按卖出价扣税估的价值最高）、日利润优先（期末日利润最高，花的钱要在规定天数内赚回）、战斗评分优先（期末战斗评分涨得最多）。") }}
        {{ t("中途买的过渡装备以后卖掉要付差价和卖出税，所以只有它在这段时间多赚的钱超过这些损耗时才会被安排。") }}
        {{ t("买入默认按市场最低卖价（直接买），卖出默认按最高买价（直接卖）并扣卖出税，可以改成挂单价（挂买单买、挂卖单卖，价格更好但要等成交）；过渡装备以后卖掉时的差价和税都算在损耗里。") }}
        {{ t("技能书和房子升级材料的钱不算白花：技能等级和房子等级跟装备一样计入总资产，按书和材料的买一价扣税（金币按原值）估值，所以损耗只是买卖差价和税。公会加成每人最多升到自己公会神殿的等级，花公会代币和公会币、不花金币，只在单项表里列出供参考，不进购买计划。") }}
        {{ t("勾选「考虑战斗等级增长」时，按同步时的经验和现在在目标地图每天的经验，推算规划期内每人每项战斗等级，在几个时间点模拟只升等级的队伍，把多赚的钱算进每天收入；现在等级不够、规划期内能够上的装备（比如高档换装）也会列进来，从够等级那天起才能买。") }}
        {{ t("获得装备的成本取最便宜的路线：直接买、贤者之镜合成（+N 加一件 +(N-1) 垫子加镜子 = +(N+1)，手上的装备可以当主件或垫子）、买普通版自己精炼。") }}
      </p>
      <div class="row" style="margin-bottom: 8px"><TargetPicker v-model="target" /></div>
      <div class="row" style="margin-bottom: 8px"><ExtraBuffs v-model="extra" /></div>
      <div v-for="m in members" :key="m.id" class="row" style="margin-bottom: 8px">
        <b style="width: 90px">{{ m.name }}</b>
        <span class="muted">{{ t("现金") }}</span><el-input-number v-model="plan.cash[m.name]" :min="0" :step="100" size="small" /><span class="muted">M</span>
        <span class="muted">{{ t("其他收入") }}</span><el-input-number v-model="plan.other[m.name]" :step="1" size="small" /><span class="muted">{{ t("M/天（战斗利润之外）") }}</span>
      </div>
      <div class="row" style="margin-bottom: 8px">
        <span class="muted">{{ t("卖出税") }}</span><el-input-number v-model="plan.tax" :min="0" :max="20" :step="0.5" size="small" /><span class="muted">%</span>
        <span class="muted">{{ t("买入按") }}</span>
        <el-radio-group v-model="plan.buyPrice" size="small">
          <el-radio-button value="ask">{{ t("卖一价（直接买）") }}</el-radio-button>
          <el-radio-button value="bid">{{ t("买一价（挂买单）") }}</el-radio-button>
        </el-radio-group>
        <span class="muted">{{ t("卖出按") }}</span>
        <el-radio-group v-model="plan.sellPrice" size="small">
          <el-radio-button value="bid">{{ t("买一价（直接卖）") }}</el-radio-button>
          <el-radio-button value="ask">{{ t("卖一价（挂卖单）") }}</el-radio-button>
        </el-radio-group>
      </div>
      <div class="row" style="margin-bottom: 8px">
        <span class="muted">{{ t("目标") }}</span>
        <el-radio-group v-model="plan.objective" size="small">
          <el-radio-button value="wealth">{{ t("总资产优先") }}</el-radio-button>
          <el-radio-button value="income">{{ t("日利润优先") }}</el-radio-button>
          <el-radio-button value="score">{{ t("战斗评分优先") }}</el-radio-button>
        </el-radio-group>
        <template v-if="plan.objective === 'income'">
          <span class="muted">{{ t("花的钱允许") }}</span><el-input-number v-model="plan.paybackDays" :min="0" :max="720" :step="30" size="small" /><span class="muted">{{ t("天内赚回（到期后还按这套配置刷的天数）") }}</span>
        </template>
        <span class="muted">{{ t(OBJECTIVE_TEXT[plan.objective]) }}</span>
      </div>
      <div class="row" style="margin-bottom: 8px">
        <span class="muted">{{ t("规划天数") }}</span>
        <el-checkbox-group v-model="plan.horizons" size="small">
          <el-checkbox-button v-for="d in [7, 14, 30, 60, 90, 180]" :key="d" :value="d">{{ t("{d} 天", { d }) }}</el-checkbox-button>
        </el-checkbox-group>
        <span class="muted">{{ t("强化最多比现在高") }}</span><el-input-number v-model="plan.maxLevelUp" :min="1" :max="10" size="small" /><span class="muted">{{ t("级#above") }}</span>
        <el-checkbox v-model="plan.keepEnd">{{ t("期末装备不扣卖出税（打算一直留着）") }}</el-checkbox>
        <el-checkbox v-model="plan.refinedUnrefine">{{ t("精炼版按解精炼估回收价（保守）") }}</el-checkbox>
      </div>
      <div class="row" style="margin-bottom: 12px">
        <span class="muted">{{ t("每项") }}</span><el-input-number v-model="hours" :min="1" :max="72" size="small" /><span class="muted">{{ t("小时 ×") }}</span>
        <el-input-number v-model="seeds" :min="2" :max="32" size="small" /><span class="muted">{{ t("次配对") }}</span>
        <el-checkbox v-model="replacements">{{ t("包含换装") }}</el-checkbox>
        <el-checkbox v-model="plan.houses">{{ t("包含房子") }}</el-checkbox>
        <el-checkbox v-model="plan.guild">{{ t("列出公会加成") }}</el-checkbox>
        <el-checkbox v-model="plan.levels">{{ t("考虑战斗等级增长") }}</el-checkbox>
        <el-checkbox v-model="plan.charms" :disabled="!plan.levels">{{ t("分阶段规划护符") }}</el-checkbox>
        <span class="muted">{{ t("成员") }}</span>
        <el-checkbox-group v-model="optimize" size="small">
          <el-checkbox v-for="(m, i) in members" :key="m.id" :value="i">{{ m.name }}</el-checkbox>
        </el-checkbox-group>
      </div>
      <JobRunner name="upgrades" type="upgrades" :params="params" :label="t('开始规划')" @result="onResult" />
    </el-card>

    <el-card v-if="result?.plans">
      <el-tabs v-model="view">
        <el-tab-pane name="plan" :label="t('购买计划')">
          <div class="muted" style="margin-bottom: 8px">{{ t("当前全队 {p}/天 · 现金各自 {cash} · 卖出税 {tax}% · 镜子 {mirror} · 价格按现在的市场价不变", { p: money(result.profitPerDay), cash: joinList((result.budgets || []).map((b, k) => `${result.names[k]} ${money(b)}`)), tax: (result.tax * 100).toFixed(1), mirror: money(result.mirror) }) }} · {{ result.keepEnd ? t("期末装备按买一价估值") : t("期末装备按买一价扣税估值") }}</div>
          <div class="row" style="margin-bottom: 4px">
            <span class="muted">{{ t("角色") }}</span>
            <el-radio-group v-model="planMember" size="small">
              <el-radio-button value="">{{ t("全部") }}</el-radio-button>
              <el-radio-button v-for="n in result.names" :key="n" :value="n">{{ n }}</el-radio-button>
            </el-radio-group>
            <span class="muted">{{ t("规划天数") }}</span>
            <el-radio-group v-model="tab" size="small">
              <el-radio-button v-for="p in result.plans" :key="p.days" :value="String(p.days)">{{ t("{d} 天", { d: p.days }) }}</el-radio-button>
            </el-radio-group>
          </div>
          <template v-for="p in result.plans" :key="p.days">
            <template v-if="String(p.days) === tab">
              <el-alert v-if="!p.steps.length" type="info" :closable="false" :title="result.objective === 'score' ? t('{d} 天内攒的钱不够做任何能提高战斗评分的提升', { d: p.days }) : t('{d} 天内没有值得做的提升：任何购买的损耗都超过这段时间多赚的钱', { d: p.days })" />
              <template v-else>
                <p>
                  {{ t("{d} 天后总资产比什么都不买", { d: p.days }) }} <b :class="p.gain >= 0 ? 'good' : 'bad'">{{ sign(p.gain) }}</b>{{ t("，") }}
                  {{ t("全部做完后全队每天多赚约") }} <b>{{ money(p.finalIncome - result.income - (p.levelGain || 0)) }}</b>{{ t("，") }}
                  <template v-if="result.levels">{{ t("到期时等级提升另外每天") }} <b>{{ sign(p.levelGain || 0) }}</b>{{ t("，") }}</template>
                  {{ t("战斗评分") }} <b>{{ signScore(p.scoreGain) }}</b>
                  <span v-if="p.check" class="muted">{{ t("（终态整队实测 {actual}/天 ± {err}，逐项相加估计 {est}/天", { actual: sign(p.check.actual), err: money(1.96 * p.check.sig.se * 24), est: sign(p.check.estimated) }) }}<template v-if="p.check.scale">{{ t("；提升之间有重叠，一起买只有逐项相加的 {pct}%，收益已按这个比例打折重新规划", { pct: (p.check.scale * 100).toFixed(0) }) }}</template>{{ t("）") }}</span>
                </p>
                <p class="muted">{{ t("每个角色只用自己的现金和自己的收入买自己的装备。") }}
                  <template v-for="x in p.perMember || []" :key="x.name">{{ t("{name}：收入 {from} → {to}/天，期末现金 {cash}", { name: x.name, from: money(x.startIncome), to: money(x.income), cash: money(x.cash) }) }}<template v-if="x.score != null">{{ t("，战斗评分 {from} → {to}", { from: score(x.score), to: score(x.scoreAfter) }) }}</template>{{ t("；") }}</template>
                </p>
                <el-table :data="planSteps(p)" size="small" :empty-text="t('{name} 在这段时间内没有要买的', { name: planMember })">
                  <el-table-column :label="t('时间')" width="100"><template #default="{ row }">{{ day(row.day) }}</template></el-table-column>
                  <el-table-column prop="memberName" :label="t('角色')" width="90" />
                  <el-table-column prop="slotName" :label="t('位置')" width="80" />
                  <el-table-column :label="t('变化')" min-width="220"><template #default="{ row }">{{ row.from }} → <b>{{ row.to }}</b></template></el-table-column>
                  <el-table-column prop="how" :label="t('做法')" min-width="200" />
                  <el-table-column :label="t('预估现金')" width="100" align="right"><template #default="{ row }">{{ money(row.cashBefore) }}</template></el-table-column>
                  <el-table-column :label="t('花费')" width="100" align="right"><template #default="{ row }">{{ money(row.cost) }}</template></el-table-column>
                  <el-table-column :label="t('损耗')" width="100" align="right"><template #default="{ row }">{{ money(row.loss) }}</template></el-table-column>
                  <el-table-column :label="t('全队利润/天')" width="110" align="right"><template #default="{ row }"><span :class="row.dProfitPerDay > 0 ? 'good' : 'bad'">{{ sign(row.dProfitPerDay) }}</span></template></el-table-column>
                  <el-table-column :label="t('战斗评分')" width="100" align="right"><template #default="{ row }">{{ row.dScore == null ? "" : signScore(row.dScore) }}</template></el-table-column>
                  <el-table-column :label="t('该角色余额')" width="100" align="right"><template #default="{ row }">{{ money(row.cashAfter) }}</template></el-table-column>
                </el-table>
                <p class="muted">{{ t("预估现金 = 按起始现金和每天收入推算，这一步花钱前该角色手上的钱；花费 = 实际掏出的现金（已扣掉卖旧装备回收的钱）；损耗 = 花费 − 新装备能卖回的钱 + 旧装备能卖回的钱，即这一步真正亏掉的差价、税和精炼/镜子材料。") }}</p>
              </template>
            </template>
          </template>
        </el-tab-pane>
        <el-tab-pane name="rows" :label="t('单项（{n}）', { n: rows.length })">
          <div class="row" style="margin-bottom: 8px">
            <el-checkbox-group v-model="kinds" size="small">
              <el-checkbox-button v-for="k in slotNames" :key="k" :value="k">{{ k }}</el-checkbox-button>
            </el-checkbox-group>
            <span class="muted">{{ t("从当前状态一步到位；N 天净收益 = 利润/天 × N − 损耗") }}<template v-if="result.refineSeeds">{{ t("；「复核」= 用 {h} 小时 × {runs} 次重新模拟过（{n} 项），「初筛」的数字误差较大，不进购买计划；「验证」= 被购买计划选中后又换一组随机种子测过", { h: result.refineHours, runs: result.refineSeeds, n: result.refinedCount }) }}</template></span>
          </div>
          <el-table :data="rows" size="small">
            <el-table-column prop="memberName" :label="t('角色')" width="90" sortable />
            <el-table-column :label="t('提升')" min-width="230"><template #default="{ row }">{{ row.from }} → {{ row.label }}</template></el-table-column>
            <el-table-column prop="how" :label="t('做法')" min-width="170" />
            <el-table-column prop="cost" :label="t('花费')" width="110" align="right" sortable>
              <template #default="{ row }">{{ row.guild ? t("{n} 公会代币", { n: row.guildTokens.toLocaleString() }) : money(row.cost) }}</template>
            </el-table-column>
            <el-table-column prop="loss" :label="t('损耗')" width="100" align="right" sortable><template #default="{ row }">{{ row.guild ? "—" : money(row.loss) }}</template></el-table-column>
            <el-table-column prop="dProfitPerDay" :label="t('全队利润/天')" width="115" align="right" sortable>
              <template #default="{ row }"><span :class="row.dProfitPerDay > 0 ? 'good' : 'bad'">{{ sign(row.dProfitPerDay) }}</span></template>
            </el-table-column>
            <el-table-column v-for="d in result.horizons" :key="d" :label="t('{d} 天净收益', { d })" width="115" align="right" sortable :sort-method="(a, b) => a.net[d] - b.net[d]">
              <template #default="{ row }"><span :class="row.net[d] > 0 ? 'good' : 'bad'">{{ sign(row.net[d]) }}</span></template>
            </el-table-column>
            <el-table-column prop="dScore" :label="t('战斗评分')" width="100" align="right" sortable><template #default="{ row }">{{ row.dScore == null ? "" : signScore(row.dScore) }}</template></el-table-column>
            <el-table-column prop="dOwnPerDay" :label="t('自己/天')" width="100" align="right" sortable><template #default="{ row }">{{ row.dOwnPerDay == null ? "" : sign(row.dOwnPerDay) }}</template></el-table-column>
            <el-table-column prop="dXpPerHour" :label="t('经验/小时')" width="100" align="right" sortable><template #default="{ row }">{{ row.dXpPerHour >= 0 ? "+" : "" }}{{ int(row.dXpPerHour) }}</template></el-table-column>
            <el-table-column :label="t('精度')" width="60" align="center"><template #default="{ row }"><span :class="row.refined ? '' : 'muted'">{{ row.guild ? "" : row.validated ? t("验证") : row.refined ? t("复核") : t("初筛") }}</span></template></el-table-column>
            <el-table-column :label="t('显著')" width="60" align="center"><template #default="{ row }">{{ row.significance?.clearlyBetter ? "✓" : "" }}</template></el-table-column>
          </el-table>
        </el-tab-pane>
        <el-tab-pane v-if="result.levels" name="levels" :label="t('战斗等级增长')">
          <div class="muted" style="margin-bottom: 8px">{{ result.levels.noExperience.length ? t("一直在这里刷，按现在每天的经验推算（升级和买装备带来的经验变化不算）") : t("一直在这里刷，按同步时的经验和现在每天的经验推算（升级和买装备带来的经验变化不算）") }}<template v-if="result.levels.noExperience.length">{{ t("；{names} 没有当前经验数据，按整级算", { names: joinList(result.levels.noExperience) }) }}</template>{{ t("。只靠等级多赚的钱算进每天收入，够等级才能穿的装备从够等级那天起才能买") }}</div>
          <el-table :data="levelRows" size="small">
            <el-table-column prop="member" :label="t('角色')" width="90" />
            <el-table-column prop="name" :label="t('技能#skill')" width="70" />
            <el-table-column :label="t('经验/天')" width="110" align="right"><template #default="{ row }">{{ row.xpPerDay == null ? "" : int(row.xpPerDay) }}</template></el-table-column>
            <el-table-column :label="t('现在')" width="70" align="right"><template #default="{ row }">{{ row.from }}</template></el-table-column>
            <el-table-column v-for="(d, x) in result.levels.times" :key="d" :label="t('第 {d} 天', { d })" width="90" align="right">
              <template #default="{ row }">
                <template v-if="row.gain">
                  <span :class="row.at[x] >= 0 ? 'good' : 'bad'">{{ sign(row.at[x]) }}</span>
                </template>
                <b v-else-if="row.at[x] > row.from">{{ row.at[x] }}</b>
                <span v-else class="muted">{{ row.at[x] }}</span>
              </template>
            </el-table-column>
          </el-table>
          <template v-if="result.levels.stages?.length">
            <div class="muted" style="margin: 12px 0 6px">{{ t("护符：模拟每人每个技能升 10 级全队每天多赚多少，折成每级（同一张地图上每个人不同），每个阶段按那段时间能练的等级戴升级最值钱的那个；新买的护符阶段开始时付钱，期末扣税卖回") }}</div>
            <el-table :data="charmRows" size="small">
              <el-table-column prop="stage" :label="t('阶段')" width="100" />
              <el-table-column prop="name" :label="t('角色')" width="90" />
              <el-table-column :label="t('戴')" min-width="160"><template #default="{ row }"><b v-if="row.changed">{{ row.charm }}</b><span v-else>{{ row.charm }}</span><span v-if="row.cost" class="muted">{{ t("（买 {cost}）", { cost: money(row.cost) }) }}</span></template></el-table-column>
              <el-table-column :label="t('每升 1 级全队每天多赚')" min-width="300"><template #default="{ row }">{{ row.values }}</template></el-table-column>
            </el-table>
          </template>
        </el-tab-pane>
      </el-tabs>
    </el-card>
  </div>
</template>
