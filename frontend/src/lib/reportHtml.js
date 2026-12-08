import { withAlpha } from './color'
import { fmtNum } from './planning'
import { chartTicks, poolSummary, seriesCaption } from './report'

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function safeColor(color) {
  const value = String(color || '')
  return /^#[0-9a-fA-F]{6}$/.test(value) || /^#[0-9a-fA-F]{3}$/.test(value) ? value : '#71717a'
}

function opacity(shade) {
  const value = Number(shade)
  if (!Number.isFinite(value)) return 1
  return Math.min(1, Math.max(0, value))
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
  return `<span class="dot" style="background:${safeColor(color)}"></span>${esc(name)}`
}

function legend(items) {
  if (!items.length) return ''
  const chips = items
    .map((item) => {
      const color = withAlpha(safeColor(item.color), opacity(item.shade ?? 1))
      return `<li><i style="background:${color}"></i>${esc(seriesCaption(item))}</li>`
    })
    .join('')
  return `<ul class="legend">${chips}</ul>`
}

/** Stacked percent chart. `months[i].segments` is bottom to top, and each `pct` is already on the 0–100 scale. */
function stackedChart(label, months, axisMax) {
  const width = 960
  const height = 240
  const left = 44
  const right = 8
  const top = 14
  const bottom = 26
  const plotW = width - left - right
  const plotH = height - top - bottom
  const slot = plotW / 12
  const barW = slot * 0.62
  const yOf = (pct) => top + plotH - (pct / axisMax) * plotH
  const parts = []

  for (const tick of chartTicks(axisMax)) {
    const y = yOf(tick).toFixed(2)
    const emphasis = tick === 100
    parts.push(
      `<line x1="${left}" y1="${y}" x2="${width - right}" y2="${y}" stroke="${emphasis ? '#dc2626' : '#e4e4e7'}" stroke-width="${emphasis ? 1.25 : 1}"/>`,
    )
    parts.push(
      `<text x="${left - 6}" y="${y}" text-anchor="end" dominant-baseline="middle" fill="${emphasis ? '#b91c1c' : '#71717a'}" font-size="11">${esc(fmtNum(tick, 0))}%</text>`,
    )
  }

  months.forEach((month, index) => {
    const x = left + index * slot + (slot - barW) / 2
    let cursor = yOf(0)
    for (const segment of month.segments) {
      const h = (segment.pct / axisMax) * plotH
      if (!(h > 0)) continue
      cursor -= h
      const color = safeColor(segment.color)
      parts.push(
        `<rect x="${x.toFixed(2)}" y="${cursor.toFixed(2)}" width="${barW.toFixed(2)}" height="${h.toFixed(2)}" fill="${color}" fill-opacity="${opacity(segment.shade ?? 1).toFixed(3)}"/>`,
      )
    }
    const labelX = (left + index * slot + slot / 2).toFixed(2)
    parts.push(
      `<text x="${labelX}" y="${height - 8}" text-anchor="middle" fill="#3f3f46" font-size="11">${esc(month.label || '')}</text>`,
    )
  })

  return `<figure class="chart"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(label)}">${parts.join('')}</svg></figure>`
}

function chartMonths(report, months) {
  return months.map((month, index) => ({ ...month, label: report.months[index] }))
}

function ganttSection(report) {
  const monthHead = `<div class="months">${report.months.map((month) => `<span>${esc(month)}</span>`).join('')}</div>`
  const rows = report.gantt.rows.map((row) => {
    if (row.kind === 'project') {
      return `<tr class="lane"><td colspan="4">${named(row.name, row.color)}</td></tr>`
    }
    const bar = row.bar
      ? `<div class="bar" style="left:${(row.bar.left * 100).toFixed(4)}%;width:${(row.bar.width * 100).toFixed(4)}%;background:${safeColor(row.color)}">${row.bar.clippedLeft ? '<i class="clip clip-l"></i>' : ''}${row.bar.clippedRight ? '<i class="clip clip-r"></i>' : ''}</div>`
      : ''
    const pad = row.depth ? ` style="padding-left:${6 + row.depth * 14}px"` : ''
    return `<tr><td${pad}>${esc(row.name)}</td>${td(row.startLabel, 'date')}${td(row.endLabel, 'date')}<td class="when"><div class="track">${bar}</div></td></tr>`
  })
  const body = rows.length ? rows.join('') : `<tr>${note('No activities.', 4).join('')}</tr>`
  return `<h2>Gantt</h2>
<p class="meta">Every activity, with its start and end. The bar covers ${esc(report.year)}. A dark edge means the activity continues outside that year.</p>
<table class="gantt">
<thead><tr><th>Activity</th><th class="date">Start</th><th class="date">End</th><th class="when">${monthHead}</th></tr></thead>
<tbody>${body}</tbody>
</table>`
}

function histogramSection(report) {
  const blocks = report.poolHistograms.map((pool) => {
    const summary = poolSummary(pool)
    let body = `<p class="meta">No allocations in ${esc(report.year)}.</p>`
    if (pool.booked) {
      const headers = ['Activity', ...report.months.map((month) => ({ label: month, className: 'm' }))]
      const rows = pool.activities.map((activity) => [td(seriesCaption(activity)), ...activity.months.map((month) => td(month, 'm'))])
      rows.push([td('Total'), ...pool.months.map((month) => td(month.totalLabel, 'm'))])
      body = `${stackedChart(`${pool.name} load by month`, chartMonths(report, pool.months), pool.axisMax)}
${legend(pool.activities)}
<div class="scroll">${table(headers, rows, 'months')}</div>`
    }
    return `<h3>${named(pool.name, pool.color)}</h3>
<p class="meta">${esc(summary)}. 100% means everyone in the pool is fully booked.</p>
${body}`
  })
  const inner = blocks.length ? blocks.join('') : '<p class="meta">No pools.</p>'
  return `<h2>Pool load</h2>
<p class="meta">How each pool is booked in ${esc(report.year)}, month by month. A bar stacks the activities on that pool. The red line is a full workload.</p>
${inner}`
}

