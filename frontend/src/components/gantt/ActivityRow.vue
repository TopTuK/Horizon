<script setup>
import { computed, ref } from 'vue'
import { AlertTriangle, CalendarRange, CheckCircle2, ChevronDown, ChevronRight, Hourglass, Pencil, Plus, Rows3, TrendingDown } from 'lucide-vue-next'
import { usePlanner } from '../../stores/planner'
import { MONTH_W, formatDate, monthKey, xToDate } from '../../lib/calendar'
import { dragPayload, readDrop } from '../../lib/dnd'
import { describeByPool, hasBurndown } from '../../lib/planning'
import ActivityBar from './ActivityBar.vue'
import AllocationRow from './AllocationRow.vue'
import { DATE_W, LABEL_W, NAME_W, gridStyle } from './layout'
import { isMonthEditable } from './editable'

const props = defineProps({
  activity: { type: Object, required: true },
  lane: { type: Object, required: true },
  depth: { type: Number, default: 0 },
  childCount: { type: Number, default: 0 },
})
const planner = usePlanner()
const result = computed(() => planner.results[props.activity.id])
const schedule = computed(
  () => planner.schedules[props.activity.id] || { start: result.value.start, end: result.value.end, rolledUp: false },
)
const expanded = computed(() => !!planner.expanded[props.activity.id])
const burndownAvailable = computed(() => hasBurndown(props.activity, result.value))
const hot = ref(false)

function accepts() {
  return dragPayload.value && ['member', 'new-activity'].includes(dragPayload.value.type)
}

function onDragOver(e) {
  if (!accepts()) return
  e.preventDefault()
  hot.value = true
}

function onDrop(e) {
  hot.value = false
  const x = e.clientX - e.currentTarget.getBoundingClientRect().left
  const p = readDrop(e)
  if (!p) return
  if (p.type === 'new-activity') {
    planner.editingId = planner.addActivity(props.lane.id, xToDate(x, planner.year), p.mode).id
    return
  }
  if (p.type === 'member') {
    const m = Math.min(11, Math.max(0, Math.floor(x / MONTH_W)))
    if (!isMonthEditable(props.activity, planner.year, m)) return
    const key = monthKey(planner.year, m)
    planner.assignFromMonth(props.activity.id, key, p.memberId)
    planner.expanded[props.activity.id] = true
  }
}

function addChild() {
  const child = planner.addChild(props.activity.id)
  if (child) planner.editingId = child.id
}
</script>

<template>
  <div>
    <div class="group flex" :data-lane-id="lane.id">
      <div class="sticky left-0 z-10 flex shrink-0 border-r border-zinc-800 bg-zinc-950" :style="{ width: LABEL_W + 'px' }">
        <div
          class="flex min-w-0 items-center gap-1.5 py-1.5 pr-2"
          :style="{ width: NAME_W + 'px', paddingLeft: 8 + depth * 14 + 'px' }"
        >
          <button
            v-if="childCount"
            class="text-zinc-500 hover:text-zinc-200"
            :title="planner.isTreeOpen(activity.id) ? 'Hide child activities' : 'Show child activities'"
            @click="planner.toggleTree(activity.id)"
          >
            <component :is="planner.isTreeOpen(activity.id) ? ChevronDown : ChevronRight" class="size-4" />
          </button>
          <span v-else class="size-4 shrink-0" />
          <component
            :is="activity.mode === 'fixed' ? CalendarRange : Hourglass"
            class="size-3.5 shrink-0"
            :class="activity.mode === 'fixed' ? 'text-amber-300' : 'text-indigo-300'"
          />
          <div class="min-w-0 flex-1 truncate text-sm text-zinc-200" :title="activity.name">{{ activity.name }}</div>
          <span v-if="activity.mode === 'estimate' && result.complete" title="Fully resourced">
            <CheckCircle2 class="size-4 text-emerald-400" />
          </span>
          <span
            v-else-if="!result.complete"
            :title="`Missing ${describeByPool(planner.state.pools, result.missing)}`"
          >
            <AlertTriangle class="size-4 text-red-400" />
          </span>
          <button
            class="text-zinc-500 hover:text-indigo-300"
            :class="expanded ? 'text-indigo-300' : ''"
            title="Show monthly allocation"
            @click="planner.toggleExpanded(activity.id)"
          >
            <Rows3 class="size-3.5" />
          </button>
          <button
            v-if="burndownAvailable"
            class="text-zinc-500 transition hover:text-indigo-300"
            title="Burndown chart"
            @click="planner.burndownId = activity.id"
          >
            <TrendingDown class="size-4" />
          </button>
          <button
            class="text-zinc-600 opacity-0 transition group-hover:opacity-100 hover:text-zinc-200"
            title="Add child activity"
            @click="addChild"
          >
            <Plus class="size-3.5" />
          </button>
          <button class="text-zinc-600 opacity-0 transition group-hover:opacity-100 hover:text-zinc-200" title="Edit" @click="planner.editingId = activity.id">
            <Pencil class="size-3.5" />
          </button>
        </div>
        <div
          class="flex shrink-0 items-center border-l border-zinc-800/80 px-2 text-[11px] whitespace-nowrap"
          :class="schedule.rolledUp ? 'text-zinc-200' : 'text-zinc-400'"
          :style="{ width: DATE_W + 'px' }"
          :title="schedule.rolledUp ? 'Follows child activities' : undefined"
        >
          {{ formatDate(schedule.start) }}
        </div>
        <div
          class="flex shrink-0 items-center border-l border-zinc-800/80 px-2 text-[11px] whitespace-nowrap"
          :class="schedule.rolledUp ? 'text-zinc-200' : 'text-zinc-400'"
          :style="{ width: DATE_W + 'px' }"
          :title="schedule.rolledUp ? 'Follows child activities' : undefined"
        >
          {{ formatDate(schedule.end) }}
        </div>
      </div>
      <div
        class="relative h-12 flex-1 transition"
        :class="hot && 'drop-hot'"
        :style="gridStyle"
        @dragover="onDragOver"
        @dragleave="hot = false"
        @drop="onDrop"
      >
        <ActivityBar :activity="activity" :result="result" :schedule="schedule" :color="lane.color" />
      </div>
    </div>
    <AllocationRow v-if="expanded" :activity="activity" :result="result" :color="lane.color" />
  </div>
</template>
