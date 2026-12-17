<script setup>
import { Milestone } from '@lucide/vue'
import { usePlanPage } from './usePlanPage'
import AppHeader from '../components/AppHeader.vue'
import SyncBanner from '../components/SyncBanner.vue'
import PlanLoadState from '../components/PlanLoadState.vue'
import PoolMilestoneCards from '../components/milestones/PoolMilestoneCards.vue'
import MilestoneCalendar from '../components/milestones/MilestoneCalendar.vue'
import MilestoneTable from '../components/milestones/MilestoneTable.vue'
import MilestoneEditor from '../components/milestones/MilestoneEditor.vue'
import MilestoneDialog from '../components/milestones/MilestoneDialog.vue'
import WorkingCalendarModal from '../components/calendar/WorkingCalendarModal.vue'

const { planner } = usePlanPage({ section: 'Resource Planner' })
</script>

<template>
  <div>
    <AppHeader />
    <SyncBanner v-if="planner.plan" />
    <main class="space-y-12 px-6 py-8">
      <template v-if="planner.loadStatus === 'ready'">
        <section>
          <h2 class="flex items-center gap-2 text-lg font-semibold text-zinc-100">
            <span class="flex size-8 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-300"><Milestone class="size-5" /></span>
            Resource Planner
          </h2>
          <p class="max-w-4xl text-sm text-zinc-500">
            Plan milestones on the calendar. Each one can use the man-hours its pools deliver on the working days of its
            own dates, after leave, and each activity takes its hours from the pools.
          </p>
          <div class="mt-4">
            <PoolMilestoneCards />
          </div>
        </section>

        <MilestoneCalendar />
        <MilestoneTable />
      </template>
      <PlanLoadState v-else />
    </main>

    <template v-if="planner.loadStatus === 'ready'">
      <MilestoneEditor />
      <WorkingCalendarModal />
    </template>
    <MilestoneDialog v-if="planner.milestoneModal.open" />
  </div>
</template>
