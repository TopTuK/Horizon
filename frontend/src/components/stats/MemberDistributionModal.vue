<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { X } from 'lucide-vue-next'
import { usePlanner } from '../../stores/planner'
import { MONTHS } from '../../lib/calendar'
import { fmtHours, memberMonthQuota } from '../../lib/planning'

const planner = usePlanner()
const EPS = 1e-9

const open = computed(() => planner.distributionModal.open)
const member = computed(() => planner.members[planner.distributionModal.memberId] || null)
const pool = computed(() => (member.value ? planner.getPool(member.value.poolId) : null))

const extra = ref([])
const pick = ref('')

const percentOf = (share) => Math.round(share * 100)

watch(
  () => (open.value ? planner.distributionModal.memberId : null),
  (id) => {
    if (!id) return
    extra.value = []
    pick.value = ''
  },
)

watch(member, (person) => {
  if (open.value && !person) planner.closeDistribution()
})

const quotaByActivity = computed(() => {
  const map = new Map()
  const person = member.value
  if (!person) return map
  for (const act of planner.state.activities) map.set(act.id, memberMonthQuota(act, planner.ctx, person.id, planner.year))
  return map
})

const overlapsYear = (id) => quotaByActivity.value.get(id)?.some((cell) => cell) || false

const rows = computed(() => {
  const laneOrder = new Map(planner.state.swimlanes.map((lane, index) => [lane.id, index]))
  const added = new Set(extra.value)
  const acts = planner.state.activities.filter((act) => {
    const months = quotaByActivity.value.get(act.id)
    return added.has(act.id) || months?.some((cell) => cell && cell.share > EPS)
  })
  return [...acts]
    .sort((a, b) => {
      const byLane = (laneOrder.get(a.laneId) ?? laneOrder.size) - (laneOrder.get(b.laneId) ?? laneOrder.size)
      if (byLane) return byLane
      if (a.start < b.start) return -1
      if (a.start > b.start) return 1
      return a.name.localeCompare(b.name)
    })
    .map((act) => {
      const lane = planner.state.swimlanes.find((item) => item.id === act.laneId)
      return {
        id: act.id,
        name: act.name,
        laneName: lane?.name || 'No project',
        laneColor: lane?.color || '#71717a',
        months: quotaByActivity.value.get(act.id),
      }
    })
})

const available = computed(() => {
  const shown = new Set(rows.value.map((row) => row.id))
  const byStart = (a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.name.localeCompare(b.name))
  const groups = []
  const used = new Set()
  for (const lane of planner.state.swimlanes) {
    used.add(lane.id)
    const acts = planner.state.activities.filter((act) => act.laneId === lane.id && !shown.has(act.id) && overlapsYear(act.id)).sort(byStart)
    if (acts.length) groups.push({ id: lane.id, name: lane.name, acts })
  }
  const loose = planner.state.activities.filter((act) => !used.has(act.laneId) && !shown.has(act.id) && overlapsYear(act.id)).sort(byStart)
  if (loose.length) groups.push({ id: 'none', name: 'No project', acts: loose })
  return groups
})

const totals = computed(() =>
  Array.from({ length: 12 }, (_, month) => {
    let sum = 0
    let covered = false
    for (const row of rows.value) {
      const cell = row.months?.[month]
      if (!cell) continue
      covered = true
      sum += cell.share
    }
    return covered ? sum : null
  }),
)

function totalClass(sum) {
  if (sum > 1.005) return 'text-red-300'
  if (sum >= 0.995) return 'text-emerald-300'
  return 'text-amber-300'
}

function bookedHours(activityId, month) {
  return planner.allocByActivity.members[member.value.id]?.acts[activityId]?.hours[month] || 0
}

function cellTitle(row, month) {
  const cell = row.months[month]
  if (!cell) return 'Outside this activity'
  const booked = `${fmtHours(bookedHours(row.id, month))} h booked`
  if (cell.flat) return booked
  return `${booked}\nQuota changes during this month. Saving replaces it with one value for the whole month.`
}

function commit(row, month, event) {
  const shown = percentOf(row.months[month].share)
  const raw = event.target.value.trim()
  const percent = Number(raw)
  if (raw === '' || !Number.isFinite(percent) || percent < 0 || percent > 500) {
    event.target.value = shown
    return
  }
  const typed = Math.round(percent)
  if (typed === shown) {
    event.target.value = shown
    return
  }
  planner.setMemberMonthShare(row.id, member.value.id, month, typed)
}

function addActivity() {
  if (!pick.value || extra.value.includes(pick.value)) return
  extra.value = [...extra.value, pick.value]
  pick.value = ''
}

function removeRow(row) {
  extra.value = extra.value.filter((id) => id !== row.id)
  const person = member.value
  if (!person) return
  row.months.forEach((cell, month) => {
    if (cell && cell.share > EPS) planner.setMemberMonthShare(row.id, person.id, month, 0)
  })
}

function close() {
  planner.closeDistribution()
}

