<script setup>
import { computed, ref, watch } from 'vue'
import { AlertTriangle, CheckCircle2, Flag, Plus, Trash2, X } from '@lucide/vue'
import { usePlanner } from '../../stores/planner'
import { formatDate } from '../../lib/calendar'
import { fmtHours, fmtNum } from '../../lib/planning'
import { hoursOver } from '../../lib/milestones'

const planner = usePlanner()
const milestone = computed(() => planner.editingMilestone)
/** The milestone's figures: what its window offers per pool and what its activities plan. */
const row = computed(() => planner.milestoneRows.find((r) => r.id === milestone.value?.id) || null)
const pools = computed(() => planner.state.pools)
const dateNote = ref('')
const newActivityName = ref('')

watch(
  () => milestone.value?.id,
  () => {
    dateNote.value = ''
    newActivityName.value = ''
  },
)

/** "12 Jan 2026 – 31 Mar 2026 · 57 working days" */
const windowLabel = computed(() => {
  const r = row.value
  if (!r) return ''
  const dates = r.from === r.to ? formatDate(r.from) : `${formatDate(r.from)} – ${formatDate(r.to)}`
  return `${dates} · ${r.workingDays} ${r.workingDays === 1 ? 'working day' : 'working days'}`
})

/** Share of the window's hours the activities use; the bar never shows more than a full window. */
function pct(poolId) {
  const r = row.value
  if (!r) return 0
  return r.capacity[poolId] > 0 ? Math.min(100, (r.planned[poolId] / r.capacity[poolId]) * 100) : r.planned[poolId] > 0 ? 100 : 0
}

/** Hours that are missing from the window, or left in it. */
function balanceLabel(poolId) {
  const r = row.value
  if (r.capacity[poolId] <= 0) return 'No working day in this window'
  const hours = fmtHours(Math.abs(r.balance[poolId]))
  return r.balance[poolId] < 0 ? `${hours} h missing from the window` : `${hours} h left in the window`
}

/** The other date comes along when the change would end the milestone before it starts. */
function setDate(edge, value) {
  const m = milestone.value
  if (!m || !value) return
  const other = edge === 'start' ? 'end' : 'start'
  const before = m[other]
  planner.updateMilestone(m.id, { [edge]: value })
  if (m[other] === before) {
    dateNote.value = ''
    return
  }
  const label = other === 'end' ? 'The end date' : 'The start date'
  dateNote.value = `${label} moved to ${formatDate(m[other])}: a milestone cannot end before it starts.`
}

function setEstimate(activity, pool, raw) {
  planner.setMilestoneEstimate(milestone.value.id, activity.id, pool.id, raw)
}

function addActivity() {
  if (!milestone.value) return
  planner.addMilestoneActivity(milestone.value.id, newActivityName.value)
  newActivityName.value = ''
}

function remove() {
  const m = milestone.value
  const count = m.activities.length
  const extra = count ? ` and its ${count} ${count === 1 ? 'activity' : 'activities'}` : ''
  if (confirm(`Delete "${m.name}"${extra}?`)) planner.removeMilestone(m.id)
}

/** What a screen reader calls an activity's hours input, e.g. "Build: Developer Pool man-hours". */
const poolLabel = (activity, index, pool) => `${activity.name || `Activity ${index + 1}`}: ${pool.name} man-hours`
</script>

