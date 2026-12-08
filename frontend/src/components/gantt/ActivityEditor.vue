<script setup>
import { computed, ref, watch } from 'vue'
import { AlertTriangle, CalendarRange, CheckCircle2, Hourglass, Plus, Trash2, TrendingDown, X } from 'lucide-vue-next'
import { usePlanner } from '../../stores/planner'
import { formatDate } from '../../lib/calendar'
import { descendantIds } from '../../lib/hierarchy'
import { allocationEnd, assignmentSpan, fmtHours, fmtNum, hasBurndown } from '../../lib/planning'

const planner = usePlanner()
const act = computed(() => planner.editing)
const result = computed(() => act.value && planner.results[act.value.id])
const schedule = computed(() => (act.value ? planner.schedules[act.value.id] : null))
const childCount = computed(() => (act.value ? descendantIds(planner.state.activities, act.value.id).length : 0))
const parentChoices = computed(() => {
  if (!act.value) return []
  const blocked = new Set([act.value.id, ...descendantIds(planner.state.activities, act.value.id)])
  return planner.state.activities.filter((item) => item.laneId === act.value.laneId && !blocked.has(item.id))
})
const dateNote = ref('')
const quickMemberId = ref('')

watch(
  () => act.value?.id,
  () => {
    dateNote.value = ''
    quickMemberId.value = ''
  },
)

const pools = computed(() => planner.state.pools)
const poolOf = (memberId) => pools.value.find((p) => p.id === planner.members[memberId]?.poolId)
const memberGroups = computed(() =>
  pools.value
    .map((pool) => ({ id: pool.id, name: pool.name, members: pool.members }))
    .filter((group) => group.members.length),
)

const pctLabel = (share) => `${fmtNum(share * 100, 0)}%`
const periodLabel = (o) => (o.from === o.to ? formatDate(o.from) : `${formatDate(o.from)} – ${formatDate(o.to)}`)

/** Assignment rows with their effective dates, booked hours and over-1-FTE periods. */
const rows = computed(() => {
  if (!act.value) return []
  const r = result.value
  return act.value.assignments
    .filter((x) => planner.members[x.memberId])
    .map((x) => {
      const member = planner.members[x.memberId]
      const span = assignmentSpan(act.value, x)
      const shownTo = allocationEnd(act.value, r, span.to)
      const ineffective = Boolean(shownTo && span.from && shownTo < span.from)
      return {
        ...x,
        member,
        pool: poolOf(x.memberId),
        span,
        shownTo,
        ineffective,
        openEnd: !x.to && act.value.mode === 'estimate',
        hours: r.byAssignment[x.id] || 0,
        perDay: x.share * (member.hoursPerDay || 0),
        over: ineffective
          ? []
          : planner.overloadsFor(x.memberId, { activityId: act.value.id, from: span.from, to: shownTo || span.from }),
      }
    })
    .sort((a, b) => a.member.name.localeCompare(b.member.name) || (a.span.from < b.span.from ? -1 : 1))
})

const overCount = computed(() => new Set(rows.value.filter((r) => r.over.length).map((r) => r.memberId)).size)

function setEstimate(poolId, raw) {
  const v = Math.max(0, Number(raw) || 0)
  planner.updateActivity(act.value.id, { estimate: { ...act.value.estimate, [poolId]: v } })
}

function pct(p) {
  const r = result.value
  if (!r.required?.[p]) return 100
  return Math.min(100, (r.planned[p] / r.required[p]) * 100)
}

function setDate(edge, value) {
  if (!value) return
  if (edge === 'start') planner.moveActivity(act.value.id, value)
  else planner.resizeActivity(act.value.id, 'end', value)
  const actual = edge === 'start' ? act.value.start : act.value.end
  dateNote.value = actual !== value ? `${formatDate(value)} is not a working day — moved to ${formatDate(actual)}.` : ''
}

function remove() {
  const extra = childCount.value
    ? ` and its ${childCount.value} child ${childCount.value === 1 ? 'activity' : 'activities'}`
    : ''
  if (confirm(`Delete "${act.value.name}"${extra}?`)) planner.removeActivity(act.value.id)
}

function addChild() {
  const child = planner.addChild(act.value.id)
  if (child) planner.editingId = child.id
}

function quickAllocate() {
  const memberId = quickMemberId.value
  if (!act.value || !memberId) return
  planner.assignEvenly(act.value.id, { memberIds: [memberId], share: 1 })
  quickMemberId.value = ''
}
</script>

