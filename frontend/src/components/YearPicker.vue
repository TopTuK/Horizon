<script setup>
import { computed } from 'vue'
import { ChevronLeft, ChevronRight } from 'lucide-vue-next'
import { yearOptions } from '../lib/calendar'

defineProps({
  title: { type: String, default: 'Planning year' },
})

const year = defineModel({ type: Number, required: true })

const options = computed(() => yearOptions(year.value))
const index = computed(() => options.value.indexOf(year.value))

function step(delta) {
  const next = options.value[index.value + delta]
  if (next !== undefined) year.value = next
}
</script>

<template>
  <div class="flex items-center rounded-lg border border-zinc-800 bg-zinc-900 p-0.5" :title="title">
    <button
      type="button"
      class="rounded-md p-1 text-zinc-400 transition hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-30"
      :disabled="index <= 0"
      aria-label="Previous year"
      @click="step(-1)"
    >
      <ChevronLeft class="size-4" />
    </button>
    <select v-model.number="year" class="bg-transparent px-1 py-1 text-sm text-zinc-100 outline-none" :aria-label="title">
      <option v-for="y in options" :key="y" :value="y">{{ y }}</option>
    </select>
    <button
      type="button"
      class="rounded-md p-1 text-zinc-400 transition hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-30"
      :disabled="index === options.length - 1"
      aria-label="Next year"
      @click="step(1)"
    >
      <ChevronRight class="size-4" />
    </button>
  </div>
</template>
