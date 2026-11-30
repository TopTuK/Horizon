import { formatDate } from './calendar'
import { fmtHours, fmtNum } from './planning'
import { withAlpha } from './color'
import {
  absenceLabel,
  distributionActivityRows,
  modeLabel,
  monthLabel,
  poolFigure,
  shareLabel,
} from './report'

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function safeColor(color) {
  return /^#[0-9a-fA-F]{3,8}$/.test(String(color || '')) ? color : '#71717a'
}

const esc = escapeHtml

function table(headers, rows, className = '') {
  const head = headers.map((header) => `<th${header.className ? ` class="${header.className}"` : ''}>${esc(header.label ?? header)}</th>`).join('')
  const body = rows.map((row) => `<tr>${row.join('')}</tr>`).join('')
  return `<table class="${className}"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`
}

function td(value, className = '') {
  return `<td${className ? ` class="${className}"` : ''}>${esc(value)}</td>`
}

function tdHtml(html, className = '') {
  return `<td${className ? ` class="${className}"` : ''}>${html}</td>`
}

function note(text, span) {
  return [`<td colspan="${span}">${esc(text)}</td>`]
}

function named(name, color) {
  const dot = color ? `<span class="dot" style="background:${safeColor(color)}"></span>` : ''
  return `${dot}${esc(name)}`
}

function barHtml(segments) {
  if (!segments.length) return ''
  const total = segments.reduce((sum, segment) => sum + segment.share, 0)
  const cap = Math.max(total, 1)
  const pieces = segments
    .map((segment) => {
      const width = (segment.share / cap) * 100
      const color = withAlpha(safeColor(segment.color), segment.shade ?? 0.85)
      return `<i style="width:${width.toFixed(2)}%;background:${color}" title="${esc(segment.name)}"></i>`
    })
    .join('')
  const mark = total > 1 + 1e-6 ? `<b style="left:${((1 / cap) * 100).toFixed(2)}%"></b>` : ''
  return `<span class="bar">${pieces}${mark}</span>`
}

function monthCell(month, scale) {
  const segments = month.activities.map((activity) => ({ ...activity, share: activity.load * scale }))
  const text = monthLabel(month.load, month.hours, scale)
  const over = month.load * scale > 1 + 1e-6
  return tdHtml(`${barHtml(segments)}<div class="num${over ? ' over' : ''}">${esc(text)}</div>`, 'm')
}

function peopleSection(report) {
  const headers = ['Pool', 'Person', 'Hours/day', 'Capacity (h)', 'Booked (h)', 'Utilization', 'Absences']
  const rows = []
  for (const pool of report.pools) {
    rows.push([
      tdHtml(named(pool.name, pool.color)),
      td(pool.members.length ? 'All' : 'No people'),
      td(fmtNum(pool.hoursPerDay, 1)),
      td(fmtHours(pool.capacityHours)),
      td(fmtHours(pool.bookedHours)),
      td(shareLabel(pool.utilization)),
      td('-'),
    ])
    for (const member of pool.members) {
      const absences = member.absences.map(absenceLabel).join('; ')
      rows.push([
        tdHtml(named(pool.name, pool.color)),
        td(member.name),
        td(fmtNum(member.hoursPerDay, 1)),
        td(fmtHours(member.capacityHours)),
        td(fmtHours(member.bookedHours)),
        td(shareLabel(member.utilization)),
        td(absences || '-'),
      ])
    }
  }
  const body = rows.length ? rows : [note('No pools.', headers.length)]
  return `<h2>Pools and people</h2>${table(headers, body)}`
}

function activitiesSection(report) {
  const headers = ['Project', 'Activity', 'Mode', 'Start', 'End', 'Estimate', 'Planned', 'Missing', `Hours in ${report.year}`]
  const rows = []
  for (const project of report.projects) {
    for (const activity of project.activities) {
      rows.push([
        tdHtml(named(project.name, project.color)),
        td(activity.name),
        td(modeLabel(activity)),
        td(formatDate(activity.start)),
        td(formatDate(activity.end)),
        td(poolFigure(activity.pools, (pool) => pool.estimate)),
        td(poolFigure(activity.pools, (pool) => pool.planned)),
        td(poolFigure(activity.pools, (pool) => pool.missing)),
        td(fmtHours(activity.yearHours)),
      ])
    }
  }
  const body = rows.length ? rows : [note('No activities.', headers.length)]
  return `<h2>Activities</h2>
<p class="meta">Every activity on the plan. Estimate, planned, and missing hours cover the whole activity. The last column is time booked in ${esc(report.year)}.</p>
${table(headers, body)}`
}

function allocationsSection(report) {
  const headers = ['Project', 'Activity', 'Person', 'Pool', 'Share', 'From', 'To', `Hours in ${report.year}`]
  const rows = report.allocations.map((row) => [
    td(row.project),
    td(row.activity),
    td(row.person),
    td(row.pool),
    td(shareLabel(row.share)),
    td(row.fromLabel),
    td(row.toLabel),
    td(fmtHours(row.yearHours)),
  ])
  const body = rows.length ? rows : [note('No allocations.', headers.length)]
  const overloadHeaders = ['Person', 'From', 'To', 'Days', 'Peak', 'Activities']
  const overloadRows = report.overloads.map((period) => [
    td(period.memberName),
    td(formatDate(period.from)),
    td(formatDate(period.to)),
    td(String(period.days)),
    td(shareLabel(period.peakShare)),
    td(period.activityNames.join(', ')),
  ])
  const overloadBody = overloadRows.length ? overloadRows : [note('No one is over 1 FTE in this year.', overloadHeaders.length)]
  return `<h2>Allocations</h2>
<p class="meta">Share is the part of a person's efficient day. A range that follows the activity, or runs until an estimate is covered, is marked as such.</p>
${table(headers, body)}
<h3>Over-allocated</h3>
${table(overloadHeaders, overloadBody)}`
}

