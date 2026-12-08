<script setup>
import { computed, ref } from 'vue'
import { ChevronDown, ChevronRight, GripVertical, Plus, Trash2 } from 'lucide-vue-next'
import { usePlanner } from '../../stores/planner'
import { MONTH_W, dateEndToX, dateToX, formatDate, toISO, xToDate } from '../../lib/calendar'
import { dragPayload, readDrop } from '../../lib/dnd'
import { projectRange, treeRows } from '../../lib/hierarchy'
import { describeByPool, sumValues } from '../../lib/planning'
import ActivityRow from './ActivityRow.vue'
import { DATE_W, LABEL_W, NAME_W, gridStyle } from './layout'

const props = defineProps({ lane: { type: Object, required: true } })
const planner = usePlanner()

const activities = computed(() => planner.activitiesByLane[props.lane.id] || [])
const rows = computed(() => treeRows(activities.value, (id) => planner.isTreeOpen(id)))
const hot = ref(false)
const hoverX = ref(null)

const totals = computed(() => {
  const planned = {}
  let missing = 0
  for (const a of activities.value) {
    const r = planner.results[a.id]
    for (const [p, h] of Object.entries(r.planned)) planned[p] = (planned[p] || 0) + h
    if (!r.complete) missing++
  }
  return { planned, missing }
})

const span = computed(() => projectRange(activities.value, planner.results))

const spanGeom = computed(() => {
  const range = span.value
  if (!range) return null
  const year = planner.year
  if (range.end < `${year}-01-01` || range.start > `${year}-12-31`) return null
  const left = dateToX(range.start, year)
  const right = dateEndToX(range.end, year)
  return { left, width: Math.max(6, right - left) }
})

const visibleMini = computed(() =>
  activities.value
    .map((a) => ({ a, r: planner.schedules[a.id] }))
    .filter(({ r }) => r && r.start.slice(0, 4) <= String(planner.year) && r.end.slice(0, 4) >= String(planner.year)),
)

const localX = (e) => e.clientX - e.currentTarget.getBoundingClientRect().left

function onDragOver(e) {
  if (dragPayload.value?.type !== 'new-activity') return
  e.preventDefault()
  hot.value = true
  hoverX.value = localX(e)
}

function onDrop(e) {
  const x = localX(e)
  hot.value = false
  hoverX.value = null
  const p = readDrop(e)
  if (p?.type !== 'new-activity') return
  const act = planner.addActivity(props.lane.id, xToDate(x, planner.year), p.mode)
  planner.editingId = act.id
}

function addAtYearStart() {
  const now = new Date()
  const start = now.getFullYear() === planner.year ? toISO(planner.year, now.getMonth(), 1) : toISO(planner.year, 0, 1)
  planner.editingId = planner.addActivity(props.lane.id, start, 'estimate').id
}

function confirmRemove() {
  if (!activities.value.length || confirm(`Delete "${props.lane.name}" and its ${activities.value.length} activities?`)) {
    planner.removeSwimlane(props.lane.id)
  }
}
</script>

