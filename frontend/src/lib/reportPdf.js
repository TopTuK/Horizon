import fontUrl from '../assets/fonts/NotoSans-Regular.ttf?url'
import { fmtNum } from './planning'
import { chartTicks, poolSummary, seriesCaption } from './report'

const FONT = 'NotoSans'
const MARGIN = 36
const BOTTOM = 40
const NAME_W = 190
const DATE_W = 78
const CHART_H = 150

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

function pageWidth(doc) {
  return doc.internal.pageSize.getWidth()
}

function pageHeight(doc) {
  return doc.internal.pageSize.getHeight()
}

function contentWidth(doc) {
  return pageWidth(doc) - MARGIN * 2
}

function timelineX() {
  return MARGIN + NAME_W + DATE_W * 2
}

function timelineW(doc) {
  return pageWidth(doc) - MARGIN - timelineX()
}

function blend(hex, shade = 1) {
  const value = String(hex || '').replace('#', '')
  const full = value.length === 3 ? [...value].map((char) => char + char).join('') : value
  const parsed = /^[0-9a-fA-F]{6}$/.test(full) ? Number.parseInt(full, 16) : 0x71717a
  const alpha = Number.isFinite(Number(shade)) ? Math.min(1, Math.max(0, Number(shade))) : 1
  const mix = (channel) => Math.round(255 * (1 - alpha) + channel * alpha)
  return [mix((parsed >> 16) & 255), mix((parsed >> 8) & 255), mix(parsed & 255)]
}

function newPage(doc) {
  doc.addPage()
  doc.setFont(FONT, 'normal')
  return MARGIN
}

function room(doc, y, needed) {
  if (y + needed <= pageHeight(doc) - BOTTOM) return y
  return newPage(doc)
}

function heading(doc, y, text, size = 14) {
  doc.setFont(FONT, 'bold')
  doc.setFontSize(size)
  const lines = doc.splitTextToSize(String(text || ''), contentWidth(doc))
  const height = lines.length * (size + 2)
  y = room(doc, y, height)
  doc.setTextColor(24, 24, 27)
  doc.text(lines, MARGIN, y)
  return y + height + 4
}

function paragraph(doc, y, text, size = 9) {
  doc.setFont(FONT, 'normal')
  doc.setFontSize(size)
  doc.setTextColor(82, 82, 91)
  const lines = doc.splitTextToSize(text, contentWidth(doc))
  const height = lines.length * (size + 3)
  y = room(doc, y, height)
  doc.text(lines, MARGIN, y)
  return y + height + 4
}

function drawHeader(doc, report) {
  doc.setFont(FONT, 'bold')
  doc.setFontSize(18)
  doc.setTextColor(24, 24, 27)
  const title = doc.splitTextToSize(report.planName || 'Plan', contentWidth(doc))
  doc.text(title, MARGIN, 40)
  let y = 44 + title.length * 20
  doc.setFont(FONT, 'normal')
  doc.setFontSize(10)
  doc.setTextColor(82, 82, 91)
  const lines = [
    `Horizon plan report | ${report.year}`,
    `Generated ${report.generatedAtLabel}`,
    `${report.calendarDays} working days in the calendar.`,
    `${report.projectCount} projects | ${report.activityCount} activities | ${report.peopleCount} people`,
    `The Gantt lists every activity. Pool load and project utilization are for ${report.year} only.`,
  ]
  for (const line of lines) {
    const wrapped = doc.splitTextToSize(line, contentWidth(doc))
    doc.text(wrapped, MARGIN, y)
    y += wrapped.length * 13 + 1
  }
  return y + 8
}

function ganttHeader(doc, y, months) {
  doc.setFont(FONT, 'bold')
  doc.setFontSize(8)
  doc.setTextColor(39, 39, 42)
  doc.text('Activity', MARGIN, y)
  doc.text('Start', MARGIN + NAME_W, y)
  doc.text('End', MARGIN + NAME_W + DATE_W, y)
  const span = timelineW(doc)
  for (let index = 0; index < months.length; index++) {
    doc.text(months[index], timelineX() + ((index + 0.5) * span) / 12, y, { align: 'center' })
  }
  doc.setDrawColor(228, 228, 231)
  doc.setLineWidth(0.6)
  doc.line(MARGIN, y + 4, pageWidth(doc) - MARGIN, y + 4)
  return y + 16
}

