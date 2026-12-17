<script setup>
import { useRoute } from 'vue-router'
import { usePlanner } from '../stores/planner'

// Shown by every page of a plan until the plan has arrived, and in place of the planner when it could not.

const planner = usePlanner()
const route = useRoute()

const loadMessages = {
  missing: 'It may have been deleted, or it is not shared with you.',
  unsupported: 'The planner on this server cannot open it. You can still download a copy of the plan.',
  error: '',
}
</script>

<template>
  <section v-if="planner.loadStatus === 'loading'" class="card mx-auto flex max-w-md items-center gap-3 px-6 py-8 text-sm text-zinc-400">
    <span class="size-2 animate-pulse rounded-full bg-indigo-400" /> Opening the plan…
  </section>

  <section v-else class="card mx-auto max-w-md p-8 text-center">
    <h2 class="text-lg font-semibold text-zinc-100">
      {{ planner.loadStatus === 'missing' ? 'This plan does not exist' : planner.loadStatus === 'unsupported' ? 'This plan cannot be opened here' : 'The plan could not be loaded' }}
    </h2>
    <p class="mt-2 text-sm text-zinc-500">
      {{ loadMessages[planner.loadStatus] || planner.loadError?.message || 'The server could not be reached.' }}
    </p>
    <div class="mt-6 flex justify-center gap-2">
      <button v-if="planner.loadStatus === 'unsupported'" class="btn" @click="planner.exportUnreadable()">Download JSON</button>
      <button v-else-if="planner.loadStatus === 'error'" class="btn" @click="planner.openPlan(route.params.id)">Try again</button>
      <router-link to="/" class="btn-primary">Back to my plans</router-link>
    </div>
  </section>
</template>
