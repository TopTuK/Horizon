<script setup>
import { computed } from 'vue'
import draggable from 'vuedraggable'
import { CalendarDays, CalendarRange, Hourglass, Plus } from 'lucide-vue-next'
import { usePlanner } from '../../stores/planner'
import { MONTHS, MONTH_W, YEARS, dateToX, toISO } from '../../lib/calendar'
import { endDrag, startDrag } from '../../lib/dnd'
import SwimlaneRow from './SwimlaneRow.vue'
import LoadFooter from './LoadFooter.vue'
import OverloadBanner from './OverloadBanner.vue'
import { DATE_W, LABEL_W, NAME_W } from './layout'

const planner = usePlanner()

const lanes = computed({
  get: () => planner.state.swimlanes,
  set: (v) => planner.setSwimlaneOrder(v),
})

const monthCounts = computed(() => MONTHS.map((_, m) => planner.cal.monthCount(planner.year, m)))
const totalDays = computed(() => planner.cal.yearCount(planner.year))
const shortYear = computed(() => String(planner.year).slice(2))
const quarters = computed(() => [1, 2, 3, 4].map((quarter) => ({ id: quarter, label: `Q${quarter} ${shortYear.value}` })))
const customizedMonths = computed(() => {
  const set = new Set()
  for (const iso of Object.keys(planner.state.dayOverrides)) {
    if (iso.startsWith(`${planner.year}-`)) set.add(Number(iso.slice(5, 7)) - 1)
  }
  return set
})

const today = new Date()
const todayX = computed(() =>
  today.getFullYear() === planner.year ? dateToX(toISO(today.getFullYear(), today.getMonth(), today.getDate()), planner.year) : null,
)

const width = LABEL_W + 12 * MONTH_W
</script>

<template>
  <section id="gantt" class="scroll-mt-20">
    <div class="mb-4 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h2 class="flex items-center gap-2 text-lg font-semibold text-zinc-100">
          <img src="/icons/gantt.png" alt="" class="size-8 rounded-lg" />
          Smart Gantt Chart
        </h2>
        <p class="text-sm text-zinc-500">
          Drag a new activity onto a project, drag bars to reschedule, drag a parent to move it with its children, and drag people onto allocation cells.
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <div class="flex rounded-lg border border-zinc-800 bg-zinc-900 p-0.5">
          <button
            v-for="y in YEARS"
            :key="y"
            class="rounded-md px-3 py-1 text-sm transition"
            :class="y === planner.year ? 'bg-indigo-500 text-white' : 'text-zinc-400 hover:text-zinc-100'"
            @click="planner.year = y"
          >
            {{ y }}
          </button>
        </div>
        <div
          draggable="true"
          class="flex cursor-grab items-center gap-1.5 rounded-full border border-indigo-500/50 bg-indigo-500/10 px-3 py-1.5 text-sm text-indigo-200"
          title="Drag onto a project at the start date"
          @dragstart="startDrag($event, { type: 'new-activity', mode: 'estimate' }, 'copy')"
          @dragend="endDrag"
        >
          <Hourglass class="size-4" /> Estimated activity
        </div>
        <div
          draggable="true"
          class="flex cursor-grab items-center gap-1.5 rounded-full border border-amber-500/50 bg-amber-500/10 px-3 py-1.5 text-sm text-amber-200"
          title="Drag onto a project at the start date"
          @dragstart="startDrag($event, { type: 'new-activity', mode: 'fixed' }, 'copy')"
          @dragend="endDrag"
        >
          <CalendarRange class="size-4" /> Fixed-dates activity
        </div>
        <button class="btn" @click="planner.openCalendar()"><CalendarDays class="size-4" /> Working calendar</button>
        <button class="btn" @click="planner.addSwimlane()"><Plus class="size-4" /> Project</button>
      </div>
    </div>

    <OverloadBanner />

    <div class="card overflow-x-auto">
      <div class="relative" :style="{ width: width + 'px' }">
        <div class="sticky top-0 z-30 flex border-b border-zinc-800 bg-zinc-900">
          <div
            class="sticky left-0 z-10 flex shrink-0 border-r border-zinc-800 bg-zinc-900"
            :style="{ width: LABEL_W + 'px' }"
          >
            <div class="flex min-w-0 shrink-0 flex-col justify-end px-4 py-2" :style="{ width: NAME_W + 'px' }">
              <span class="text-xs font-medium uppercase tracking-wider text-zinc-500">Projects / activities</span>
              <span class="text-xs text-zinc-500" title="Sum of monthly working days">{{ totalDays }} wd</span>
            </div>
            <div
              class="flex shrink-0 items-end border-l border-zinc-800 px-2 py-2 text-[11px] font-medium uppercase tracking-wider text-zinc-500"
              :style="{ width: DATE_W + 'px' }"
            >
              Start
            </div>
            <div
              class="flex shrink-0 items-end border-l border-zinc-800 px-2 py-2 text-[11px] font-medium uppercase tracking-wider text-zinc-500"
              :style="{ width: DATE_W + 'px' }"
            >
              End
            </div>
          </div>
          <div class="shrink-0">
            <div class="flex border-b border-zinc-800/70">
              <div
                v-for="quarter in quarters"
                :key="quarter.id"
                class="border-r border-zinc-800/70 py-1 text-center text-[11px] font-semibold uppercase tracking-wider text-zinc-400"
                :style="{ width: 3 * MONTH_W + 'px' }"
              >
                {{ quarter.label }}
              </div>
            </div>
            <div class="flex">
              <div
                v-for="(name, m) in MONTHS"
                :key="m"
                class="flex shrink-0 flex-col items-center gap-1 border-r border-zinc-800/70 py-2"
                :style="{ width: MONTH_W + 'px' }"
              >
                <span class="text-sm font-medium text-zinc-200">{{ name }} {{ shortYear }}</span>
                <button
                  class="flex items-center gap-1 rounded-md border border-zinc-800 px-2 py-0.5 text-[11px] text-zinc-400 transition hover:border-indigo-500/60 hover:text-zinc-100"
                  :title="`${monthCounts[m]} working days. Click to choose non-working days`"
                  @click="planner.openCalendar(m)"
                >
                  <CalendarDays class="size-3" />
                  <span class="font-medium text-zinc-200">{{ monthCounts[m] }}</span> wd
                  <span v-if="customizedMonths.has(m)" class="size-1.5 rounded-full bg-amber-400" title="Customized" />
                </button>
              </div>
            </div>
          </div>
        </div>

        <draggable v-model="lanes" item-key="id" handle=".lane-handle" :animation="180" ghost-class="opacity-40">
          <template #item="{ element }">
            <SwimlaneRow :lane="element" />
          </template>
        </draggable>

        <div v-if="!lanes.length" class="flex items-center gap-3 px-6 py-10 text-sm text-zinc-500">
          No projects yet.
          <button class="btn" @click="planner.addSwimlane()"><Plus class="size-4" /> Add the first project</button>
        </div>

        <LoadFooter />

        <div
          v-if="todayX !== null"
          class="pointer-events-none absolute bottom-0 top-0 z-20 w-px bg-rose-500/60"
          :style="{ left: LABEL_W + todayX + 'px' }"
        >
          <span class="absolute -left-5 top-1 rounded bg-rose-500 px-1 text-[10px] text-white">today</span>
        </div>
      </div>
    </div>
  </section>
</template>