const NAME_PAD = 2
const INDENT_STEP = 8
const MIN_NAME = 24
const MAX_INDENT = NAME_W - MIN_NAME - NAME_PAD

function nameIndent(row) {
  if (row.kind === 'project') return 12
  return Math.min(NAME_PAD + (row.depth || 0) * INDENT_STEP, MAX_INDENT)
}

function activityLabel(row) {
  const depth = row.depth || 0
  const name = row.name || ''
  if (row.kind === 'project' || NAME_PAD + depth * INDENT_STEP <= MAX_INDENT) return name
  return `${depth} · ${name}`
}

function nameLines(doc, row) {
  doc.setFont(FONT, row.kind === 'project' ? 'bold' : 'normal')
  doc.setFontSize(8)
  const width = Math.max(MIN_NAME, NAME_W - (row.kind === 'project' ? 16 : nameIndent(row) + NAME_PAD))
  const lines = doc.splitTextToSize(activityLabel(row), width)
  return lines.length ? lines : ['']
}

function drawGanttRow(doc, row, y) {
  const lines = nameLines(doc, row)
  const rowH = Math.max(16, lines.length * 10 + 6)
  if (row.kind === 'project') {
    doc.setFillColor(244, 244, 245)
    doc.rect(MARGIN, y, contentWidth(doc), rowH, 'F')
    const [red, green, blue] = blend(row.color, 1)
    doc.setFillColor(red, green, blue)
    doc.rect(MARGIN + 2, y + 4, 6, Math.max(6, rowH - 8), 'F')
  } else {
    doc.setDrawColor(228, 228, 231)
    doc.setLineWidth(0.3)
    const span = timelineW(doc)
    for (let index = 0; index <= 12; index++) {
      const x = timelineX() + (index * span) / 12
      doc.line(x, y + 1, x, y + rowH - 1)
    }
    if (row.bar) {
      let barW = Math.max(2, row.bar.width * span)
      let barX = timelineX() + row.bar.left * span
      const maxX = timelineX() + span
      if (barX + barW > maxX) barX = Math.max(timelineX(), maxX - barW)
      const barH = 8
      const barY = y + (rowH - barH) / 2
      const [red, green, blue] = blend(row.color, 1)
      doc.setFillColor(red, green, blue)
      doc.rect(barX, barY, barW, barH, 'F')
      doc.setFillColor(24, 24, 27)
      if (row.bar.clippedLeft) doc.rect(barX, barY, 2, barH, 'F')
      if (row.bar.clippedRight) doc.rect(barX + barW - 2, barY, 2, barH, 'F')
    }
  }
  doc.setFont(FONT, row.kind === 'project' ? 'bold' : 'normal')
  doc.setFontSize(8)
  doc.setTextColor(24, 24, 27)
  doc.text(lines, MARGIN + nameIndent(row), y + 11)
  if (row.kind === 'activity') {
    doc.setFont(FONT, 'normal')
    doc.text(row.startLabel || '', MARGIN + NAME_W, y + 11)
    doc.text(row.endLabel || '', MARGIN + NAME_W + DATE_W, y + 11)
  }
  doc.setDrawColor(228, 228, 231)
  doc.setLineWidth(0.3)
  doc.line(MARGIN, y + rowH, pageWidth(doc) - MARGIN, y + rowH)
  return y + rowH
}

function drawGantt(doc, report, y) {
  y = heading(doc, y, 'Gantt')
  y = paragraph(doc, y, `Every activity, with its start and end. The bar covers ${report.year}. A dark edge means the activity continues outside that year.`)
  if (!report.gantt.rows.length) return paragraph(doc, y, 'No activities.')
  y = room(doc, y, 36)
  y = ganttHeader(doc, y, report.months)
  for (const row of report.gantt.rows) {
    const lines = nameLines(doc, row)
    const rowH = Math.max(16, lines.length * 10 + 6)
    if (y + rowH > pageHeight(doc) - BOTTOM && y > MARGIN + 18) {
      y = ganttHeader(doc, newPage(doc), report.months)
    }
    y = drawGanttRow(doc, row, y)
  }
  return y + 12
}

