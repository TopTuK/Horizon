<script setup>
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { Bar } from 'vue-chartjs'
import { BarElement, CategoryScale, Chart as ChartJS, LinearScale, Tooltip } from 'chart.js'
import { ChevronDown, ChevronRight, X } from 'lucide-vue-next'
import { usePlanner } from '../../stores/planner'
import { MONTHS, daysInMonth, endOfMonthISO, formatDate, parseISO, toISO } from '../../lib/calendar'
import { assignmentSpan, fmtHours, fmtNum, poolDailyAllocation } from '../../lib/planning'
import { withAlpha } from '../../lib/color'
import { histogramData, histogramOptions, shareLine, sumItems } from './distributionChart'

ChartJS.register(BarElement, CategoryScale, LinearScale, Tooltip)

const planner = usePlanner()
const EPS = 1e-9

const open = computed(() => planner.distributionModal.open)
const member = computed(() => planner.members[planner.distributionModal.memberId] || null)
const pool = computed(() => (member.value ? planner.getPool(member.value.poolId) : null))

const extra = ref(new Set())
const pick = reactive({})
const collapsed = ref(new Set())
const anchor = ref(null)
const selection = ref(null)
const dragging = ref(false)

function daySpan(from, to) {
  const a = parseISO(from)
  const b = parseISO(to)
  if (from === to) return `${a.d} ${MONTHS[a.m]}`
  if (a.y === b.y && a.m === b.m) return `${a.d}–${b.d} ${MONTHS[a.m]}`
  return `${a.d} ${MONTHS[a.m]} – ${b.d} ${MONTHS[b.m]}`
}

function absenceKind(person, iso) {
  let kind = null
  for (const range of person?.absences || []) {
    if (range.from <= iso && iso <= range.to) kind = range.kind
  }
  return kind
}

function shareOn(act, memberId, iso) {
  let share = 0
  for (const assignment of act.assignments || []) {
    if (assignment.memberId !== memberId || !(assignment.share > 0)) continue
    const span = assignmentSpan(act, assignment)
    if (span.from <= iso && (!span.to || iso <= span.to)) share += assignment.share
  }
  return share
}

/** Last day that already books time. An estimate stops on the day its work is finished. */
function bookingEnd(act) {
  if (act.mode === 'fixed') return act.end && act.end >= act.start ? act.end : act.start
  return planner.results[act.id]?.end || null
}

/** Last day the editor can still change. Unfinished estimates stay open so the remaining work can be allocated. */
function editEnd(act) {
  if (act.mode === 'fixed') return bookingEnd(act)
  const result = planner.results[act.id]
  if (!result || result.complete) return result?.end || null
  return null
}

function within(act, iso, end) {
  if (iso < act.start) return false
  if (end && iso > end) return false
  return true
}

function inWindow(act, iso) {
  return within(act, iso, editEnd(act))
}

function booksOn(act, iso) {
  return within(act, iso, bookingEnd(act))
}

function coversMonth(act, year, month) {
  const start = toISO(year, month, 1)
  const end = endOfMonthISO(year, month)
  if (act.start > end) return false
  const actEnd = editEnd(act)
  if (actEnd && actEnd < start) return false
  const from = act.start > start ? act.start : start
  const to = actEnd && actEnd < end ? actEnd : end
  if (to < from) return false
  for (const iso of planner.cal.workingDaysBetween(from, to)) {
    if (iso >= from && iso <= to) return true
  }
  return false
}

function cellTitle(act, day, share) {
  const lines = []
  if (!day.working) lines.push('Not a working day')
  else if (day.absence === 'vacation') lines.push('Vacation — not a day to fill')
  else if (day.absence) lines.push('Illness — not a day to fill')
  if (!inWindow(act, day.iso)) lines.push('Outside this activity')
  else if (share > 0.005) lines.push(`${Math.round(share * 100)}% of 1 FTE`)
  if (day.working && !day.absence && inWindow(act, day.iso)) lines.push('Click, shift-click, or drag to set the quota')
  return lines.join('\n')
}

