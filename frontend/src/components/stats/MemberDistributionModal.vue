<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ChevronDown, ChevronRight, Scissors, X } from 'lucide-vue-next'
import { usePlanner } from '../../stores/planner'
import { MONTHS, addDays, endOfMonthISO, formatDate, parseISO, toISO } from '../../lib/calendar'
import { assignmentSpan, fmtHours, memberMonthPieces, memberMonthQuota, memberMonthShape } from '../../lib/planning'

const planner = usePlanner()
const EPS = 1e-9

const open = computed(() => planner.distributionModal.open)
const member = computed(() => planner.members[planner.distributionModal.memberId] || null)
const pool = computed(() => (member.value ? planner.getPool(member.value.poolId) : null))

const extra = ref([])
const pick = ref('')
const rangeDraft = ref({ activityId: '', percent: 100, from: '', to: '' })
const rangeError = ref('')
const activityDraft = ref({ laneId: '', name: '', month: 0, from: '', to: '', percent: 100 })
const activityMessage = ref('')
const splitOn = ref({})
const splitNote = ref('')
const collapsed = ref(new Set())

const percentOf = (share) => Math.round(share * 100)

const blankRange = () => ({ activityId: '', percent: 100, from: '', to: '' })

/** First calendar day of the month through three days before the last. Working-day snapping happens when it is saved. */
function monthPreset(year, month) {
  const from = toISO(year, month, 1)
  const to = addDays(endOfMonthISO(year, month), -3)
  return { from, to: to < from ? from : to }
}

function freshActivity() {
  const now = new Date()
  const month = now.getFullYear() === planner.year ? now.getMonth() : 0
  const laneId = planner.state.swimlanes[0]?.id || ''
  return { laneId, name: '', month, percent: 100, ...monthPreset(planner.year, month) }
}

function applyMonthPreset(month = activityDraft.value.month) {
  const m = Number(month)
  activityDraft.value = { ...activityDraft.value, month: m, ...monthPreset(planner.year, m) }
}

watch(
  () => (open.value ? planner.distributionModal.memberId : null),
  (id) => {
    if (!id) return
    extra.value = []
    pick.value = ''
    rangeDraft.value = blankRange()
    rangeError.value = ''
    activityDraft.value = freshActivity()
    activityMessage.value = ''
    splitOn.value = {}
    splitNote.value = ''
    collapsed.value = new Set()
  },
  { immediate: true },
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
  const person = member.value
  if (!person) return []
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
        months: Array.from({ length: 12 }, (_, month) => memberMonthPieces(act, planner.ctx, person.id, planner.year, month)),
      }
    })
})

function activityGroups(onlyMissing) {
  const shown = new Set(rows.value.map((row) => row.id))
  const byStart = (a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.name.localeCompare(b.name))
  const fits = (act) => overlapsYear(act.id) && (!onlyMissing || !shown.has(act.id))
  const groups = []
  const used = new Set()
  for (const lane of planner.state.swimlanes) {
    used.add(lane.id)
    const acts = planner.state.activities.filter((act) => act.laneId === lane.id && fits(act)).sort(byStart)
    if (acts.length) groups.push({ id: lane.id, name: lane.name, acts })
  }
  const loose = planner.state.activities.filter((act) => !used.has(act.laneId) && fits(act)).sort(byStart)
  if (loose.length) groups.push({ id: 'none', name: 'No project', acts: loose })
  return groups
}

const available = computed(() => activityGroups(true))
const rangeChoices = computed(() => activityGroups(false))

const shapes = computed(() => {
  const person = member.value
  if (!person) return []
  return memberMonthShape(planner.state.activities, planner.ctx, person.id, planner.year)
})

const monthLanes = computed(() =>
  MONTHS.map((label, month) => ({
    month,
    label,
    shape: shapes.value[month] || null,
    activities: rows.value.filter((row) => row.months[month]).map((row) => ({ ...row, detail: row.months[month] })),
  })),
)

function toggleMonth(month) {
  const next = new Set(collapsed.value)
  if (next.has(month)) next.delete(month)
  else next.add(month)
  collapsed.value = next
}

