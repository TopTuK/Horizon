<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'
import { CalendarDays, Milestone, Plus } from '@lucide/vue'
import { usePlanner } from '../../stores/planner'
import { MONTHS, daysInMonth, formatDate, toISO } from '../../lib/calendar'
import { isDefaultWorking } from '../../lib/workdays'
import { fmtHours, poolMonthCapacity } from '../../lib/planning'
import { covers, dayCapacity } from '../../lib/milestones'
import { withAlpha } from '../../lib/color'

const planner = usePlanner()
const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']
/** Coloured strips one day shows; further milestones on that day are counted. */
const MAX_STRIPS = 3

const now = new Date()
const todayIso = toISO(now.getFullYear(), now.getMonth(), now.getDate())

const year = computed(() => planner.year)
const pools = computed(() => planner.state.pools)

/** The milestones drawn here: those whose window reaches into the selected year. */
const shown = computed(() => {
  const first = `${year.value}-01-01`
  const last = `${year.value}-12-31`
  return planner.milestoneRows.filter((m) => m.from <= last && m.to >= first)
})
const outside = computed(() => planner.milestoneRows.length - shown.value.length)

const months = computed(() =>
  MONTHS.map((name, m) => {
    const y = year.value
    const offset = (new Date(Date.UTC(y, m, 1)).getUTCDay() + 6) % 7
    const days = Array.from({ length: daysInMonth(y, m) }, (_, i) => {
      const d = i + 1
      const iso = toISO(y, m, d)
      const working = planner.cal.isWorking(y, m, d)
      const overridden = working !== isDefaultWorking(y, m, d)
      return { d, iso, working, overridden, covering: shown.value.filter((milestone) => covers(milestone, iso)) }
    })
    // What each pool can deliver in the month, after leave.
    const hours = Object.fromEntries(pools.value.map((pool) => [pool.id, poolMonthCapacity(planner.ctx, pool, y, m)]))
    return { m, name, offset, days, count: planner.cal.monthCount(y, m), hours }
  }),
)

/** Where a milestone started with the button begins: today when it lies in this year, otherwise the year's first working day. */
const defaultDay = computed(() => (todayIso.startsWith(`${year.value}-`) ? todayIso : planner.cal.nextWorking(`${year.value}-01-01`)))

// Choosing days: pressing a day starts a new milestone there, dragging across days widens the range,
// and releasing opens the form on it. Pressing one of a milestone's strips opens that milestone instead.
const pick = ref(null)

const inPick = (day) => pick.value && pick.value.from <= day.iso && day.iso <= pick.value.to

function startPick(day, event) {
  cancelPick()
  const milestoneId = event.target.closest('[data-milestone-id]')?.dataset.milestoneId || null
  pick.value = { anchor: day.iso, from: day.iso, to: day.iso, milestoneId }
  window.addEventListener('pointerup', endPick)
}

function extendPick(day) {
  if (!pick.value) return
  pick.value.from = day.iso < pick.value.anchor ? day.iso : pick.value.anchor
  pick.value.to = day.iso > pick.value.anchor ? day.iso : pick.value.anchor
  if (day.iso !== pick.value.anchor) pick.value.milestoneId = null
}

function endPick() {
  window.removeEventListener('pointerup', endPick)
  const current = pick.value
  pick.value = null
  if (!current) return
  if (current.milestoneId) planner.milestoneEditingId = current.milestoneId
  else planner.openMilestoneDialog(current.from, current.to)
}

/** Forgets a choice that was not finished, such as a drag that left the calendar. */
function cancelPick() {
  window.removeEventListener('pointerup', endPick)
  pick.value = null
}

onBeforeUnmount(cancelPick)

/** The milestone whose colour a day takes: the hovered one when it covers the day, otherwise the first. */
function tint(day) {
  if (!day.covering.length) return null
  return day.covering.find((m) => m.id === planner.milestoneHoverId) || day.covering[0]
}

const TODAY = 'outline-2 -outline-offset-2 outline-rose-400'

// Each list is one plain string so that Tailwind finds every class in it; TODAY is added in the template.
function dayClass(day) {
  if (inPick(day)) return 'bg-indigo-400/40 text-zinc-100 ring-1 ring-indigo-300'
  if (!day.working && day.overridden) return 'bg-rose-500/20 text-rose-200 ring-1 ring-rose-400/50 line-through decoration-rose-300/60'
  if (!day.working) return 'text-zinc-600 hover:bg-zinc-800/60'
  if (day.overridden) return 'bg-indigo-500/25 text-indigo-100 ring-1 ring-indigo-400/60'
  return 'bg-zinc-800 text-zinc-100 hover:brightness-110'
}

/** A day inside a milestone takes its colour, strongest while that milestone is hovered. */
function dayStyle(day) {
  const m = tint(day)
  if (!m) return null
  const hovered = m.id === planner.milestoneHoverId
  return { background: withAlpha(m.color, hovered ? 0.55 : day.working ? 0.3 : 0.14) }
}

const periodLabel = (m) => (m.from === m.to ? formatDate(m.from) : `${formatDate(m.from)} – ${formatDate(m.to)}`)