function cellTone(day, booked) {
  if (!day.working) return 'bg-zinc-900/70 text-zinc-700'
  if (day.absence === 'vacation') return 'bg-sky-500/10 text-sky-200'
  if (day.absence) return 'bg-rose-500/10 text-rose-200'
  return booked ? 'text-zinc-50' : 'text-zinc-500'
}

function headerClass(day) {
  if (!day.working) return 'bg-zinc-900/80 text-zinc-600'
  if (day.absence === 'vacation') return 'bg-sky-500/15 text-sky-200'
  if (day.absence) return 'bg-rose-500/15 text-rose-200'
  return 'text-zinc-400'
}

function totalLabel(day, share) {
  if (!day.working) return ''
  if (day.absence === 'vacation') return 'Vac'
  if (day.absence) return 'Ill'
  return String(Math.round(share * 100))
}

function totalClass(day, share) {
  if (!day.working) return 'text-zinc-700'
  if (day.absence === 'vacation') return 'text-sky-300'
  if (day.absence) return 'text-rose-300'
  if (share > 1.005) return 'text-red-300'
  if (share < 0.995) return 'text-amber-300'
  return 'text-emerald-300'
}

function monthStatus(working, present, under, over) {
  if (!working) return 'No working days'
  if (!present) return 'Away the whole month'
  if (!under && !over) return 'Fully distributed'
  const parts = []
  if (under) parts.push(`${under} ${under === 1 ? 'day' : 'days'} under 1 FTE`)
  if (over) parts.push(`${over} ${over === 1 ? 'day' : 'days'} over`)
  return parts.join(' · ')
}

function stretchesOf(person, year, month) {
  const start = toISO(year, month, 1)
  const end = endOfMonthISO(year, month)
  const out = []
  for (const range of person.absences || []) {
    if (!range?.from || !range?.to || range.to < start || range.from > end) continue
    const from = range.from > start ? range.from : start
    const to = range.to < end ? range.to : end
    const vacation = range.kind === 'vacation'
    out.push({
      text: `${vacation ? 'Vacation' : 'Illness'} ${daySpan(from, to)}`,
      class: vacation ? 'text-sky-300' : 'text-rose-300',
    })
  }
  return out
}

/** Daily stacked load of this person's pool for one month, on the same scale as the yearly pool chart. */
function histogramFor(month) {
  const personPool = pool.value
  const year = planner.year
  const empty = { allocated: false, data: { labels: [], datasets: [] }, options: {} }
  if (!personPool) return empty
  const daily = poolDailyAllocation(planner.ctx, personPool, planner.state.activities, planner.results, year, month)
  const acts = {}
  for (const item of daily.series) acts[item.activityId] = { load: item.load, hours: item.hours }
  const count = personPool.members.length
  const people = (n) => `${fmtNum(n, 1)} ${n === 1 ? 'person' : 'people'}`
  return {
    allocated: daily.series.length > 0,
    data: histogramData(planner.allocByActivity, { acts }, {
      scale: 1 / (count || 1),
      barThickness: 10,
      labels: daily.days.map((day) => String(day.day)),
    }),
    options: histogramOptions({
      year: () => year,
      bucketLabel: (index) => `${daily.days[index].day} ${MONTHS[month]} ${year}`,
      label: (c) =>
        `${c.dataset.label} · ${c.dataset.laneName}: ${people((c.parsed.y / 100) * count)} · ${shareLine(c.parsed.y, c.dataset.hours[c.dataIndex])}`,
      footer: (items) => {
        const [pct, hours] = sumItems(items)
        return `Total ${fmtNum(pct, 0)}% · ${fmtNum((pct / 100) * count, 1)} of ${count} ${count === 1 ? 'person' : 'people'} · ${fmtHours(hours)} h`
      },
    }),
  }
}

