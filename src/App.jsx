import { useEffect, useMemo, useState } from 'react'
import './App.css'
import { auth, db } from './firebase'
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth'
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
} from 'firebase/firestore'

const SUBJECT_OPTIONS = ['数学', '国語', '英語', '理科', '社会']
const EVENT_TYPE_OPTIONS = [
  { value: 'regular', label: '定期テスト', defaultTitle: '定期テスト' },
  { value: 'mock', label: '模試', defaultTitle: '模試' },
  { value: 'common', label: '共通テスト', defaultTitle: '共通テスト' },
  { value: 'secondary', label: '2次試験', defaultTitle: '2次試験' },
  { value: 'custom', label: '自由追加', defaultTitle: '' },
]
const EVENT_TYPE_LOOKUP = Object.fromEntries(EVENT_TYPE_OPTIONS.map((option) => [option.value, option]))
const REGULAR_TEST_TEMPLATES = [
  '1学期中間試験',
  '1学期期末試験',
  '2学期中間試験',
  '2学期期末試験',
  '3学期期末試験',
]
const SUBJECT_DETAIL_NONE = '__none__'
const SUBJECT_CATEGORY_OPTIONS = [
  {
    value: '英語',
    label: '英語',
    details: ['コミュニケーション', '論理・表現', '英文法', 'リーディング', 'ライティング'],
  },
  {
    value: '数学',
    label: '数学・算数',
    details: ['数学Ⅰ・A', '数学Ⅱ・B', '数学Ⅲ・C', '数学Ⅰ', '数学A', '数学Ⅱ', '数学B', '数学Ⅲ', '数学C'],
  },
  {
    value: '国語',
    label: '国語',
    details: ['現代文', '古文・漢文', '古文', '漢文'],
  },
  {
    value: '理科',
    label: '理科',
    details: ['物理基礎', '物理', '化学基礎', '化学', '生物基礎', '生物', '地学基礎', '地学'],
  },
  {
    value: '社会',
    label: '社会',
    details: ['歴史', '日本史', '世界史', '地理', '公共', '倫理', '政治・経済'],
  },
  {
    value: '情報',
    label: '情報',
    details: ['情報Ⅰ', '情報Ⅱ'],
  },
  {
    value: 'その他',
    label: 'その他',
    details: [],
  },
]
const SUBJECT_CATEGORY_LOOKUP = Object.fromEntries(SUBJECT_CATEGORY_OPTIONS.map((option) => [option.value, option]))

const todayKey = () => new Date().toISOString().slice(0, 10)

const createId = () => {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID()
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

const getUnitType = (value) => {
  if (typeof value === 'string') {
    return value === 'lesson' ? 'lesson' : 'page'
  }
  return value?.unitType === 'lesson' ? 'lesson' : 'page'
}

const getUnitLabel = (unitType) => (unitType === 'lesson' ? '講数' : 'ページ')
const getUnitShort = (unitType) => (unitType === 'lesson' ? '講' : 'p')
const getUnitName = (unitType) => (unitType === 'lesson' ? '講' : 'ページ')

const getTotalUnits = (book) => Number(book?.totalUnits ?? book?.totalPages ?? 0)

const clampUnit = (value, totalUnits) => {
  const numberValue = Number(value)
  if (!Number.isFinite(numberValue)) return null
  return Math.min(totalUnits, Math.max(1, Math.floor(numberValue)))
}

const toDateString = (value) => {
  if (!value) return ''
  return String(value).slice(0, 10)
}

const diffDaysInclusive = (start, end) => {
  if (!start || !end) return 1
  const startDate = new Date(`${start}T00:00:00`)
  const endDate = new Date(`${end}T00:00:00`)
  const diff = Math.floor((endDate - startDate) / (1000 * 60 * 60 * 24))
  return diff >= 0 ? diff + 1 : 1
}

const addDays = (dateString, days) => {
  const date = new Date(`${dateString}T00:00:00`)
  date.setDate(date.getDate() + days)
  return date.toISOString().slice(0, 10)
}

const mergeRanges = (ranges) => {
  const sorted = [...ranges]
    .filter((range) => Number.isFinite(range.start) && Number.isFinite(range.end))
    .sort((a, b) => a.start - b.start || a.end - b.end)

  if (sorted.length === 0) return []

  const merged = [{ ...sorted[0] }]

  for (let index = 1; index < sorted.length; index += 1) {
    const current = sorted[index]
    const last = merged[merged.length - 1]

    if (current.start <= last.end + 1) {
      last.end = Math.max(last.end, current.end)
    } else {
      merged.push({ ...current })
    }
  }

  return merged
}

const parseRangeText = (text, totalUnits) => {
  const cleaned = String(text || '')
    .replace(/〜/g, '-')
    .replace(/－/g, '-')
    .replace(/–/g, '-')
    .replace(/—/g, '-')
    .replace(/\n+/g, ',')

  const tokens = cleaned
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)

  const ranges = []

  tokens.forEach((token) => {
    if (token.includes('-')) {
      const [rawStart, rawEnd] = token.split('-').map((item) => item.trim())
      const start = clampUnit(rawStart, totalUnits)
      const end = clampUnit(rawEnd, totalUnits)
      if (start === null || end === null) return
      ranges.push({ start: Math.min(start, end), end: Math.max(start, end) })
      return
    }

    const point = clampUnit(token, totalUnits)
    if (point === null) return
    ranges.push({ start: point, end: point })
  })

  return mergeRanges(ranges)
}

const rangesToText = (ranges) => {
  if (!Array.isArray(ranges) || ranges.length === 0) return ''
  return ranges
    .map((range) => (range.start === range.end ? `${range.start}` : `${range.start}-${range.end}`))
    .join(', ')
}

const normalizeSubject = (subject) => (SUBJECT_OPTIONS.includes(subject) ? subject : '未設定')

const normalizeChapter = (chapter) => {
  const startUnit = Number(chapter?.startUnit ?? chapter?.startPage ?? chapter?.start ?? 1)
  const endUnit = Number(chapter?.endUnit ?? chapter?.endPage ?? chapter?.end ?? startUnit)

  return {
    id: chapter?.id || createId(),
    name: chapter?.name || '章',
    startUnit,
    endUnit,
  }
}

const normalizeChapters = (book) => {
  if (!Array.isArray(book?.chapters)) return []
  return book.chapters
    .map((chapter) => normalizeChapter(chapter))
    .filter((chapter) => Number.isFinite(chapter.startUnit) && Number.isFinite(chapter.endUnit))
}

const getLogStart = (log) => log?.startUnit ?? log?.startPage ?? null
const getLogEnd = (log) => log?.endUnit ?? log?.endPage ?? null

const buildChaptersFromBreaks = (totalUnits, chapterCount, chapterBreaks, unitType) => {
  const count = Math.max(0, Math.floor(Number(chapterCount) || 0))
  if (count === 0) {
    return { chapters: [], error: '章数を入力してください。' }
  }

  const unitName = getUnitName(unitType)
  const chapters = []
  let nextStart = 1

  for (let index = 0; index < count; index += 1) {
    const isLast = index === count - 1
    const rawEnd = isLast ? totalUnits : chapterBreaks[index]
    const endUnit = clampUnit(rawEnd, totalUnits)

    if (endUnit === null) {
      return {
        chapters: [],
        error: `第${index + 1}章の終了${unitName}を入力してください。`,
      }
    }

    if (endUnit < nextStart) {
      return {
        chapters: [],
        error: `第${index + 1}章の終了${unitName}は、前の章より後ろにしてください。`,
      }
    }

    if (!isLast && endUnit >= totalUnits) {
      return {
        chapters: [],
        error: `第${index + 1}章の終了${unitName}は、最後より手前にしてください。`,
      }
    }

    chapters.push({
      id: createId(),
      name: `第${index + 1}章`,
      startUnit: nextStart,
      endUnit,
    })

    nextStart = endUnit + 1
  }

  if (chapters[chapters.length - 1]?.endUnit !== totalUnits) {
    return {
      chapters: [],
      error: '最後の章が総量まで届いていません。',
    }
  }

  return { chapters, error: '' }
}

const buildChapterPreviewRows = (totalUnits, chapterCount, chapterBreaks) => {
  const count = Math.max(0, Math.floor(Number(chapterCount) || 0))
  if (count === 0) return []

  const rows = []
  let nextStart = 1

  for (let index = 0; index < count; index += 1) {
    const isLast = index === count - 1
    const rawValue = isLast ? (totalUnits ? String(totalUnits) : '') : (chapterBreaks[index] ?? '')
    const parsedValue = totalUnits > 0 ? clampUnit(rawValue, totalUnits) : null
    const valid = parsedValue !== null && parsedValue >= nextStart

    rows.push({
      index,
      name: `第${index + 1}章`,
      startDisplay: totalUnits > 0 ? String(nextStart) : '-',
      endDisplay: rawValue,
      isLast,
      valid,
    })

    if (valid) {
      nextStart = parsedValue + 1
    }
  }

  return rows
}

const getValidUnitSet = (book) => {
  const totalUnits = getTotalUnits(book)
  const excludedRanges = Array.isArray(book?.excludedRanges) ? book.excludedRanges : []
  const excludedSet = new Set()

  excludedRanges.forEach((range) => {
    for (let unit = range.start; unit <= range.end; unit += 1) {
      if (unit >= 1 && unit <= totalUnits) {
        excludedSet.add(unit)
      }
    }
  })

  const validUnits = []
  for (let unit = 1; unit <= totalUnits; unit += 1) {
    if (!excludedSet.has(unit)) validUnits.push(unit)
  }

  return { validUnits, excludedSet }
}

const applyLogsToSet = (logs, totalUnits, validSet) => {
  const completed = new Set()

  const sortedLogs = [...(Array.isArray(logs) ? logs : [])].sort((a, b) => {
    const aTime = Number(a?.createdAtMs || 0)
    const bTime = Number(b?.createdAtMs || 0)
    if (aTime !== bTime) return aTime - bTime
    return String(a?.id || '').localeCompare(String(b?.id || ''))
  })

  sortedLogs.forEach((log) => {
    const startUnit = clampUnit(getLogStart(log), totalUnits)
    const endUnit = clampUnit(getLogEnd(log), totalUnits)
    if (startUnit === null || endUnit === null) return

    for (let unit = Math.min(startUnit, endUnit); unit <= Math.max(startUnit, endUnit); unit += 1) {
      if (!validSet.has(unit)) continue
      if (log.type === 'undo') {
        completed.delete(unit)
      } else {
        completed.add(unit)
      }
    }
  })

  return completed
}

const buildDateSeries = (startDate, endDate) => {
  if (!startDate || !endDate) return []
  const days = diffDaysInclusive(startDate, endDate)
  const list = []
  for (let index = 0; index < days; index += 1) {
    list.push(addDays(startDate, index))
  }
  return list
}

