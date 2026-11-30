import fontUrl from '../assets/fonts/NotoSans-Regular.ttf?url'
import { formatDate } from './calendar'
import { fmtHours, fmtNum } from './planning'
import { absenceLabel, distributionActivityRows, modeLabel, monthLabel, poolFigure, shareLabel } from './report'

const FONT = 'NotoSans'

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunk = 0x2000
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk))
  return btoa(binary)
}

/** Noto Sans covers the names people type. The same file is also the bold face, so a bold header does not fall back to a font that cannot draw them. */
async function embedFont(doc) {
  const response = await fetch(fontUrl)
  if (!response.ok) throw new Error('Could not load the report font')
  const base64 = toBase64(await response.arrayBuffer())
  doc.addFileToVFS('NotoSans-Regular.ttf', base64)
  doc.addFileToVFS('NotoSans-Bold.ttf', base64)
  doc.addFont('NotoSans-Regular.ttf', FONT, 'normal')
  doc.addFont('NotoSans-Bold.ttf', FONT, 'bold')
  doc.setFont(FONT, 'normal')
}

function drawHeader(doc, report) {
  const width = doc.internal.pageSize.getWidth()
  doc.setFont(FONT, 'bold')
  doc.setFontSize(18)
  doc.setTextColor(24)
  const title = doc.splitTextToSize(report.planName || 'Plan', width - 72)
  doc.text(title, 36, 40)
  let y = 44 + title.length * 20
  doc.setFont(FONT, 'normal')
  doc.setFontSize(10)
  doc.setTextColor(82)
  const capNote =
    report.businessDays > report.calendarDays ? ' Capacity uses the calendar, because the business-day setting is higher.' : ''
  const lines = [
    `Horizon plan report | ${report.year}`,
    `Generated ${report.generatedAtLabel}`,
    `${report.calendarDays} working days in the calendar | ${report.businessDays} business days.${capNote}`,
    `${report.projectCount} projects | ${report.activityCount} activities | ${report.peopleCount} people`,
    `Activities are the whole plan. Hours booked in ${report.year}, utilization, and distribution are for ${report.year} only.`,
  ]
  for (const line of lines) {
    const wrapped = doc.splitTextToSize(line, width - 72)
    doc.text(wrapped, 36, y)
    y += wrapped.length * 13 + 1
  }
  return y + 6
}

function addSection(doc, autoTable, cursor, title, head, rows, empty, fontSize = 8) {
  const pageHeight = doc.internal.pageSize.getHeight()
  let y = cursor
  if (y > pageHeight - 96) {
    doc.addPage()
    y = 40
  }
  doc.setFont(FONT, 'bold')
  doc.setFontSize(13)
  doc.setTextColor(24)
  doc.text(title, 36, y)
  autoTable(doc, {
    startY: y + 8,
    head: [head],
    body: rows.length ? rows : [[{ content: empty, colSpan: head.length }]],
    styles: {
      font: FONT,
      fontSize,
      cellPadding: 3,
      textColor: [24, 24, 27],
      lineColor: [228, 228, 231],
      lineWidth: 0.4,
      overflow: 'linebreak',
    },
    headStyles: { font: FONT, fontStyle: 'bold', fillColor: [244, 244, 245], textColor: [39, 39, 42] },
    margin: { left: 36, right: 36, top: 36, bottom: 36 },
    theme: 'grid',
    rowPageBreak: 'avoid',
  })
  return doc.lastAutoTable.finalY + 20
}

function footer(doc, report) {
  const pages = doc.getNumberOfPages()
  const width = doc.internal.pageSize.getWidth()
  const height = doc.internal.pageSize.getHeight()
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page)
    doc.setFont(FONT, 'normal')
    doc.setFontSize(8)
    doc.setTextColor(113)
    const label = doc.splitTextToSize(`${report.planName} | ${report.year}`, width - 120)[0]
    doc.text(label || '', 36, height - 20)
    doc.text(`${page} / ${pages}`, width - 36, height - 20, { align: 'right' })
  }
}

