<script setup>
import { usePlanPage } from './usePlanPage'
import AppHeader from '../components/AppHeader.vue'
import SyncBanner from '../components/SyncBanner.vue'
import PlanLoadState from '../components/PlanLoadState.vue'
import ResourcePool from '../components/pools/ResourcePool.vue'
import GanttChart from '../components/gantt/GanttChart.vue'
import ActivityEditor from '../components/gantt/ActivityEditor.vue'
import StatisticsSection from '../components/stats/StatisticsSection.vue'
import DistributionSection from '../components/stats/DistributionSection.vue'
import WorkingCalendarModal from '../components/calendar/WorkingCalendarModal.vue'
import AbsenceModal from '../components/pools/AbsenceModal.vue'
import MemberDistributionModal from '../components/stats/MemberDistributionModal.vue'
import BurndownModal from '../components/gantt/BurndownModal.vue'

const { planner } = usePlanPage()
</script>

<template>
  <div>
    <AppHeader />
    <SyncBanner v-if="planner.plan" />
    <main class="space-y-12 px-6 py-8">
      <template v-if="planner.loadStatus === 'ready'">
        <ResourcePool />
        <GanttChart />
        <StatisticsSection />
        <DistributionSection />
      </template>
      <PlanLoadState v-else />
    </main>

    <template v-if="planner.loadStatus === 'ready'">
      <ActivityEditor />
      <WorkingCalendarModal />
      <AbsenceModal />
      <MemberDistributionModal />
      <BurndownModal />
    </template>
  </div>
</template>
