<script setup>
import { LogOut } from 'lucide-vue-next'
import { useAuth } from '../stores/authStore'
import { initials } from '../lib/planning'

const auth = useAuth()
</script>

<template>
  <header class="sticky top-0 z-40 border-b border-zinc-800/80 bg-zinc-950/80 backdrop-blur">
    <div class="flex flex-wrap items-center gap-3 px-6 py-3">
      <router-link to="/" class="flex shrink-0 items-center gap-2" title="My plans">
        <img src="/icons/horizon-logo.png" alt="Horizon" class="h-9 w-auto" />
      </router-link>
      <nav class="ml-auto flex gap-1">
        <router-link to="/agents" class="btn">Agents</router-link>
        <router-link v-if="auth.isAuthenticated" to="/account/tokens" class="btn">Tokens</router-link>
      </nav>
      <div v-if="auth.isAuthenticated" class="flex items-center gap-2">
        <span
          class="flex size-7 items-center justify-center rounded-full bg-indigo-500/20 text-xs font-semibold text-indigo-200"
          :title="auth.user?.email || ''"
        >
          {{ initials(auth.displayName) }}
        </span>
        <span class="max-w-48 truncate text-sm text-zinc-300">{{ auth.displayName }}</span>
        <button class="btn" @click="auth.logout()"><LogOut class="size-4" /> Sign out</button>
      </div>
    </div>
  </header>
</template>