/** A landscape PDF of the same report the HTML file shows. */
export async function createReportPdf(report) {
  const { jsPDF } = await import('jspdf')
  const { default: autoTable } = await import('jspdf-autotable')
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' })
  await embedFont(doc)
  doc.setProperties({ title: `${report.planName} | ${report.year}`, creator: 'Horizon' })

  let cursor = drawHeader(doc, report)
  const people = []
  for (const pool of report.pools) {
    people.push([
      pool.name,
      pool.members.length ? 'All' : 'No people',
      fmtNum(pool.hoursPerDay, 1),
      fmtHours(pool.capacityHours),
      fmtHours(pool.bookedHours),
      shareLabel(pool.utilization),
      '-',
    ])
    for (const member of pool.members) {
      people.push([
        pool.name,
        member.name,
        fmtNum(member.hoursPerDay, 1),
        fmtHours(member.capacityHours),
        fmtHours(member.bookedHours),
        shareLabel(member.utilization),
        member.absences.map(absenceLabel).join('; ') || '-',
      ])
    }
  }
  cursor = addSection(
    doc,
    autoTable,
    cursor,
    'Pools and people',
    ['Pool', 'Person', 'Hours/day', 'Capacity (h)', 'Booked (h)', 'Utilization', 'Absences'],
    people,
    'No pools.',
  )

  const activities = []
  for (const project of report.projects) {
    for (const activity of project.activities) {
      activities.push([
        project.name,
        activity.name,
        modeLabel(activity),
        formatDate(activity.start),
        formatDate(activity.end),
        poolFigure(activity.pools, (pool) => pool.estimate),
        poolFigure(activity.pools, (pool) => pool.planned),
        poolFigure(activity.pools, (pool) => pool.missing),
        fmtHours(activity.yearHours),
      ])
    }
  }
  cursor = addSection(
    doc,
    autoTable,
    cursor,
    'Activities',
    ['Project', 'Activity', 'Mode', 'Start', 'End', 'Estimate', 'Planned', 'Missing', `Hours in ${report.year}`],
    activities,
    'No activities.',
  )

  cursor = addSection(
    doc,
    autoTable,
    cursor,
    'Allocations',
    ['Project', 'Activity', 'Person', 'Pool', 'Share', 'From', 'To', `Hours in ${report.year}`],
    report.allocations.map((row) => [
      row.project,
      row.activity,
      row.person,
      row.pool,
      shareLabel(row.share),
      row.fromLabel,
      row.toLabel,
      fmtHours(row.yearHours),
    ]),
    'No allocations.',
  )

  cursor = addSection(
    doc,
    autoTable,
    cursor,
    'Over-allocated',
    ['Person', 'From', 'To', 'Days', 'Peak', 'Activities'],
    report.overloads.map((period) => [
      period.memberName,
      formatDate(period.from),
      formatDate(period.to),
      String(period.days),
      shareLabel(period.peakShare),
      period.activityNames.join(', '),
    ]),
    'No one is over 1 FTE in this year.',
  )

  const months = report.distribution.months
  const distribution = []
  const byActivity = []
  for (const pool of report.distribution.pools) {
    const scale = pool.memberCount > 0 ? 1 / pool.memberCount : 1
    distribution.push([pool.name, 'All', ...pool.months.map((month) => monthLabel(month.load, month.hours, scale))])
    for (const row of distributionActivityRows(`${pool.name} (all)`, pool.months, scale)) {
      byActivity.push([row.who, row.activity, ...row.months])
    }
    for (const member of report.distribution.members.filter((item) => item.poolId === pool.id)) {
      distribution.push([pool.name, member.name, ...member.months.map((month) => monthLabel(month.load, month.hours, 1))])
      for (const row of distributionActivityRows(member.name, member.months, 1)) byActivity.push([row.who, row.activity, ...row.months])
    }
  }
  cursor = addSection(doc, autoTable, cursor, 'Distribution', ['Pool', 'Person', ...months], distribution, 'No pools.', 7)
  addSection(doc, autoTable, cursor, 'Distribution by activity', ['Who', 'Activity', ...months], byActivity, `No allocations in ${report.year}.`, 7)

  footer(doc, report)
  return doc
}

/** Builds the PDF and offers it as a download. */
export async function downloadReportPdf(report, filename) {
  const doc = await createReportPdf(report)
  doc.save(filename)
}