const getBookStats = (book, cycleId) => {
  if (!book) return null

  const unitType = getUnitType(book)
  const unitLabel = getUnitLabel(unitType)
  const unitShort = getUnitShort(unitType)
  const totalUnits = getTotalUnits(book)
  const cycles = Array.isArray(book.cycles) ? book.cycles : []
  const selectedCycle = cycles.find((cycle) => cycle.id === cycleId) || cycles[0]
  if (!selectedCycle) return null

  const { validUnits, excludedSet } = getValidUnitSet(book)
  const validSet = new Set(validUnits)
  const completedSet = applyLogsToSet(selectedCycle.logs || [], totalUnits, validSet)
  const remainingUnits = validUnits.filter((unit) => !completedSet.has(unit))

  const totalValidUnits = validUnits.length
  const completedCount = completedSet.size
  const progressPercent = totalValidUnits === 0 ? 0 : Math.round((completedCount / totalValidUnits) * 100)

  const today = todayKey()
  const startDate = toDateString(selectedCycle.startedAt || book.startDate || today)
  const targetDate = toDateString(book.targetDate || today)
  const totalScheduleDays = diffDaysInclusive(startDate, targetDate)
  const elapsedAnchor = startDate > today ? startDate : today > targetDate ? targetDate : today
  const elapsedDays = diffDaysInclusive(startDate, elapsedAnchor)
  const expectedCompletedByToday = Math.min(
    totalValidUnits,
    Math.round((totalValidUnits * elapsedDays) / Math.max(1, totalScheduleDays)),
  )
  const paceGap = completedCount - expectedCompletedByToday
  const remainingCount = totalValidUnits - completedCount
  const remainingDays = targetDate >= today ? diffDaysInclusive(today, targetDate) : 0
  const unitsPerDayNeeded =
    remainingCount <= 0 ? 0 : remainingDays > 0 ? Math.ceil(remainingCount / remainingDays) : remainingCount
  const catchUpUnitsToday = Math.max(0, expectedCompletedByToday - completedCount)

  const dailyTotals = {}
  ;(selectedCycle.logs || []).forEach((log) => {
    const date = toDateString(log.date || today)
    const startUnit = clampUnit(getLogStart(log), totalUnits)
    const endUnit = clampUnit(getLogEnd(log), totalUnits)
    if (startUnit === null || endUnit === null) return

    let count = 0
    for (let unit = Math.min(startUnit, endUnit); unit <= Math.max(startUnit, endUnit); unit += 1) {
      if (validSet.has(unit)) count += 1
    }

    if (!dailyTotals[date]) dailyTotals[date] = 0
    dailyTotals[date] += log.type === 'undo' ? -count : count
  })

  const chartEndDate = today > targetDate ? today : targetDate
  const dateSeries = buildDateSeries(startDate, chartEndDate)
  const dailyChart = dateSeries.map((date, index) => ({
    date,
    label: `${index + 1}日目`,
    value: dailyTotals[date] || 0,
  }))

  let runningActual = 0
  const paceChart = dateSeries.map((date, index) => {
    runningActual += dailyTotals[date] || 0
    const planned = Math.min(
      totalValidUnits,
      Math.round((totalValidUnits * (index + 1)) / Math.max(1, totalScheduleDays)),
    )
    return {
      date,
      planned,
      actual: Math.max(0, runningActual),
    }
  })

  const chapters = normalizeChapters(book).map((chapter) => {
    const chapterUnits = []
    for (let unit = chapter.startUnit; unit <= chapter.endUnit; unit += 1) {
      if (validSet.has(unit)) chapterUnits.push(unit)
    }

    const chapterCompleted = chapterUnits.filter((unit) => completedSet.has(unit)).length
    const chapterTotal = chapterUnits.length
    const chapterPercent = chapterTotal === 0 ? 0 : Math.round((chapterCompleted / chapterTotal) * 100)

    return {
      ...chapter,
      chapterCompleted,
      chapterTotal,
      chapterPercent,
    }
  })

  return {
    unitType,
    unitLabel,
    unitShort,
    totalUnits,
    selectedCycle,
    completedSet,
    remainingUnits,
    validUnits,
    excludedSet,
    completedCount,
    totalValidUnits,
    progressPercent,
    remainingCount,
    unitsPerDayNeeded,
    catchUpUnitsToday,
    expectedCompletedByToday,
    paceGap,
    dailyChart,
    paceChart,
    chapters,
    startDate,
    targetDate,
  }
}

const getBookSortValue = (book) => {
  const createdAt = book?.createdAt
  if (!createdAt) return 0
  if (typeof createdAt.toMillis === 'function') return createdAt.toMillis()
  if (typeof createdAt.seconds === 'number') return createdAt.seconds * 1000
  return 0
}


const getTimestampMs = (value) => {
  if (!value) return 0
  if (typeof value.toMillis === 'function') return value.toMillis()
  if (typeof value.seconds === 'number') return value.seconds * 1000
  const parsed = Date.parse(String(value))
  return Number.isFinite(parsed) ? parsed : 0
}

const normalizeEventType = (value) => (EVENT_TYPE_LOOKUP[value] ? value : 'custom')
const getEventTypeLabel = (value) => EVENT_TYPE_LOOKUP[normalizeEventType(value)]?.label || '自由追加'
const getDefaultEventTitle = (value) => EVENT_TYPE_LOOKUP[normalizeEventType(value)]?.defaultTitle || ''

const isRegularTestTitle = (title) => REGULAR_TEST_TEMPLATES.includes(String(title || '').trim())
const getRegularTemplateValue = (title) => (isRegularTestTitle(title) ? String(title).trim() : '')
const getSubjectCategoryLabel = (value) => SUBJECT_CATEGORY_LOOKUP[value]?.label || value || ''
const getSubjectDetails = (category) => SUBJECT_CATEGORY_LOOKUP[category]?.details || []

const buildSubjectName = ({ subjectCategory, subjectDetail, customSubjectName }) => {
  const category = String(subjectCategory || '').trim()
  const detail = String(subjectDetail || '').trim()
  const custom = String(customSubjectName || '').trim()

  if (!category) return ''
  if (category === 'その他') return custom
  if (!detail || detail === SUBJECT_DETAIL_NONE) return category
  if (category === '英語' || category === '国語') return `${category} ${detail}`
  return detail
}

const inferSubjectSelection = (item = {}) => {
  const directCategory = String(item?.subjectCategory || '').trim()
  const directDetail = String(item?.subjectDetail || '').trim()
  const directCustom = String(item?.customSubjectName || '').trim()

  if (directCategory) {
    return {
      subjectCategory: directCategory,
      subjectDetail: directCategory === 'その他' ? SUBJECT_DETAIL_NONE : directDetail || SUBJECT_DETAIL_NONE,
      customSubjectName: directCategory === 'その他' ? directCustom || String(item?.subjectName || '').trim() : directCustom,
    }
  }

  const subjectName = String(item?.subjectName || item?.subject || '').trim()
  if (!subjectName) {
    return {
      subjectCategory: '',
      subjectDetail: SUBJECT_DETAIL_NONE,
      customSubjectName: '',
    }
  }

  for (const option of SUBJECT_CATEGORY_OPTIONS) {
    if (subjectName === option.value || subjectName === option.label) {
      return {
        subjectCategory: option.value,
        subjectDetail: SUBJECT_DETAIL_NONE,
        customSubjectName: '',
      }
    }

    for (const detail of option.details) {
      if (subjectName === detail || subjectName === `${option.value} ${detail}` || subjectName === `${option.label} ${detail}`) {
        return {
          subjectCategory: option.value,
          subjectDetail: detail,
          customSubjectName: '',
        }
      }
    }
  }

  return {
    subjectCategory: 'その他',
    subjectDetail: SUBJECT_DETAIL_NONE,
    customSubjectName: subjectName,
  }
}

const sortEvents = (events) =>
  [...(Array.isArray(events) ? events : [])].sort((a, b) => {
    const dateCompare = String(a?.targetDate || '9999-12-31').localeCompare(String(b?.targetDate || '9999-12-31'))
    if (dateCompare !== 0) return dateCompare
    return getTimestampMs(b?.createdAt) - getTimestampMs(a?.createdAt)
  })

const getDaysUntilDate = (targetDate) => {
  const normalized = toDateString(targetDate)
  if (!normalized) return null
  const today = new Date(`${todayKey()}T00:00:00`)
  const target = new Date(`${normalized}T00:00:00`)
  return Math.floor((target - today) / (1000 * 60 * 60 * 24))
}

const getCountdownText = (targetDate) => {
  const diff = getDaysUntilDate(targetDate)
  if (diff === null) return '未設定'
  if (diff < 0) return `終了から${Math.abs(diff)}日`
  if (diff === 0) return '今日'
  return `あと${diff}日`
}

const getNearestEvent = (events, predicate = () => true) =>
  sortEvents(events).find((event) => {
    const diff = getDaysUntilDate(event?.targetDate)
    return predicate(event) && diff !== null && diff >= 0
  }) || null

const getEventHeadline = (event) => {
  if (!event) return '未登録'
  const title = event.title || getEventTypeLabel(event.type)
  if (normalizeEventType(event.type) === 'secondary') {
    const school = [event.university, event.department].filter(Boolean).join(' ')
    return school ? `${title} / ${school}` : title
  }
  return title
}

const getEventMetaText = (event) => {
  if (!event) return 'まだ日程がありません。'
  const parts = [getEventTypeLabel(event.type), toDateString(event.targetDate)]
  if (normalizeEventType(event.type) === 'secondary') {
    const school = [event.university, event.department].filter(Boolean).join(' ')
    if (school) parts.push(school)
  }
  return parts.filter(Boolean).join(' ・ ')
}

const buildCountdownCards = (events) => [
  {
    key: 'mock',
    title: '次の模試',
    tone: 'blue',
    event: getNearestEvent(events, (event) => normalizeEventType(event.type) === 'mock'),
  },
  {
    key: 'common',
    title: '共通テスト',
    tone: 'green',
    event: getNearestEvent(events, (event) => normalizeEventType(event.type) === 'common'),
  },
  {
    key: 'secondary',
    title: '次の2次試験',
    tone: 'purple',
    event: getNearestEvent(events, (event) => normalizeEventType(event.type) === 'secondary'),
  },
]

const CountdownCards = ({ cards, loading = false }) => {
  if (loading) {
    return (
      <div className="countdownGrid">
        {[0, 1, 2].map((index) => (
          <div className="countdownCard" key={index}>
            <span>読み込み中</span>
            <strong>...</strong>
            <p className="muted">試験情報を取得しています。</p>
          </div>
        ))}
      </div>
    )
  }

  return (
    <div className="countdownGrid">
      {cards.map((card) => (
        <div className={`countdownCard tone-${card.tone}`} key={card.key}>
          <span>{card.title}</span>
          <strong>{card.event ? getCountdownText(card.event.targetDate) : '未登録'}</strong>
          <p>{getEventHeadline(card.event)}</p>
          <small>{getEventMetaText(card.event)}</small>
        </div>
      ))}
    </div>
  )
}



