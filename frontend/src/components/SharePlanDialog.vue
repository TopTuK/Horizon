<script setup>
import { onMounted, ref } from 'vue'
import { X } from 'lucide-vue-next'
import { usePlans } from '../stores/plans'

const props = defineProps({
  planId: { type: String, required: true },
  planName: { type: String, default: '' },
})
const emit = defineEmits(['close'])

const plans = usePlans()
const email = ref('')
const input = ref(null)
const access = ref(null)
const error = ref('')
const busy = ref(false)

const label = (person) => person?.name || person?.email || 'Account'

function showError(err, fallback) {
  error.value = err?.message || fallback
}

async function load() {
  access.value = await plans.editors(props.planId)
}

onMounted(async () => {
  input.value?.focus()
  try {
    await load()
  } catch (err) {
    showError(err, 'The people on this plan could not be loaded.')
  }
})

async function invite() {
  const clean = email.value.trim()
  if (!clean || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await plans.invite(props.planId, clean)
    email.value = ''
    await load()
  } catch (err) {
    showError(err, 'That person could not be invited.')
  } finally {
    busy.value = false
    input.value?.focus()
  }
}

async function remove(person) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await plans.removeEditor(props.planId, person.id)
    await load()
  } catch (err) {
    showError(err, 'That person could not be removed.')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-6 backdrop-blur-sm" @pointerdown.self="emit('close')">
    <form class="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-950 p-6 shadow-2xl shadow-black" @submit.prevent="invite">
      <div class="flex items-center justify-between gap-4">
        <h2 class="text-base font-semibold text-zinc-100">Share {{ planName || 'plan' }}</h2>
        <button type="button" class="text-zinc-500 hover:text-zinc-100" title="Close" @click="emit('close')">
          <X class="size-5" />
        </button>
      </div>
      <p class="mt-2 text-sm text-zinc-500">
        Invite someone who already has an account. They can open and edit this plan. You stay the owner.
      </p>

      <label class="mt-4 block text-xs text-zinc-500">
        Email
        <input
          ref="input"
          v-model="email"
          type="email"
          class="field mt-1 w-full"
          maxlength="255"
          placeholder="name@example.com"
          autocomplete="off"
          :disabled="busy"
          @keydown.esc="emit('close')"
        />
      </label>

      <p v-if="error" class="mt-3 text-sm text-rose-300">{{ error }}</p>

      <ul v-if="access" class="mt-4 space-y-2">
        <li class="flex items-center justify-between gap-3 text-sm">
          <span class="min-w-0 truncate text-zinc-100">{{ label(access.owner) }}</span>
          <span class="shrink-0 text-xs text-zinc-500">Owner</span>
        </li>
        <li v-for="person in access.editors" :key="person.id" class="flex items-center justify-between gap-3 text-sm">
          <span class="min-w-0 truncate text-zinc-100">
            {{ label(person) }}
            <span v-if="person.name && person.email" class="text-zinc-500">· {{ person.email }}</span>
          </span>
          <button type="button" class="btn shrink-0" :disabled="busy" @click="remove(person)">Remove</button>
        </li>
        <li v-if="!access.editors.length" class="text-sm text-zinc-500">Not shared yet.</li>
      </ul>

      <div class="mt-5 flex justify-end gap-2">
        <button type="button" class="btn" @click="emit('close')">Close</button>
        <button type="submit" class="btn-primary" :disabled="busy || !email.trim()">Invite</button>
      </div>
    </form>
  </div>
</template>
