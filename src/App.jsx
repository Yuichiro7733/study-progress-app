import { useEffect, useMemo, useState } from 'react'
import './App.css'
import { db } from './firebase'
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  serverTimestamp,
  updateDoc,
} from 'firebase/firestore'

const SUBJECT_OPTIONS = ['数学', '国語', '英語', '理科', '社会']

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

export default function App() {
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

  useEffect(() => {
    const unsubscribe = onSnapshot(
      collection(db, 'textbooks'),
      (snapshot) => {
        const nextBooks = snapshot.docs
          .map((snapshotDoc) => ({
            id: snapshotDoc.id,
            ...snapshotDoc.data(),
          }))
          .sort((a, b) => getBookSortValue(b) - getBookSortValue(a))

        setBooks(nextBooks)
        setMessage('同期中です。別の端末の更新も自動で反映されます。')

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
  }, [selectedBookId])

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
        await updateDoc(doc(db, 'textbooks', selectedBook.id), payload)
        setMessage('参考書情報を更新しました。')
      } else {
        const firstCycle = {
          id: createId(),
          name: '1周目',
          startedAt: toDateString(bookForm.startDate || todayKey()),
          logs: [],
          createdAtMs: Date.now(),
        }

        const created = await addDoc(collection(db, 'textbooks'), {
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
      await deleteDoc(doc(db, 'textbooks', selectedBook.id))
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
      await updateDoc(doc(db, 'textbooks', selectedBook.id), {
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
      await updateDoc(doc(db, 'textbooks', selectedBook.id), {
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
      await updateDoc(doc(db, 'textbooks', selectedBook.id), {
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
          <p className="eyebrow">React + Firestore</p>
          <h1>参考書進捗アプリ</h1>
          <p className="subtitle">科目ごとに整理しながら、ページと講数の両方で管理できる学習管理アプリです。</p>
        </div>
        <div className="statusBox">{message}</div>
      </header>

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
