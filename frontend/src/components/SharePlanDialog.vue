<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { X } from 'lucide-vue-next'
import { usePlans } from '../stores/plans'

const props = defineProps({
  planId: { type: String, required: true },
  planName: { type: String, default: '' },
})
const emit = defineEmits(['close'])

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

const plans = usePlans()
const email = ref('')
const input = ref(null)
const dialog = ref(null)
const access = ref(null)
const error = ref('')
const busy = ref(false)
let restoreFocus = null
/** An editor list started before a membership change must not put that change back. */
let accessEpoch = 0

const label = (person) => person?.name || person?.email || 'Account'

function showError(err, fallback) {
  error.value = err?.message || fallback
}

async function load() {
  const epoch = ++accessEpoch
  try {
    const next = await plans.editors(props.planId)
    if (epoch !== accessEpoch) return
    access.value = next
  } catch (err) {
    if (epoch !== accessEpoch) return
    throw err
  }
}

function focusable() {
  return dialog.value ? [...dialog.value.querySelectorAll(FOCUSABLE)] : []
}

function onKeydown(event) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
    return
  }
  if (event.key !== 'Tab') return
  const nodes = focusable()
  if (!nodes.length) return
  const first = nodes[0]
  const last = nodes[nodes.length - 1]
  const active = document.activeElement
  const inside = dialog.value?.contains(active)
  if (event.shiftKey && (active === first || !inside)) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && (active === last || !inside)) {
    event.preventDefault()
    first.focus()
  }
}

onMounted(async () => {
  restoreFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  input.value?.focus()
  try {
    await load()
  } catch (err) {
    showError(err, 'The people on this plan could not be loaded.')
  }
})

onBeforeUnmount(() => {
  if (restoreFocus?.isConnected) restoreFocus.focus()
})

/** Reloads the list after a change. A failed reload leaves the change that already succeeded. */
async function refresh() {
  try {
    await load()
  } catch (err) {
    showError(err, 'The people on this plan could not be reloaded.')
  }
}

async function invite() {
  const clean = email.value.trim()
  if (!clean || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const person = await plans.invite(props.planId, clean)
    email.value = ''
    const editors = access.value?.editors ?? []
    access.value = { ...access.value, editors: [...editors, person] }
    await refresh()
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
    if (access.value) {
      access.value = {
        ...access.value,
        editors: access.value.editors.filter((editor) => editor.id !== person.id),
      }
    }
    await refresh()
  } catch (err) {
    showError(err, 'That person could not be removed.')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-6 backdrop-blur-sm" @pointerdown.self="emit('close')" @keydown="onKeydown">
    <form
      ref="dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-plan-title"
      class="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-950 p-6 shadow-2xl shadow-black"
      @submit.prevent="invite"
    >
      <div class="flex items-center justify-between gap-4">
        <h2 id="share-plan-title" class="text-base font-semibold text-zinc-100">Share {{ planName || 'plan' }}</h2>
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
        />
      </label>

      <p v-if="error" class="mt-3 text-sm text-rose-300">{{ error }}</p>

      <ul v-if="access" class="mt-4 space-y-2">
        <li v-if="access.owner" class="flex items-center justify-between gap-3 text-sm">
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