function drawStackedChart(doc, x, y, w, h, months, axisMax, monthNames) {
  const padLeft = 32
  const padBottom = 16
  const padTop = 4
  const plotX = x + padLeft
  const plotW = w - padLeft - 4
  const plotH = h - padTop - padBottom
  const plotTop = y + padTop
  const yOf = (pct) => plotTop + plotH - (pct / axisMax) * plotH

  doc.setFont(FONT, 'normal')
  doc.setFontSize(7)
  doc.setLineWidth(0.5)
  for (const tick of chartTicks(axisMax)) {
    const lineY = yOf(tick)
    if (tick === 100) doc.setDrawColor(220, 38, 38)
    else doc.setDrawColor(228, 228, 231)
    doc.line(plotX, lineY, plotX + plotW, lineY)
    doc.setTextColor(tick === 100 ? 185 : 113, tick === 100 ? 28 : 113, tick === 100 ? 28 : 122)
    doc.text(`${fmtNum(tick, 0)}%`, plotX - 4, lineY + 2, { align: 'right' })
  }

  const slot = plotW / 12
  const barW = slot * 0.62
  months.forEach((month, index) => {
    const barX = plotX + index * slot + (slot - barW) / 2
    let cursor = yOf(0)
    for (const segment of month.segments) {
      const barH = (segment.pct / axisMax) * plotH
      if (!(barH > 0)) continue
      cursor -= barH
      const [red, green, blue] = blend(segment.color, segment.shade ?? 1)
      doc.setFillColor(red, green, blue)
      doc.rect(barX, cursor, barW, barH, 'F')
    }
    doc.setFont(FONT, 'normal')
    doc.setFontSize(7)
    doc.setTextColor(63, 63, 70)
    doc.text(String(monthNames[index] ?? ''), plotX + index * slot + slot / 2, y + h - 3, { align: 'center' })
  })
}

function drawLegend(doc, y, items) {
  const maxW = contentWidth(doc)
  let x = MARGIN
  for (const item of items) {
    const label = seriesCaption(item)
    doc.setFont(FONT, 'normal')
    doc.setFontSize(8)
    const lines = doc.splitTextToSize(label, maxW - 16)
    const textW = lines.length > 1 ? maxW - 16 : doc.getTextWidth(label)
    const itemW = 12 + textW + 10
    const blockH = Math.max(14, lines.length * 11)
    if (x > MARGIN && x + itemW > MARGIN + maxW) {
      x = MARGIN
      y += 14
    }
    if (y + blockH > pageHeight(doc) - BOTTOM) {
      y = newPage(doc)
      x = MARGIN
    }
    const [red, green, blue] = blend(item.color, item.shade ?? 1)
    doc.setFillColor(red, green, blue)
    doc.rect(x, y - 6, 7, 7, 'F')
    doc.setTextColor(24, 24, 27)
    doc.text(lines, x + 10, y)
    if (lines.length > 1) {
      y += blockH
      x = MARGIN
    } else {
      x += itemW
    }
  }
  return y + 14
}

function detailTable(doc, autoTable, y, head, body, fontSize, columnStyles) {
  autoTable(doc, {
    startY: y,
    head: [head],
    body,
    styles: {
      font: FONT,
      fontSize,
      cellPadding: 2,
      textColor: [24, 24, 27],
      lineColor: [228, 228, 231],
      lineWidth: 0.4,
      overflow: 'linebreak',
    },
    headStyles: { font: FONT, fontStyle: 'bold', fillColor: [244, 244, 245], textColor: [39, 39, 42] },
    columnStyles,
    margin: { left: MARGIN, right: MARGIN, top: MARGIN, bottom: BOTTOM },
    theme: 'grid',
    rowPageBreak: 'avoid',
  })
  doc.setFont(FONT, 'normal')
  return doc.lastAutoTable.finalY + 16
}