<template>
  <div class="border-b border-zinc-800" :data-lane-id="lane.id">
    <div class="flex bg-zinc-900/40">
      <div class="sticky left-0 z-10 flex shrink-0 border-r border-zinc-800 bg-zinc-900" :style="{ width: LABEL_W + 'px' }">
        <div class="flex min-w-0 items-center gap-2 py-2 pr-3 pl-2" :style="{ width: NAME_W + 'px', boxShadow: `inset 3px 0 0 ${lane.color}` }">
          <GripVertical class="lane-handle size-4 shrink-0 cursor-grab text-zinc-600 hover:text-zinc-300" />
          <button class="text-zinc-500 hover:text-zinc-200" :title="lane.collapsed ? 'Expand project' : 'Collapse project'" @click="planner.updateSwimlane(lane.id, { collapsed: !lane.collapsed })">
            <component :is="lane.collapsed ? ChevronRight : ChevronDown" class="size-4" />
          </button>
          <input
            type="color"
            class="size-4 shrink-0 cursor-pointer appearance-none rounded-full border-0 bg-transparent p-0 [&::-webkit-color-swatch]:rounded-full [&::-webkit-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0"
            :value="lane.color"
            @input="planner.updateSwimlane(lane.id, { color: $event.target.value })"
          />
          <input
            class="min-w-0 flex-1 bg-transparent text-sm font-semibold text-zinc-100 outline-none focus:text-white"
            :value="lane.name"
            @change="planner.updateSwimlane(lane.id, { name: $event.target.value || 'Untitled' })"
          />
          <span
            v-if="totals.missing"
            class="rounded bg-red-500/15 px-1.5 text-[10px] text-red-300"
            :title="`${totals.missing} activities lack resources`"
            >{{ totals.missing }}!</span
          >
          <button class="text-zinc-500 hover:text-indigo-300" title="Add activity" @click="addAtYearStart"><Plus class="size-4" /></button>
          <button class="text-zinc-600 hover:text-red-400" title="Delete project" @click="confirmRemove"><Trash2 class="size-4" /></button>
        </div>
        <div class="flex shrink-0 items-center border-l border-zinc-800/80 px-2 text-[11px] whitespace-nowrap text-zinc-300" :style="{ width: DATE_W + 'px' }">
          {{ span ? formatDate(span.start) : '' }}
        </div>
        <div class="flex shrink-0 items-center border-l border-zinc-800/80 px-2 text-[11px] whitespace-nowrap text-zinc-300" :style="{ width: DATE_W + 'px' }">
          {{ span ? formatDate(span.end) : '' }}
        </div>
      </div>
      <div
        class="relative min-h-10 flex-1 transition"
        :class="hot && 'drop-hot'"
        :style="gridStyle"
        @dragover="onDragOver"
        @dragleave="hot = false"
        @drop="onDrop"
      >
        <div
          v-if="spanGeom"
          class="pointer-events-none absolute top-1.5 h-0.5 rounded-full"
          :style="{ left: spanGeom.left + 'px', width: spanGeom.width + 'px', background: lane.color }"
        >
          <span class="absolute top-1/2 left-0 h-2.5 w-0.5 -translate-y-1/2 rounded-full" :style="{ background: lane.color }" />
          <span class="absolute top-1/2 right-0 h-2.5 w-0.5 -translate-y-1/2 rounded-full" :style="{ background: lane.color }" />
        </div>
        <div
          v-for="{ a, r } in lane.collapsed ? visibleMini : []"
          :key="a.id"
          class="pointer-events-none absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full opacity-60"
          :class="!planner.results[a.id].complete && 'ring-1 ring-red-400'"
          :style="{
            left: dateToX(r.start, planner.year) + 'px',
            width: Math.max(4, dateEndToX(r.end, planner.year) - dateToX(r.start, planner.year)) + 'px',
            background: lane.color,
          }"
        />
        <div class="pointer-events-none absolute inset-y-0 right-3 flex items-center text-[11px] text-zinc-500">
          {{ activities.length }} activities<template v-if="sumValues(totals.planned) > 0.5"> · {{ describeByPool(planner.state.pools, totals.planned) }}</template>
        </div>
        <div
          v-if="hot && hoverX !== null"
          class="pointer-events-none absolute inset-y-0 w-0.5 bg-indigo-400"
          :style="{ left: hoverX + 'px' }"
        />
      </div>
    </div>

    <template v-if="!lane.collapsed">
      <ActivityRow
        v-for="row in rows"
        :key="row.activity.id"
        :activity="row.activity"
        :lane="lane"
        :depth="row.depth"
        :child-count="row.childCount"
      />
      <div class="flex">
        <div
          class="sticky left-0 z-10 shrink-0 border-r border-zinc-800 bg-zinc-950 px-4 py-2 text-[11px] text-zinc-600"
          :style="{ width: LABEL_W + 'px' }"
        >
          Drop a new activity on the project header or here
        </div>
        <div
          class="relative h-9 flex-1 transition"
          :class="hot && 'drop-hot'"
          :style="gridStyle"
          @dragover="onDragOver"
          @dragleave="hot = false"
          @drop="onDrop"
        />
      </div>
    </template>
  </div>
</template>