function utilizationSection(report) {
  const blocks = report.projectUtilization.map((pool) => {
    let body = `<p class="meta">No project booked this pool in ${esc(report.year)}.</p>`
    if (pool.projects.length) {
      const headers = ['Project', ...report.months.map((month) => ({ label: month, className: 'm' })), 'Year']
      const rows = pool.projects.map((project) => [
        tdHtml(named(project.name, project.color)),
        ...project.months.map((month) => td(month.label, 'm')),
        td(project.yearLabel, 'm'),
      ])
      body = `${stackedChart(`${pool.poolName} utilization by project`, chartMonths(report, pool.months), pool.axisMax)}
${legend(pool.projects)}
<div class="scroll">${table(headers, rows, 'months')}</div>`
    }
    return `<h3>${named(pool.poolName, pool.poolColor)}</h3>
${body}`
  })
  const inner = blocks.length ? blocks.join('') : '<p class="meta">No pools.</p>'
  return `<h2>Monthly utilization by project</h2>
<p class="meta">Each project's share of a pool's capacity in ${esc(report.year)}. A month cell is that share, the hours, and the people booked. The year column compares the project's hours with the pool's capacity for the whole year.</p>
${inner}`
}

const CSS = `
@page { size: A4 landscape; margin: 12mm; }
* { box-sizing: border-box; }
body { margin: 28px; color: #18181b; background: #fff; font: 14px/1.45 "Segoe UI", system-ui, sans-serif; }
h1 { margin: 0 0 8px; font-size: 24px; }
h2 { margin: 28px 0 8px; padding-bottom: 4px; border-bottom: 1px solid #e4e4e7; font-size: 18px; }
h3 { margin: 18px 0 8px; font-size: 15px; }
.meta { margin: 0 0 12px; color: #52525b; font-size: 13px; }
.print { float: right; margin: 0 0 12px 12px; padding: 6px 12px; border: 1px solid #d4d4d8; border-radius: 6px; background: #fff; color: #18181b; font: inherit; cursor: pointer; }
table { width: 100%; margin: 0 0 8px; border-collapse: collapse; font-size: 12px; }
th, td { padding: 4px 6px; border: 1px solid #e4e4e7; text-align: left; vertical-align: top; }
th { background: #f4f4f5; font-weight: 600; }
.months th.m, .months td.m { min-width: 64px; font-size: 10px; }
.dot { display: inline-block; width: 8px; height: 8px; margin-right: 6px; border-radius: 99px; }
.gantt { table-layout: fixed; }
.gantt .date { width: 11%; white-space: nowrap; }
.gantt td:first-child { overflow-wrap: anywhere; }
.gantt .months { display: grid; grid-template-columns: repeat(12, 1fr); }
.gantt .months span { text-align: center; font-size: 10px; font-weight: 600; color: #3f3f46; }
.lane td { background: #f4f4f5; font-weight: 600; }
.track { position: relative; height: 16px; border-radius: 2px; background: repeating-linear-gradient(to right, #e4e4e7 0, #e4e4e7 1px, transparent 1px, transparent calc(100% / 12)); }
.bar { position: absolute; top: 3px; height: 10px; min-width: 2px; border-radius: 2px; }
.clip { position: absolute; top: 0; bottom: 0; width: 3px; background: #18181b; }
.clip-l { left: 0; }
.clip-r { right: 0; }
.chart { margin: 0 0 8px; break-inside: avoid; page-break-inside: avoid; }
.chart svg { display: block; width: 100%; height: auto; font-family: "Segoe UI", system-ui, sans-serif; }
.legend { display: flex; flex-wrap: wrap; gap: 6px 12px; margin: 0 0 8px; padding: 0; list-style: none; font-size: 11px; }
.legend i { display: inline-block; width: 8px; height: 8px; margin-right: 4px; border-radius: 2px; }
.scroll { overflow-x: auto; }
@media print {
  body { margin: 0; }
  .print { display: none; }
  h2, h3 { break-after: avoid; }
  tr, .chart { break-inside: avoid; }
  thead { display: table-header-group; }
}
`

/** A complete HTML document for the report. Names are escaped. */
export function renderReportHtml(report) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(report.planName)} | ${esc(report.year)} | Horizon</title>
<style>${CSS}</style>
</head>
<body>
<button class="print" type="button" onclick="window.print()">Print</button>
<h1>${esc(report.planName)}</h1>
<p class="meta">Horizon plan report | ${esc(report.year)}<br>
Generated ${esc(report.generatedAtLabel)}<br>
${esc(report.calendarDays)} working days in the calendar.<br>
${esc(report.projectCount)} projects | ${esc(report.activityCount)} activities | ${esc(report.peopleCount)} people<br>
The Gantt lists every activity. Pool load and project utilization are for ${esc(report.year)} only.</p>
${ganttSection(report)}
${histogramSection(report)}
${utilizationSection(report)}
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
