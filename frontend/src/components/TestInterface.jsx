import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  BookOpenCheck,
  Calculator,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  FileText,
  Flag,
  FlaskConical,
  Highlighter,
  LogOut,
  Moon,
  Pause,
  Play,
  StickyNote,
  Strikethrough,
  Sun,
  X,
  XCircle,
  ZoomIn,
} from 'lucide-react'
import { updateAttempt } from '../api'
import CalculatorModal from './CalculatorModal'
import LabValuesModal from './LabValuesModal'
import SourcePdfModal from './SourcePdfModal'

function formatClock(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
  }
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
}

/**
 * Render stem text with inline [[TABLE_id]] blocks and user yellow highlights.
 */
function renderHighlightedParagraph(text, highlights, onRemoveHighlight) {
  if (!highlights || highlights.length === 0) return text
  // Build a combined regex for all non-empty highlight phrases (longest first)
  const sorted = [...highlights].filter((h) => h && h.length >= 2).sort((a, b) => b.length - a.length)
  if (sorted.length === 0) return text
  const escaped = sorted.map((h) => h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const regex = new RegExp(`(${escaped.join('|')})`, 'g')
  const parts = text.split(regex)
  return parts.map((part, idx) => {
    if (sorted.includes(part)) {
      return (
        <mark
          key={idx}
          onClick={() => onRemoveHighlight(part)}
          title="Click to remove highlight"
          className="bg-yellow-200 text-slate-900 rounded px-0.5 cursor-pointer hover:bg-yellow-300 transition"
        >
          {part}
        </mark>
      )
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>
  })
}

export default function TestInterface({
  assessment: initialAssessment,
  attempt: initialAttempt,
  reviewMode = false,
  initialIndex = 0,
  onEndBlock,
  onExitToDashboard,
}) {
  const [assessment, setAssessment] = useState(initialAssessment)
  const [attempt, setAttempt] = useState(initialAttempt)
  const [currentIdx, setCurrentIdx] = useState(
    reviewMode ? initialIndex : initialAttempt.current_index || 0
  )

  // UI tools
  const [labsOpen, setLabsOpen] = useState(false)
  const [calcOpen, setCalcOpen] = useState(false)
  const [notesOpen, setNotesOpen] = useState(false)
  const [sourcePdfOpen, setSourcePdfOpen] = useState(false)
  const [lightboxImg, setLightboxImg] = useState(null)
  const [darkMode, setDarkMode] = useState(false)
  const [fontSize, setFontSize] = useState(15) // 13..20
  const [paused, setPaused] = useState(false)
  const [selectionBtn, setSelectionBtn] = useState(null) // { text, x, y }

  const stemRef = useRef(null)
  const saveTimerRef = useRef(null)

  const qById = useMemo(() => {
    const map = {}
    for (const q of assessment.questions) map[q.id] = q
    return map
  }, [assessment])

  const order = attempt.question_order || []
  const currentQId = order[currentIdx]
  const currentQuestion = qById[currentQId]

  const isCompleted = reviewMode || attempt.status === 'completed'
  const isTutorSubmitted = attempt.mode === 'tutor' && Boolean(attempt.submitted?.[currentQId])
  const showFeedback = isCompleted || isTutorSubmitted

  // Persist attempt changes debounced
  const persistAttempt = useCallback(
    (nextAttempt, immediate = false) => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      const doSave = () => {
        updateAttempt(nextAttempt.id, {
          elapsed_seconds: nextAttempt.elapsed_seconds,
          current_index: nextAttempt.current_index,
          status: nextAttempt.status,
          answers: nextAttempt.answers,
          submitted: nextAttempt.submitted,
          strikethroughs: nextAttempt.strikethroughs,
          flagged: nextAttempt.flagged,
          notes: nextAttempt.notes,
          highlights: nextAttempt.highlights,
          question_times: nextAttempt.question_times,
        }).catch(() => {})
      }
      if (immediate) doSave()
      else saveTimerRef.current = setTimeout(doSave, 600)
    },
    []
  )

  // Live 1-second timer (block + per-question)
  useEffect(() => {
    if (isCompleted || paused) return
    const interval = setInterval(() => {
      setAttempt((prev) => {
        const nextElapsed = (prev.elapsed_seconds || 0) + 1
        const qid = prev.question_order?.[currentIdx]
        const nextQTimes = { ...(prev.question_times || {}) }
        if (qid) nextQTimes[qid] = (nextQTimes[qid] || 0) + 1

        // Auto-submit if timed block reaches 0
        if (prev.mode === 'timed' && prev.time_limit_seconds > 0 && nextElapsed >= prev.time_limit_seconds) {
          const finished = {
            ...prev,
            elapsed_seconds: prev.time_limit_seconds,
            question_times: nextQTimes,
            status: 'completed',
          }
          persistAttempt(finished, true)
          setTimeout(() => onEndBlock(assessment, finished), 0)
          return finished
        }

        const updated = { ...prev, elapsed_seconds: nextElapsed, question_times: nextQTimes }
        if (nextElapsed % 10 === 0) persistAttempt(updated)
        return updated
      })
    }, 1000)
    return () => clearInterval(interval)
  }, [isCompleted, paused, currentIdx, assessment, onEndBlock, persistAttempt])

  // Keyboard shortcuts (Left/Right arrow when not typing in an input)
  useEffect(() => {
    const onKey = (e) => {
      if (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT') return
      if (e.key === 'ArrowRight' && currentIdx < order.length - 1) {
        goToQuestion(currentIdx + 1)
      } else if (e.key === 'ArrowLeft' && currentIdx > 0) {
        goToQuestion(currentIdx - 1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [currentIdx, order.length])

  const goToQuestion = (idx) => {
    const clamped = Math.max(0, Math.min(order.length - 1, idx))
    setCurrentIdx(clamped)
    setSelectionBtn(null)
    if (!isCompleted) {
      setAttempt((prev) => {
        const next = { ...prev, current_index: clamped }
        persistAttempt(next)
        return next
      })
    }
  }

  const selectChoice = (label) => {
    if (showFeedback) return
    setAttempt((prev) => {
      const next = {
        ...prev,
        answers: { ...(prev.answers || {}), [currentQId]: label },
      }
      persistAttempt(next)
      return next
    })
  }

  const toggleStrikethrough = (label, e) => {
    if (e) e.preventDefault()
    if (showFeedback) return
    setAttempt((prev) => {
      const curr = prev.strikethroughs?.[currentQId] || []
      const exists = curr.includes(label)
      const updatedList = exists ? curr.filter((x) => x !== label) : [...curr, label]
      const next = {
        ...prev,
        strikethroughs: { ...(prev.strikethroughs || {}), [currentQId]: updatedList },
      }
      persistAttempt(next)
      return next
    })
  }

  const toggleFlag = () => {
    setAttempt((prev) => {
      const next = {
        ...prev,
        flagged: { ...(prev.flagged || {}), [currentQId]: !prev.flagged?.[currentQId] },
      }
      persistAttempt(next)
      return next
    })
  }

  const handleTutorSubmit = () => {
    if (!attempt.answers?.[currentQId]) return
    setAttempt((prev) => {
      const next = {
        ...prev,
        submitted: { ...(prev.submitted || {}), [currentQId]: true },
      }
      persistAttempt(next, true)
      return next
    })
  }

  const handleEndBlockClick = () => {
    if (isCompleted) {
      onEndBlock(assessment, attempt)
      return
    }
    const unanswered = order.filter((qid) => !attempt.answers?.[qid]).length
    const msg =
      unanswered > 0
        ? `You have ${unanswered} unanswered question(s). End this block and view your score report?`
        : 'End this block and view your score report?'
    if (!window.confirm(msg)) return
    const finished = { ...attempt, status: 'completed' }
    setAttempt(finished)
    persistAttempt(finished, true)
    onEndBlock(assessment, finished)
  }

  const handleSuspend = () => {
    persistAttempt(attempt, true)
    onExitToDashboard()
  }

  const handleNoteChange = (val) => {
    setAttempt((prev) => {
      const next = { ...prev, notes: { ...(prev.notes || {}), [currentQId]: val } }
      persistAttempt(next)
      return next
    })
  }

  // Highlighting in stem
  const handleStemMouseUp = () => {
    const sel = window.getSelection()
    const text = sel?.toString().trim()
    if (!text || text.length < 2) {
      setSelectionBtn(null)
      return
    }
    const range = sel.getRangeAt(0)
    const rect = range.getBoundingClientRect()
    setSelectionBtn({ text, x: rect.left + rect.width / 2, y: rect.top - 8 })
  }

  const addHighlight = () => {
    if (!selectionBtn?.text) return
    const phrase = selectionBtn.text
    setAttempt((prev) => {
      const existing = prev.highlights?.[currentQId] || []
      if (existing.includes(phrase)) return prev
      const next = {
        ...prev,
        highlights: { ...(prev.highlights || {}), [currentQId]: [...existing, phrase] },
      }
      persistAttempt(next)
      return next
    })
    window.getSelection()?.removeAllRanges()
    setSelectionBtn(null)
  }

  const removeHighlight = (phrase) => {
    setAttempt((prev) => {
      const existing = prev.highlights?.[currentQId] || []
      const next = {
        ...prev,
        highlights: {
          ...(prev.highlights || {}),
          [currentQId]: existing.filter((p) => p !== phrase),
        },
      }
      persistAttempt(next)
      return next
    })
  }

  if (!currentQuestion) {
    return (
      <div className="p-8 text-center">
        <p className="text-slate-600">No questions found in this assessment.</p>
        <button onClick={onExitToDashboard} className="mt-4 px-4 py-2 bg-uworld-navy text-white rounded">
          Back to Dashboard
        </button>
      </div>
    )
  }

  const selectedAnswer = attempt.answers?.[currentQId] || null
  const strikes = attempt.strikethroughs?.[currentQId] || []
  const isFlagged = Boolean(attempt.flagged?.[currentQId])
  const currentNote = attempt.notes?.[currentQId] || ''
  const currentHighlights = attempt.highlights?.[currentQId] || []
  const tablesMap = Object.fromEntries((currentQuestion.tables || []).map((t) => [t.id, t]))

  const timeRemaining =
    attempt.mode === 'timed' && attempt.time_limit_seconds > 0
      ? Math.max(0, attempt.time_limit_seconds - (attempt.elapsed_seconds || 0))
      : null
  const lowTimeWarning = timeRemaining !== null && timeRemaining <= 300

  // Split stem into paragraphs & inline [[TABLE_id]] blocks
  const stemSegments = (currentQuestion.stem || '').split(/\n{2,}/)

  return (
    <div
      className={`h-screen flex flex-col overflow-hidden ${
        darkMode ? 'bg-slate-950 text-slate-100' : 'bg-white text-slate-900'
      }`}
    >
      {/* UWorld Classic Top Bar */}
      <header className="h-12 bg-uworld-navy text-white px-3 flex items-center justify-between shrink-0 select-none shadow z-30">
        {/* Left: Item Counter + Mark */}
        <div className="flex items-center gap-3">
          <div className="text-xs font-bold bg-uworld-navyDark px-2.5 py-1 rounded border border-white/15">
            Item {currentIdx + 1} of {order.length}
          </div>

          <button
            onClick={toggleFlag}
            className={`flex items-center gap-1.5 text-xs px-2.5 py-1 rounded transition ${
              isFlagged
                ? 'bg-red-600 text-white font-semibold'
                : 'hover:bg-white/15 text-slate-200'
            }`}
            title="Flag / Mark this question for review"
          >
            <Flag className={`w-3.5 h-3.5 ${isFlagged ? 'fill-white' : ''}`} />
            <span>{isFlagged ? 'Marked' : 'Mark'}</span>
          </button>

          <div className="hidden md:flex items-center gap-1 ml-1">
            <button
              onClick={() => goToQuestion(currentIdx - 1)}
              disabled={currentIdx === 0}
              className="flex items-center gap-0.5 text-xs px-2.5 py-1 rounded hover:bg-white/15 disabled:opacity-35 transition"
            >
              <ChevronLeft className="w-4 h-4" />
              Previous
            </button>
            <button
              onClick={() => goToQuestion(currentIdx + 1)}
              disabled={currentIdx === order.length - 1}
              className="flex items-center gap-0.5 text-xs px-2.5 py-1 rounded hover:bg-white/15 disabled:opacity-35 transition"
            >
              Next
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Center/Right: UWorld Tools */}
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setLabsOpen((o) => !o)}
            className={`flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded font-medium transition ${
              labsOpen ? 'bg-sky-500 text-white' : 'hover:bg-white/15 text-slate-100'
            }`}
          >
            <FlaskConical className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Lab Values</span>
          </button>

          <button
            onClick={() => setCalcOpen((o) => !o)}
            className={`flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded font-medium transition ${
              calcOpen ? 'bg-sky-500 text-white' : 'hover:bg-white/15 text-slate-100'
            }`}
          >
            <Calculator className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Calculator</span>
          </button>

          <button
            onClick={() => setNotesOpen((o) => !o)}
            className={`flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded font-medium transition ${
              notesOpen || currentNote
                ? 'bg-amber-500/90 text-white'
                : 'hover:bg-white/15 text-slate-100'
            }`}
          >
            <StickyNote className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Notes</span>
          </button>

          {/* Font size */}
          <div className="hidden sm:flex items-center border-l border-white/20 pl-2 ml-1 gap-0.5">
            <button
              onClick={() => setFontSize((f) => Math.max(13, f - 1))}
              className="px-2 py-1 text-xs rounded hover:bg-white/15 font-bold"
              title="Decrease text size"
            >
              A-
            </button>
            <button
              onClick={() => setFontSize((f) => Math.min(20, f + 1))}
              className="px-2 py-1 text-xs rounded hover:bg-white/15 font-bold"
              title="Increase text size"
            >
              A+
            </button>
          </div>

          {/* Reverse Color (Dark mode) */}
          <button
            onClick={() => setDarkMode((d) => !d)}
            className="p-1.5 rounded hover:bg-white/15 transition"
            title="Toggle Reverse Color (Dark Mode)"
          >
            {darkMode ? <Sun className="w-4 h-4 text-amber-300" /> : <Moon className="w-4 h-4" />}
          </button>

          {/* View Source PDF (always accessible in review/tutor feedback, or anytime via toolbar) */}
          <button
            onClick={() => setSourcePdfOpen(true)}
            className="flex items-center gap-1 text-xs px-2.5 py-1.5 rounded bg-white/10 hover:bg-white/20 text-sky-200 font-medium ml-1 transition"
            title="Inspect original PDF page to verify transcription"
          >
            <FileText className="w-3.5 h-3.5" />
            <span className="hidden lg:inline">Source PDF</span>
          </button>
        </div>
      </header>

      {/* Main Body: Left Question Sidebar + Center Reading Pane */}
      <div className="flex-1 flex min-h-0 relative">
        {/* Classic Left Question Navigator Sidebar */}
        <aside
          className={`w-16 sm:w-20 border-r overflow-y-auto shrink-0 select-none ${
            darkMode
              ? 'bg-slate-900 border-slate-800'
              : 'bg-uworld-sidebar border-slate-300'
          }`}
        >
          <div className="divide-y divide-slate-300/60 dark:divide-slate-800">
            {order.map((qid, idx) => {
              const q = qById[qid]
              const ans = attempt.answers?.[qid]
              const flg = Boolean(attempt.flagged?.[qid])
              const isCurr = idx === currentIdx
              const gradedHere = isCompleted || (attempt.mode === 'tutor' && attempt.submitted?.[qid])
              const isCorrect = gradedHere && q?.correct_answer && ans === q.correct_answer
              const isWrong = gradedHere && q?.correct_answer && ans && ans !== q.correct_answer

              return (
                <button
                  key={qid}
                  onClick={() => goToQuestion(idx)}
                  className={`w-full py-2.5 px-2 flex items-center justify-between text-xs font-semibold transition ${
                    isCurr
                      ? 'bg-uworld-blue text-white'
                      : darkMode
                      ? 'hover:bg-slate-800 text-slate-300'
                      : 'hover:bg-slate-200/80 text-slate-700'
                  }`}
                >
                  <span className="flex items-center gap-1">
                    {!gradedHere && (
                      <span
                        className={`w-2 h-2 rounded-full ${
                          ans
                            ? isCurr
                              ? 'bg-white'
                              : 'bg-uworld-navy'
                            : 'border border-slate-400'
                        }`}
                      />
                    )}
                    {isCorrect && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />}
                    {isWrong && <XCircle className="w-3.5 h-3.5 text-red-500" />}
                    <span>{idx + 1}</span>
                  </span>
                  {flg && <Flag className="w-3 h-3 text-red-500 fill-red-500 shrink-0" />}
                </button>
              )
            })}
          </div>
        </aside>

        {/* Center Question + Choices + Explanation Pane */}
        <main
          className={`flex-1 overflow-y-auto px-6 sm:px-10 py-7 transition-all ${
            labsOpen ? 'mr-[440px]' : ''
          }`}
        >
          <div className="max-w-3xl mx-auto space-y-6" style={{ fontSize: `${fontSize}px` }}>
            {/* Review Mode Banner */}
            {isCompleted && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-lg bg-blue-50 dark:bg-slate-800 border border-blue-200 dark:border-slate-700 text-xs">
                <span className="font-semibold text-uworld-navy dark:text-sky-300 flex items-center gap-1.5">
                  <BookOpenCheck className="w-4 h-4" />
                  Review Mode — Question #{currentQuestion.number} (Source Page{' '}
                  {currentQuestion.source_pages?.join(', ') || 1})
                </span>
                <button
                  onClick={() => setSourcePdfOpen(true)}
                  className="px-3 py-1 rounded bg-uworld-navy text-white font-semibold hover:bg-uworld-navyDark flex items-center gap-1.5"
                >
                  <Eye className="w-3.5 h-3.5" />
                  View Source PDF Page
                </button>
              </div>
            )}

            {/* Question Stem (highlightable) */}
            <div
              ref={stemRef}
              onMouseUp={handleStemMouseUp}
              className="leading-relaxed space-y-4 select-text"
            >
              {stemSegments.map((seg, idx) => {
                const tblMatch = seg.trim().match(/^\[\[TABLE_(tbl_\d+)\]\]$/)
                if (tblMatch && tablesMap[tblMatch[1]]) {
                  const tbl = tablesMap[tblMatch[1]]
                  return (
                    <div key={idx} className="my-4 overflow-x-auto">
                      <table
                        className={`min-w-[320px] max-w-xl border-collapse text-sm border ${
                          darkMode ? 'border-slate-700' : 'border-slate-300'
                        }`}
                      >
                        {tbl.headers?.length > 0 && (
                          <thead>
                            <tr className={darkMode ? 'bg-slate-800' : 'bg-slate-100'}>
                              {tbl.headers.map((h, hi) => (
                                <th
                                  key={hi}
                                  className={`px-3.5 py-2 text-left font-semibold border ${
                                    darkMode ? 'border-slate-700' : 'border-slate-300'
                                  }`}
                                >
                                  {h}
                                </th>
                              ))}
                            </tr>
                          </thead>
                        )}
                        <tbody>
                          {tbl.rows.map((row, ri) => (
                            <tr
                              key={ri}
                              className={
                                ri % 2 === 1
                                  ? darkMode
                                    ? 'bg-slate-900/60'
                                    : 'bg-slate-50/70'
                                  : ''
                              }
                            >
                              {row.map((cell, ci) => (
                                <td
                                  key={ci}
                                  className={`px-3.5 py-1.5 border ${
                                    darkMode ? 'border-slate-700' : 'border-slate-300'
                                  }`}
                                >
                                  {cell}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )
                }

                return (
                  <p key={idx} className="whitespace-pre-wrap">
                    {renderHighlightedParagraph(seg, currentHighlights, removeHighlight)}
                  </p>
                )
              })}
            </div>

            {/* Embedded Figures / Images */}
            {currentQuestion.images?.length > 0 && (
              <div className="flex flex-wrap gap-4 py-2">
                {currentQuestion.images.map((img) => (
                  <div
                    key={img.id}
                    onClick={() => setLightboxImg(img)}
                    className={`group relative rounded-lg border overflow-hidden cursor-zoom-in shadow-sm ${
                      darkMode ? 'border-slate-700 bg-slate-900' : 'border-slate-300 bg-white'
                    }`}
                  >
                    <img
                      src={img.url}
                      alt={`Question ${currentQuestion.number} figure`}
                      className="max-h-72 w-auto object-contain"
                    />
                    <div className="absolute bottom-2 right-2 bg-black/70 text-white text-[11px] px-2 py-1 rounded flex items-center gap-1 opacity-85 group-hover:opacity-100">
                      <ZoomIn className="w-3.5 h-3.5" />
                      Click to enlarge
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Answer Choices */}
            <div className="pt-2 space-y-2">
              <div className="text-[11px] text-slate-400 flex items-center justify-between">
                <span>Select one answer • Right-click any option to strike through</span>
                {currentHighlights.length > 0 && (
                  <span className="inline-flex items-center gap-1 text-amber-600">
                    <Highlighter className="w-3 h-3" /> {currentHighlights.length} highlight(s)
                  </span>
                )}
              </div>

              {currentQuestion.choices?.length === 0 ? (
                <div className="p-4 rounded-lg border border-amber-300 bg-amber-50 text-amber-800 text-xs flex items-center justify-between">
                  <span>No multiple-choice options were detected for this item.</span>
                  <button
                    onClick={() => setSourcePdfOpen(true)}
                    className="px-3 py-1 bg-amber-700 text-white rounded font-semibold"
                  >
                    View Source PDF / Quick Fix
                  </button>
                </div>
              ) : (
                <div
                  className={`rounded-lg border divide-y ${
                    darkMode
                      ? 'border-slate-700 divide-slate-800'
                      : 'border-slate-300 divide-slate-200'
                  }`}
                >
                  {currentQuestion.choices.map((ch) => {
                    const isSelected = selectedAnswer === ch.label
                    const isStruck = strikes.includes(ch.label)
                    const isCorrectChoice =
                      showFeedback && currentQuestion.correct_answer === ch.label
                    const isWrongSelected =
                      showFeedback &&
                      isSelected &&
                      currentQuestion.correct_answer &&
                      currentQuestion.correct_answer !== ch.label

                    let rowBg = darkMode ? 'hover:bg-slate-800/70' : 'hover:bg-slate-50'
                    if (isCorrectChoice) {
                      rowBg = darkMode
                        ? 'bg-emerald-950/70 border-l-4 border-l-emerald-500'
                        : 'bg-emerald-50 border-l-4 border-l-emerald-600'
                    } else if (isWrongSelected) {
                      rowBg = darkMode
                        ? 'bg-red-950/70 border-l-4 border-l-red-500'
                        : 'bg-red-50 border-l-4 border-l-red-600'
                    } else if (isSelected) {
                      rowBg = darkMode ? 'bg-blue-950/60' : 'bg-blue-50/80'
                    }

                    return (
                      <div
                        key={ch.label}
                        onClick={() => selectChoice(ch.label)}
                        onContextMenu={(e) => toggleStrikethrough(ch.label, e)}
                        className={`flex items-start gap-3 px-4 py-3 cursor-pointer transition group ${rowBg}`}
                      >
                        <input
                          type="radio"
                          name={`q_${currentQId}`}
                          checked={isSelected}
                          onChange={() => selectChoice(ch.label)}
                          disabled={showFeedback}
                          className="mt-1 w-4 h-4 accent-uworld-navy cursor-pointer"
                        />
                        <span className="font-bold w-6 shrink-0">{ch.label}.</span>
                        <span
                          className={`flex-1 ${
                            isStruck && !showFeedback ? 'line-through opacity-45' : ''
                          }`}
                        >
                          {ch.text}
                        </span>

                        {!showFeedback && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              toggleStrikethrough(ch.label, e)
                            }}
                            title="Cross out option"
                            className={`p-1 rounded opacity-0 group-hover:opacity-100 transition ${
                              isStruck
                                ? 'opacity-100 text-red-500 bg-red-50'
                                : 'text-slate-400 hover:text-slate-600'
                            }`}
                          >
                            <Strikethrough className="w-3.5 h-3.5" />
                          </button>
                        )}

                        {isCorrectChoice && (
                          <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                        )}
                        {isWrongSelected && (
                          <XCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            {/* Tutor Mode Submit Button */}
            {attempt.mode === 'tutor' && !showFeedback && (
              <div className="pt-2">
                <button
                  onClick={handleTutorSubmit}
                  disabled={!selectedAnswer}
                  className="px-6 py-2.5 rounded-lg bg-uworld-navy hover:bg-uworld-navyDark text-white text-sm font-semibold shadow transition disabled:opacity-40"
                >
                  Submit Answer
                </button>
              </div>
            )}

            {/* Explanation Panel (Tutor Submitted or Review Mode) */}
            {showFeedback && (
              <div
                className={`mt-6 rounded-xl border overflow-hidden ${
                  darkMode ? 'border-slate-700 bg-slate-900' : 'border-slate-300 bg-slate-50'
                }`}
              >
                <div
                  className={`px-5 py-3 flex flex-wrap items-center justify-between gap-2 border-b ${
                    !currentQuestion.correct_answer
                      ? 'bg-slate-200/70 text-slate-800 border-slate-300'
                      : selectedAnswer === currentQuestion.correct_answer
                      ? 'bg-emerald-600 text-white border-emerald-700'
                      : 'bg-red-600 text-white border-red-700'
                  }`}
                >
                  <div className="flex items-center gap-2 text-sm font-bold">
                    {!currentQuestion.correct_answer ? (
                      <>
                        <AlertCircle className="w-4 h-4" />
                        <span>No Answer Key Detected in PDF</span>
                      </>
                    ) : selectedAnswer === currentQuestion.correct_answer ? (
                      <>
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Correct! (Answer: {currentQuestion.correct_answer})</span>
                      </>
                    ) : (
                      <>
                        <XCircle className="w-4 h-4" />
                        <span>
                          Incorrect — You selected {selectedAnswer || 'None'} • Correct Answer:{' '}
                          {currentQuestion.correct_answer}
                        </span>
                      </>
                    )}
                  </div>

                  <button
                    onClick={() => setSourcePdfOpen(true)}
                    className="px-3 py-1 rounded bg-black/20 hover:bg-black/30 text-white text-xs font-semibold flex items-center gap-1.5 transition"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    View Source PDF Page
                  </button>
                </div>

                <div className="p-5 text-sm leading-relaxed space-y-2">
                  <h4 className="font-bold uppercase tracking-wide text-xs text-uworld-blue dark:text-sky-400">
                    Explanation
                  </h4>
                  {currentQuestion.explanation ? (
                    <p className="whitespace-pre-wrap">{currentQuestion.explanation}</p>
                  ) : (
                    <p className="text-slate-500 italic">
                      No explanation text was found in the PDF for this question. Click{' '}
                      <button
                        onClick={() => setSourcePdfOpen(true)}
                        className="underline font-semibold text-uworld-blue"
                      >
                        View Source PDF Page
                      </button>{' '}
                      to inspect the original page or add one via Quick Fix.
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>
        </main>

        {/* Floating Highlight Popover */}
        {selectionBtn && (
          <button
            onMouseDown={(e) => {
              e.preventDefault()
              addHighlight()
            }}
            style={{
              position: 'fixed',
              left: `${selectionBtn.x}px`,
              top: `${selectionBtn.y}px`,
              transform: 'translate(-50%, -100%)',
            }}
            className="z-50 bg-slate-900 text-yellow-300 text-xs font-semibold px-3 py-1.5 rounded-full shadow-lg flex items-center gap-1.5 hover:bg-slate-800"
          >
            <Highlighter className="w-3.5 h-3.5" />
            Highlight
          </button>
        )}

        {/* Per-Question Notes Popover */}
        {notesOpen && (
          <div className="fixed bottom-12 right-6 w-80 bg-amber-50 border border-amber-300 rounded-xl shadow-2xl z-40 overflow-hidden">
            <div className="bg-amber-400/90 text-amber-950 px-3 py-2 flex items-center justify-between text-xs font-bold">
              <span>Notes — Item {currentIdx + 1}</span>
              <button onClick={() => setNotesOpen(false)} className="p-0.5 hover:bg-black/10 rounded">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <textarea
              rows={6}
              value={currentNote}
              onChange={(e) => handleNoteChange(e.target.value)}
              placeholder="Jot down differential diagnoses, formulas, or key takeaways..."
              className="w-full p-3 text-xs bg-amber-50 text-slate-900 focus:outline-none resize-none"
            />
          </div>
        )}
      </div>

      {/* Bottom UWorld Status Bar */}
      <footer className="h-10 bg-uworld-navy text-white px-4 flex items-center justify-between text-xs shrink-0 select-none z-30">
        <div className="flex items-center gap-4">
          {/* Block Timer */}
          <div
            className={`flex items-center gap-1.5 font-mono font-semibold ${
              lowTimeWarning ? 'text-red-300 animate-pulse' : 'text-slate-100'
            }`}
          >
            <Clock className="w-3.5 h-3.5 text-sky-300" />
            {timeRemaining !== null ? (
              <span>Block Time Remaining: {formatClock(timeRemaining)}</span>
            ) : (
              <span>Block Time Elapsed: {formatClock(attempt.elapsed_seconds)}</span>
            )}
          </div>

          <span className="hidden sm:inline text-slate-300 font-mono">
            Item Time: {formatClock(attempt.question_times?.[currentQId] || 0)}
          </span>

          {!isCompleted && (
            <button
              onClick={() => setPaused((p) => !p)}
              className="flex items-center gap-1 px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 transition"
            >
              {paused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
              <span>{paused ? 'Resume' : 'Pause'}</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleSuspend}
            className="flex items-center gap-1 px-3 py-1 rounded hover:bg-white/15 text-slate-200 transition"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{isCompleted ? 'Dashboard' : 'Suspend'}</span>
          </button>
          <button
            onClick={handleEndBlockClick}
            className="px-3.5 py-1 rounded bg-red-600 hover:bg-red-500 text-white font-semibold transition"
          >
            {isCompleted ? 'Score Report' : 'End Block'}
          </button>
        </div>
      </footer>

      {/* Pause Overlay */}
      {paused && !isCompleted && (
        <div className="fixed inset-0 z-50 bg-slate-900/90 backdrop-blur-sm flex items-center justify-center">
          <div className="bg-white text-slate-900 rounded-xl p-8 max-w-sm w-full text-center space-y-4 shadow-2xl">
            <Pause className="w-10 h-10 text-uworld-navy mx-auto" />
            <h3 className="text-lg font-bold">Block Paused</h3>
            <p className="text-xs text-slate-500">
              Your timer is paused and all answers are saved.
            </p>
            <button
              onClick={() => setPaused(false)}
              className="w-full py-2.5 rounded-lg bg-uworld-navy hover:bg-uworld-navyDark text-white font-semibold text-sm"
            >
              Resume Test
            </button>
          </div>
        </div>
      )}

      {/* Lab Values Side Drawer */}
      <LabValuesModal open={labsOpen} onClose={() => setLabsOpen(false)} darkMode={darkMode} />

      {/* Floating Calculator */}
      <CalculatorModal open={calcOpen} onClose={() => setCalcOpen(false)} />

      {/* Source PDF Page Modal + Quick Fix */}
      <SourcePdfModal
        open={sourcePdfOpen}
        onClose={() => setSourcePdfOpen(false)}
        assessment={assessment}
        question={currentQuestion}
        onAssessmentUpdated={(updated) => setAssessment(updated)}
      />

      {/* Image Lightbox */}
      {lightboxImg && (
        <div
          onClick={() => setLightboxImg(null)}
          className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-6 cursor-zoom-out"
        >
          <button
            onClick={() => setLightboxImg(null)}
            className="absolute top-4 right-4 text-white bg-white/15 hover:bg-white/25 p-2 rounded-full"
          >
            <X className="w-6 h-6" />
          </button>
          <img
            src={lightboxImg.url}
            alt="Enlarged figure"
            className="max-h-[90vh] max-w-[92vw] object-contain rounded shadow-2xl bg-white"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  )
}