const ranges = computed(() => {
  const person = member.value
  if (!person) return []
  const yearStart = `${planner.year}-01-01`
  const yearEnd = `${planner.year}-12-31`
  const out = []
  for (const act of planner.state.activities) {
    const lane = planner.state.swimlanes.find((item) => item.id === act.laneId)
    const result = planner.results[act.id]
    for (const assignment of act.assignments || []) {
      if (assignment.memberId !== person.id || !(assignment.share > 0)) continue
      const span = assignmentSpan(act, assignment)
      if (span.from > yearEnd || (span.to && span.to < yearStart)) continue
      const end = span.to || result?.end
      const days = end && end >= span.from ? [...planner.cal.workingDaysBetween(span.from, end)] : []
      out.push({
        actId: act.id,
        id: assignment.id,
        name: act.name,
        laneName: lane?.name || 'No project',
        laneColor: lane?.color || '#71717a',
        mode: act.mode,
        actStart: act.start,
        actEnd: act.end,
        share: assignment.share,
        span,
        openEnd: !assignment.to && act.mode === 'estimate',
        hours: result?.byAssignment?.[assignment.id] || 0,
        splitAt: days.length >= 2 ? days[Math.floor(days.length / 2)] : null,
      })
    }
  }
  return out.sort((a, b) => (a.span.from < b.span.from ? -1 : a.span.from > b.span.from ? 1 : a.name.localeCompare(b.name)))
})

function shapeClass(shape) {
  if (shape.max > 1.005) return 'text-red-300'
  if (shape.min < 0.995) return 'text-amber-300'
  return 'text-emerald-300'
}

function daySpan(from, to) {
  const a = parseISO(from)
  const b = parseISO(to)
  if (from === to) return `${a.d} ${MONTHS[a.m]}`
  if (a.y === b.y && a.m === b.m) return `${a.d}–${b.d} ${MONTHS[a.m]}`
  return `${a.d} ${MONTHS[a.m]} – ${b.d} ${MONTHS[b.m]}`
}

function runLabel(run) {
  const when = daySpan(run.from, run.to)
  if (run.share > 1.005) return `over ${when}`
  if (run.share < 0.005) return `free ${when}`
  return `${percentOf(run.share)}% ${when}`
}

function runClass(run) {
  if (run.share > 1.005) return 'text-red-300'
  if (run.share < 0.005) return 'text-amber-300'
  return 'text-zinc-400'
}

function bookedHours(activityId, month) {
  return planner.allocByActivity.members[member.value.id]?.acts[activityId]?.hours[month] || 0
}

function cellTitle(row, month) {
  const booked = `${fmtHours(bookedHours(row.id, month))} h booked`
  const detail = row.months[month]
  if (detail?.pieces.length) return booked
  return `${booked}\nSaving fills the whole month.`
}

function pieceTitle(piece) {
  const end = piece.spanTo ? formatDate(piece.spanTo) : 'until done'
  return `${formatDate(piece.spanFrom)} – ${end}\nChanging the percent keeps these dates.`
}

function readPercent(event, shown, min) {
  const raw = event.target.value.trim()
  const percent = Number(raw)
  if (raw === '' || !Number.isFinite(percent) || percent < min || percent > 500) {
    event.target.value = shown
    return null
  }
  const typed = Math.round(percent)
  if (typed === shown) {
    event.target.value = shown
    return null
  }
  return typed
}

function commit(row, month, event) {
  const detail = row.months[month]
  const shown = percentOf(detail.whole ? detail.pieces[0].share : 0)
  const typed = readPercent(event, shown, 0)
  if (typed === null) return
  planner.setMemberMonthShare(row.id, member.value.id, month, typed)
}

function commitPiece(row, piece, event) {
  const shown = percentOf(piece.share)
  const typed = readPercent(event, shown, 5)
  if (typed === null) return
  planner.updateAssignment(row.id, piece.id, { share: typed / 100 })
}

function commitShare(range, event) {
  const shown = percentOf(range.share)
  const typed = readPercent(event, shown, 5)
  if (typed === null) return
  planner.updateAssignment(range.actId, range.id, { share: typed / 100 })
}

function commitBound(range, edge, event) {
  planner.updateAssignment(range.actId, range.id, { [edge]: event.target.value || null })
}

function toggleOpenEnd(range, openEnd) {
  const end = planner.results[range.actId]?.end || range.span.to
  planner.updateAssignment(range.actId, range.id, { to: openEnd ? null : end })
}

function addActivity() {
  if (!pick.value || extra.value.includes(pick.value)) return
  extra.value = [...extra.value, pick.value]
  pick.value = ''
}