const monthTables = computed(() => {
  const person = member.value
  if (!person) return []
  const year = planner.year
  const laneOrder = new Map(planner.state.swimlanes.map((lane, index) => [lane.id, index]))
  const added = extra.value
  const byStart = (a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.name.localeCompare(b.name))

  return MONTHS.map((label, month) => {
    const days = Array.from({ length: daysInMonth(year, month) }, (_, index) => {
      const iso = toISO(year, month, index + 1)
      const working = planner.cal.isWorkingISO(iso)
      const absence = working ? absenceKind(person, iso) : null
      const title = !working ? 'Not a working day' : absence === 'vacation' ? 'Vacation' : absence ? 'Illness' : 'Working day'
      return { iso, day: index + 1, working, absence, title, ends: false, endTitle: title }
    })

    const acts = planner.state.activities.filter(
      (act) => added.has(`${month}:${act.id}`) || days.some((day) => day.working && inWindow(act, day.iso) && shareOn(act, person.id, day.iso) > EPS),
    )
    const rows = [...acts]
      .sort((a, b) => {
        const byLane = (laneOrder.get(a.laneId) ?? laneOrder.size) - (laneOrder.get(b.laneId) ?? laneOrder.size)
        if (byLane) return byLane
        return byStart(a, b)
      })
      .map((act) => {
        const lane = planner.state.swimlanes.find((item) => item.id === act.laneId)
        const end = act.mode === 'estimate' ? planner.results[act.id]?.end || null : null
        const laneColor = lane?.color || '#71717a'
        return {
          id: act.id,
          name: act.name,
          laneName: lane?.name || 'No project',
          laneColor,
          mode: act.mode,
          end,
          endLabel: act.mode === 'estimate' ? `ends ${formatDate(end)}` : 'Fixed dates',
          cells: days.map((day) => {
            const inside = inWindow(act, day.iso)
            const share = booksOn(act, day.iso) && !day.absence ? shareOn(act, person.id, day.iso) : 0
            const selectable = day.working && !day.absence && inside
            const booked = selectable && share > EPS
            return {
              iso: day.iso,
              share,
              selectable,
              booked,
              label: share > 0.005 ? String(Math.round(share * 100)) : '',
              tone: cellTone(day, booked),
              style: booked ? { background: withAlpha(laneColor, Math.min(0.85, 0.18 + share * 0.5)) } : undefined,
              title: cellTitle(act, day, share),
            }
          }),
        }
      })

    const totals = days.map((day) => {
      let share = 0
      if (day.working) {
        for (const act of planner.state.activities) {
          if (booksOn(act, day.iso)) share += shareOn(act, person.id, day.iso)
        }
      }
      return { iso: day.iso, label: totalLabel(day, share), class: totalClass(day, share), share }
    })

    const shareByDay = new Map(totals.map((total) => [total.iso, total.share]))
    let under = 0
    let over = 0
    let present = 0
    let working = 0
    for (const day of days) {
      if (!day.working) continue
      working++
      if (day.absence) continue
      present++
      const share = shareByDay.get(day.iso) || 0
      if (share > 1.005) over++
      else if (share < 0.995) under++
    }

    const ending = new Map()
    for (const row of rows) {
      if (row.mode !== 'estimate' || !row.end) continue
      const names = ending.get(row.end) || []
      names.push(row.name)
      ending.set(row.end, names)
    }
    for (const day of days) {
      const names = ending.get(day.iso)
      if (!names) continue
      day.ends = true
      day.endTitle = `${names.join(', ')} ends`
    }

    const shown = new Set(rows.map((row) => row.id))
    const fits = (act) => coversMonth(act, year, month) && !shown.has(act.id)
    const choices = []
    const used = new Set()
    for (const lane of planner.state.swimlanes) {
      used.add(lane.id)
      const laneActs = planner.state.activities.filter((act) => act.laneId === lane.id && fits(act)).sort(byStart)
      if (laneActs.length) choices.push({ id: lane.id, name: lane.name, acts: laneActs })
    }
    const loose = planner.state.activities.filter((act) => !used.has(act.laneId) && fits(act)).sort(byStart)
    if (loose.length) choices.push({ id: 'none', name: 'No project', acts: loose })

    const finishes = rows
      .filter((row) => row.mode === 'estimate' && row.end)
      .map((row) => ({ id: row.id, name: row.name, label: formatDate(row.end) }))

    return {
      month,
      label,
      days,
      rows,
      totals,
      choices,
      histogram: histogramFor(month),
      finishes,
      status: monthStatus(working, present, under, over),
      statusClass: over ? 'text-red-300' : under ? 'text-amber-300' : present ? 'text-emerald-300' : 'text-zinc-500',
      stretches: stretchesOf(person, year, month),
    }
  })
})