function drawHistograms(doc, autoTable, report, y) {
  y = heading(doc, y, 'Pool load')
  y = paragraph(
    doc,
    y,
    `How each pool is booked in ${report.year}, month by month. A bar stacks the activities on that pool. The red line is a full workload.`,
  )
  if (!report.poolHistograms.length) return paragraph(doc, y, 'No pools.')
  for (const pool of report.poolHistograms) {
    y = heading(doc, y, pool.name, 12)
    y = paragraph(doc, y, `${poolSummary(pool)}. 100% means everyone in the pool is fully booked.`)
    if (!pool.booked) {
      y = paragraph(doc, y, `No allocations in ${report.year}.`)
      continue
    }
    y = room(doc, y, CHART_H + 8)
    drawStackedChart(doc, MARGIN, y, contentWidth(doc), CHART_H, pool.months, pool.axisMax, report.months)
    y = drawLegend(doc, y + CHART_H + 12, pool.activities)
    const head = ['Activity', ...report.months]
    const body = pool.activities.map((activity) => [seriesCaption(activity), ...activity.months])
    body.push(['Total', ...pool.months.map((month) => month.totalLabel)])
    y = detailTable(doc, autoTable, y, head, body, 7, { 0: { cellWidth: 120 } })
  }
  return y
}

function drawUtilization(doc, autoTable, report, y) {
  y = heading(doc, y, 'Monthly utilization by project')
  y = paragraph(
    doc,
    y,
    `Each project's share of a pool's capacity in ${report.year}. A month cell is that share, the hours, and the people booked. The year column compares the project's hours with the pool's capacity for the whole year.`,
  )
  if (!report.projectUtilization.length) return paragraph(doc, y, 'No pools.')
  for (const pool of report.projectUtilization) {
    y = heading(doc, y, pool.poolName, 12)
    if (!pool.projects.length) {
      y = paragraph(doc, y, `No project booked this pool in ${report.year}.`)
      continue
    }
    y = room(doc, y, CHART_H + 8)
    drawStackedChart(doc, MARGIN, y, contentWidth(doc), CHART_H, pool.months, pool.axisMax, report.months)
    y = drawLegend(doc, y + CHART_H + 12, pool.projects)
    const head = ['Project', ...report.months, 'Year']
    const body = pool.projects.map((project) => [project.name, ...project.months.map((month) => month.label), project.yearLabel])
    y = detailTable(doc, autoTable, y, head, body, 6.5, { 0: { cellWidth: 80 }, [head.length - 1]: { cellWidth: 70 } })
  }
  return y
}

function footer(doc, report) {
  const pages = doc.getNumberOfPages()
  const width = pageWidth(doc)
  const height = pageHeight(doc)
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page)
    doc.setFont(FONT, 'normal')
    doc.setFontSize(8)
    doc.setTextColor(113, 113, 122)
    const label = doc.splitTextToSize(`${report.planName} | ${report.year}`, width - 120)[0]
    doc.text(label || '', MARGIN, height - 20)
    doc.text(`${page} / ${pages}`, width - MARGIN, height - 20, { align: 'right' })
  }
}

/** A landscape PDF of the same report the HTML file shows. */
export async function createReportPdf(report) {
  const { jsPDF } = await import('jspdf')
  const { default: autoTable } = await import('jspdf-autotable')
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' })
  await embedFont(doc)
  doc.setProperties({ title: `${report.planName} | ${report.year}`, creator: 'Horizon' })

  let y = drawHeader(doc, report)
  y = drawGantt(doc, report, y)
  y = drawHistograms(doc, autoTable, report, y)
  drawUtilization(doc, autoTable, report, y)
  footer(doc, report)
  return doc
}

/** Builds the PDF and offers it as a download. */
export async function downloadReportPdf(report, filename) {
  const doc = await createReportPdf(report)
  doc.save(filename)
}
