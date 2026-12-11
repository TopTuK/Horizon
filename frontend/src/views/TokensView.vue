<script setup>
import { onMounted, ref } from 'vue'
import { Copy, KeyRound, Trash2 } from 'lucide-vue-next'
import SiteBar from '../components/SiteBar.vue'
import { tokensApi } from '../services/api'
import { timeAgo } from '../lib/format'

const tokens = ref([])
const name = ref('Agent')
const fresh = ref(null)
const error = ref('')
const loading = ref(true)
const busy = ref(false)
const copied = ref('')

onMounted(() => {
  document.title = 'Access tokens · Horizon'
  load()
})

async function load() {
  loading.value = true
  error.value = ''
  try {
    tokens.value = await tokensApi.list()
  } catch (err) {
    tokens.value = []
    error.value =
      err.status === 404
        ? 'This server is not issuing personal access tokens. Use the OAuth setup on the Agents page, or ask for MCP_AUTH to include token.'
        : err.message || 'The tokens could not be loaded.'
  } finally {
    loading.value = false
  }
}

async function create() {
  const label = name.value.trim()
  if (!label) {
    error.value = 'Name the token.'
    return
  }
  busy.value = true
  error.value = ''
  try {
    fresh.value = await tokensApi.create(label)
    copied.value = ''
    name.value = 'Agent'
    tokens.value = await tokensApi.list()
  } catch (err) {
    error.value = err.message || 'The token could not be created.'
  } finally {
    busy.value = false
  }
}

async function revoke(token) {
  if (!confirm(`Revoke "${token.name || 'this token'}"? An agent using it will stop working.`)) return
  busy.value = true
  error.value = ''
  try {
    await tokensApi.revoke(token.id)
    if (fresh.value?.id === token.id) fresh.value = null
    tokens.value = tokens.value.filter((item) => item.id !== token.id)
  } catch (err) {
    error.value = err.message || 'The token could not be revoked.'
  } finally {
    busy.value = false
  }
}

async function copy(value) {
  try {
    await navigator.clipboard.writeText(value)
    copied.value = value
  } catch {
    error.value = 'Select the token and copy it.'
  }
}
</script>

<template>
  <div class="flex min-h-screen flex-col">
    <SiteBar />
    <main class="mx-auto w-full max-w-3xl flex-1 px-6 py-12">
      <h1 class="text-3xl font-bold tracking-tight text-zinc-100">Access tokens</h1>
      <p class="mt-3 text-zinc-400">
        A token lets an agent act as this account. It can read your plans and change assignments. The secret is shown
        once, when you create it.
        <router-link class="text-indigo-300 hover:text-indigo-200" to="/agents">How to connect an agent</router-link>
      </p>

      <form class="card mt-8 flex flex-wrap items-end gap-3 p-5" @submit.prevent="create">
        <label class="min-w-48 flex-1 text-sm text-zinc-400">
          Name
          <input v-model="name" class="field mt-1 w-full py-2" maxlength="255" autocomplete="off" />
        </label>
        <button class="btn-primary" type="submit" :disabled="busy || loading">
          <KeyRound class="size-4" /> Create token
        </button>
      </form>

      <div v-if="fresh" class="card mt-4 border-indigo-500/40 p-5">
        <h2 class="font-semibold text-zinc-100">Copy this token now</h2>
        <p class="mt-1 text-sm text-zinc-500">Horizon will not show “{{ fresh.name }}” again. Store it with the agent.</p>
        <div class="mt-3 flex flex-wrap items-center gap-2">
          <code class="min-w-0 flex-1 break-all rounded-md bg-zinc-950 px-3 py-2 text-sm text-indigo-200">{{ fresh.token }}</code>
          <button class="btn shrink-0" type="button" @click="copy(fresh.token)">
            <Copy class="size-4" /> {{ copied === fresh.token ? 'Copied' : 'Copy' }}
          </button>
        </div>
      </div>

      <p v-if="error" class="mt-4 text-sm text-rose-300" role="alert">{{ error }}</p>

      <h2 class="mt-10 text-lg font-semibold text-zinc-100">This account</h2>
      <p v-if="loading" class="mt-3 text-sm text-zinc-500">Loading tokens…</p>
      <p v-else-if="!tokens.length && !error" class="card mt-3 p-8 text-center text-sm text-zinc-500">No tokens yet.</p>
      <ul v-else class="mt-3 space-y-3">
        <li v-for="token in tokens" :key="token.id" class="card flex flex-wrap items-center gap-3 p-4">
          <div class="min-w-0 flex-1">
            <span class="block truncate font-semibold text-zinc-100">{{ token.name || 'Token' }}</span>
            <span class="block text-sm text-zinc-500">
              Created {{ timeAgo(token.created_at) }}
              · {{ token.last_used_at ? `Last used ${timeAgo(token.last_used_at)}` : 'Not used yet' }}
            </span>
          </div>
          <button class="btn-icon hover:text-red-400" type="button" title="Revoke" :disabled="busy" @click="revoke(token)">
            <Trash2 class="size-4" />
          </button>
        </li>
      </ul>
    </main>
  </div>
</template>