function createActivity() {
  const { laneId, name, from, to, percent } = activityDraft.value
  if (!laneId || !from || !to || to < from) {
    activityMessage.value = to && from && to < from ? 'The end date has to be on or after the start.' : 'Choose a project and the dates.'
    return
  }
  const quota = Number(percent)
  if (!Number.isFinite(quota) || quota < 5 || quota > 500) {
    activityMessage.value = 'Quota is a percent of 1 FTE, from 5 to 500.'
    return
  }
  const created = planner.addActivity(laneId, from, 'fixed')
  const patch = { end: to }
  if (name.trim()) patch.name = name.trim()
  planner.updateActivity(created.id, patch)
  planner.addAssignment(created.id, { memberId: member.value.id, share: quota / 100, from: null, to: null })
  const moved = []
  if (created.start !== from) moved.push(`start is ${formatDate(created.start)}`)
  if (created.end !== to) moved.push(`end is ${formatDate(created.end)}`)
  activityMessage.value = moved.length ? `Saved on working days: ${moved.join(', ')}.` : ''
  activityDraft.value = { ...freshActivity(), laneId, month: activityDraft.value.month, ...monthPreset(planner.year, activityDraft.value.month) }
}

function rangeSplitDate(range) {
  return splitOn.value[range.id] || range.splitAt || ''
}

function setSplitDate(id, value) {
  splitOn.value = { ...splitOn.value, [id]: value }
  splitNote.value = ''
}

/** The working day the second part starts, when it falls inside the range. */
function splitPoint(range) {
  const at = rangeSplitDate(range)
  if (!at) return null
  const start = planner.cal.nextWorking(at)
  const endBefore = planner.cal.prevWorking(addDays(start, -1))
  if (start <= range.span.from || endBefore < range.span.from) return null
  if (range.span.to && start > range.span.to) return null
  return { start, endBefore }
}

function splitRange(range) {
  const point = splitPoint(range)
  if (!point) {
    splitNote.value = 'Choose a day inside this range for the second part.'
    return
  }
  planner.splitAssignment(range.actId, range.id, point.start)
  splitNote.value = ''
}

function freeAfter(range) {
  const point = splitPoint(range)
  if (!point) {
    splitNote.value = 'Choose a day inside this range. The days after it become free.'
    return
  }
  planner.updateAssignment(range.actId, range.id, { to: point.endBefore })
  splitNote.value = ''
}

function moveAfter(range, actId) {
  if (!actId) return
  const point = splitPoint(range)
  const target = planner.getActivity(actId)
  if (!point || !target) {
    splitNote.value = 'Choose a day inside this range.'
    return
  }
  if (target.start > point.start || (target.mode === 'fixed' && target.end < point.start)) {
    splitNote.value = `${target.name} does not cover ${formatDate(point.start)}.`
    return
  }
  const share = range.share
  const to = range.openEnd ? null : range.span.to
  planner.updateAssignment(range.actId, range.id, { to: point.endBefore })
  planner.addAssignment(actId, { memberId: member.value.id, share, from: point.start, to })
  splitNote.value = ''
}

function addRange() {
  const { activityId, percent, from, to } = rangeDraft.value
  if (!activityId || !from || (to && to < from)) {
    rangeError.value = to && from && to < from ? 'The end date has to be on or after the start.' : 'Choose an activity and a start date.'
    return
  }
  const quota = Number(percent)
  if (!Number.isFinite(quota) || quota < 5 || quota > 500) {
    rangeError.value = 'Quota is a percent of 1 FTE, from 5 to 500.'
    return
  }
  planner.addAssignment(activityId, { memberId: member.value.id, share: quota / 100, from, to: to || null })
  rangeDraft.value = blankRange()
  rangeError.value = ''
}