<template>
  <Transition
    enter-from-class="translate-x-full opacity-0"
    leave-to-class="translate-x-full opacity-0"
    enter-active-class="transition duration-200"
    leave-active-class="transition duration-150"
  >
    <aside
      v-if="milestone && row"
      class="fixed inset-y-0 right-0 z-50 flex w-[560px] max-w-full flex-col border-l border-zinc-800 bg-zinc-950/95 shadow-2xl shadow-black backdrop-blur"
    >
      <header class="flex items-center gap-3 border-b border-zinc-800 px-5 py-4">
        <Flag class="size-5 shrink-0" :style="{ color: milestone.color }" />
        <input
          class="min-w-0 flex-1 bg-transparent text-base font-semibold text-zinc-100 outline-none"
          aria-label="Milestone name"
          :value="milestone.name"
          @change="planner.updateMilestone(milestone.id, { name: $event.target.value })"
        />
        <input
          type="color"
          class="size-4 shrink-0 cursor-pointer appearance-none rounded-full border-0 bg-transparent p-0 [&::-webkit-color-swatch]:rounded-full [&::-webkit-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0"
          aria-label="Milestone color"
          title="Milestone color"
          :value="milestone.color"
          @input="planner.updateMilestone(milestone.id, { color: $event.target.value })"
        />
        <button class="text-zinc-500 hover:text-zinc-100" title="Close" @click="planner.milestoneEditingId = null"><X class="size-5" /></button>
      </header>

      <div class="flex-1 space-y-6 overflow-y-auto px-5 py-5 text-sm">
        <!-- Dates -->
        <div class="grid grid-cols-2 gap-3">
          <label class="flex flex-col gap-1 text-xs text-zinc-500">
            Start date
            <input
              class="field"
              type="date"
              aria-label="Start date"
              :value="milestone.start"
              :max="milestone.end"
              @change="setDate('start', $event.target.value)"
            />
          </label>
          <label class="flex flex-col gap-1 text-xs text-zinc-500">
            End date
            <input
              class="field"
              type="date"
              aria-label="End date"
              :value="milestone.end"
              :min="milestone.start"
              @change="setDate('end', $event.target.value)"
            />
          </label>
          <p class="col-span-2 text-xs text-zinc-400">{{ windowLabel }}</p>
          <p v-if="dateNote" class="col-span-2 text-[11px] text-amber-300" role="status">{{ dateNote }}</p>
        </div>

        <!-- Summary: the window's hours per pool against what the activities plan -->
        <div class="card space-y-3 p-4">
          <div class="flex items-center gap-2">
            <template v-if="row.over">
              <AlertTriangle class="size-4 shrink-0 text-red-400" />
              <span class="font-medium text-red-300">Over by {{ fmtHours(hoursOver(row)) }} h</span>
            </template>
            <template v-else>
              <CheckCircle2 class="size-4 shrink-0 text-emerald-400" />
              <span class="font-medium text-emerald-300">Fits in its window</span>
            </template>
          </div>
          <div v-for="pool in pools" :key="pool.id" class="space-y-1" :data-pool="pool.id">
            <div class="flex justify-between text-xs">
              <span :style="{ color: pool.color }">{{ pool.name }}</span>
              <span class="text-zinc-400">
                {{ fmtHours(row.planned[pool.id]) }} h planned <span class="text-zinc-500">of {{ fmtHours(row.capacity[pool.id]) }} h</span>
              </span>
            </div>
            <div class="h-1.5 overflow-hidden rounded-full bg-zinc-800">
              <div
                class="h-full rounded-full"
                :style="{ width: fmtNum(pct(pool.id)) + '%', background: row.balance[pool.id] < 0 ? '#f87171' : pool.color }"
              />
            </div>
            <p class="text-[11px]" :class="row.balance[pool.id] < 0 ? 'text-red-300' : 'text-zinc-500'">{{ balanceLabel(pool.id) }}</p>
          </div>
        </div>

        <!-- Each activity estimates man-hours per pool, and they come off the window's hours -->
        <div class="space-y-2">
          <span class="text-xs font-medium uppercase tracking-wider text-zinc-500">Activities</span>
          <div v-for="(activity, i) in milestone.activities" :key="activity.id" class="space-y-1.5 rounded-lg border border-zinc-800 px-3 py-2">
            <div class="flex items-center gap-2">
              <input
                class="field min-w-0 flex-1 !py-0.5 text-sm"
                :aria-label="`Activity ${i + 1} name`"
                :value="activity.name"
                @change="planner.updateMilestoneActivity(milestone.id, activity.id, { name: $event.target.value })"
              />
              <button
                class="shrink-0 text-zinc-600 hover:text-red-400"
                :title="`Remove ${activity.name}`"
                @click="planner.removeMilestoneActivity(milestone.id, activity.id)"
              >
                <X class="size-4" />
              </button>
            </div>
            <label v-for="pool in pools" :key="pool.id" class="flex items-center justify-between gap-3 pl-1">
              <span class="min-w-0 truncate text-[11px]" :style="{ color: pool.color }">{{ pool.name }}</span>
              <span class="flex shrink-0 items-center gap-1.5">
                <input
                  class="field w-20 !py-0.5 text-right"
                  type="number"
                  min="0"
                  step="1"
                  placeholder="0"
                  :aria-label="poolLabel(activity, i, pool)"
                  :value="activity.estimate?.[pool.id] || ''"
                  @change="setEstimate(activity, pool, $event.target.value)"
                />
                <span class="w-6 text-[11px] text-zinc-500">h</span>
              </span>
            </label>
          </div>
          <p v-if="!milestone.activities.length" class="rounded-lg border border-zinc-800 px-3 py-3 text-xs text-zinc-500">
            No activities yet. Each one takes its hours from the pools.
          </p>
          <form class="flex items-end gap-2" @submit.prevent="addActivity">
            <input v-model="newActivityName" class="field min-w-0 flex-1" placeholder="Activity name" aria-label="New activity name" />
            <button class="btn" type="submit"><Plus class="size-4" /> Add activity</button>
          </form>
        </div>
      </div>

      <footer class="flex justify-between border-t border-zinc-800 px-5 py-3">
        <button class="btn !text-red-300 hover:!border-red-500/50" @click="remove"><Trash2 class="size-4" /> Delete</button>
        <button class="btn" @click="planner.milestoneEditingId = null">Done</button>
      </footer>
    </aside>
  </Transition>
</template>
