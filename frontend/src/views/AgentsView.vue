<script setup>
import { computed, onMounted, ref } from 'vue'
import { Copy } from 'lucide-vue-next'
import SiteBar from '../components/SiteBar.vue'
import { useAuth } from '../stores/authStore'

const auth = useAuth()

onMounted(() => {
  document.title = 'Connect an agent · Horizon'
})
const copied = ref('')

/** The agent must call the origin that serves /mcp. The Vite dev server does not. */
const mcpUrl = computed(() => {
  if (window.location.port === '5173') return 'http://localhost:8000/mcp'
  return `${window.location.origin}/mcp`
})

const onVite = computed(() => window.location.port === '5173')

const tokenConfig = computed(
  () => `{
  "mcpServers": {
    "horizon": {
      "url": "${mcpUrl.value}",
      "headers": { "Authorization": "Bearer hzn_…" }
    }
  }
}`,
)

const oauthConfig = computed(
  () => `{
  "mcpServers": {
    "horizon": { "url": "${mcpUrl.value}" }
  }
}`,
)

async function copy(value) {
  try {
    await navigator.clipboard.writeText(value)
    copied.value = value
  } catch {
    copied.value = ''
  }
}
</script>

<template>
  <div class="flex min-h-screen flex-col">
    <SiteBar />
    <main class="mx-auto w-full max-w-3xl flex-1 px-6 py-12">
      <h1 class="text-3xl font-bold tracking-tight text-zinc-100">Connect an agent</h1>
      <p class="mt-3 text-zinc-400">
        An agent connects to this Horizon server and works as one account. It can read that account's plans and level
        them by changing assignments. It cannot add or edit activities, projects, pools, or people. In the chat, name
        the plan by its exact name or its id.
      </p>
      <p v-if="onVite" class="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-100">
        This page is the Vite dev server, which does not serve the agent endpoint. Point the agent at
        <code class="text-amber-50">http://localhost:8000/mcp</code>, and set <code class="text-amber-50">BASE_URL</code>
        to <code class="text-amber-50">http://localhost:8000</code> if the agent signs in with OAuth.
      </p>

      <section class="mt-10">
        <h2 class="text-xl font-semibold text-zinc-100">1. Personal access token</h2>
        <p class="mt-2 text-zinc-400">
          The token belongs to the account that creates it. To work as someone else, sign in as that account first.
        </p>
        <ol class="mt-4 list-decimal space-y-2 pl-5 text-zinc-300">
          <li>
            <router-link v-if="auth.isAuthenticated" class="text-indigo-300 hover:text-indigo-200" to="/account/tokens">
              Open Access tokens
            </router-link>
            <router-link v-else class="text-indigo-300 hover:text-indigo-200" to="/">Sign in</router-link>
            and create a token. Copy the secret. It starts with <code class="text-zinc-200">hzn_</code> and is shown once.
          </li>
          <li>
            In Cursor, add a server in <code class="text-zinc-200">.cursor/mcp.json</code> or in Settings → MCP. Put the
            secret in the header.
          </li>
        </ol>
        <div class="card mt-4 overflow-hidden">
          <div class="flex items-center justify-between border-b border-zinc-800 px-4 py-2">
            <span class="text-xs text-zinc-500">.cursor/mcp.json</span>
            <button class="btn" type="button" @click="copy(tokenConfig)">
              <Copy class="size-4" /> {{ copied === tokenConfig ? 'Copied' : 'Copy' }}
            </button>
          </div>
          <pre class="overflow-x-auto px-4 py-3 text-sm text-zinc-200">{{ tokenConfig }}</pre>
        </div>
      </section>

      <section class="mt-10">
        <h2 class="text-xl font-semibold text-zinc-100">2. OAuth</h2>
        <p class="mt-2 text-zinc-400">
          Use the URL on its own. Cursor opens Horizon's consent page, and you sign in as the account the agent
          should use. A header on that same server entry is what Cursor keeps sending after sign-in, so the OAuth
          token never reaches Horizon. This needs <code class="text-zinc-200">BASE_URL</code> to be an
          <code class="text-zinc-200">https://</code>
          origin, or <code class="text-zinc-200">http://localhost</code> with the same host and port as the URL below.
        </p>
        <div class="card mt-4 overflow-hidden">
          <div class="flex items-center justify-between border-b border-zinc-800 px-4 py-2">
            <span class="text-xs text-zinc-500">.cursor/mcp.json</span>
            <button class="btn" type="button" @click="copy(oauthConfig)">
              <Copy class="size-4" /> {{ copied === oauthConfig ? 'Copied' : 'Copy' }}
            </button>
          </div>
          <pre class="overflow-x-auto px-4 py-3 text-sm text-zinc-200">{{ oauthConfig }}</pre>
        </div>
      </section>

      <section class="mt-10">
        <h2 class="text-xl font-semibold text-zinc-100">3. Name the plan</h2>
        <p class="mt-2 text-zinc-400">
          Tell the agent which plan to open, by its exact name or its id. If a name matches more than one plan, it
          stops and asks. The account is the token or the OAuth login, not something the agent chooses.
        </p>
        <p class="mt-3 text-sm text-zinc-500">
          <code class="text-zinc-400">MCP_AUTH</code> is <code class="text-zinc-400">both</code> unless the server says
          otherwise, so either method works. <code class="text-zinc-400">token</code> or
          <code class="text-zinc-400">oauth</code> allows only that one. Revoke a token from
          <router-link class="text-indigo-300 hover:text-indigo-200" to="/account/tokens">Access tokens</router-link>.
        </p>
      </section>
    </main>
  </div>
</template>
