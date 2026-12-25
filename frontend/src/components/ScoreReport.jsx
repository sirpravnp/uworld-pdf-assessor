import React, { useMemo, useState } from 'react'
import { ArrowLeft, CheckCircle2, Clock, Flag, MinusCircle, XCircle } from 'lucide-react'

function formatDuration(sec) {
  const s = Math.max(0, Math.floor(sec || 0))
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}:${String(r).padStart(2, '0')}`
}

export default function ScoreReport({
  assessment,
  attempt,
  onReviewQuestion,
  onBackToDashboard,
}) {
  const [filter, setFilter] = useState('all') // 'all' | 'incorrect' | 'correct' | 'omitted' | 'flagged'

  const qById = useMemo(() => {
    const map = {}
    for (const q of assessment.questions) map[q.id] = q
    return map
  }, [assessment])

  const rows = useMemo(() => {
    return attempt.question_order.map((qid, idx) => {
      const q = qById[qid]
      const selected = attempt.answers?.[qid] || null
      const correct = q?.correct_answer || null
      let outcome = 'ungraded'
      if (!selected) {
        outcome = 'omitted'
      } else if (!correct) {
        outcome = 'ungraded'
      } else if (selected === correct) {
        outcome = 'correct'
      } else {
        outcome = 'incorrect'
      }
      return {
        index: idx,
        question: q,
        selected,
        correct,
        outcome,
        flagged: Boolean(attempt.flagged?.[qid]),
        timeSec: attempt.question_times?.[qid] || 0,
      }
    })
  }, [attempt, qById])

  const stats = useMemo(() => {
    const total = rows.length
    const correct = rows.filter((r) => r.outcome === 'correct').length
    const incorrect = rows.filter((r) => r.outcome === 'incorrect').length
    const omitted = rows.filter((r) => r.outcome === 'omitted').length
    const graded = rows.filter((r) => r.correct).length
    const pct = graded > 0 ? Math.round((correct / graded) * 100) : null
    const avgTime = total > 0 ? Math.round((attempt.elapsed_seconds || 0) / total) : 0
    return { total, correct, incorrect, omitted, graded, pct, avgTime }
  }, [rows, attempt.elapsed_seconds])

  const visibleRows = rows.filter((r) => {
    if (filter === 'all') return true
    if (filter === 'flagged') return r.flagged
    return r.outcome === filter
  })

  return (
    <div className="min-h-screen bg-slate-100">
      {/* Header */}
      <div className="bg-uworld-navy text-white px-6 py-4 flex items-center justify-between shadow">
        <div className="flex items-center gap-4">
          <button
            onClick={onBackToDashboard}
            className="flex items-center gap-1.5 text-xs bg-white/10 hover:bg-white/20 px-3 py-1.5 rounded-md transition"
          >
            <ArrowLeft className="w-4 h-4" />
            Dashboard
          </button>
          <div>
            <h1 className="font-bold text-lg">{assessment.title} — Block Score Report</h1>
            <p className="text-xs text-slate-300">
              Mode: {attempt.mode.toUpperCase()} • Total Time: {formatDuration(attempt.elapsed_seconds)}
            </p>
          </div>
        </div>
        <button
          onClick={() => onReviewQuestion(0)}
          className="px-4 py-2 bg-sky-500 hover:bg-sky-400 text-white text-sm font-semibold rounded-lg shadow transition"
        >
          Review All Questions
        </button>
      </div>

      {/* Summary Cards */}
      <div className="max-w-5xl mx-auto px-6 py-8 space-y-6">
        <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
          <div className="bg-white rounded-xl p-5 border border-slate-200 shadow-sm text-center">
            <div className="text-xs uppercase tracking-wide text-slate-500 font-semibold">Score</div>
            <div className="text-3xl font-extrabold text-uworld-navy mt-1">
              {stats.pct !== null ? `${stats.pct}%` : '—'}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5">
              {stats.graded > 0 ? `${stats.correct} / ${stats.graded} graded` : 'No answer key'}
            </div>
          </div>

          <div className="bg-white rounded-xl p-5 border border-slate-200 shadow-sm text-center">
            <div className="text-xs uppercase tracking-wide text-emerald-600 font-semibold">Correct</div>
            <div className="text-3xl font-extrabold text-emerald-600 mt-1">{stats.correct}</div>
          </div>

          <div className="bg-white rounded-xl p-5 border border-slate-200 shadow-sm text-center">
            <div className="text-xs uppercase tracking-wide text-red-600 font-semibold">Incorrect</div>
            <div className="text-3xl font-extrabold text-red-600 mt-1">{stats.incorrect}</div>
          </div>

          <div className="bg-white rounded-xl p-5 border border-slate-200 shadow-sm text-center">
            <div className="text-xs uppercase tracking-wide text-slate-500 font-semibold">Omitted</div>
            <div className="text-3xl font-extrabold text-slate-600 mt-1">{stats.omitted}</div>
          </div>

          <div className="bg-white rounded-xl p-5 border border-slate-200 shadow-sm text-center">
            <div className="text-xs uppercase tracking-wide text-slate-500 font-semibold flex items-center justify-center gap-1">
              <Clock className="w-3.5 h-3.5" /> Avg / Q
            </div>
            <div className="text-3xl font-extrabold text-slate-800 mt-1">
              {formatDuration(stats.avgTime)}
            </div>
          </div>
        </div>

        {/* Filter bar + Table */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-slate-50">
            <h2 className="font-semibold text-sm text-slate-800">Question Breakdown</h2>
            <div className="flex items-center gap-1.5 text-xs">
              {[
                { id: 'all', label: `All (${rows.length})` },
                { id: 'incorrect', label: `Incorrect (${stats.incorrect})` },
                { id: 'correct', label: `Correct (${stats.correct})` },
                { id: 'omitted', label: `Omitted (${stats.omitted})` },
                { id: 'flagged', label: `Marked (${rows.filter((r) => r.flagged).length})` },
              ].map((f) => (
                <button
                  key={f.id}
                  onClick={() => setFilter(f.id)}
                  className={`px-3 py-1 rounded-full font-medium transition ${
                    filter === f.id
                      ? 'bg-uworld-navy text-white'
                      : 'bg-white border border-slate-300 text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b border-slate-200">
              <tr>
                <th className="py-2.5 px-4 text-left w-16">#</th>
                <th className="py-2.5 px-4 text-left">Question Preview</th>
                <th className="py-2.5 px-4 text-center w-24">Your Ans</th>
                <th className="py-2.5 px-4 text-center w-24">Correct</th>
                <th className="py-2.5 px-4 text-center w-24">Time</th>
                <th className="py-2.5 px-4 text-center w-28">Result</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleRows.map((row) => (
                <tr
                  key={row.question.id}
                  onClick={() => onReviewQuestion(row.index)}
                  className="hover:bg-blue-50/60 cursor-pointer transition"
                >
                  <td className="py-3 px-4 font-semibold text-slate-700 flex items-center gap-1.5">
                    {row.index + 1}
                    {row.flagged && <Flag className="w-3.5 h-3.5 text-red-500 fill-red-500" />}
                  </td>
                  <td className="py-3 px-4 text-slate-700 max-w-md truncate">
                    {row.question.stem.replace(/\[\[TABLE_[^\]]+\]\]/g, '[Lab Table]')}
                  </td>
                  <td className="py-3 px-4 text-center font-bold">{row.selected || '—'}</td>
                  <td className="py-3 px-4 text-center font-bold text-emerald-700">
                    {row.correct || '—'}
                  </td>
                  <td className="py-3 px-4 text-center font-mono text-xs text-slate-500">
                    {formatDuration(row.timeSec)}
                  </td>
                  <td className="py-3 px-4 text-center">
                    {row.outcome === 'correct' && (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full">
                        <CheckCircle2 className="w-3.5 h-3.5" /> Correct
                      </span>
                    )}
                    {row.outcome === 'incorrect' && (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-700 bg-red-50 px-2 py-0.5 rounded-full">
                        <XCircle className="w-3.5 h-3.5" /> Incorrect
                      </span>
                    )}
                    {row.outcome === 'omitted' && (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 bg-slate-100 px-2 py-0.5 rounded-full">
                        <MinusCircle className="w-3.5 h-3.5" /> Omitted
                      </span>
                    )}
                    {row.outcome === 'ungraded' && (
                      <span className="text-xs text-slate-400">No key</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