function dayTitle(day) {
  const lines = [`${formatDate(day.iso)} · ${day.working ? 'working day' : 'day off'}`]
  if (day.working) {
    const hours = dayCapacity(planner.ctx, day.iso)
    for (const pool of pools.value) lines.push(`${fmtHours(hours[pool.id])} h ${pool.name}`)
  }
  for (const m of day.covering) lines.push(`${m.name}: ${periodLabel(m)}`)
  return lines.join('\n')
}

function monthTitle(month, pool) {
  return `${pool.name}: ${fmtHours(month.hours[pool.id])} h from ${month.name} ${year.value}, after leave`
}
</script>

<template>
  <section>
    <div class="mb-4 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h2 class="flex items-center gap-2 text-lg font-semibold text-zinc-100">
          <span class="flex size-8 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-300"><Milestone class="size-5" /></span>
          Milestones in {{ year }}
        </h2>
        <p class="text-sm text-zinc-500">
          Click a day, or drag across days, to plan a milestone there. Each day shows the milestones that cover it and
          what the pools can deliver.
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button class="btn" @click="planner.openCalendar()"><CalendarDays class="size-4" /> Working calendar</button>
        <button class="btn" data-testid="add-milestone" @click="planner.openMilestoneDialog(defaultDay)"><Plus class="size-4" /> Add milestone</button>
      </div>
    </div>

    <div class="card select-none p-4" @pointerleave="cancelPick">
      <div class="grid grid-cols-2 gap-4 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-6">
        <div v-for="month in months" :key="month.m" class="rounded-xl border border-zinc-800 bg-zinc-900/40 p-3">
          <div class="mb-2 flex items-center justify-between gap-2">
            <span class="text-sm font-medium text-zinc-100">{{ month.name }} {{ year }}</span>
            <span class="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-200" :title="`${month.count} working days`">{{ month.count }} wd</span>
          </div>
          <div class="mb-1 flex flex-wrap gap-x-2 text-[11px]">
            <span v-for="pool in pools" :key="pool.id" class="font-medium" :style="{ color: pool.color }" :title="monthTitle(month, pool)">
              {{ fmtHours(month.hours[pool.id]) }} h
            </span>
          </div>
          <div class="grid grid-cols-7 gap-1 text-center">
            <span
              v-for="(w, i) in WEEKDAYS"
              :key="w"
              class="py-0.5 text-[10px] font-medium uppercase"
              :class="i >= 5 ? 'text-zinc-600' : 'text-zinc-500'"
            >
              {{ w }}
            </span>
            <div v-for="n in month.offset" :key="'pad' + n" />
            <button
              v-for="day in month.days"
              :key="day.iso"
              type="button"
              class="relative flex aspect-square flex-col justify-between rounded-md px-0.5 py-1 text-xs transition"
              :class="[dayClass(day), day.iso === todayIso && TODAY]"
              :style="dayStyle(day)"
              :title="dayTitle(day)"
              :data-date="day.iso"
              @pointerdown.prevent="startPick(day, $event)"
              @pointerenter="extendPick(day)"
              @keydown.enter.prevent="planner.openMilestoneDialog(day.iso)"
              @keydown.space.prevent="planner.openMilestoneDialog(day.iso)"
            >
              <span class="leading-none">{{ day.d }}</span>
              <span v-if="day.covering.length" class="flex w-full flex-col gap-px">
                <span
                  v-for="m in day.covering.slice(0, MAX_STRIPS)"
                  :key="m.id"
                  class="h-0.5 w-full rounded-full"
                  :style="{ background: m.color }"
                  :data-milestone-id="m.id"
                />
                <span v-if="day.covering.length > MAX_STRIPS" class="leading-none text-zinc-200">+{{ day.covering.length - MAX_STRIPS }}</span>
              </span>
            </button>
          </div>
        </div>
      </div>

      <div class="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-zinc-500">
        <span class="flex items-center gap-1.5"><span class="size-3 rounded bg-zinc-800" /> Working day</span>
        <span class="flex items-center gap-1.5"><span class="size-3 rounded border border-zinc-700" /> Weekend</span>
        <span class="flex items-center gap-1.5"><span class="size-3 rounded bg-rose-500/30 ring-1 ring-rose-400/50" /> Holiday / day off</span>
        <span class="flex items-center gap-1.5"><span class="size-3 rounded bg-indigo-500/30 ring-1 ring-indigo-400/60" /> Working weekend</span>
        <span class="flex items-center gap-1.5"><span class="size-3 rounded bg-indigo-500" /> Day inside a milestone, in its colour</span>
        <span class="flex items-center gap-1.5"><span class="size-3 rounded bg-zinc-800 outline-2 -outline-offset-2 outline-rose-400" /> Today</span>
        <span v-if="outside" class="ml-auto text-zinc-400">{{ outside }} {{ outside === 1 ? 'milestone lies' : 'milestones lie' }} outside {{ year }} and is listed below only.</span>
      </div>
    </div>
  </section>
</template>