function onKey(e) {
  if (e.key === 'Escape' && open.value) close()
}
window.addEventListener('keydown', onKey)
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <Transition enter-from-class="opacity-0" leave-to-class="opacity-0" enter-active-class="transition duration-150" leave-active-class="transition duration-150">
    <div v-if="open && member" class="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6 backdrop-blur-sm" @pointerdown.self="close">
      <div class="flex max-h-full w-full max-w-[90rem] flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl shadow-black">
        <header class="flex items-start gap-4 border-b border-zinc-800 px-6 py-4">
          <div>
            <h2 class="text-base font-semibold text-zinc-100">{{ member.name }}</h2>
            <p class="text-xs text-zinc-500">
              {{ pool?.name }} · {{ member.hoursPerDay }} h/day = 1 FTE · {{ planner.year }}. Each cell is the percent of
              1 FTE given to that activity. 0 clears the month.
            </p>
          </div>
          <button type="button" class="ml-auto text-zinc-500 hover:text-zinc-100" title="Close (Esc)" @click="close"><X class="size-5" /></button>
        </header>

        <div class="space-y-4 overflow-y-auto px-6 py-4">
          <form class="flex flex-wrap items-end gap-2" @submit.prevent="addActivity">
            <label class="flex min-w-64 flex-1 flex-col gap-1 text-xs text-zinc-500">
              Activity
              <select v-model="pick" class="field" :disabled="!available.length">
                <option value="">{{ available.length ? 'Add an activity…' : 'No other activities this year' }}</option>
                <optgroup v-for="group in available" :key="group.id" :label="group.name">
                  <option v-for="act in group.acts" :key="act.id" :value="act.id">{{ act.name }}</option>
                </optgroup>
              </select>
            </label>
            <button class="btn" type="submit" :disabled="!pick" :class="!pick && 'opacity-50'">Add</button>
          </form>

          <div class="overflow-x-auto rounded-lg border border-zinc-800">
            <table class="w-full min-w-[56rem] border-collapse text-xs">
              <thead>
                <tr class="bg-zinc-900 text-[11px] text-zinc-500">
                  <th class="sticky left-0 z-20 border-r border-zinc-800 bg-zinc-900 px-3 py-2 text-left font-medium">Activity</th>
                  <th v-for="label in MONTHS" :key="label" class="px-1 py-2 text-center font-medium">{{ label }}</th>
                  <th class="w-8" />
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in rows" :key="row.id" class="border-t border-zinc-900">
                  <th class="sticky left-0 z-10 border-r border-zinc-800 bg-zinc-950 px-3 py-1.5 text-left font-normal">
                    <div class="flex min-w-40 items-center gap-2">
                      <span class="size-2 shrink-0 rounded-full" :style="{ background: row.laneColor }" />
                      <span class="min-w-0">
                        <span class="block truncate text-zinc-200" :title="row.name">{{ row.name }}</span>
                        <span class="block truncate text-[10px] text-zinc-500">{{ row.laneName }}</span>
                      </span>
                    </div>
                  </th>
                  <td v-for="(cell, month) in row.months" :key="month" class="px-1 py-1 text-center">
                    <input
                      v-if="cell"
                      class="field w-14 !px-1 !py-0 text-center text-xs"
                      type="number"
                      step="5"
                      min="0"
                      max="500"
                      :value="percentOf(cell.share)"
                      :aria-label="`${row.name} in ${MONTHS[month]}, percent of 1 FTE`"
                      :title="cellTitle(row, month)"
                      @change="commit(row, month, $event)"
                    />
                    <span v-else class="text-zinc-600" title="Outside this activity">—</span>
                  </td>
                  <td class="px-1 text-center">
                    <button
                      type="button"
                      class="text-zinc-600 hover:text-red-400"
                      :title="`Clear ${row.name} for every month of ${planner.year}. Months in other years stay.`"
                      @click="removeRow(row)"
                    >
                      <X class="size-3.5" />
                    </button>
                  </td>
                </tr>
                <tr v-if="!rows.length">
                  <td :colspan="14" class="px-3 py-6 text-center text-sm text-zinc-500">
                    No activities in {{ planner.year }}. Add one, then fill the months.
                  </td>
                </tr>
              </tbody>
              <tfoot v-if="rows.length">
                <tr class="border-t border-zinc-800">
                  <th class="sticky left-0 z-10 border-r border-zinc-800 bg-zinc-950 px-3 py-2 text-left font-medium text-zinc-400">Total</th>
                  <td v-for="(sum, month) in totals" :key="month" class="px-1 py-1.5 text-center">
                    <template v-if="sum == null"><span class="text-zinc-600">—</span></template>
                    <template v-else>
                      <div class="font-semibold" :class="totalClass(sum)" :title="sum > 1.005 ? 'Over 1 FTE' : sum < 0.995 ? 'Part of 1 FTE is not on an activity' : 'Fully distributed'">
                        {{ percentOf(sum) }}%
                      </div>
                      <div v-if="sum < 0.995" class="text-[10px] text-amber-300">{{ 100 - percentOf(sum) }}% free</div>
                    </template>
                  </td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>
