<script setup>
import { computed } from 'vue'
import { AlertTriangle, CheckCircle2 } from '@lucide/vue'
import { usePlanner } from '../../stores/planner'
import { formatDate } from '../../lib/calendar'
import { fmtHours, fmtNum } from '../../lib/planning'
import { hoursOver } from '../../lib/milestones'

const planner = usePlanner()
const rows = computed(() => planner.milestoneRows)
const pools = computed(() => planner.state.pools)
const summaries = computed(() => planner.milestonePools)

/** Share of the window's hours the milestone plans; the bar never shows more than a full window. */
function share(row, poolId) {
  if (row.capacity[poolId] > 0) return Math.min(100, (row.planned[poolId] / row.capacity[poolId]) * 100)
  return row.planned[poolId] > 0 ? 100 : 0
}

/** What is left of the pool for the selected year once this milestone is deducted. Null outside that year. */
function leftAfter(row, poolId) {
  const after = summaries.value.find((s) => s.id === poolId)?.after[row.order]
  return after === undefined ? null : after
}

const dayWord = (row) => `${row.workingDays} ${row.workingDays === 1 ? 'working day' : 'working days'}`
</script>

<template>
  <section>
    <div class="mb-4">
      <h2 class="text-lg font-semibold text-zinc-100">Milestones</h2>
      <p class="text-sm text-zinc-500">
        Each milestone offers the hours of its own window. "Left after" is what remains of the pool for
        {{ planner.year }} once the milestone is deducted, following the order of the table.
      </p>
    </div>

    <div v-if="rows.length" class="card overflow-x-auto">
      <table class="w-full min-w-[760px] text-sm">
        <thead>
          <tr class="border-b border-zinc-800 text-left text-[11px] uppercase tracking-wider text-zinc-500">
            <th class="px-4 py-2.5 font-medium">Milestone</th>
            <th class="px-3 py-2.5 font-medium">Dates</th>
            <th v-for="pool in pools" :key="pool.id" class="px-3 py-2.5 text-center font-normal" :colspan="2">
              <span class="flex items-center justify-center gap-1.5 uppercase tracking-wider">
                <span class="size-2 rounded-full" :style="{ background: pool.color }" />
                <span :style="{ color: pool.color }">{{ pool.name }}</span>
              </span>
            </th>
            <th class="px-3 py-2.5 font-medium">Status</th>
          </tr>
          <tr class="border-b border-zinc-800 text-[11px] text-zinc-500">
            <th class="pb-1.5" />
            <th class="px-3 pb-1.5 font-normal">working days</th>
            <template v-for="pool in pools" :key="pool.id">
              <th class="px-3 pb-1.5 text-right font-normal">planned / in window</th>
              <th class="px-3 pb-1.5 text-right font-normal">left after</th>
            </template>
            <th class="pb-1.5" />
          </tr>
        </thead>

        <tbody>
          <tr
            v-for="row in rows"
            :key="row.id"
            class="cursor-pointer border-b border-zinc-800/60 transition last:border-b-0 hover:bg-zinc-800/40"
            :data-milestone-id="row.id"
            @click="planner.milestoneEditingId = row.id"
            @mouseenter="planner.milestoneHoverId = row.id"
            @mouseleave="planner.milestoneHoverId = null"
          >
            <td class="max-w-72 px-4 py-2.5">
              <span class="flex items-center gap-2">
                <span class="size-2.5 shrink-0 rounded-full" :style="{ background: row.color }" />
                <span class="truncate font-medium text-zinc-100">{{ row.name }}</span>
                <span class="shrink-0 text-xs text-zinc-500">#{{ row.order }}</span>
              </span>
              <span class="block pl-4 text-xs text-zinc-500">
                {{ row.activities.length }} {{ row.activities.length === 1 ? 'activity' : 'activities' }}
              </span>
            </td>
            <td class="px-3 py-2.5 whitespace-nowrap text-zinc-300">
              {{ formatDate(row.from) }} – {{ formatDate(row.to) }}
              <span class="block text-xs text-zinc-500">{{ dayWord(row) }}</span>
            </td>
            <template v-for="pool in pools" :key="pool.id">
              <td class="px-3 py-2.5">
                <span class="block text-right" :class="row.balance[pool.id] < 0 ? 'font-semibold text-red-400' : 'text-zinc-100'">
                  {{ fmtHours(row.planned[pool.id]) }} h <span class="font-normal text-zinc-500">/ {{ fmtHours(row.capacity[pool.id]) }} h</span>
                </span>
                <span class="mt-1 block h-1.5 overflow-hidden rounded-full bg-zinc-800">
                  <span
                    class="block h-full rounded-full"
                    :style="{ width: fmtNum(share(row, pool.id)) + '%', background: row.balance[pool.id] < 0 ? '#f87171' : pool.color }"
                  />
                </span>
              </td>
              <td class="px-3 py-2.5 text-right whitespace-nowrap">
                <span v-if="leftAfter(row, pool.id) !== null" :class="leftAfter(row, pool.id) < 0 ? 'font-semibold text-red-300' : 'text-zinc-300'">
                  {{ fmtHours(leftAfter(row, pool.id)) }} h
                </span>
                <span v-else class="text-zinc-600" :title="`Not deducted from ${pool.name} in ${planner.year}`">—</span>
              </td>
            </template>
            <td class="px-3 py-2.5 whitespace-nowrap">
              <span v-if="row.over" class="flex items-center gap-1 text-xs font-medium text-red-300">
                <AlertTriangle class="size-3.5 shrink-0" /> Over by {{ fmtHours(hoursOver(row)) }} h
              </span>
              <span v-else class="flex items-center gap-1 text-xs text-emerald-300"><CheckCircle2 class="size-3.5 shrink-0" /> Fits</span>
            </td>
          </tr>
        </tbody>

        <tfoot>
          <tr class="border-t border-zinc-700 bg-zinc-900/80 text-zinc-200">
            <td class="px-4 py-2.5 font-medium" colspan="2">
              Milestones that touch {{ planner.year }}
              <span class="block text-xs font-normal text-zinc-500">planned of the hours available in the year</span>
            </td>
            <template v-for="s in summaries" :key="s.id">
              <td class="px-3 py-2.5">
                <span class="block text-right font-medium">
                  {{ fmtHours(s.planned) }} h <span class="font-normal text-zinc-500">/ {{ fmtHours(s.available) }} h</span>
                </span>
              </td>
              <td class="px-3 py-2.5 text-right font-medium" :class="s.left < 0 ? 'text-red-300' : 'text-emerald-300'">
                {{ fmtHours(s.left) }} h
              </td>
            </template>
            <td class="px-3 py-2.5" />
          </tr>
        </tfoot>
      </table>
    </div>

    <div v-else class="card flex flex-wrap items-center gap-3 px-6 py-8 text-sm text-zinc-500">
      No milestones yet. Click a day on the calendar above, or drag across days.
    </div>
  </section>
</template>