function distributionSection(report) {
  const monthHeaders = report.distribution.months.map((month) => ({ label: month, className: 'm' }))
  const headers = ['Pool', 'Person', ...monthHeaders]
  const rows = []
  for (const pool of report.distribution.pools) {
    const scale = pool.memberCount > 0 ? 1 / pool.memberCount : 1
    rows.push([tdHtml(named(pool.name, pool.color)), td('All'), ...pool.months.map((month) => monthCell(month, scale))])
    for (const member of report.distribution.members.filter((item) => item.poolId === pool.id)) {
      rows.push([td(pool.name), td(member.name), ...member.months.map((month) => monthCell(month, 1))])
    }
  }
  const body = rows.length ? rows : [note('No pools.', headers.length)]

  const activityHeaders = ['Who', 'Activity', ...monthHeaders]
  const activityRows = []
  for (const pool of report.distribution.pools) {
    const scale = pool.memberCount > 0 ? 1 / pool.memberCount : 1
    for (const row of distributionActivityRows(`${pool.name} (all)`, pool.months, scale)) {
      activityRows.push([td(row.who), td(row.activity), ...row.months.map((month) => td(month, 'm'))])
    }
    for (const member of report.distribution.members.filter((item) => item.poolId === pool.id)) {
      for (const row of distributionActivityRows(member.name, member.months, 1)) {
        activityRows.push([td(row.who), td(row.activity), ...row.months.map((month) => td(month, 'm'))])
      }
    }
  }
  const activityBody = activityRows.length ? activityRows : [note(`No allocations in ${report.year}.`, activityHeaders.length)]
  return `<h2>Distribution</h2>
<p class="meta">How each pool and each person is booked in ${esc(report.year)}, as a share of a full workload. For a pool, 100% means everyone is fully booked. A red line on a bar marks 100% when the month runs over.</p>
<div class="scroll">${table(headers, body, 'months')}</div>
<h3>By activity</h3>
<div class="scroll">${table(activityHeaders, activityBody, 'months')}</div>`
}

const CSS = `
@page { size: A4 landscape; margin: 12mm; }
* { box-sizing: border-box; }
body { margin: 28px; color: #18181b; background: #fff; font: 14px/1.45 "Segoe UI", system-ui, sans-serif; }
h1 { margin: 0 0 8px; font-size: 24px; }
h2 { margin: 28px 0 8px; padding-bottom: 4px; border-bottom: 1px solid #e4e4e7; font-size: 18px; }
h3 { margin: 18px 0 8px; font-size: 15px; }
.meta { margin: 0 0 12px; color: #52525b; font-size: 13px; }
table { width: 100%; margin: 0 0 8px; border-collapse: collapse; font-size: 12px; }
th, td { padding: 4px 6px; border: 1px solid #e4e4e7; text-align: left; vertical-align: top; }
th { background: #f4f4f5; font-weight: 600; }
.months { font-size: 10px; }
.months th.m, .months td.m { min-width: 64px; }
.dot { display: inline-block; width: 8px; height: 8px; margin-right: 6px; border-radius: 99px; }
.bar { position: relative; display: flex; height: 8px; overflow: hidden; border-radius: 99px; background: #f4f4f5; }
.bar i { display: block; height: 100%; }
.bar b { position: absolute; top: 0; bottom: 0; width: 1px; background: #dc2626; }
.num { margin-top: 2px; color: #3f3f46; font-size: 10px; white-space: nowrap; }
.over { color: #b91c1c; font-weight: 600; }
.scroll { overflow-x: auto; }
@media print {
  body { margin: 0; }
  h2, h3 { break-after: avoid; }
  tr { break-inside: avoid; }
}
`

/** A complete HTML document for the report. Names are escaped. */
export function renderReportHtml(report) {
  const capNote =
    report.businessDays > report.calendarDays
      ? ' Capacity uses the calendar, because the business-day setting is higher.'
      : ''
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(report.planName)} | ${esc(report.year)} | Horizon</title>
<style>${CSS}</style>
</head>
<body>
<h1>${esc(report.planName)}</h1>
<p class="meta">Horizon plan report | ${esc(report.year)}<br>
Generated ${esc(report.generatedAtLabel)}<br>
${report.calendarDays} working days in the calendar | ${esc(report.businessDays)} business days.${capNote}<br>
${report.projectCount} projects | ${report.activityCount} activities | ${report.peopleCount} people<br>
Activities are the whole plan. Hours booked in ${esc(report.year)}, utilization, and distribution are for ${esc(report.year)} only.</p>
${peopleSection(report)}
${activitiesSection(report)}
${allocationsSection(report)}
${distributionSection(report)}
</body>
</html>
`
}

/** Offers the report as an HTML download. */
export function downloadReportHtml(report, filename) {
  const blob = new Blob([renderReportHtml(report)], { type: 'text/html;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}