<template>
  <Transition
    enter-from-class="translate-x-full opacity-0"
    leave-to-class="translate-x-full opacity-0"
    enter-active-class="transition duration-200"
    leave-active-class="transition duration-150"
  >
    <aside
      v-if="act"
      class="fixed inset-y-0 right-0 z-50 flex w-[560px] max-w-full flex-col border-l border-zinc-800 bg-zinc-950/95 shadow-2xl shadow-black backdrop-blur"
    >
      <header class="flex items-center gap-3 border-b border-zinc-800 px-5 py-4">
        <component :is="act.mode === 'fixed' ? CalendarRange : Hourglass" class="size-5 text-indigo-300" />
        <input
          class="min-w-0 flex-1 bg-transparent text-base font-semibold text-zinc-100 outline-none"
          :value="act.name"
          @change="planner.updateActivity(act.id, { name: $event.target.value || 'Untitled' })"
        />
        <button class="text-zinc-500 hover:text-zinc-100" @click="planner.editingId = null"><X class="size-5" /></button>
      </header>

      <div class="flex-1 space-y-6 overflow-y-auto px-5 py-5 text-sm">
        <div class="grid grid-cols-2 gap-3">
          <label class="col-span-2 flex flex-col gap-1 text-xs text-zinc-500">
            Project
            <select
              class="field"
              aria-label="Project"
              :value="act.laneId"
              @change="planner.moveToProject(act.id, $event.target.value)"
            >
              <option v-for="l in planner.state.swimlanes" :key="l.id" :value="l.id">{{ l.name }}</option>
            </select>
          </label>

          <label class="col-span-2 flex flex-col gap-1 text-xs text-zinc-500">
            Parent
            <select
              class="field"
              aria-label="Parent"
              :value="act.parentId || ''"
              @change="planner.setParent(act.id, $event.target.value || null)"
            >
              <option value="">None</option>
              <option v-for="item in parentChoices" :key="item.id" :value="item.id">{{ item.name }}</option>
            </select>
          </label>

          <div class="col-span-2 flex rounded-lg border border-zinc-800 bg-zinc-900 p-0.5">
            <button
              v-for="mode in ['estimate', 'fixed']"
              :key="mode"
              class="flex-1 rounded-md px-3 py-1.5 text-xs transition"
              :class="act.mode === mode ? 'bg-indigo-500 text-white' : 'text-zinc-400 hover:text-zinc-100'"
              @click="planner.updateActivity(act.id, { mode })"
            >
              {{ mode === 'estimate' ? 'Estimated activity' : 'Fixed date activity' }}
            </button>
          </div>

          <template v-if="schedule?.rolledUp">
            <div class="flex flex-col gap-1 text-xs text-zinc-500" data-roadmap-dates>
              Start
              <div class="py-1 text-sm text-zinc-100">{{ formatDate(schedule.start) }}</div>
            </div>
            <div class="flex flex-col gap-1 text-xs text-zinc-500">
              End
              <div class="py-1 text-sm text-zinc-100">{{ formatDate(schedule.end) }}</div>
            </div>
            <p class="col-span-2 text-[11px] text-zinc-400">Roadmap dates follow child activities.</p>
          </template>
          <template v-else>
            <label class="flex flex-col gap-1 text-xs text-zinc-500">
              Start date
              <input class="field" type="date" :value="act.start" @change="setDate('start', $event.target.value)" />
            </label>
            <label v-if="act.mode === 'fixed'" class="flex flex-col gap-1 text-xs text-zinc-500">
              End date (working day)
              <input
                class="field"
                type="date"
                :value="act.end"
                :min="act.start"
                @change="setDate('end', $event.target.value)"
              />
            </label>
            <div v-else class="flex flex-col gap-1 text-xs text-zinc-500">
              Completion (calculated)
              <div class="py-1 text-sm" :class="result.complete ? 'text-emerald-300' : 'text-red-300'">
                {{ result.complete ? formatDate(result.end) : 'Not enough resources' }}
              </div>
            </div>
            <p v-if="dateNote" class="col-span-2 text-[11px] text-amber-300">{{ dateNote }}</p>
          </template>

          <button type="button" class="btn col-span-2 justify-center" @click="addChild">
            <Plus class="size-4" /> Add child activity
          </button>

          <template v-if="act.mode === 'estimate'">
            <label v-for="pool in pools" :key="pool.id" class="flex flex-col gap-1 text-xs text-zinc-500">
              <span><span :style="{ color: pool.color }">{{ pool.name }}</span> estimate, man-hours</span>
              <input
                class="field"
                type="number"
                min="0"
                :value="act.estimate?.[pool.id] || 0"
                @change="setEstimate(pool.id, $event.target.value)"
              />
            </label>
          </template>
        </div>

        <!-- Summary -->
        <div class="card space-y-3 p-4">
          <div class="flex items-center gap-2">
            <template v-if="act.mode === 'estimate'">
              <CheckCircle2 v-if="result.complete" class="size-4 text-emerald-400" />
              <AlertTriangle v-else class="size-4 text-red-400" />
              <span class="font-medium" :class="result.complete ? 'text-emerald-300' : 'text-red-300'">
                {{ result.complete ? `Completes on ${formatDate(result.end)}` : 'Resources are missing' }}
              </span>
            </template>
            <span v-else class="font-medium text-zinc-200">
              {{ formatDate(result.start) }} → {{ formatDate(result.end) }}
            </span>
            <span class="ml-auto text-xs text-zinc-500">{{ result.workingDays }} working of {{ result.durationDays }} days</span>
          </div>
          <div v-for="pool in pools" :key="pool.id" class="space-y-1">
            <div class="flex justify-between text-xs">
              <span :style="{ color: pool.color }">{{ pool.name }}</span>
              <span class="text-zinc-400">
                {{ fmtHours(result.planned[pool.id] || 0) }} h
                <template v-if="result.required"> / {{ fmtHours(result.required[pool.id] || 0) }} h</template>
                planned
              </span>
            </div>
            <div v-if="result.required" class="h-1.5 overflow-hidden rounded-full bg-zinc-800">
              <div
                class="h-full rounded-full"
                :style="{ width: pct(pool.id) + '%', background: pct(pool.id) >= 100 ? pool.color : '#f87171' }"
              />
            </div>
            <div v-if="result.missing[pool.id] > 0" class="text-xs text-red-300">
              Missing {{ fmtHours(result.missing[pool.id]) }} h ≈ {{ fmtNum(result.hint[pool.id], 1) }} person-months after
              {{ formatDate(result.end) }}
            </div>
          </div>
          <button v-if="hasBurndown(act, result)" class="btn w-full justify-center" @click="planner.burndownId = act.id">
            <TrendingDown class="size-4" /> Burndown chart
          </button>
        </div>

        <!-- Day quotas are leveled on the day grid. Quick allocation covers the whole activity at 100%. -->
        <div class="space-y-2">
          <div class="flex items-center gap-2">
            <span class="text-xs font-medium uppercase tracking-wider text-zinc-500">Assignments</span>
            <span v-if="overCount" class="flex items-center gap-1 text-[11px] text-red-400">
              <AlertTriangle class="size-3.5" /> {{ overCount }} {{ overCount === 1 ? 'person is' : 'people are' }} over 1 FTE
            </span>
          </div>
          <div v-for="row in rows" :key="row.id" class="space-y-1 rounded-lg border border-zinc-800 px-3 py-2 text-xs">
            <div class="flex items-center gap-2">
              <span class="size-2 shrink-0 rounded-full" :style="{ background: row.pool?.color }" />
              <span class="min-w-0 truncate text-zinc-200" :title="`${row.member.name} · ${row.pool?.name}`">{{ row.member.name }}</span>
              <span class="text-zinc-500">{{ row.pool?.name }}</span>
              <span class="ml-auto text-zinc-300" :title="`${fmtNum(row.perDay, 1)} h/day`">{{ pctLabel(row.share) }}</span>
              <span class="w-14 text-right text-zinc-500">{{ fmtHours(row.hours) }} h</span>
            </div>
            <p class="pl-4 text-[11px] text-zinc-500">
              <template v-if="row.ineffective">No hours in this range</template>
              <template v-else>
                {{ formatDate(row.span.from) }} –
                <template v-if="row.openEnd">until done ({{ formatDate(result.end) }})</template>
                <template v-else>{{ formatDate(row.shownTo) }}</template>
              </template>
            </p>
            <div v-for="o in row.over" :key="o.from" class="flex items-start gap-1 pl-4 text-[11px] text-red-400">
              <AlertTriangle class="mt-0.5 size-3 shrink-0" />
              <span>
                Over 1 FTE {{ periodLabel(o) }} ({{ pctLabel(o.peakShare) }}) with
                {{ o.activityIds.filter((id) => id !== act.id).map((id) => planner.getActivity(id)?.name).join(', ') || 'this activity' }}
              </span>
            </div>
          </div>
          <p v-if="!rows.length" class="rounded-lg border border-zinc-800 px-3 py-3 text-xs text-zinc-500">Nobody is assigned yet.</p>
          <form class="flex flex-wrap items-end gap-2" @submit.prevent="quickAllocate">
            <label class="flex min-w-0 flex-1 flex-col gap-1 text-xs text-zinc-500">
              {{ schedule?.rolledUp ? 'Quick allocation of this activity’s own dates' : 'Quick allocation' }}
              <select v-model="quickMemberId" class="field" aria-label="Employee to allocate at 100%">
                <option value="">Allocate an employee…</option>
                <optgroup v-for="group in memberGroups" :key="group.id" :label="group.name">
                  <option v-for="member in group.members" :key="member.id" :value="member.id">{{ member.name }}</option>
                </optgroup>
              </select>
            </label>
            <button class="btn" type="submit" :disabled="!quickMemberId" :class="!quickMemberId && 'opacity-50'">Allocate 100%</button>
            <p v-if="schedule?.rolledUp" class="basis-full text-[11px] text-zinc-500">
              Books {{ formatDate(act.start) }}<template v-if="act.mode === 'fixed'"> – {{ formatDate(act.end) }}</template><template v-else> onward</template>.
              This is this activity’s own range, not the roadmap dates above.
            </p>
          </form>
        </div>
      </div>

      <footer class="flex justify-between border-t border-zinc-800 px-5 py-3">
        <button class="btn !text-red-300 hover:!border-red-500/50" @click="remove"><Trash2 class="size-4" /> Delete</button>
        <button class="btn" @click="planner.editingId = null">Done</button>
      </footer>
    </aside>
  </Transition>
</template>
