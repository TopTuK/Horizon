<script setup>
import { onMounted, ref } from 'vue'
import { X } from '@lucide/vue'
import { usePlanner } from '../../stores/planner'

// The page renders this only while the form is open, so the dates it starts from are read once, here.
const planner = usePlanner()
const name = ref('')
const start = ref(planner.milestoneModal.start || '')
const end = ref(planner.milestoneModal.end || planner.milestoneModal.start || '')
const error = ref('')
const nameInput = ref(null)

onMounted(() => nameInput.value?.focus())

function submit() {
  if (!start.value || !end.value) {
    error.value = 'Choose the start and the end date.'
    return
  }
  if (end.value < start.value) {
    error.value = 'The end date has to be on or after the start.'
    return
  }
  planner.closeMilestoneDialog()
  // The new milestone opens in the editor, ready for its activities.
  planner.addMilestone({ name: name.value, start: start.value, end: end.value })
}
</script>

<template>
  <div
    class="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-6 backdrop-blur-sm"
    role="dialog"
    aria-label="New milestone"
    @pointerdown.self="planner.closeMilestoneDialog()"
    @keydown.esc="planner.closeMilestoneDialog()"
  >
    <form class="w-full max-w-sm rounded-2xl border border-zinc-800 bg-zinc-950 p-6 shadow-2xl shadow-black" @submit.prevent="submit">
      <div class="flex items-center justify-between gap-4">
        <h2 class="text-base font-semibold text-zinc-100">New milestone</h2>
        <button type="button" class="text-zinc-500 hover:text-zinc-100" title="Close (Esc)" @click="planner.closeMilestoneDialog()">
          <X class="size-5" />
        </button>
      </div>
      <label class="mt-4 block text-xs text-zinc-500">
        Name
        <input ref="nameInput" v-model="name" class="field mt-1 w-full" maxlength="255" placeholder="e.g. Q1 release" />
      </label>
      <div class="mt-3 grid grid-cols-2 gap-3">
        <label class="flex flex-col gap-1 text-xs text-zinc-500">
          Start date
          <input v-model="start" class="field" type="date" required />
        </label>
        <label class="flex flex-col gap-1 text-xs text-zinc-500">
          End date
          <input v-model="end" class="field" type="date" :min="start || undefined" required />
        </label>
      </div>
      <p class="mt-3 text-[11px] text-zinc-500">
        The milestone can use the man-hours its pools deliver on the working days from the start to the end.
      </p>
      <p v-if="error" class="mt-2 text-xs text-amber-300" role="alert">{{ error }}</p>
      <div class="mt-5 flex justify-end gap-2">
        <button type="button" class="btn" @click="planner.closeMilestoneDialog()">Cancel</button>
        <button type="submit" class="btn-primary">Add milestone</button>
      </div>
    </form>
  </div>
</template>
