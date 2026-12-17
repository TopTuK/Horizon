<script setup>
import { computed } from 'vue'
import { usePlanner } from '../../stores/planner'
import { fmtHours, fmtNum, poolDayHours } from '../../lib/planning'

// One card per pool: what the year offers after leave, and what the milestones of that year take from it.

const planner = usePlanner()
const pools = computed(() => planner.milestonePools)

/** Share of the year's hours the milestones plan. A pool with nothing to give counts as fully planned. */
function share(pool) {
  if (pool.available > 0) return pool.planned / pool.available
  return pool.planned > 0 ? 1 : 0
}
</script>

<template>
  <div class="grid gap-4 lg:grid-cols-2">
    <div v-for="s in pools" :key="s.id" class="card p-5" :data-pool="s.id">
      <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-2">
          <span class="size-2.5 rounded-full" :style="{ background: s.pool.color }" />
          <h3 class="font-semibold text-zinc-100">{{ s.pool.name }}</h3>
        </div>
        <span
          class="rounded-full px-2.5 py-0.5 text-sm font-semibold"
          :class="s.left < 0 ? 'bg-red-500/15 text-red-300' : 'bg-zinc-800 text-zinc-300'"
        >
          {{ fmtNum(share(s) * 100, 0) }}% of the year planned
        </span>
      </div>

      <div class="mb-4 h-2 overflow-hidden rounded-full bg-zinc-800">
        <div
          class="h-full rounded-full"
          :style="{ width: fmtNum(Math.min(100, share(s) * 100)) + '%', background: s.left < 0 ? '#f87171' : s.pool.color }"
        />
      </div>

      <dl class="grid grid-cols-3 gap-x-4 gap-y-3 text-sm">
        <div>
          <dt class="text-xs text-zinc-500">People</dt>
          <dd class="text-zinc-100">{{ s.pool.members.length }} · {{ fmtNum(poolDayHours(s.pool), 1) }} h/day</dd>
        </div>
        <div>
          <dt class="text-xs text-zinc-500">Available in {{ planner.year }}</dt>
          <dd class="text-zinc-100">{{ fmtHours(s.available) }} h</dd>
        </div>
        <div>
          <dt class="text-xs text-zinc-500">Milestones in {{ planner.year }}</dt>
          <dd class="text-zinc-100">{{ s.count }}</dd>
        </div>
        <div>
          <dt class="text-xs text-zinc-500">Planned by milestones</dt>
          <dd class="text-zinc-100">{{ fmtHours(s.planned) }} h</dd>
        </div>
        <div>
          <dt class="text-xs text-zinc-500">Left after milestones</dt>
          <dd :class="s.left < 0 ? 'text-red-300' : 'text-emerald-300'">{{ fmtHours(s.left) }} h</dd>
        </div>
      </dl>
    </div>
  </div>
</template>