function clearMonth(row, month) {
  const person = member.value
  if (!person || !row.months[month]?.pieces.some((piece) => piece.share > EPS)) return
  planner.setMemberMonthShare(row.id, person.id, month, 0)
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
      <div class="flex max-h-full w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl shadow-black">
        <header class="flex items-start gap-4 border-b border-zinc-800 px-6 py-4">
          <div>
            <h2 class="text-base font-semibold text-zinc-100">{{ member.name }}</h2>
            <p class="text-xs text-zinc-500">
              {{ pool?.name }} · {{ member.hoursPerDay }} h/day = 1 FTE · {{ planner.year }}. Each month is a row, and the
              activities inside it are how that month is filled. A percent on its own fills the whole month. A percent
              with dates changes only that stretch.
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

          <div class="overflow-hidden rounded-lg border border-zinc-800">
            <section v-for="lane in monthLanes" :key="lane.month" class="border-b border-zinc-800 last:border-b-0">
              <div class="flex flex-wrap items-center gap-x-3 gap-y-1 bg-zinc-900 px-3 py-2">
                <button type="button" class="text-zinc-500 hover:text-zinc-200" :title="collapsed.has(lane.month) ? 'Show activities' : 'Hide activities'" @click="toggleMonth(lane.month)">
                  <component :is="collapsed.has(lane.month) ? ChevronRight : ChevronDown" class="size-4" />
                </button>
                <h3 class="w-10 text-sm font-semibold text-zinc-100">{{ lane.label }}</h3>
                <template v-if="lane.shape">
                  <span class="text-sm font-semibold" :class="shapeClass(lane.shape)" :title="lane.shape.max > 1.005 ? 'Over 1 FTE on some days' : lane.shape.min < 0.995 ? 'Some days are not fully distributed' : 'Fully distributed'">
                    {{ percentOf(lane.shape.avg) }}%
                  </span>
                  <template v-if="lane.shape.runs.length > 1">
                    <span v-for="run in lane.shape.runs" :key="run.from" class="text-[11px]" :class="runClass(run)">{{ runLabel(run) }}</span>
                  </template>
                  <span v-else-if="lane.shape.avg < 0.995" class="text-[11px] text-amber-300">{{ 100 - percentOf(lane.shape.avg) }}% free</span>
                </template>
              </div>
              <div v-if="!collapsed.has(lane.month)">
                <div
                  v-for="row in lane.activities"
                  :key="row.id"
                  class="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-zinc-900 py-1.5 pr-3 pl-10"
                >
                  <span class="size-2 shrink-0 rounded-full" :style="{ background: row.laneColor }" />
                  <span class="min-w-0 w-40">
                    <span class="block truncate text-sm text-zinc-200" :title="row.name">{{ row.name }}</span>
                    <span class="block truncate text-[10px] text-zinc-500">{{ row.laneName }}</span>
                  </span>
                  <template v-if="row.detail.whole || !row.detail.pieces.length">
                    <input
                      class="field w-14 !px-1 !py-0 text-center text-xs"
                      type="number"
                      step="5"
                      min="0"
                      max="500"
                      :data-month="lane.month"
                      :value="percentOf(row.detail.whole ? row.detail.pieces[0].share : 0)"
                      :aria-label="`${row.name} in ${lane.label}, percent of 1 FTE`"
                      :title="cellTitle(row, lane.month)"
                      @change="commit(row, lane.month, $event)"
                    />
                    <span class="text-[11px] text-zinc-500">whole month</span>
                  </template>
                  <div v-else class="flex flex-wrap items-center gap-3">
                    <div v-for="piece in row.detail.pieces" :key="piece.id" class="flex items-center gap-1.5">
                      <input
                        class="field w-14 !px-1 !py-0 text-center text-xs"
                        type="number"
                        step="5"
                        min="5"
                        max="500"
                        data-piece
                        :value="percentOf(piece.share)"
                        :aria-label="`${row.name} ${daySpan(piece.from, piece.to)}, percent of 1 FTE`"
                        :title="pieceTitle(piece)"
                        @change="commitPiece(row, piece, $event)"
                      />
                      <span class="text-[11px] text-zinc-400" :title="pieceTitle(piece)">{{ daySpan(piece.from, piece.to) }}</span>
                    </div>
                  </div>
                  <span class="text-[11px] text-zinc-500">{{ fmtHours(bookedHours(row.id, lane.month)) }} h</span>
                  <button
                    type="button"
                    class="ml-auto text-zinc-600 hover:text-red-400"
                    :title="`Clear ${row.name} in ${lane.label}`"
                    @click="clearMonth(row, lane.month)"
                  >
                    <X class="size-3.5" />
                  </button>
                </div>
                <p v-if="!lane.activities.length" class="border-t border-zinc-900 px-10 py-2 text-xs text-zinc-600">No activity this month.</p>
              </div>
            </section>
          </div>

          <section class="space-y-2">
            <h3 class="text-xs font-medium uppercase tracking-wider text-zinc-500">Date ranges</h3>
            <form class="flex flex-wrap items-end gap-2" @submit.prevent="addRange">
              <label class="flex min-w-48 flex-1 flex-col gap-1 text-xs text-zinc-500">
                Activity
                <select v-model="rangeDraft.activityId" class="field" :disabled="!rangeChoices.length">
                  <option value="">{{ rangeChoices.length ? 'Add a range…' : 'No activities this year' }}</option>
                  <optgroup v-for="group in rangeChoices" :key="group.id" :label="group.name">
                    <option v-for="act in group.acts" :key="act.id" :value="act.id">{{ act.name }}</option>
                  </optgroup>
                </select>
              </label>
              <label class="flex flex-col gap-1 text-xs text-zinc-500">
                % FTE
                <input v-model.number="rangeDraft.percent" class="field w-20 !px-1 text-center text-xs" type="number" step="5" min="5" max="500" />
              </label>
              <label class="flex flex-col gap-1 text-xs text-zinc-500">
                From
                <input v-model="rangeDraft.from" class="field !px-1 text-xs" type="date" />
              </label>
              <label class="flex flex-col gap-1 text-xs text-zinc-500">
                To
                <input v-model="rangeDraft.to" class="field !px-1 text-xs" type="date" :min="rangeDraft.from || undefined" />
              </label>
              <button class="btn" type="submit" :disabled="!rangeDraft.activityId || !rangeDraft.from" :class="(!rangeDraft.activityId || !rangeDraft.from) && 'opacity-50'">
                Add range
              </button>
              <p v-if="rangeError" class="basis-full text-xs text-amber-300">{{ rangeError }}</p>
            </form>

            <form class="flex flex-wrap items-end gap-2 border-t border-zinc-900 pt-3" @submit.prevent="createActivity">
              <label class="flex min-w-36 flex-col gap-1 text-xs text-zinc-500">
                Project
                <select v-model="activityDraft.laneId" class="field" :disabled="!planner.state.swimlanes.length">
                  <option value="">{{ planner.state.swimlanes.length ? 'Project…' : 'No projects yet' }}</option>
                  <option v-for="lane in planner.state.swimlanes" :key="lane.id" :value="lane.id">{{ lane.name }}</option>
                </select>
              </label>
              <label class="flex min-w-36 flex-1 flex-col gap-1 text-xs text-zinc-500">
                New activity
                <input v-model="activityDraft.name" class="field" type="text" placeholder="Activity name" aria-label="New activity name" />
              </label>
              <label class="flex flex-col gap-1 text-xs text-zinc-500">
                Month
                <select :value="activityDraft.month" class="field" aria-label="Month" @change="applyMonthPreset($event.target.value)">
                  <option v-for="(label, index) in MONTHS" :key="label" :value="index">{{ label }} {{ planner.year }}</option>
                </select>
              </label>
              <label class="flex flex-col gap-1 text-xs text-zinc-500">
                From
                <input v-model="activityDraft.from" class="field !px-1 text-xs" type="date" aria-label="New activity from" />
              </label>
              <label class="flex flex-col gap-1 text-xs text-zinc-500">
                To
                <input v-model="activityDraft.to" class="field !px-1 text-xs" type="date" :min="activityDraft.from || undefined" aria-label="New activity to" />
              </label>
              <label class="flex flex-col gap-1 text-xs text-zinc-500">
                % FTE
                <input v-model.number="activityDraft.percent" class="field w-20 !px-1 text-center text-xs" type="number" step="5" min="5" max="500" aria-label="New activity percent" />
              </label>
              <button class="btn" type="submit" :disabled="!activityDraft.laneId || !activityDraft.from" :class="(!activityDraft.laneId || !activityDraft.from) && 'opacity-50'">
                Create activity
              </button>
              <p class="basis-full text-[11px] text-zinc-500">
                The month sets the activity from its first day through three days before its last day, and assigns this person for the whole of it. To smooth someone who is already booked, split that range and move or free the days after the split.
              </p>
              <p v-if="activityMessage" class="basis-full text-xs" :class="activityMessage.startsWith('Saved') ? 'text-indigo-300' : 'text-amber-300'">{{ activityMessage }}</p>
            </form>

            <div v-if="ranges.length" class="overflow-hidden rounded-lg border border-zinc-800">
              <div class="grid grid-cols-[minmax(8rem,1.4fr)_4rem_9rem_11rem_3.5rem_3.5rem] items-center gap-1.5 bg-zinc-900 px-3 py-1.5 text-[10px] text-zinc-500">
                <span>Activity</span>
                <span>% FTE</span>
                <span>From</span>
                <span>To</span>
                <span class="text-right">Hours</span>
                <span />
              </div>
              <div v-for="range in ranges" :key="range.id" class="border-t border-zinc-900 px-3 py-1.5">
              <div class="grid grid-cols-[minmax(8rem,1.4fr)_4rem_9rem_11rem_3.5rem_3.5rem] items-center gap-1.5 text-xs">
                <span class="flex min-w-0 items-center gap-1.5">
                  <span class="size-2 shrink-0 rounded-full" :style="{ background: range.laneColor }" />
                  <span class="min-w-0">
                    <span class="block truncate text-zinc-200" :title="range.name">{{ range.name }}</span>
                    <span class="block truncate text-[10px] text-zinc-500">{{ range.laneName }}</span>
                  </span>
                </span>
                <input
                  class="field !px-1 !py-0 text-center text-xs"
                  type="number"
                  step="5"
                  min="5"
                  max="500"
                  :value="percentOf(range.share)"
                  :aria-label="`${range.name} quota, percent of 1 FTE`"
                  @change="commitShare(range, $event)"
                />
                <input
                  class="field !px-1 !py-0 text-xs"
                  type="date"
                  :min="range.actStart"
                  :value="range.span.from"
                  :aria-label="`${range.name} from`"
                  @change="commitBound(range, 'from', $event)"
                />
                <div class="flex min-w-0 items-center gap-1">
                  <span v-if="range.openEnd" class="flex-1 truncate text-[11px] text-indigo-300" :title="`Until the estimate is covered (${formatDate(planner.results[range.actId]?.end)})`">
                    until done
                  </span>
                  <input
                    v-else
                    class="field min-w-0 flex-1 !px-1 !py-0 text-xs"
                    type="date"
                    :min="range.span.from"
                    :max="range.mode === 'fixed' ? range.actEnd : undefined"
                    :value="range.span.to"
                    :aria-label="`${range.name} to`"
                    @change="commitBound(range, 'to', $event)"
                  />
                  <input
                    v-if="range.mode === 'estimate'"
                    type="checkbox"
                    class="accent-indigo-500"
                    title="Until the estimate is covered"
                    :checked="range.openEnd"
                    @change="toggleOpenEnd(range, $event.target.checked)"
                  />
                </div>
                <span class="text-right text-[11px] text-zinc-500">{{ fmtHours(range.hours) }} h</span>
                <span class="flex justify-end">
                  <button type="button" class="text-zinc-600 hover:text-red-400" title="Remove this range" @click="planner.removeAssignment(range.actId, range.id)">
                    <X class="size-3.5" />
                  </button>
                </span>
              </div>
              <div v-if="range.splitAt" class="mt-1.5 flex flex-wrap items-center gap-2 pl-3.5 text-[11px] text-zinc-500">
                <span>Split on</span>
                <input
                  class="field !px-1 !py-0 text-xs"
                  type="date"
                  :min="range.span.from"
                  :max="range.span.to || undefined"
                  :value="rangeSplitDate(range)"
                  :aria-label="`${range.name} split date`"
                  @change="setSplitDate(range.id, $event.target.value)"
                />
                <button type="button" class="text-zinc-300 hover:text-zinc-100" title="Both parts stay on this activity, so the second quota can be changed" @click="splitRange(range)">
                  <Scissors class="size-3.5" /> Split
                </button>
                <button type="button" class="text-zinc-300 hover:text-zinc-100" title="End this range the day before, so the days after are free" @click="freeAfter(range)">
                  Free days after
                </button>
                <label class="flex items-center gap-1">
                  Move days after to
                  <select class="field !py-0 text-xs" :value="''" :aria-label="`${range.name} move days after`" @change="moveAfter(range, $event.target.value); $event.target.value = ''">
                    <option value="">another activity…</option>
                    <optgroup v-for="group in rangeChoices" :key="group.id" :label="group.name">
                      <option v-for="act in group.acts.filter((item) => item.id !== range.actId)" :key="act.id" :value="act.id">{{ act.name }}</option>
                    </optgroup>
                  </select>
                </label>
              </div>
              </div>
              <p v-if="splitNote" class="border-t border-zinc-900 px-3 py-1.5 text-[11px] text-amber-300">{{ splitNote }}</p>
            </div>
            <p v-else class="text-sm text-zinc-500">No date ranges in {{ planner.year }}. Add one to place this person on part of a month.</p>
          </section>
        </div>
      </div>
    </div>
  </Transition>
</template>
