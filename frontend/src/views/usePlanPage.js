import { onBeforeUnmount, onMounted, watch } from 'vue'
import { onBeforeRouteLeave, useRoute } from 'vue-router'
import { usePlanner } from '../stores/planner'
import { usePlans } from '../stores/plans'

/**
 * What every page of a plan does. The plan the address names is opened and kept. Saving follows each edit
 * after a short pause, and is done at once when the tab is hidden or closed sooner. Leaving with changes that
 * could not be saved has to be a deliberate choice. `section` names the page in the document title.
 */
export function usePlanPage({ section = '' } = {}) {
  const planner = usePlanner()
  const plans = usePlans()
  const route = useRoute()

  // Saving follows each edit after a short pause. When the tab is hidden or closed sooner, save at once.
  function onBeforeUnload(e) {
    if (!planner.hasUnsavedChanges()) return
    e.preventDefault()
    e.returnValue = ''
  }

  function onVisibilityChange() {
    if (document.visibilityState === 'hidden') planner.flushSave()
  }

  function onPageHide() {
    planner.flushSave({ keepalive: true })
  }

  onMounted(() => {
    window.addEventListener('beforeunload', onBeforeUnload)
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pagehide', onPageHide)
  })

  onBeforeUnmount(() => {
    window.removeEventListener('beforeunload', onBeforeUnload)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('pagehide', onPageHide)
    planner.close()
  })

  // The list feeds the plan switcher in the header.
  plans.load().catch(() => {})

  watch(
    () => route.params.id,
    (id) => planner.openPlan(id),
    { immediate: true },
  )

  watch(
    () => planner.plan?.name,
    (name) => (document.title = name ? [name, section, 'Horizon'].filter(Boolean).join(' · ') : 'Horizon · Roadmap Planner'),
    { immediate: true },
  )

  // Leaving with changes that could not be saved has to be a deliberate choice.
  onBeforeRouteLeave(async () => {
    await planner.flushSave()
    if (!planner.hasUnsavedChanges()) return true
    return window.confirm(`The latest changes to "${planner.plan?.name}" are not saved. Leave anyway?`)
  })

  return { planner, plans, route }
}