const selectionMeta = computed(() => {
  const current = selection.value
  const person = member.value
  const act = current && planner.getActivity(current.activityId)
  if (!current || !person || !act) return null
  const days = [...planner.cal.workingDaysBetween(current.from, current.to)].filter((iso) => inWindow(act, iso))
  let shown = ''
  if (days.length) {
    const first = shareOn(act, person.id, days[0])
    if (days.every((iso) => Math.abs(shareOn(act, person.id, iso) - first) <= 1e-6)) shown = String(Math.round(first * 100))
  }
  return { month: current.month, label: `${act.name} · ${daySpan(current.from, current.to)}`, shown }
})

function selected(month, activityId, iso) {
  const current = selection.value
  return !!(current && current.month === month && current.activityId === activityId && current.from <= iso && iso <= current.to)
}

function selectDay(activityId, month, iso, extend) {
  const origin = anchor.value
  if (extend && origin && origin.activityId === activityId && origin.month === month) {
    selection.value = {
      activityId,
      month,
      from: origin.iso <= iso ? origin.iso : iso,
      to: origin.iso <= iso ? iso : origin.iso,
    }
    return
  }
  anchor.value = { activityId, month, iso }
  selection.value = { activityId, month, from: iso, to: iso }
}

function onPointerDown(event, row, month, cell) {
  if (!cell.selectable) return
  event.preventDefault()
  selectDay(row.id, month, cell.iso, event.shiftKey)
  dragging.value = !event.shiftKey
}

function onPointerEnter(row, month, cell) {
  if (!dragging.value || !cell.selectable) return
  selectDay(row.id, month, cell.iso, true)
}

function readPercent(event, shown) {
  const raw = event.target.value.trim()
  const percent = Number(raw)
  if (raw === '' || !Number.isFinite(percent) || percent < 0 || percent > 500) {
    event.target.value = shown
    return null
  }
  const typed = Math.round(percent)
  if (shown !== '' && typed === Number(shown)) {
    event.target.value = shown
    return null
  }
  return typed
}

function applySelection(event) {
  const current = selection.value
  const person = member.value
  if (!current || !person || !selectionMeta.value) return
  const typed = readPercent(event, selectionMeta.value.shown)
  if (typed === null) return
  planner.setMemberSpanShare(current.activityId, person.id, current.from, current.to, typed)
}

function toggleMonth(month) {
  const next = new Set(collapsed.value)
  if (next.has(month)) next.delete(month)
  else next.add(month)
  collapsed.value = next
}

function addRow(month) {
  const id = pick[month]
  if (!id) return
  const next = new Set(extra.value)
  next.add(`${month}:${id}`)
  extra.value = next
  delete pick[month]
}

function resetDrafts(month) {
  for (const key of Object.keys(pick)) delete pick[key]
  extra.value = new Set()
  selection.value = null
  anchor.value = null
  dragging.value = false
  const closed = new Set()
  for (let index = 0; index < 12; index++) if (index !== month) closed.add(index)
  collapsed.value = closed
}

watch(
  () => (open.value ? `${planner.distributionModal.memberId}:${planner.distributionModal.month}` : null),
  async (key) => {
    if (!key) return
    const month = planner.distributionModal.month ?? 0
    resetDrafts(month)
    await nextTick()
    const node = document.getElementById(`distribution-month-${month}`)
    if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'start' })
  },
  { immediate: true },
)

watch(member, (person) => {
  if (open.value && !person) planner.closeDistribution()
})

function close() {
  planner.closeDistribution()
}

function onKey(event) {
  if (event.key === 'Escape' && open.value) close()
}
function onPointerUp() {
  dragging.value = false
}
window.addEventListener('keydown', onKey)
window.addEventListener('pointerup', onPointerUp)
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('pointerup', onPointerUp)
})
</script>