const parseNullableNumber = (value) => {
  if (value === '' || value === null || value === undefined) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

const normalizeResultItem = (item) => {
  const subjectSelection = inferSubjectSelection(item)
  const fallbackSubjectName = String(item?.subjectName || item?.subject || '').trim()
  const computedSubjectName = buildSubjectName(subjectSelection) || fallbackSubjectName

  return {
    id: item?.id || createId(),
    subjectCategory: subjectSelection.subjectCategory,
    subjectDetail: subjectSelection.subjectDetail,
    customSubjectName: subjectSelection.customSubjectName,
    subjectName: computedSubjectName,
    score: parseNullableNumber(item?.score),
    maxScore: parseNullableNumber(item?.maxScore),
    deviation: parseNullableNumber(item?.deviation),
  }
}

const normalizeEventResults = (event) => {
  if (!Array.isArray(event?.results)) return []
  return event.results
    .map((item) => normalizeResultItem(item))
    .filter((item) => item.subjectName)
}

const getEventResultSummary = (event) => {
  const results = normalizeEventResults(event)
  const totalScore = results.reduce((sum, item) => sum + (item.score ?? 0), 0)
  const totalMax = results.reduce((sum, item) => sum + (item.maxScore ?? 0), 0)
  const deviations = results.map((item) => item.deviation).filter((value) => value !== null)
  const averageDeviation = deviations.length
    ? Math.round((deviations.reduce((sum, value) => sum + value, 0) / deviations.length) * 10) / 10
    : null

  return {
    count: results.length,
    totalScore,
    totalMax,
    averageDeviation,
  }
}

const PERFORMANCE_COLORS = ['#2563eb', '#16a34a', '#dc2626', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#0f766e', '#9333ea']

const buildPerformanceChartData = (events, { metric, subjectFilter, typeFilter }) => {
  const filteredEvents = sortEvents(events).filter((event) => {
    if (typeFilter === 'all') return true
    return normalizeEventType(event.type) === typeFilter
  })

  const availableSubjects = Array.from(
    new Set(
      filteredEvents.flatMap((event) =>
        normalizeEventResults(event).map((result) => result.subjectName),
      ),
    ),
  ).sort((a, b) => a.localeCompare(b, 'ja'))

  const seriesMap = new Map()

  filteredEvents.forEach((event, eventIndex) => {
    normalizeEventResults(event).forEach((result) => {
      if (subjectFilter !== 'all' && result.subjectName !== subjectFilter) return

      const value = metric === 'deviation' ? result.deviation : result.score
      if (value === null) return

      if (!seriesMap.has(result.subjectName)) {
        seriesMap.set(result.subjectName, [])
      }

      seriesMap.get(result.subjectName).push({
        eventIndex,
        value,
        label: event.title || getEventTypeLabel(event.type),
        date: toDateString(event.targetDate),
        maxScore: result.maxScore,
      })
    })
  })

  const series = Array.from(seriesMap.entries()).map(([subject, points], index) => ({
    subject,
    color: PERFORMANCE_COLORS[index % PERFORMANCE_COLORS.length],
    points,
  }))

  const allValues = series.flatMap((item) => item.points.map((point) => point.value))
  const maxScoreMarks = filteredEvents.flatMap((event) =>
    normalizeEventResults(event)
      .map((result) => result.maxScore)
      .filter((value) => value !== null),
  )

  let yMin = 0
  let yMax = 100

  if (metric === 'deviation') {
    const minValue = Math.min(...allValues, 45)
    const maxValue = Math.max(...allValues, 65)
    yMin = Math.max(0, Math.floor((minValue - 5) / 5) * 5)
    yMax = Math.ceil((maxValue + 5) / 5) * 5
    if (yMax - yMin < 20) {
      yMax = yMin + 20
    }
  } else {
    yMin = 0
    yMax = Math.max(100, ...allValues, ...maxScoreMarks, 10)
    yMax = Math.ceil(yMax / 10) * 10
  }

  return {
    filteredEvents,
    availableSubjects,
    series,
    yMin,
    yMax,
  }
}

const PerformanceLineChart = ({ data, metric }) => {
  if (!data.filteredEvents.length) {
    return <p className="muted">まだグラフに出せる試験がありません。</p>
  }

  if (!data.series.length) {
    return <p className="muted">この条件では、まだ{metric === 'deviation' ? '偏差値' : '得点'}データがありません。</p>
  }

  const width = 760
  const height = 320
  const padding = { top: 20, right: 20, bottom: 74, left: 52 }
  const chartWidth = width - padding.left - padding.right
  const chartHeight = height - padding.top - padding.bottom
  const valueRange = Math.max(data.yMax - data.yMin, 1)

  const getX = (index) => {
    if (data.filteredEvents.length <= 1) return padding.left + chartWidth / 2
    return padding.left + (chartWidth * index) / (data.filteredEvents.length - 1)
  }

  const getY = (value) => padding.top + ((data.yMax - value) / valueRange) * chartHeight

  const tickValues = Array.from({ length: 5 }, (_, index) => data.yMin + (valueRange * index) / 4)

  return (
    <div className="performanceChartWrap">
      <svg viewBox={`0 0 ${width} ${height}`} className="performanceChart" role="img" aria-label="成績推移グラフ">
        {tickValues.map((tick, index) => {
          const y = getY(tick)
          return (
            <g key={index}>
              <line x1={padding.left} y1={y} x2={width - padding.right} y2={y} className="chartGridLine" />
              <text x={padding.left - 10} y={y + 4} textAnchor="end" className="chartAxisLabel">
                {metric === 'deviation' ? `${Math.round(tick)}` : `${Math.round(tick)}点`}
              </text>
            </g>
          )
        })}

        <line x1={padding.left} y1={padding.top} x2={padding.left} y2={height - padding.bottom} className="axisLine" />
        <line x1={padding.left} y1={height - padding.bottom} x2={width - padding.right} y2={height - padding.bottom} className="axisLine" />

        {data.filteredEvents.map((event, index) => {
          const x = getX(index)
          return (
            <g key={event.id || index}>
              <line x1={x} y1={padding.top} x2={x} y2={height - padding.bottom} className="chartGuideLine" />
              <text x={x} y={height - padding.bottom + 22} textAnchor="middle" className="chartAxisLabel strong">
                {(event.title || getEventTypeLabel(event.type)).slice(0, 10)}
              </text>
              <text x={x} y={height - padding.bottom + 42} textAnchor="middle" className="chartAxisLabel">
                {toDateString(event.targetDate).slice(5).replace('-', '/')}
              </text>
            </g>
          )
        })}

        {data.series.map((series) => {
          const points = series.points.map((point) => `${getX(point.eventIndex)},${getY(point.value)}`).join(' ')
          return (
            <g key={series.subject}>
              {series.points.length >= 2 ? <polyline points={points} fill="none" stroke={series.color} strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" /> : null}
              {series.points.map((point) => (
                <g key={`${series.subject}-${point.eventIndex}`}>
                  <circle cx={getX(point.eventIndex)} cy={getY(point.value)} r="5" fill={series.color} />
                  <text x={getX(point.eventIndex)} y={getY(point.value) - 10} textAnchor="middle" className="chartPointLabel">
                    {metric === 'deviation' ? point.value : `${point.value}`}
                  </text>
                </g>
              ))}
            </g>
          )
        })}
      </svg>

      <div className="performanceLegend">
        {data.series.map((series) => (
          <span key={series.subject}>
            <i style={{ background: series.color }} />
            {series.subject}
          </span>
        ))}
      </div>
    </div>
  )
}

const ChartBars = ({ items }) => {
  if (!items.length) return <p className="muted">まだグラフに出せる記録がありません。</p>

  const safeMax = Math.max(...items.map((item) => Math.abs(item.value || 0)), 1)

  return (
    <div className="chartBars">
      {items.map((item) => {
        const height = Math.max(6, Math.round((Math.abs(item.value) / safeMax) * 120))
        return (
          <div className="chartBarItem" key={item.date}>
            <div className={`chartBar ${item.value < 0 ? 'negative' : ''}`} style={{ height }} />
            <span className="chartBarValue">{item.value}</span>
            <span className="chartBarLabel">{item.date.slice(5)}</span>
          </div>
        )
      })}
    </div>
  )
}

const LineChart = ({ items, total }) => {
  if (!items.length) return <p className="muted">まだグラフに出せる記録がありません。</p>

  const width = 320
  const height = 160
  const padding = 20
  const maxY = Math.max(total || 0, ...items.map((item) => Math.max(item.planned, item.actual)), 1)

  const createPoints = (field) =>
    items
      .map((item, index) => {
        const x = padding + ((width - padding * 2) * index) / Math.max(items.length - 1, 1)
        const y = height - padding - ((height - padding * 2) * item[field]) / maxY
        return `${x},${y}`
      })
      .join(' ')

  return (
    <div className="lineChartWrap">
      <svg viewBox={`0 0 ${width} ${height}`} className="lineChart" role="img" aria-label="予定と実績の推移">
        <line x1={padding} y1={height - padding} x2={width - padding} y2={height - padding} className="axisLine" />
        <line x1={padding} y1={padding} x2={padding} y2={height - padding} className="axisLine" />
        <polyline points={createPoints('planned')} className="plannedLine" />
        <polyline points={createPoints('actual')} className="actualLine" />
      </svg>
      <div className="chartLegend">
        <span>
          <i className="plannedDot" />予定
        </span>
        <span>
          <i className="actualDot" />実績
        </span>
      </div>
    </div>
  )
}

const UnitGrid = ({ totalUnits, completedSet, excludedSet, unitType }) => {
  const cells = []

  for (let unit = 1; unit <= totalUnits; unit += 1) {
    let status = 'pending'
    if (excludedSet.has(unit)) status = 'excluded'
    else if (completedSet.has(unit)) status = 'done'

    cells.push(
      <div className={`pageCell ${status}`} key={unit} title={`${getUnitName(unitType)} ${unit}`}>
        {unit}
      </div>,
    )
  }

  return <div className="pageGrid">{cells}</div>
}

const initialForm = {
  title: '',
  subject: SUBJECT_OPTIONS[0],
  unitType: 'page',
  totalUnits: '',
  startDate: todayKey(),
  targetDate: '',
  excludedRangesText: '',
  hasChapters: false,
  chapterCount: '',
  chapterBreaks: [],
  memo: '',
}

const initialEventForm = {
  type: 'regular',
  title: '',
  regularTemplate: '',
  targetDate: todayKey(),
  university: '',
  department: '',
  note: '',
}

const initialResultForm = {
  id: '',
  subjectCategory: '',
  subjectDetail: SUBJECT_DETAIL_NONE,
  customSubjectName: '',
  score: '',
  maxScore: '100',
  deviation: '',
}

function StudyTracker({ activeStudent, countdownCards = [], eventsLoading = false }) {
  const [books, setBooks] = useState([])
  const [selectedBookId, setSelectedBookId] = useState('')
  const [selectedCycleId, setSelectedCycleId] = useState('')
  const [formMode, setFormMode] = useState('create')
  const [bookForm, setBookForm] = useState(initialForm)
  const [message, setMessage] = useState('読み込み中...')
  const [saving, setSaving] = useState(false)
  const [rangeDate, setRangeDate] = useState(todayKey())
  const [completeRangesText, setCompleteRangesText] = useState('')
  const [undoRangesText, setUndoRangesText] = useState('')
  const [rangeMemo, setRangeMemo] = useState('')

  const textbooksRef = useMemo(() => {
    if (!activeStudent?.uid) return null
    return collection(db, 'students', activeStudent.uid, 'textbooks')
  }, [activeStudent?.uid])

  const bookDocRef = (bookId) => doc(db, 'students', activeStudent.uid, 'textbooks', bookId)

  useEffect(() => {
    if (!textbooksRef) {
      setBooks([])
      setSelectedBookId('')
      setSelectedCycleId('')
      setMessage('担当する生徒を選ぶと、その生徒の進捗が表示されます。')
      return undefined
    }

    const unsubscribe = onSnapshot(
      textbooksRef,
      (snapshot) => {
        const nextBooks = snapshot.docs
          .map((snapshotDoc) => ({
            id: snapshotDoc.id,
            ...snapshotDoc.data(),
          }))
          .sort((a, b) => getBookSortValue(b) - getBookSortValue(a))

        setBooks(nextBooks)
        setMessage(`${activeStudent?.displayName || '生徒'}のデータを同期中です。別の端末の更新も自動で反映されます。`)

        if (!selectedBookId && nextBooks.length > 0) {
          setSelectedBookId(nextBooks[0].id)
        }

        if (selectedBookId && !nextBooks.some((book) => book.id === selectedBookId)) {
          setSelectedBookId(nextBooks[0]?.id || '')
        }
      },
      (error) => {
        console.error(error)
        setMessage('Firestore の読み込みに失敗しました。')
      },
    )

    return () => unsubscribe()
  }, [selectedBookId, textbooksRef, activeStudent?.displayName])

  const selectedBook = useMemo(
    () => books.find((book) => book.id === selectedBookId) || books[0] || null,
    [books, selectedBookId],
  )

  useEffect(() => {
    if (!selectedBook) {
      setSelectedCycleId('')
      return
    }

    const cycles = selectedBook.cycles || []
    if (!cycles.some((cycle) => cycle.id === selectedCycleId)) {
      setSelectedCycleId(cycles[0]?.id || '')
    }
  }, [selectedBook, selectedCycleId])

  const stats = useMemo(() => getBookStats(selectedBook, selectedCycleId), [selectedBook, selectedCycleId])

  const groupedBooks = useMemo(() => {
    const groups = [...SUBJECT_OPTIONS, '未設定'].map((subject) => ({
      subject,
      books: books.filter((book) => normalizeSubject(book.subject) === subject),
    }))

    return groups.filter((group) => group.books.length > 0)
  }, [books])

  const chapterPreviewRows = useMemo(
    () => buildChapterPreviewRows(Number(bookForm.totalUnits || 0), bookForm.chapterCount, bookForm.chapterBreaks),
    [bookForm.totalUnits, bookForm.chapterCount, bookForm.chapterBreaks],
  )

  const loadBookToForm = (book) => {
    const chapters = normalizeChapters(book)
    setFormMode('edit')
    setBookForm({
      title: book.title || '',
      subject: SUBJECT_OPTIONS.includes(book.subject) ? book.subject : SUBJECT_OPTIONS[0],
      unitType: getUnitType(book),
      totalUnits: String(getTotalUnits(book) || ''),
      startDate: toDateString(book.startDate || todayKey()),
      targetDate: toDateString(book.targetDate || ''),
      excludedRangesText: rangesToText(book.excludedRanges || []),
      hasChapters: chapters.length > 0,
      chapterCount: chapters.length > 0 ? String(chapters.length) : '',
      chapterBreaks: chapters.length > 1 ? chapters.slice(0, -1).map((chapter) => String(chapter.endUnit)) : [],
      memo: book.memo || '',
    })
  }

  const resetForm = () => {
    setFormMode('create')
    setBookForm(initialForm)
  }

  const handleFormChange = (field, value) => {
    setBookForm((current) => ({
      ...current,
      [field]: value,
    }))
  }

  const updateChapterCount = (value) => {
    const count = Math.max(0, Math.floor(Number(value) || 0))
    const neededBreaks = Math.max(0, count - 1)

    setBookForm((current) => ({
      ...current,
      chapterCount: value,
      chapterBreaks: Array.from({ length: neededBreaks }, (_, index) => current.chapterBreaks[index] || ''),
    }))
  }

  const updateChapterBreak = (index, value) => {
    setBookForm((current) => ({
      ...current,
      chapterBreaks: current.chapterBreaks.map((item, itemIndex) => (itemIndex === index ? value : item)),
    }))
  }

  const saveBook = async () => {
    if (!textbooksRef) {
      setMessage('先に生徒を選んでください。')
      return
    }

    const title = bookForm.title.trim()
    const subject = SUBJECT_OPTIONS.includes(bookForm.subject) ? bookForm.subject : SUBJECT_OPTIONS[0]
    const unitType = getUnitType(bookForm.unitType)
    const totalUnits = Number(bookForm.totalUnits)

    if (!title) {
      setMessage('参考書名を入力してください。')
      return
    }

    if (!Number.isFinite(totalUnits) || totalUnits <= 0) {
      setMessage(`${getUnitLabel(unitType)}を正しく入力してください。`)
      return
    }

    const excludedRanges = parseRangeText(bookForm.excludedRangesText, totalUnits)

    let chapters = []
    if (bookForm.hasChapters) {
      const chapterResult = buildChaptersFromBreaks(totalUnits, bookForm.chapterCount, bookForm.chapterBreaks, unitType)
      if (chapterResult.error) {
        setMessage(chapterResult.error)
        return
      }
      chapters = chapterResult.chapters
    }

    const payload = {
      title,
      subject,
      unitType,
      totalUnits,
      startDate: toDateString(bookForm.startDate || todayKey()),
      targetDate: toDateString(bookForm.targetDate || todayKey()),
      excludedRanges,
      chapters,
      memo: bookForm.memo.trim(),
      updatedAt: serverTimestamp(),
    }

    setSaving(true)

    try {
      if (formMode === 'edit' && selectedBook) {
        await updateDoc(bookDocRef(selectedBook.id), payload)
        setMessage('参考書情報を更新しました。')
      } else {
        const firstCycle = {
          id: createId(),
          name: '1周目',
          startedAt: toDateString(bookForm.startDate || todayKey()),
          logs: [],
          createdAtMs: Date.now(),
        }

        const created = await addDoc(textbooksRef, {
          ...payload,
          cycles: [firstCycle],
          createdAt: serverTimestamp(),
        })

        setSelectedBookId(created.id)
        setSelectedCycleId(firstCycle.id)
        setMessage('参考書を追加しました。')
      }

      resetForm()
    } catch (error) {
      console.error(error)
      setMessage('参考書の保存に失敗しました。')
    } finally {
      setSaving(false)
    }
  }

  const deleteSelectedBook = async () => {
    if (!selectedBook) return
    const ok = window.confirm(`「${selectedBook.title}」を削除しますか？`)
    if (!ok) return

    try {
      await deleteDoc(bookDocRef(selectedBook.id))
      setMessage('参考書を削除しました。')
      resetForm()
    } catch (error) {
      console.error(error)
      setMessage('参考書の削除に失敗しました。')
    }
  }

  const appendLogs = async (type) => {
    if (!selectedBook || !stats) return

    const sourceText = type === 'complete' ? completeRangesText : undoRangesText
    const ranges = parseRangeText(sourceText, getTotalUnits(selectedBook))

    if (!ranges.length) {
      setMessage(type === 'complete' ? `完了${stats.unitLabel}範囲を入力してください。` : `未完了に戻す${stats.unitLabel}範囲を入力してください。`)
      return
    }

    const cycles = Array.isArray(selectedBook.cycles) ? [...selectedBook.cycles] : []
    const cycleIndex = cycles.findIndex((cycle) => cycle.id === stats.selectedCycle.id)
    if (cycleIndex === -1) return

    const nextLogs = [...(cycles[cycleIndex].logs || [])]
    ranges.forEach((range) => {
      nextLogs.push({
        id: createId(),
        type,
        date: rangeDate || todayKey(),
        startUnit: range.start,
        endUnit: range.end,
        memo: rangeMemo.trim(),
        createdAtMs: Date.now() + Math.floor(Math.random() * 1000),
      })
    })

    cycles[cycleIndex] = {
      ...cycles[cycleIndex],
      logs: nextLogs,
    }

    try {
      await updateDoc(bookDocRef(selectedBook.id), {
        cycles,
        updatedAt: serverTimestamp(),
      })
      setMessage(type === 'complete' ? '完了範囲を記録しました。' : '未完了に戻しました。')
      setRangeMemo('')
      if (type === 'complete') {
        setCompleteRangesText('')
      } else {
        setUndoRangesText('')
      }
    } catch (error) {
      console.error(error)
      setMessage('進捗の更新に失敗しました。')
    }
  }

  const removeLog = async (logId) => {
    if (!selectedBook || !stats) return
    const ok = window.confirm('この記録を削除しますか？')
    if (!ok) return

    const cycles = Array.isArray(selectedBook.cycles) ? [...selectedBook.cycles] : []
    const cycleIndex = cycles.findIndex((cycle) => cycle.id === stats.selectedCycle.id)
    if (cycleIndex === -1) return

    cycles[cycleIndex] = {
      ...cycles[cycleIndex],
      logs: (cycles[cycleIndex].logs || []).filter((log) => log.id !== logId),
    }

    try {
      await updateDoc(bookDocRef(selectedBook.id), {
        cycles,
        updatedAt: serverTimestamp(),
      })
      setMessage('記録を削除しました。')
    } catch (error) {
      console.error(error)
      setMessage('記録の削除に失敗しました。')
    }
  }

  const addNextCycle = async () => {
    if (!selectedBook) return

    const cycles = Array.isArray(selectedBook.cycles) ? [...selectedBook.cycles] : []
    const nextCycle = {
      id: createId(),
      name: `${cycles.length + 1}周目`,
      startedAt: todayKey(),
      logs: [],
      createdAtMs: Date.now(),
    }

    try {
      await updateDoc(bookDocRef(selectedBook.id), {
        cycles: [...cycles, nextCycle],
        updatedAt: serverTimestamp(),
      })
      setSelectedCycleId(nextCycle.id)
      setMessage(`${nextCycle.name}を追加しました。`)
    } catch (error) {
      console.error(error)
      setMessage('周回の追加に失敗しました。')
    }
  }

  const logsDescending = useMemo(() => {
    if (!stats) return []
    return [...(stats.selectedCycle.logs || [])].sort((a, b) => Number(b.createdAtMs || 0) - Number(a.createdAtMs || 0))
  }, [stats])

  const selectedBookCycles = selectedBook?.cycles || []
  const currentUnitShort = stats?.unitShort || getUnitShort(bookForm.unitType)

  return (
    <div className="appShell">
      <header className="topHeader">
        <div>
          <p className="eyebrow">React + Firebase Auth + Firestore</p>
          <h1>参考書進捗アプリ</h1>
          <p className="subtitle">{activeStudent ? `${activeStudent.displayName} の進捗を表示中` : '担当する生徒を選ぶと進捗が表示されます。'}</p>
        </div>
        <div className="statusBox">{message}</div>
      </header>

      {activeStudent ? (
        <section className="panel countdownPanel">
          <div className="panelHeader">
            <div>
              <h2>試験までの日数</h2>
              <p className="muted">一番よく見る進捗画面の近くに、次の模試や本番までの残り日数を表示しています。</p>
            </div>
          </div>
          <CountdownCards cards={countdownCards} loading={eventsLoading} />
        </section>
      ) : null}

      {!activeStudent ? (
        <section className="panel">
          <div className="panelHeader">
            <div>
              <h2>生徒を選択してください</h2>
              <p className="muted">管理者は上の生徒タブを押すと、その生徒の教材だけが表示されます。</p>
            </div>
          </div>
        </section>
      ) : null}

      <section className="panel formPanel">
        <div className="panelHeader">
          <div>
            <h2>{formMode === 'edit' ? '参考書を編集' : '参考書を追加'}</h2>
            <p className="muted">科目は選択式にし、章は自動で第1章から作れるようにしています。</p>
          </div>
          {formMode === 'edit' ? (
            <button className="ghostButton" onClick={resetForm} type="button">
              新規追加に戻す
            </button>
          ) : null}
        </div>

        <div className="formGrid">
          <label>
            <span>参考書名</span>
            <input value={bookForm.title} onChange={(e) => handleFormChange('title', e.target.value)} placeholder="青チャート 数学I+A" />
          </label>

          <label>
            <span>科目</span>
            <select value={bookForm.subject} onChange={(e) => handleFormChange('subject', e.target.value)}>
              {SUBJECT_OPTIONS.map((subject) => (
                <option key={subject} value={subject}>
                  {subject}
                </option>
              ))}
            </select>
          </label>

          <label>
            <span>管理単位</span>
            <select value={bookForm.unitType} onChange={(e) => handleFormChange('unitType', e.target.value)}>
              <option value="page">ページ</option>
              <option value="lesson">講数</option>
            </select>
          </label>

          <label>
            <span>総{getUnitLabel(bookForm.unitType)}</span>
            <input
              value={bookForm.totalUnits}
              onChange={(e) => handleFormChange('totalUnits', e.target.value)}
              inputMode="numeric"
              placeholder={bookForm.unitType === 'lesson' ? '12' : '220'}
            />
          </label>

          <label>
            <span>開始日</span>
            <input type="date" value={bookForm.startDate} onChange={(e) => handleFormChange('startDate', e.target.value)} />
          </label>

          <label>
            <span>終了予定日</span>
            <input type="date" value={bookForm.targetDate} onChange={(e) => handleFormChange('targetDate', e.target.value)} />
          </label>

          <label className="checkboxLabel">
            <input
              checked={bookForm.hasChapters}
              onChange={(e) => handleFormChange('hasChapters', e.target.checked)}
              type="checkbox"
            />
            <span>章の進捗も使う</span>
          </label>

          <label className="fullWidth">
            <span>対象外範囲</span>
            <textarea
              value={bookForm.excludedRangesText}
              onChange={(e) => handleFormChange('excludedRangesText', e.target.value)}
              placeholder={bookForm.unitType === 'lesson' ? '11-12' : '1-4, 215-220'}
              rows={3}
            />
          </label>

          {bookForm.hasChapters ? (
            <div className="fullWidth chapterBuilder">
              <div className="chapterBuilderHeader">
                <div>
                  <strong>章の区切りを入力</strong>
                  <p className="muted">章名は自動で第1章から作成されます。最後の章は総{getUnitLabel(bookForm.unitType)}まで自動で入ります。</p>
                </div>
                <label className="chapterCountField">
                  <span>章数</span>
                  <input value={bookForm.chapterCount} onChange={(e) => updateChapterCount(e.target.value)} inputMode="numeric" placeholder="5" />
                </label>
              </div>

              {chapterPreviewRows.length > 0 ? (
                <div className="chapterRows">
                  {chapterPreviewRows.map((row) => (
                    <div className="chapterRow" key={row.name}>
                      <strong>{row.name}</strong>
                      <span className="chapterRangePreview">
                        {row.startDisplay} 〜
                      </span>
                      {row.isLast ? (
                        <input value={row.endDisplay} readOnly />
                      ) : (
                        <input
                          value={bookForm.chapterBreaks[row.index] || ''}
                          onChange={(e) => updateChapterBreak(row.index, e.target.value)}
                          inputMode="numeric"
                          placeholder="ここで区切る"
                        />
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="muted">章数を入れると、第1章からまとめて作成できます。</p>
              )}
            </div>
          ) : null}

          <label className="fullWidth">
            <span>メモ</span>
            <textarea value={bookForm.memo} onChange={(e) => handleFormChange('memo', e.target.value)} rows={3} placeholder="使い方や補足をメモできます。" />
          </label>
        </div>

        <div className="buttonRow">
          <button className="primaryButton" disabled={saving} onClick={saveBook} type="button">
            {formMode === 'edit' ? '更新する' : '追加する'}
          </button>
          {selectedBook ? (
            <button className="dangerButton" onClick={deleteSelectedBook} type="button">
              選択中の参考書を削除
            </button>
          ) : null}
        </div>
      </section>

      <section className="panel">
        <div className="panelHeader">
          <div>
            <h2>参考書一覧</h2>
            <p className="muted">科目ごとに分かれているので、本が増えても横に長くなりません。</p>
          </div>
        </div>

        {books.length === 0 ? (
          <p className="muted">まだ参考書がありません。上のフォームから追加してください。</p>
        ) : (
          <div className="subjectShelf">
            {groupedBooks.map((group) => (
              <section className="subjectSection" key={group.subject}>
                <div className="subjectSectionHeader">
                  <h3>{group.subject}</h3>
                  <span>{group.books.length}冊</span>
                </div>
                <div className="bookGrid">
                  {group.books.map((book) => {
                    const firstCycleId = book.cycles?.[0]?.id || ''
                    const bookStats = getBookStats(book, selectedBookId === book.id ? selectedCycleId : firstCycleId)
                    return (
                      <button
                        className={`bookCard ${selectedBook?.id === book.id ? 'selected' : ''}`}
                        key={book.id}
                        onClick={() => setSelectedBookId(book.id)}
                        type="button"
                      >
                        <div className="bookCardTop">
                          <strong>{book.title}</strong>
                          <span>
                            {normalizeSubject(book.subject)} / {bookStats?.unitType === 'lesson' ? '講数管理' : 'ページ管理'}
                          </span>
                        </div>
                        <div className="smallProgress">
                          <div className="smallProgressBar" style={{ width: `${bookStats?.progressPercent || 0}%` }} />
                        </div>
                        <div className="bookCardMeta">
                          <span>{bookStats?.progressPercent || 0}%</span>
                          <span>
                            残り {bookStats?.remainingCount || 0}
                            {bookStats?.unitShort || 'p'}
                          </span>
                        </div>
                      </button>
                    )
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </section>

      {selectedBook && stats ? (
        <>
          <section className="panel detailHeaderPanel">
            <div className="panelHeader detailHeader">
              <div>
                <p className="eyebrow">選択中の参考書</p>
                <h2>{selectedBook.title}</h2>
                <p className="muted">
                  {normalizeSubject(selectedBook.subject)} / 開始 {toDateString(selectedBook.startDate)} / 目標 {toDateString(selectedBook.targetDate)} / {stats.unitType === 'lesson' ? '講数管理' : 'ページ管理'}
                </p>
              </div>
              <button className="ghostButton" onClick={() => loadBookToForm(selectedBook)} type="button">
                この本を編集
              </button>
            </div>

            <div className="cycleTabs">
              {selectedBookCycles.map((cycle) => (
                <button
                  className={`cycleTab ${cycle.id === stats.selectedCycle.id ? 'active' : ''}`}
                  key={cycle.id}
                  onClick={() => setSelectedCycleId(cycle.id)}
                  type="button"
                >
                  {cycle.name}
                </button>
              ))}
              <button className="ghostButton small" onClick={addNextCycle} type="button">
                次の周回を追加
              </button>
            </div>

            <div className="summaryGrid">
              <div className="summaryCard accentBlue">
                <span>総量ベース進捗</span>
                <strong>{stats.progressPercent}%</strong>
                <p>
                  {stats.completedCount} / {stats.totalValidUnits} {stats.unitLabel}
                </p>
              </div>
              <div className="summaryCard accentGreen">
                <span>1日あたり必要量</span>
                <strong>
                  {stats.unitsPerDayNeeded}
                  {stats.unitShort}
                </strong>
                <p>期限までに終えるための目安</p>
              </div>
              <div className="summaryCard accentOrange">
                <span>今日追いつく量</span>
                <strong>
                  {stats.catchUpUnitsToday}
                  {stats.unitShort}
                </strong>
                <p>0なら予定ペース以上です</p>
              </div>
              <div className="summaryCard accentPurple">
                <span>予定との差</span>
                <strong>
                  {stats.paceGap >= 0 ? '+' : ''}
                  {stats.paceGap}
                  {stats.unitShort}
                </strong>
                <p>プラスなら前倒しです</p>
              </div>
            </div>

            <div className="bigProgressWrap">
              <div className="bigProgressLabel">
                <span>全体進捗</span>
                <span>{stats.progressPercent}%</span>
              </div>
              <div className="bigProgressTrack">
                <div className="bigProgressBar" style={{ width: `${stats.progressPercent}%` }} />
              </div>
            </div>
          </section>

          <section className="panel twoColumn">
            <div>
              <div className="panelHeader">
                <div>
                  <h2>進捗を記録</h2>
                  <p className="muted">複数範囲は「1-5, 8-10」のように入力します。</p>
                </div>
              </div>

              <div className="formGrid compact">
                <label>
                  <span>記録日</span>
                  <input type="date" value={rangeDate} onChange={(e) => setRangeDate(e.target.value)} />
                </label>
                <label className="fullWidth">
                  <span>メモ</span>
                  <input value={rangeMemo} onChange={(e) => setRangeMemo(e.target.value)} placeholder="例: 学校の自習で進めた" />
                </label>
                <label className="fullWidth">
                  <span>完了{stats.unitLabel}範囲</span>
                  <textarea value={completeRangesText} onChange={(e) => setCompleteRangesText(e.target.value)} rows={3} placeholder="12-18, 20-22" />
                </label>
                <label className="fullWidth">
                  <span>未完了に戻す範囲</span>
                  <textarea value={undoRangesText} onChange={(e) => setUndoRangesText(e.target.value)} rows={3} placeholder="12-13" />
                </label>
              </div>

              <div className="buttonRow wrapTop">
                <button className="primaryButton" onClick={() => appendLogs('complete')} type="button">
                  完了として記録
                </button>
                <button className="warningButton" onClick={() => appendLogs('undo')} type="button">
                  未完了に戻す
                </button>
              </div>
            </div>

            <div>
              <div className="panelHeader">
                <div>
                  <h2>完了 / 未完了の確認</h2>
                  <p className="muted">対象外は灰色で表示されます。</p>
                </div>
              </div>

              <div className="rangeSummary">
                <div>
                  <span>未完了{stats.unitLabel}</span>
                  <strong>{rangesToText(mergeRanges(stats.remainingUnits.map((unit) => ({ start: unit, end: unit })))) || 'なし'}</strong>
                </div>
                <div>
                  <span>対象外範囲</span>
                  <strong>{rangesToText(selectedBook.excludedRanges || []) || 'なし'}</strong>
                </div>
              </div>
            </div>
          </section>

          {stats.chapters.length > 0 ? (
            <section className="panel">
              <div className="panelHeader">
                <div>
                  <h2>章ごとの進捗</h2>
                  <p className="muted">章がある参考書だけ表示されます。</p>
                </div>
              </div>

              <div className="chapterList">
                {stats.chapters.map((chapter) => (
                  <div className="chapterCard" key={chapter.id}>
                    <div className="chapterHeader">
                      <strong>{chapter.name}</strong>
                      <span>{chapter.chapterPercent}%</span>
                    </div>
                    <div className="smallProgress">
                      <div className="smallProgressBar" style={{ width: `${chapter.chapterPercent}%` }} />
                    </div>
                    <p>
                      {chapter.chapterCompleted} / {chapter.chapterTotal} {stats.unitLabel}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          <section className="panel twoColumn chartsSection">
            <div>
              <div className="panelHeader">
                <div>
                  <h2>日別グラフ</h2>
                  <p className="muted">その日に進んだ{stats.unitLabel}数です。未完了に戻した日はマイナスで表示されます。</p>
                </div>
              </div>
              <ChartBars items={stats.dailyChart.slice(-14)} />
            </div>

            <div>
              <div className="panelHeader">
                <div>
                  <h2>予定対実績グラフ</h2>
                  <p className="muted">期限までの計画に対して、どこまで進んでいるかが分かります。</p>
                </div>
              </div>
              <LineChart items={stats.paceChart} total={stats.totalValidUnits} />
            </div>
          </section>

          <section className="panel">
            <div className="panelHeader">
              <div>
                <h2>{stats.unitLabel}一覧</h2>
                <p className="muted">青: 完了 / うすい黄: 未完了 / 灰: 対象外</p>
              </div>
            </div>
            <UnitGrid completedSet={stats.completedSet} excludedSet={stats.excludedSet} totalUnits={stats.totalUnits} unitType={stats.unitType} />
          </section>

          <section className="panel twoColumn">
            <div>
              <div className="panelHeader">
                <div>
                  <h2>記録履歴</h2>
                  <p className="muted">新しい順に表示しています。</p>
                </div>
              </div>

              {logsDescending.length === 0 ? (
                <p className="muted">まだ記録がありません。</p>
              ) : (
                <div className="logList">
                  {logsDescending.map((log) => {
                    const startUnit = getLogStart(log)
                    const endUnit = getLogEnd(log)
                    return (
                      <div className={`logCard ${log.type === 'undo' ? 'undo' : ''}`} key={log.id}>
                        <div className="logTop">
                          <strong>{log.type === 'undo' ? '未完了に戻した' : '完了にした'}</strong>
                          <span>{toDateString(log.date)}</span>
                        </div>
                        <p>
                          {startUnit === endUnit ? `${startUnit}${currentUnitShort}` : `${startUnit}-${endUnit}${currentUnitShort}`}
                        </p>
                        {log.memo ? <p className="muted">メモ: {log.memo}</p> : null}
                        <button className="ghostButton small" onClick={() => removeLog(log.id)} type="button">
                          この記録を削除
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            <div>
              <div className="panelHeader">
                <div>
                  <h2>参考書メモ</h2>
                  <p className="muted">基本情報の編集から更新できます。</p>
                </div>
              </div>
              <div className="memoCard">{selectedBook.memo || 'メモはまだありません。'}</div>
            </div>
          </section>
        </>
      ) : null}
    </div>
  )
}


function DashboardHome({ activeStudent, events, eventsLoading, countdownCards, onOpenEvents, onOpenProgress }) {
  const nextOverallEvent = useMemo(() => getNearestEvent(events), [events])
  const upcomingCount = useMemo(() => sortEvents(events).filter((event) => {
    const diff = getDaysUntilDate(event?.targetDate)
    return diff !== null && diff >= 0
  }).length, [events])

  return (
    <div className="appShell">
      <header className="topHeader">
        <div>
          <p className="eyebrow">Dashboard</p>
          <h1>学習ダッシュボード</h1>
          <p className="subtitle">{activeStudent ? `${activeStudent.displayName} の進捗と試験日程をまとめて確認できます。` : '生徒を選ぶとダッシュボードが表示されます。'}</p>
        </div>
      </header>

      {!activeStudent ? (
        <section className="panel">
          <div className="panelHeader">
            <div>
              <h2>生徒を選択してください</h2>
              <p className="muted">管理者は上の生徒タブから確認したい生徒を選べます。</p>
            </div>
          </div>
        </section>
      ) : (
        <>
          <section className="panel dashboardHero">
            <div className="heroMainCard">
              <p className="heroLabel">いちばん近い試験</p>
              <h2>{nextOverallEvent ? getEventHeadline(nextOverallEvent) : 'まだ試験日程がありません'}</h2>
              <p className="muted">{nextOverallEvent ? getEventMetaText(nextOverallEvent) : '試験日程から模試や本番日を追加すると、ここに自動で表示されます。'}</p>
              <div className="heroCountdown">{nextOverallEvent ? getCountdownText(nextOverallEvent.targetDate) : '未登録'}</div>
            </div>

            <div className="heroSideCard">
              <strong>今の状況</strong>
              <ul className="heroInfoList">
                <li>登録済み試験: {events.length}件</li>
                <li>これからの試験: {upcomingCount}件</li>
                <li>自由追加試験も保存できます</li>
              </ul>
              <div className="buttonRow">
                <button className="primaryButton" onClick={onOpenProgress} type="button">
                  参考書進捗を見る
                </button>
                <button className="ghostButton" onClick={onOpenEvents} type="button">
                  試験日程を編集
                </button>
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panelHeader">
              <div>
                <h2>主要な日程</h2>
                <p className="muted">次の模試・共通テスト・2次試験までの日数です。</p>
              </div>
            </div>
            <CountdownCards cards={countdownCards} loading={eventsLoading} />
          </section>

          <section className="panel">
            <div className="panelHeader">
              <div>
                <h2>使い方</h2>
                <p className="muted">ダッシュボードでは全体像を確認し、細かい更新は左メニューから移動して行います。</p>
              </div>
            </div>
            <div className="dashboardTips">
              <div className="tipCard">
                <strong>参考書進捗</strong>
                <p>ページ数や講数の進み具合、周回、日別グラフを確認できます。</p>
              </div>
              <div className="tipCard">
                <strong>試験日程</strong>
                <p>模試、共通テスト、2次試験、自由追加イベントを生徒ごとに分けて保存できます。</p>
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  )
}


function EventManager({ activeStudent, events, eventsLoading }) {
  const [formMode, setFormMode] = useState('create')
  const [eventForm, setEventForm] = useState(initialEventForm)
  const [message, setMessage] = useState('試験日程を入力すると、ダッシュボードと進捗画面に残り日数が出ます。')
  const [saving, setSaving] = useState(false)
  const [scoreMetric, setScoreMetric] = useState('score')
  const [scoreTypeFilter, setScoreTypeFilter] = useState('regular')
  const [scoreSubject, setScoreSubject] = useState('all')
  const [resultTargetEventId, setResultTargetEventId] = useState('')
  const [resultForm, setResultForm] = useState(initialResultForm)
  const [resultSaving, setResultSaving] = useState(false)

  const eventsRef = useMemo(() => {
    if (!activeStudent?.uid) return null
    return collection(db, 'students', activeStudent.uid, 'events')
  }, [activeStudent?.uid])

  const sortedEvents = useMemo(() => sortEvents(events), [events])
  const upcomingEvents = useMemo(() => sortedEvents.filter((event) => {
    const diff = getDaysUntilDate(event?.targetDate)
    return diff !== null && diff >= 0
  }), [sortedEvents])
  const pastEvents = useMemo(() => sortedEvents.filter((event) => {
    const diff = getDaysUntilDate(event?.targetDate)
    return diff !== null && diff < 0
  }), [sortedEvents])

  const scoreTypeOptions = useMemo(() => [{ value: 'all', label: '全試験' }, ...EVENT_TYPE_OPTIONS], [])

  const performanceData = useMemo(
    () => buildPerformanceChartData(events, { metric: scoreMetric, subjectFilter: scoreSubject, typeFilter: scoreTypeFilter }),
    [events, scoreMetric, scoreSubject, scoreTypeFilter],
  )

  const latestEvents = useMemo(
    () => [...sortedEvents].sort((a, b) => String(b?.targetDate || '').localeCompare(String(a?.targetDate || '')) || getTimestampMs(b?.createdAt) - getTimestampMs(a?.createdAt)),
    [sortedEvents],
  )

  const selectedResultEvent = useMemo(
    () => sortedEvents.find((event) => event.id === resultTargetEventId) || null,
    [sortedEvents, resultTargetEventId],
  )

  const selectedEventResults = useMemo(
    () => (selectedResultEvent ? normalizeEventResults(selectedResultEvent) : []),
    [selectedResultEvent],
  )

  const selectedEventSummary = useMemo(
    () => (selectedResultEvent ? getEventResultSummary(selectedResultEvent) : { count: 0, totalScore: 0, totalMax: 0, averageDeviation: null }),
    [selectedResultEvent],
  )

  useEffect(() => {
    setFormMode('create')
    setEventForm(initialEventForm)
    setResultForm(initialResultForm)
    setResultTargetEventId('')
    setScoreMetric('score')
    setScoreTypeFilter('regular')
    setScoreSubject('all')
    setMessage('試験日程を入力すると、ダッシュボードと進捗画面に残り日数が出ます。')
  }, [activeStudent?.uid])

  useEffect(() => {
    if (!latestEvents.length) {
      setResultTargetEventId('')
      return
    }

    if (!resultTargetEventId || !latestEvents.some((event) => event.id === resultTargetEventId)) {
      setResultTargetEventId(latestEvents[0].id)
      setResultForm(initialResultForm)
    }
  }, [latestEvents, resultTargetEventId])

  useEffect(() => {
    if (scoreSubject !== 'all' && !performanceData.availableSubjects.includes(scoreSubject)) {
      setScoreSubject('all')
    }
  }, [performanceData.availableSubjects, scoreSubject])

  const resetEventForm = () => {
    setFormMode('create')
    setEventForm(initialEventForm)
  }

  const resetResultForm = () => {
    setResultForm(initialResultForm)
  }

  const handleEventFormChange = (field, value) => {
    setEventForm((current) => ({
      ...current,
      [field]: value,
    }))
  }

  const handleRegularTemplateChange = (template) => {
    setEventForm((current) => ({
      ...current,
      regularTemplate: template,
      title: template || current.title,
    }))
  }

  const handleResultCategoryChange = (nextCategory) => {
    setResultForm((current) => ({
      ...current,
      subjectCategory: nextCategory,
      subjectDetail: SUBJECT_DETAIL_NONE,
      customSubjectName: nextCategory === 'その他' ? current.customSubjectName : '',
    }))
  }

  const handleTypeChange = (nextType) => {
    setEventForm((current) => {
      const normalizedType = normalizeEventType(nextType)
      const currentDefaultTitle = getDefaultEventTitle(current.type)
      const shouldReplaceTitle = !current.title.trim() || current.title === currentDefaultTitle || isRegularTestTitle(current.title)
      const nextTitle = shouldReplaceTitle
        ? normalizedType === 'regular'
          ? current.regularTemplate || REGULAR_TEST_TEMPLATES[0]
          : getDefaultEventTitle(normalizedType)
        : current.title

      return {
        ...current,
        type: normalizedType,
        title: nextTitle,
        regularTemplate: normalizedType === 'regular' ? current.regularTemplate || getRegularTemplateValue(nextTitle) || REGULAR_TEST_TEMPLATES[0] : '',
        university: normalizedType === 'secondary' ? current.university : '',
        department: normalizedType === 'secondary' ? current.department : '',
      }
    })
  }

  const eventDocRef = (eventId) => doc(db, 'students', activeStudent.uid, 'events', eventId)

  const saveEvent = async () => {
    if (!eventsRef) {
      setMessage('先に生徒を選んでください。')
      return
    }

    const normalizedType = normalizeEventType(eventForm.type)
    const title = (eventForm.title || getDefaultEventTitle(normalizedType)).trim()

    if (!title) {
      setMessage('試験名を入力してください。')
      return
    }

    if (!toDateString(eventForm.targetDate)) {
      setMessage('日付を入力してください。')
      return
    }

    const payload = {
      type: normalizedType,
      title,
      regularTemplate: normalizedType === 'regular' ? getRegularTemplateValue(eventForm.regularTemplate || title) : '',
      targetDate: toDateString(eventForm.targetDate),
      university: normalizedType === 'secondary' ? eventForm.university.trim() : '',
      department: normalizedType === 'secondary' ? eventForm.department.trim() : '',
      note: eventForm.note.trim(),
      updatedAt: serverTimestamp(),
    }

    setSaving(true)
    try {
      if (formMode === 'edit' && eventForm.id) {
        await updateDoc(eventDocRef(eventForm.id), payload)
        setMessage('試験日程を更新しました。')
      } else {
        await addDoc(eventsRef, {
          ...payload,
          createdAt: serverTimestamp(),
          results: [],
        })
        setMessage('試験日程を追加しました。')
      }
      resetEventForm()
    } catch (error) {
      console.error(error)
      setMessage('試験日程の保存に失敗しました。')
    } finally {
      setSaving(false)
    }
  }

  const loadEventToForm = (event) => {
    setFormMode('edit')
    setEventForm({
      id: event.id,
      type: normalizeEventType(event.type),
      title: event.title || '',
      regularTemplate: normalizeEventType(event.type) === 'regular'
        ? getRegularTemplateValue(event.regularTemplate || event.title)
        : '',
      targetDate: toDateString(event.targetDate || todayKey()),
      university: event.university || '',
      department: event.department || '',
      note: event.note || '',
    })
    setMessage('試験日程を編集中です。')
  }

  const deleteEvent = async (eventId, title) => {
    const ok = window.confirm(`「${title}」を削除しますか？`)
    if (!ok) return

    try {
      await deleteDoc(eventDocRef(eventId))
      setMessage('試験日程を削除しました。')
      if (eventForm.id === eventId) {
        resetEventForm()
      }
      if (resultTargetEventId === eventId) {
        setResultTargetEventId('')
        resetResultForm()
      }
    } catch (error) {
      console.error(error)
      setMessage('試験日程の削除に失敗しました。')
    }
  }

  const selectEventForResults = (event) => {
    setResultTargetEventId(event.id)
    resetResultForm()
    setMessage(`「${event.title || getEventTypeLabel(event.type)}」の結果入力に切り替えました。`)
  }

  const saveResult = async () => {
    if (!selectedResultEvent) {
      setMessage('先に結果を登録する試験を選んでください。')
      return
    }

    const subjectName = buildSubjectName(resultForm)
    const score = parseNullableNumber(resultForm.score)
    const maxScore = parseNullableNumber(resultForm.maxScore)
    const deviation = parseNullableNumber(resultForm.deviation)

    if (!subjectName) {
      setMessage('教科名・科目名を選択してください。')
      return
    }

    if (score === null && deviation === null) {
      setMessage('得点か偏差値のどちらかは入力してください。')
      return
    }

    if (maxScore !== null && maxScore <= 0) {
      setMessage('満点は 1 以上で入力してください。')
      return
    }

    const currentResults = normalizeEventResults(selectedResultEvent)
    const payloadItem = {
      id: resultForm.id || createId(),
      subjectCategory: resultForm.subjectCategory,
      subjectDetail: resultForm.subjectDetail,
      customSubjectName: resultForm.customSubjectName.trim(),
      subjectName,
      score,
      maxScore,
      deviation,
    }

    const nextResults = resultForm.id
      ? currentResults.map((item) => (item.id === resultForm.id ? payloadItem : item))
      : [...currentResults, payloadItem]

    setResultSaving(true)
    try {
      await updateDoc(eventDocRef(selectedResultEvent.id), {
        results: nextResults,
        updatedAt: serverTimestamp(),
      })
      setMessage('成績データを保存しました。')
      resetResultForm()
    } catch (error) {
      console.error(error)
      setMessage('成績データの保存に失敗しました。')
    } finally {
      setResultSaving(false)
    }
  }

  const editResult = (result) => {
    const selection = inferSubjectSelection(result)
    setResultForm({
      id: result.id,
      subjectCategory: selection.subjectCategory,
      subjectDetail: selection.subjectDetail,
      customSubjectName: selection.customSubjectName,
      score: result.score ?? '',
      maxScore: result.maxScore ?? '',
      deviation: result.deviation ?? '',
    })
    setMessage(`「${result.subjectName}」を編集中です。`)
  }

  const deleteResult = async (resultId, subjectName) => {
    if (!selectedResultEvent) return
    const ok = window.confirm(`「${subjectName}」の結果を削除しますか？`)
    if (!ok) return

    const currentResults = normalizeEventResults(selectedResultEvent)
    const nextResults = currentResults.filter((item) => item.id !== resultId)

    try {
      await updateDoc(eventDocRef(selectedResultEvent.id), {
        results: nextResults,
        updatedAt: serverTimestamp(),
      })
      setMessage('成績データを削除しました。')
      if (resultForm.id === resultId) {
        resetResultForm()
      }
    } catch (error) {
      console.error(error)
      setMessage('成績データの削除に失敗しました。')
    }
  }

  const renderEventList = (items, emptyText) => {
    if (!items.length) {
      return <p className="muted">{emptyText}</p>
    }

    return (
      <div className="eventList">
        {items.map((event) => {
          const summary = getEventResultSummary(event)
          return (
            <div className="eventCard" key={event.id}>
              <div className="eventCardTop">
                <div>
                  <span className="eventBadge">{getEventTypeLabel(event.type)}</span>
                  <h3>{event.title || getEventTypeLabel(event.type)}</h3>
                </div>
                <div className="eventCountdown">{getCountdownText(event.targetDate)}</div>
              </div>
              <p className="muted">{toDateString(event.targetDate)}</p>
              {normalizeEventType(event.type) === 'secondary' ? (
                <p className="eventSchool">{[event.university, event.department].filter(Boolean).join(' ') || '大学名・学部名は未入力です。'}</p>
              ) : null}
              {event.note ? <p className="eventNote">メモ: {event.note}</p> : null}
              {summary.count ? (
                <div className="eventResultSummary">
                  <span>{summary.count}科目</span>
                  <span>
                    合計 {summary.totalScore}
                    {summary.totalMax ? ` / ${summary.totalMax}` : ''}
                  </span>
                  <span>{summary.averageDeviation !== null ? `平均偏差値 ${summary.averageDeviation}` : '偏差値未入力'}</span>
                </div>
              ) : (
                <p className="muted">まだ成績データはありません。</p>
              )}
              <div className="buttonRow">
                <button className="ghostButton small" onClick={() => selectEventForResults(event)} type="button">
                  結果入力
                </button>
                <button className="ghostButton small" onClick={() => loadEventToForm(event)} type="button">
                  編集
                </button>
                <button className="dangerButton small" onClick={() => deleteEvent(event.id, event.title || getEventTypeLabel(event.type))} type="button">
                  削除
                </button>
              </div>
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <div className="appShell">
      <header className="topHeader">
        <div>
          <p className="eyebrow">Events</p>
          <h1>試験日程</h1>
          <p className="subtitle">{activeStudent ? `${activeStudent.displayName} の模試・定期テスト・共通テスト・2次試験を管理します。` : '生徒を選ぶと試験日程を入力できます。'}</p>
        </div>
        <div className="statusBox">{message}</div>
      </header>

      {!activeStudent ? (
        <section className="panel">
          <div className="panelHeader">
            <div>
              <h2>生徒を選択してください</h2>
              <p className="muted">管理者は上の生徒タブから編集したい生徒を選んでください。</p>
            </div>
          </div>
        </section>
      ) : (
        <>
          <section className="panel">
            <div className="panelHeader">
              <div>
                <h2>主要な日程</h2>
                <p className="muted">次に近い試験が自動でまとまります。</p>
              </div>
            </div>
            <CountdownCards cards={buildCountdownCards(events)} loading={eventsLoading} />
          </section>

          <section className="panel">
            <div className="panelHeader">
              <div>
                <h2>{formMode === 'edit' ? '試験日程を編集' : '試験日程を追加'}</h2>
                <p className="muted">固定の試験に加えて、自由な名前の試験も追加できます。</p>
              </div>
              {formMode === 'edit' ? (
                <button className="ghostButton" onClick={resetEventForm} type="button">
                  新規追加に戻す
                </button>
              ) : null}
            </div>

            <div className="formGrid">
              <label>
                <span>種類</span>
                <select value={eventForm.type} onChange={(event) => handleTypeChange(event.target.value)}>
                  {EVENT_TYPE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                <span>試験名</span>
                <input
                  value={eventForm.title}
                  onChange={(event) => handleEventFormChange('title', event.target.value)}
                  placeholder={getDefaultEventTitle(eventForm.type) || '英検・定期考査など'}
                />
              </label>

              {normalizeEventType(eventForm.type) === 'regular' ? (
                <label>
                  <span>定期テストのテンプレート</span>
                  <select value={eventForm.regularTemplate} onChange={(event) => handleRegularTemplateChange(event.target.value)}>
                    <option value="">自由入力のまま使う</option>
                    {REGULAR_TEST_TEMPLATES.map((template) => (
                      <option key={template} value={template}>
                        {template}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}

              <label>
                <span>日付</span>
                <input type="date" value={eventForm.targetDate} onChange={(event) => handleEventFormChange('targetDate', event.target.value)} />
              </label>

              {normalizeEventType(eventForm.type) === 'secondary' ? (
                <>
                  <label>
                    <span>大学名</span>
                    <input
                      value={eventForm.university}
                      onChange={(event) => handleEventFormChange('university', event.target.value)}
                      placeholder="九州大学"
                    />
                  </label>

                  <label>
                    <span>学部名</span>
                    <input
                      value={eventForm.department}
                      onChange={(event) => handleEventFormChange('department', event.target.value)}
                      placeholder="工学部"
                    />
                  </label>
                </>
              ) : null}

              <label className="fullWidth">
                <span>メモ</span>
                <textarea value={eventForm.note} onChange={(event) => handleEventFormChange('note', event.target.value)} rows={3} placeholder="会場、持ち物、補足など" />
              </label>
            </div>

            <div className="buttonRow">
              <button className="primaryButton" disabled={saving} onClick={saveEvent} type="button">
                {formMode === 'edit' ? '更新する' : '追加する'}
              </button>
            </div>
          </section>

          <section className="panel">
            <div className="panelHeader">
              <div>
                <h2>成績推移</h2>
                <p className="muted">得点と偏差値を切り替えて、試験ごとの変化をグラフで確認できます。</p>
              </div>
            </div>

            <div className="graphToolbar">
              <label>
                <span>試験種別</span>
                <select value={scoreTypeFilter} onChange={(event) => setScoreTypeFilter(event.target.value)}>
                  {scoreTypeOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                <span>科目</span>
                <select value={scoreSubject} onChange={(event) => setScoreSubject(event.target.value)}>
                  <option value="all">全科目</option>
                  {performanceData.availableSubjects.map((subject) => (
                    <option key={subject} value={subject}>
                      {subject}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                <span>表示指標</span>
                <select value={scoreMetric} onChange={(event) => setScoreMetric(event.target.value)}>
                  <option value="score">得点</option>
                  <option value="deviation">偏差値</option>
                </select>
              </label>
            </div>

            <PerformanceLineChart data={performanceData} metric={scoreMetric} />
          </section>

          <section className="panel twoColumn resultsSection">
            <div>
              <div className="panelHeader">
                <div>
                  <h2>成績を入力</h2>
                  <p className="muted">試験ごとに科目別の得点・偏差値を保存できます。</p>
                </div>
              </div>

              <div className="formGrid compact">
                <label className="fullWidth">
                  <span>対象試験</span>
                  <select value={resultTargetEventId} onChange={(event) => { setResultTargetEventId(event.target.value); resetResultForm() }}>
                    <option value="">試験を選ぶ</option>
                    {latestEvents.map((event) => (
                      <option key={event.id} value={event.id}>
                        {toDateString(event.targetDate)} / {event.title || getEventTypeLabel(event.type)}
                      </option>
                    ))}
                  </select>
                </label>

                <label>
                  <span>教科名</span>
                  <select value={resultForm.subjectCategory} onChange={(event) => handleResultCategoryChange(event.target.value)}>
                    <option value="">選択してください</option>
                    {SUBJECT_CATEGORY_OPTIONS.map((subject) => (
                      <option key={subject.value} value={subject.value}>
                        {subject.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label>
                  <span>科目名（任意）</span>
                  <select
                    value={resultForm.subjectDetail}
                    onChange={(event) => setResultForm((current) => ({ ...current, subjectDetail: event.target.value }))}
                    disabled={!resultForm.subjectCategory || resultForm.subjectCategory === 'その他'}
                  >
                    <option value={SUBJECT_DETAIL_NONE}>なし（教科名だけで表示）</option>
                    {getSubjectDetails(resultForm.subjectCategory).map((detail) => (
                      <option key={detail} value={detail}>
                        {detail}
                      </option>
                    ))}
                  </select>
                </label>

                {resultForm.subjectCategory === 'その他' ? (
                  <label className="fullWidth">
                    <span>自由入力の科目名</span>
                    <input
                      value={resultForm.customSubjectName}
                      onChange={(event) => setResultForm((current) => ({ ...current, customSubjectName: event.target.value }))}
                      placeholder="小論文、面接、実技 など"
                    />
                  </label>
                ) : null}

                <label className="fullWidth">
                  <span>保存される表示名</span>
                  <input value={buildSubjectName(resultForm)} placeholder="教科名や科目名がここに表示されます" readOnly />
                </label>

                <label>
                  <span>得点</span>
                  <input
                    type="number"
                    value={resultForm.score}
                    onChange={(event) => setResultForm((current) => ({ ...current, score: event.target.value }))}
                    placeholder="72"
                  />
                </label>

                <label>
                  <span>満点</span>
                  <input
                    type="number"
                    value={resultForm.maxScore}
                    onChange={(event) => setResultForm((current) => ({ ...current, maxScore: event.target.value }))}
                    placeholder="100"
                  />
                </label>

                <label>
                  <span>偏差値</span>
                  <input
                    type="number"
                    step="0.1"
                    value={resultForm.deviation}
                    onChange={(event) => setResultForm((current) => ({ ...current, deviation: event.target.value }))}
                    placeholder="58.4"
                  />
                </label>
              </div>

              <div className="buttonRow">
                <button className="primaryButton" disabled={resultSaving} onClick={saveResult} type="button">
                  {resultForm.id ? '結果を更新する' : '結果を追加する'}
                </button>
                {resultForm.id ? (
                  <button className="ghostButton" onClick={resetResultForm} type="button">
                    編集をやめる
                  </button>
                ) : null}
              </div>
            </div>

            <div>
              <div className="panelHeader">
                <div>
                  <h2>現在の結果一覧</h2>
                  <p className="muted">選択中の試験の成績だけを表示します。</p>
                </div>
              </div>

              {!selectedResultEvent ? (
                <p className="muted">先に対象試験を選んでください。</p>
              ) : (
                <>
                  <div className="selectedEventInfo">
                    <strong>{selectedResultEvent.title || getEventTypeLabel(selectedResultEvent.type)}</strong>
                    <p className="muted">{toDateString(selectedResultEvent.targetDate)} / {getEventTypeLabel(selectedResultEvent.type)}</p>
                    <div className="selectedEventStats">
                      <span>{selectedEventSummary.count}科目</span>
                      <span>
                        合計 {selectedEventSummary.totalScore}
                        {selectedEventSummary.totalMax ? ` / ${selectedEventSummary.totalMax}` : ''}
                      </span>
                      <span>{selectedEventSummary.averageDeviation !== null ? `平均偏差値 ${selectedEventSummary.averageDeviation}` : '偏差値未入力'}</span>
                    </div>
                  </div>

                  {selectedEventResults.length ? (
                    <div className="resultList">
                      {selectedEventResults.map((result) => (
                        <div className="resultRow" key={result.id}>
                          <div>
                            <strong>{result.subjectName}</strong>
                            <p className="muted">
                              {result.score !== null ? `${result.score}点` : '得点なし'}
                              {result.maxScore !== null ? ` / ${result.maxScore}点` : ''}
                              {' ・ '}
                              {result.deviation !== null ? `偏差値 ${result.deviation}` : '偏差値なし'}
                            </p>
                          </div>
                          <div className="buttonRow compactRow">
                            <button className="ghostButton small" onClick={() => editResult(result)} type="button">
                              編集
                            </button>
                            <button className="dangerButton small" onClick={() => deleteResult(result.id, result.subjectName)} type="button">
                              削除
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="muted">まだ成績データはありません。</p>
                  )}
                </>
              )}
            </div>
          </section>

          <section className="panel twoColumn">
            <div>
              <div className="panelHeader">
                <div>
                  <h2>これからの試験</h2>
                  <p className="muted">近い日付順に表示しています。</p>
                </div>
              </div>
              {renderEventList(upcomingEvents, 'まだ試験日程はありません。')}
            </div>

            <div>
              <div className="panelHeader">
                <div>
                  <h2>終了した試験</h2>
                  <p className="muted">過去の日程も残して見返せます。</p>
                </div>
              </div>
              {renderEventList(pastEvents, '終了済みの試験はまだありません。')}
            </div>
          </section>
        </>
      )}
    </div>
  )
}



const LOGIN_DOMAIN = 'study.local'

const normalizeLoginId = (value) => String(value || '').trim().toLowerCase()
const loginIdToEmail = (loginId) => `${normalizeLoginId(loginId)}@${LOGIN_DOMAIN}`

const mapAuthError = (code) => {
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/user-not-found':
    case 'auth/wrong-password':
      return 'ログインID またはパスワードが違います。'
    case 'auth/too-many-requests':
      return '試行回数が多すぎます。少し待ってから再度試してください。'
    default:
      return 'ログインに失敗しました。入力内容を確認してください。'
  }
}

function LoginScreen() {
  const [loginId, setLoginId] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const handleSubmit = async (event) => {
    event.preventDefault()
    const normalized = normalizeLoginId(loginId)
    if (!normalized || !password) {
      setError('ログインID とパスワードを入力してください。')
      return
    }

    setLoading(true)
    setError('')
    try {
      await signInWithEmailAndPassword(auth, loginIdToEmail(normalized), password)
    } catch (authError) {
      console.error(authError)
      setError(mapAuthError(authError?.code))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="authScreen">
      <div className="authCard">
        <p className="eyebrow">Firebase Authentication</p>
        <h1>参考書進捗アプリ</h1>
        <p className="subtitle">画面では短いログインIDだけ入力します。内部では Firebase の Email/Password 認証を使います。</p>

        <form className="authForm" onSubmit={handleSubmit}>
          <label>
            <span>ログインID</span>
            <input value={loginId} onChange={(event) => setLoginId(event.target.value)} placeholder="student1" autoComplete="username" />
          </label>

          <label>
            <span>パスワード</span>
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="パスワード"
              autoComplete="current-password"
            />
          </label>

          {error ? <div className="authError">{error}</div> : null}

          <button className="primaryButton authButton" disabled={loading} type="submit">
            {loading ? 'ログイン中...' : 'ログイン'}
          </button>
        </form>

        <div className="helperCard">
          <strong>最初の作り方</strong>
          <p className="muted">Firebase Console の Authentication でユーザーを追加し、Firestore の users コレクションに同じ UID のプロフィールを作ってください。</p>
        </div>
      </div>
    </div>
  )
}

function SetupHelp({ firebaseUser }) {
  return (
    <div className="authScreen">
      <div className="authCard">
        <p className="eyebrow">初期設定がまだです</p>
        <h1>users コレクションが未作成です</h1>
        <p className="subtitle">このアカウントの Firestore プロフィールが見つかりませんでした。</p>
        <div className="helperCard">
          <p className="muted">users コレクションに、ドキュメントID を <strong>{firebaseUser.uid}</strong> にしたドキュメントを追加してください。</p>
          <p className="muted">必要な項目は loginId / displayName / isAdmin です。</p>
        </div>
        <div className="buttonRow">
          <button className="ghostButton" onClick={() => signOut(auth)} type="button">
            ログアウト
          </button>
        </div>
      </div>
    </div>
  )
}

export default function App() {
  const [firebaseUser, setFirebaseUser] = useState(null)
  const [authLoading, setAuthLoading] = useState(true)
  const [profile, setProfile] = useState(null)
  const [profileLoading, setProfileLoading] = useState(false)
  const [students, setStudents] = useState([])
  const [studentsLoading, setStudentsLoading] = useState(false)
  const [selectedStudentUid, setSelectedStudentUid] = useState('')
  const [events, setEvents] = useState([])
  const [eventsLoading, setEventsLoading] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [view, setView] = useState('dashboard')

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user)
      setAuthLoading(false)
      setProfile(null)
      setStudents([])
      setSelectedStudentUid('')
      setEvents([])
      setSidebarOpen(false)
      setView('dashboard')
    })
    return () => unsubscribe()
  }, [])

  useEffect(() => {
    if (!firebaseUser) {
      setProfile(null)
      return undefined
    }

    setProfileLoading(true)
    const profileRef = doc(db, 'users', firebaseUser.uid)
    const unsubscribe = onSnapshot(
      profileRef,
      (snapshot) => {
        if (!snapshot.exists()) {
          setProfile(null)
        } else {
          setProfile({ uid: snapshot.id, ...snapshot.data() })
        }
        setProfileLoading(false)
      },
      (error) => {
        console.error(error)
        setProfileLoading(false)
      },
    )

    return () => unsubscribe()
  }, [firebaseUser])

  useEffect(() => {
    if (!profile?.isAdmin) {
      setStudents([])
      return undefined
    }

    setStudentsLoading(true)
    const studentsQuery = query(collection(db, 'users'), where('isAdmin', '==', false))
    const unsubscribe = onSnapshot(
      studentsQuery,
      (snapshot) => {
        const nextStudents = snapshot.docs
          .map((snapshotDoc) => ({ uid: snapshotDoc.id, ...snapshotDoc.data() }))
          .sort((a, b) => String(a.displayName || a.loginId || '').localeCompare(String(b.displayName || b.loginId || ''), 'ja'))

        setStudents(nextStudents)
        setStudentsLoading(false)
        if (!selectedStudentUid && nextStudents.length > 0) {
          setSelectedStudentUid(nextStudents[0].uid)
        }
        if (selectedStudentUid && !nextStudents.some((student) => student.uid === selectedStudentUid)) {
          setSelectedStudentUid(nextStudents[0]?.uid || '')
        }
      },
      (error) => {
        console.error(error)
        setStudentsLoading(false)
      },
    )

    return () => unsubscribe()
  }, [profile?.isAdmin, selectedStudentUid])

  const activeStudent = useMemo(() => {
    if (!profile) return null
    if (profile.isAdmin) {
      return students.find((student) => student.uid === selectedStudentUid) || null
    }
    return {
      uid: firebaseUser.uid,
      displayName: profile.displayName || profile.loginId || '自分',
      loginId: profile.loginId || '',
      isAdmin: false,
    }
  }, [firebaseUser?.uid, profile, selectedStudentUid, students])

  useEffect(() => {
    if (!activeStudent?.uid) {
      setEvents([])
      return undefined
    }

    setEventsLoading(true)
    const eventsRef = collection(db, 'students', activeStudent.uid, 'events')
    const unsubscribe = onSnapshot(
      eventsRef,
      (snapshot) => {
        const nextEvents = sortEvents(
          snapshot.docs.map((snapshotDoc) => ({
            id: snapshotDoc.id,
            ...snapshotDoc.data(),
          })),
        )
        setEvents(nextEvents)
        setEventsLoading(false)
      },
      (error) => {
        console.error(error)
        setEvents([])
        setEventsLoading(false)
      },
    )

    return () => unsubscribe()
  }, [activeStudent?.uid])

  const countdownCards = useMemo(() => buildCountdownCards(events), [events])

  const navItems = useMemo(
    () => [
      { key: 'dashboard', label: 'ダッシュボード' },
      { key: 'progress', label: '参考書進捗' },
      { key: 'events', label: '試験日程' },
    ],
    [],
  )

  const handleViewChange = (nextView) => {
    setView(nextView)
    setSidebarOpen(false)
  }

  if (authLoading) {
    return <div className="loadingScreen">認証状態を確認中です...</div>
  }

  if (!firebaseUser) {
    return <LoginScreen />
  }

  if (profileLoading) {
    return <div className="loadingScreen">プロフィールを読み込み中です...</div>
  }

  if (!profile) {
    return <SetupHelp firebaseUser={firebaseUser} />
  }

  return (
    <div className="layoutShell">
      {sidebarOpen ? <button aria-label="メニューを閉じる" className="sidebarBackdrop" onClick={() => setSidebarOpen(false)} type="button" /> : null}

      <aside className={`sidebarPanel ${sidebarOpen ? 'open' : ''}`}>
        <div className="sidebarHeader">
          <div>
            <p className="eyebrow">Menu</p>
            <h2>学習メニュー</h2>
          </div>
          <button className="menuButton closeButton" onClick={() => setSidebarOpen(false)} type="button">
            ×
          </button>
        </div>

        <div className="sidebarCard">
          <span className="sidebarLabel">ログイン中</span>
          <strong>{profile.displayName || profile.loginId}</strong>
          <p className="muted">{profile.isAdmin ? '管理者として全生徒の進捗を修正できます。' : '自分の進捗と試験日程を編集できます。'}</p>
        </div>

        <div className="sidebarCard">
          <span className="sidebarLabel">現在表示</span>
          <strong>{activeStudent?.displayName || '生徒を選択'}</strong>
          <p className="muted">{activeStudent?.loginId ? `ID: ${activeStudent.loginId}` : '上の生徒タブから選択してください。'}</p>
        </div>

        <nav className="sidebarNav">
          {navItems.map((item) => (
            <button
              key={item.key}
              className={`sidebarNavButton ${view === item.key ? 'active' : ''}`}
              onClick={() => handleViewChange(item.key)}
              type="button"
            >
              {item.label}
            </button>
          ))}
        </nav>
      </aside>

      <main className="mainArea">
        <header className="accountHeaderWrap">
          <div className="accountHeaderInner">
            <div className="accountIdentity">
              <button className="menuButton" onClick={() => setSidebarOpen(true)} type="button">
                ☰
              </button>
              <div>
                <p className="eyebrow">ログイン中</p>
                <h2 className="accountTitle">{profile.displayName || profile.loginId}</h2>
                <p className="muted">{profile.isAdmin ? '管理者アカウントです。生徒を切り替えて編集できます。' : '自分の進捗だけ表示されます。'}</p>
              </div>
            </div>

            <div className="accountActions">
              <div className="helperChip">ID: {profile.loginId || '-'}</div>
              <div className="helperChip subtleChip">表示: {navItems.find((item) => item.key === view)?.label}</div>
              <button className="ghostButton" onClick={() => signOut(auth)} type="button">
                ログアウト
              </button>
            </div>
          </div>

          {profile.isAdmin ? (
            <div className="studentTabsWrap">
              <div className="studentTabsHeader">
                <strong>生徒を選ぶ</strong>
                <span>{studentsLoading ? '読み込み中...' : `${students.length}人`}</span>
              </div>
              <div className="studentTabs">
                {students.map((student) => (
                  <button
                    key={student.uid}
                    className={`studentTab ${student.uid === selectedStudentUid ? 'active' : ''}`}
                    onClick={() => setSelectedStudentUid(student.uid)}
                    type="button"
                  >
                    <span>{student.displayName || student.loginId}</span>
                    <small>{student.loginId}</small>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </header>

        {view === 'dashboard' ? (
          <DashboardHome
            activeStudent={activeStudent}
            countdownCards={countdownCards}
            events={events}
            eventsLoading={eventsLoading}
            onOpenEvents={() => handleViewChange('events')}
            onOpenProgress={() => handleViewChange('progress')}
          />
        ) : null}

        {view === 'progress' ? (
          <StudyTracker activeStudent={activeStudent} countdownCards={countdownCards} eventsLoading={eventsLoading} />
        ) : null}

        {view === 'events' ? <EventManager activeStudent={activeStudent} events={events} eventsLoading={eventsLoading} /> : null}
      </main>
    </div>
  )
}

