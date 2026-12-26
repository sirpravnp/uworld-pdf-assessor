import React, { useState } from 'react'
import { CheckCircle2, Edit3, FileText, Save, X, ZoomIn, ZoomOut } from 'lucide-react'
import { updateQuestion } from '../api'

export default function SourcePdfModal({
  open,
  onClose,
  assessment,
  question,
  onAssessmentUpdated,
}) {
  const [selectedPageIdx, setSelectedPageIdx] = useState(0)
  const [zoom, setZoom] = useState(1)
  const [tab, setTab] = useState('pdf') // 'pdf' | 'edit'
  const [saving, setSaving] = useState(false)
  const [saveMsg, setSaveMsg] = useState('')

  // Edit form state
  const [editStem, setEditStem] = useState(question?.stem || '')
  const [editAnswer, setEditAnswer] = useState(question?.correct_answer || '')
  const [editExplanation, setEditExplanation] = useState(question?.explanation || '')
  const [editChoices, setEditChoices] = useState(question?.choices || [])

  React.useEffect(() => {
    if (question) {
      setSelectedPageIdx(0)
      setZoom(1)
      setTab('pdf')
      setSaveMsg('')
      setEditStem(question.stem || '')
      setEditAnswer(question.correct_answer || '')
      setEditExplanation(question.explanation || '')
      setEditChoices(question.choices || [])
    }
  }, [question?.id, open])

  if (!open || !question || !assessment) return null

  const sourcePages = question.source_pages?.length ? question.source_pages : [1]
  const activePageNum = sourcePages[selectedPageIdx] || sourcePages[0]
  const pageImageUrl = assessment.page_images?.[activePageNum - 1]

  const handleSave = async () => {
    setSaving(true)
    setSaveMsg('')
    try {
      const updated = await updateQuestion(assessment.id, question.id, {
        stem: editStem,
        choices: editChoices,
        correct_answer: editAnswer.trim().toUpperCase() || null,
        explanation: editExplanation,
      })
      onAssessmentUpdated?.(updated)
      setSaveMsg('Saved!')
      setTimeout(() => setSaveMsg(''), 2000)
    } catch (err) {
      setSaveMsg(`Error: ${err.message}`)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-5xl h-[88vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="bg-uworld-navy text-white px-5 py-3 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <FileText className="w-5 h-5 text-sky-300" />
            <div>
              <h3 className="font-semibold text-sm">
                Source PDF Verification — Question #{question.number}
              </h3>
              <p className="text-xs text-slate-300">
                Original PDF Page{sourcePages.length > 1 ? 's' : ''}: {sourcePages.join(', ')}
                {question.audit?.method === 'native' && (
                  <>
                    {' '}
                    • Verbatim fidelity:{' '}
                    <span className="text-emerald-300 font-semibold">{question.audit.verbatim_score ?? 100}%</span>
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex bg-white/10 rounded-lg p-0.5 text-xs">
              <button
                onClick={() => setTab('pdf')}
                className={`px-3 py-1 rounded-md transition ${
                  tab === 'pdf' ? 'bg-white text-uworld-navy font-semibold' : 'text-white hover:bg-white/10'
                }`}
              >
                Source PDF Page
              </button>
              <button
                onClick={() => setTab('edit')}
                className={`px-3 py-1 rounded-md flex items-center gap-1 transition ${
                  tab === 'edit' ? 'bg-white text-uworld-navy font-semibold' : 'text-white hover:bg-white/10'
                }`}
              >
                <Edit3 className="w-3.5 h-3.5" />
                Quick Fix
              </button>
            </div>
            <button onClick={onClose} className="p-1.5 rounded hover:bg-white/15">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {tab === 'pdf' ? (
          <>
            {/* Controls */}
            <div className="px-4 py-2 bg-slate-100 border-b border-slate-200 flex items-center justify-between text-xs">
              <div className="flex items-center gap-2">
                {sourcePages.map((pg, idx) => (
                  <button
                    key={pg}
                    onClick={() => setSelectedPageIdx(idx)}
                    className={`px-2.5 py-1 rounded font-medium ${
                      idx === selectedPageIdx
                        ? 'bg-uworld-navy text-white'
                        : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    Page {pg}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setZoom((z) => Math.max(0.6, +(z - 0.2).toFixed(1)))}
                  className="p-1.5 bg-white border border-slate-300 rounded hover:bg-slate-50"
                  title="Zoom Out"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <span className="font-mono w-12 text-center">{Math.round(zoom * 100)}%</span>
                <button
                  onClick={() => setZoom((z) => Math.min(2.4, +(z + 0.2).toFixed(1)))}
                  className="p-1.5 bg-white border border-slate-300 rounded hover:bg-slate-50"
                  title="Zoom In"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Rendered source page */}
            <div className="flex-1 overflow-auto bg-slate-700 p-6 flex justify-center">
              {pageImageUrl ? (
                <img
                  src={pageImageUrl}
                  alt={`Source PDF page ${activePageNum}`}
                  style={{ width: `${zoom * 760}px` }}
                  className="max-w-none h-fit shadow-2xl bg-white rounded"
                />
              ) : (
                <div className="text-slate-300 self-center">Source page image not available.</div>
              )}
            </div>
          </>
        ) : (
          <div className="flex-1 overflow-y-auto p-6 space-y-4 bg-slate-50">
            <div className="flex items-center justify-between">
              <p className="text-xs text-slate-600">
                Make any adjustments to the question text, answer choices, correct answer key, or explanation.
              </p>
              <div className="flex items-center gap-2">
                {saveMsg && (
                  <span className="text-xs font-medium text-emerald-700 flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" /> {saveMsg}
                  </span>
                )}
                <button
                  onClick={handleSave}
                  disabled={saving}
                  className="px-3.5 py-1.5 bg-uworld-navy hover:bg-uworld-navyDark text-white rounded-md text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  {saving ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Question Stem</label>
              <textarea
                rows={6}
                value={editStem}
                onChange={(e) => setEditStem(e.target.value)}
                className="w-full rounded-lg border border-slate-300 p-3 text-sm font-sans focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Answer Choices</label>
              <div className="space-y-2">
                {editChoices.map((ch, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <span className="w-7 text-center font-bold text-xs bg-slate-200 py-1.5 rounded">
                      {ch.label}
                    </span>
                    <input
                      type="text"
                      value={ch.text}
                      onChange={(e) => {
                        const copy = [...editChoices]
                        copy[idx] = { ...copy[idx], text: e.target.value }
                        setEditChoices(copy)
                      }}
                      className="flex-1 rounded border border-slate-300 px-3 py-1.5 text-sm"
                    />
                  </div>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Correct Answer (e.g. C)
                </label>
                <input
                  type="text"
                  maxLength={1}
                  value={editAnswer}
                  onChange={(e) => setEditAnswer(e.target.value.toUpperCase())}
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm font-bold uppercase"
                />
              </div>
              <div className="md:col-span-3">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Explanation</label>
                <textarea
                  rows={5}
                  value={editExplanation}
                  onChange={(e) => setEditExplanation(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 p-3 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