<template>
  <Transition enter-from-class="opacity-0" leave-to-class="opacity-0" enter-active-class="transition duration-150" leave-active-class="transition duration-150">
    <div v-if="open && member" class="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm" @pointerdown.self="close">
      <div class="flex max-h-full w-full max-w-[96rem] flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl shadow-black">
        <header class="flex items-start gap-4 border-b border-zinc-800 px-6 py-4">
          <div>
            <h2 class="text-base font-semibold text-zinc-100">{{ member.name }}</h2>
            <p class="text-xs text-zinc-500">
              {{ pool?.name }} · {{ member.hoursPerDay }} h/day = 1 FTE · {{ planner.year }}. Each month is a day grid:
              rows are activities, columns are the days. Above an open month, that pool's load is one bar per day.
              Select working days and set the percent of 1 FTE. Vacation and
              illness are not days to fill. On an estimate, the percent changes the day the work finishes. Fixed dates stay put.
            </p>
          </div>
          <button type="button" class="ml-auto text-zinc-500 hover:text-zinc-100" title="Close (Esc)" @click="close"><X class="size-5" /></button>
        </header>

        <div class="overflow-y-auto">
          <section v-for="month in monthTables" :id="`distribution-month-${month.month}`" :key="month.month" :data-month="month.month" class="border-b border-zinc-800 last:border-b-0">
            <button
              type="button"
              class="flex w-full flex-wrap items-center gap-x-3 gap-y-1 bg-zinc-900 px-3 py-2 text-left"
              :aria-expanded="!collapsed.has(month.month)"
              @click="toggleMonth(month.month)"
            >
              <component :is="collapsed.has(month.month) ? ChevronRight : ChevronDown" class="size-4 text-zinc-500" />
              <h3 class="w-10 text-sm font-semibold text-zinc-100">{{ month.label }}</h3>
              <span class="text-sm font-semibold" :class="month.statusClass">{{ month.status }}</span>
              <span v-for="stretch in month.stretches" :key="stretch.text" class="text-[11px]" :class="stretch.class">{{ stretch.text }}</span>
            </button>

            <div v-if="!collapsed.has(month.month)" class="space-y-2 px-3 py-2">
              <div class="space-y-1" :data-pool-histogram="month.month">
                <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <p class="text-[11px] text-zinc-500">
                    {{ pool.name }} · {{ month.label }} {{ planner.year }} · one bar per day · 100% is the whole pool fully loaded
                  </p>
                  <span
                    v-for="finish in month.finishes"
                    :key="finish.id"
                    class="text-[11px] text-indigo-300"
                    :data-finish="finish.id"
                    >{{ finish.name }} ends {{ finish.label }}</span
                  >
                </div>
                <div v-if="month.histogram.allocated" class="relative h-36 w-full">
                  <Bar
                    :data="month.histogram.data"
                    :options="month.histogram.options"
                    dataset-id-key="activityId"
                    :aria-label="`Daily allocation of ${pool.name} in ${month.label}`"
                  />
                </div>
                <p v-else class="text-xs text-zinc-600">No {{ pool.name }} allocation in {{ month.label }}.</p>
              </div>

              <div class="overflow-x-auto">
                <table class="border-collapse select-none">
                  <thead>
                    <tr>
                      <th class="sticky left-0 z-10 min-w-40 border border-zinc-900 bg-zinc-950 px-2 text-left text-[10px] font-medium text-zinc-500">Activity</th>
                      <th
                        v-for="day in month.days"
                        :key="day.iso"
                        class="h-7 w-7 border border-zinc-900 text-center text-[10px] font-medium"
                        :class="headerClass(day)"
                        :title="day.endTitle"
                        :data-estimate-end="day.ends ? day.iso : undefined"
                      >
                        <span class="block leading-none">{{ day.day }}</span>
                        <span v-if="day.ends" class="mx-auto mt-0.5 block h-0.5 w-3 bg-indigo-400" />
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="row in month.rows" :key="row.id">
                      <th class="sticky left-0 z-10 border border-zinc-900 bg-zinc-950 px-2 py-1 text-left font-normal">
                        <span class="flex items-center gap-1.5">
                          <span class="size-2 shrink-0 rounded-full" :style="{ background: row.laneColor }" />
                          <span class="min-w-0">
                            <span class="block max-w-40 truncate text-xs text-zinc-200" :title="row.name">{{ row.name }}</span>
                            <span class="block max-w-40 truncate text-[10px] text-zinc-500">{{ row.laneName }}</span>
                            <span
                              class="block max-w-40 truncate text-[10px]"
                              :class="row.mode === 'estimate' ? 'text-indigo-300' : 'text-zinc-500'"
                              :data-end="row.mode === 'estimate' ? row.id : undefined"
                              >{{ row.endLabel }}</span
                            >
                          </span>
                        </span>
                      </th>
                      <td v-for="cell in row.cells" :key="cell.iso" class="border border-zinc-900 p-0">
                        <button
                          v-if="cell.selectable"
                          type="button"
                          class="flex h-7 w-7 items-center justify-center text-[10px] tabular-nums"
                          :class="[cell.tone, selected(month.month, row.id, cell.iso) && 'ring-1 ring-inset ring-indigo-400']"
                          :style="cell.style"
                          :data-activity="row.id"
                          :data-day="cell.iso"
                          :aria-label="`${row.name} ${cell.iso}`"
                          :title="cell.title"
                          @pointerdown="onPointerDown($event, row, month.month, cell)"
                          @pointerenter="onPointerEnter(row, month.month, cell)"
                        >
                          {{ cell.label }}
                        </button>
                        <span
                          v-else
                          class="flex h-7 w-7 items-center justify-center text-[10px] tabular-nums"
                          :class="[cell.tone, selected(month.month, row.id, cell.iso) && 'ring-1 ring-inset ring-indigo-400']"
                          :style="cell.style"
                          :data-activity="row.id"
                          :data-day="cell.iso"
                          :title="cell.title"
                          >{{ cell.label }}</span
                        >
                      </td>
                    </tr>
                    <tr v-if="!month.rows.length">
                      <td :colspan="month.days.length + 1" class="border border-zinc-900 px-3 py-2 text-xs text-zinc-600">No activity this month.</td>
                    </tr>
                  </tbody>
                  <tfoot>
                    <tr>
                      <th class="sticky left-0 z-10 border border-zinc-900 bg-zinc-950 px-2 text-left text-[10px] font-medium text-zinc-500">Total</th>
                      <td
                        v-for="total in month.totals"
                        :key="total.iso"
                        class="border border-zinc-900 text-center text-[10px] font-semibold tabular-nums"
                        :class="total.class"
                        :data-total="total.iso"
                      >
                        {{ total.label }}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              <div v-if="selectionMeta && selectionMeta.month === month.month" class="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
                <span>{{ selectionMeta.label }}</span>
                <input
                  class="field w-16 !px-1 !py-0 text-center text-xs"
                  type="number"
                  step="5"
                  min="0"
                  max="500"
                  :value="selectionMeta.shown"
                  aria-label="Selected quota, percent of 1 FTE"
                  @change="applySelection"
                />
                <span>% of 1 FTE. 0 clears the selected days.</span>
              </div>

              <form class="flex flex-wrap items-end gap-2" @submit.prevent="addRow(month.month)">
                <label class="flex min-w-64 flex-1 flex-col gap-1 text-xs text-zinc-500">
                  Activity
                  <select
                    class="field"
                    :value="pick[month.month] || ''"
                    :aria-label="`Add an activity in ${month.label}`"
                    :disabled="!month.choices.length"
                    @change="pick[month.month] = $event.target.value"
                  >
                    <option value="">{{ month.choices.length ? 'Add an activity…' : 'No other activities this month' }}</option>
                    <optgroup v-for="group in month.choices" :key="group.id" :label="group.name">
                      <option v-for="act in group.acts" :key="act.id" :value="act.id">{{ act.name }}</option>
                    </optgroup>
                  </select>
                </label>
                <button class="btn" type="submit" :disabled="!pick[month.month]" :class="!pick[month.month] && 'opacity-50'">Add</button>
              </form>
            </div>
          </section>
        </div>
      </div>
    </div>
  </Transition>
</template>
