import { defineStore } from 'pinia'
import { ref } from 'vue'
import { defaultState } from '../lib/planDocument'
import { plansApi } from '../services/api'

/** Plans this account owns or was invited to edit. Items are summaries in the server's order, most recently changed first. */
export const usePlans = defineStore('plans', () => {
  const items = ref([])
  const loaded = ref(false)
  const loading = ref(false)
  /** Why the last attempt to load the list failed, if it did. */
  const error = ref(null)
  /** A list started before a plan was removed must not put that plan back. */
  let listEpoch = 0

  async function load() {
    const epoch = ++listEpoch
    loading.value = true
    error.value = null
    try {
      const next = await plansApi.list()
      if (epoch !== listEpoch) return
      items.value = next
      loaded.value = true
    } catch (err) {
      if (epoch !== listEpoch) return
      error.value = err
      throw err
    } finally {
      if (epoch === listEpoch) loading.value = false
    }
  }

  /** Drops a plan after the server has forgotten it, and retires any list still in flight. */
  function forget(id) {
    listEpoch += 1
    items.value = items.value.filter((p) => p.id !== id)
    loading.value = false
  }

  /** `base`, made unique among the user's plans. */
  function nextName(base = `Roadmap ${defaultState().selectedYear}`) {
    const taken = new Set(items.value.map((p) => p.name))
    if (!taken.has(base)) return base
    for (let n = 2; ; n++) {
      if (!taken.has(`${base} (${n})`)) return `${base} (${n})`
    }
  }

  async function create({ name, data }) {
    const plan = await plansApi.create({ name, data })
    const { data: _document, ...summary } = plan
    items.value.unshift(summary)
    return plan
  }

  /** Updates a plan's metadata after a rename or a save, so lists show it as it is now. */
  function touch(summary) {
    const index = items.value.findIndex((p) => p.id === summary.id)
    if (index !== -1) items.value[index] = { ...items.value[index], ...summary }
  }

  async function rename(id, name) {
    const summary = await plansApi.rename(id, name)
    touch(summary)
    return summary
  }

  async function remove(id) {
    await plansApi.remove(id)
    forget(id)
  }

  function editors(id) {
    return plansApi.editors(id)
  }

  function invite(id, email) {
    return plansApi.invite(id, email)
  }

  function removeEditor(id, userId) {
    return plansApi.removeEditor(id, userId)
  }

  /** Drops a plan this account was invited to edit. */
  async function leave(id, userId) {
    await plansApi.removeEditor(id, userId)
    forget(id)
  }

  /** Copies a plan under a name of its own and returns the copy. */
  async function duplicate(id) {
    const source = await plansApi.get(id)
    return create({ name: nextName(`${source.name} copy`), data: source.data })
  }

  return {
    items,
    loaded,
    loading,
    error,
    load,
    nextName,
    create,
    touch,
    rename,
    remove,
    duplicate,
    editors,
    invite,
    removeEditor,
    leave,
  }
})
