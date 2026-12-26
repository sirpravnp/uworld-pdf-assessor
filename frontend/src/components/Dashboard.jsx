import React, { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Clock,
  FileText,
  Image as ImageIcon,
  KeyRound,
  Lock,
  Play,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react'
import {
  addAnswers,
  createAttempt,
  createSampleAssessment,
  deleteAssessment,
  getAssessment,
  getAttempt,
  listAssessments,
} from '../api'
import { IS_STATIC_MODE, getUploadsStatus } from '../staticStore'
import LockedUploadsNotice from './LockedUploadsNotice'

const ANSWER_ACCEPT = '.pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const ANSWER_TYPE_ERROR = 'The answer document must be a PDF or Word (.docx) file. Save older .doc files as .docx first.'
const isAnswerDocument = (file) => /\.(pdf|docx)$/i.test(file.name)

const titleFromFile = (file) => file.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ')

export default function Dashboard({ onStartAttempt, onOpenReport, onLockVault }) {
  const [assessments, setAssessments] = useState([])
  const [loading, setLoading] = useState(true)
  const [uploading, setUploading] = useState(false)
  const [uploadStage, setUploadStage] = useState('')
  const [uploadsStatus, setUploadsStatus] = useState(getUploadsStatus())
  const [error, setError] = useState('')
  const [dragOver, setDragOver] = useState(false)

  // Upload form state
  const [selectedFile, setSelectedFile] = useState(null)
  const [customTitle, setCustomTitle] = useState('')
  const [extractionMode, setExtractionMode] = useState('auto') // 'auto' | 'native' | 'gemini' | 'openai'
  const [apiKey, setApiKey] = useState('')
  const fileInputRef = useRef(null)
  const [answersFile, setAnswersFile] = useState(null)

  // Adding an answer document to an existing assessment
  const cardAnswersInputRef = useRef(null)
  const [answersTargetId, setAnswersTargetId] = useState(null)
  const [answersNotice, setAnswersNotice] = useState(null) // { id, kind: 'busy' | 'done' | 'error', text }

  // Launch modal state
  const [launchTarget, setLaunchTarget] = useState(null)
  const [testMode, setTestMode] = useState('tutor') // 'tutor' | 'timed' | 'untimed'
  const [customMinutes, setCustomMinutes] = useState('')
  const [randomize, setRandomize] = useState(false)
  const [launching, setLaunching] = useState(false)

  const refresh = async () => {
    setLoading(true)
    try {
      const data = await listAssessments()
      setAssessments(data)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    refresh()
  }, [])

  const handleFileChosen = (file) => {
    if (!file) return
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      setError('Please select a .pdf file.')
      return
    }
    setError('')
    setSelectedFile(file)
    // Follow the file name unless the user typed their own title
    if (!customTitle || (selectedFile && customTitle === titleFromFile(selectedFile))) {
      setCustomTitle(titleFromFile(file))
    }
  }

  const handleAnswersChosen = (file) => {
    if (file && !isAnswerDocument(file)) {
      setError(ANSWER_TYPE_ERROR)
      return
    }
    setError('')
    setAnswersFile(file || null)
  }

  const handleCardAnswers = async (file) => {
    const id = answersTargetId
    if (!file || !id) return
    const notify = (kind, text) => setAnswersNotice({ id, kind, text })
    if (!isAnswerDocument(file)) {
      notify('error', ANSWER_TYPE_ERROR)
      return
    }
    notify('busy', 'Reading answer document...')
    try {
      const { summary } = await addAnswers(id, { file, onProgress: (text) => notify('busy', text) })
      await refresh()
      notify('done', summary)
    } catch (err) {
      notify('error', err.message)
    }
  }

  const handleUpload = async (e) => {
    e.preventDefault()
    if (!selectedFile) {
      setError('Please select a PDF file first.')
      return
    }
    if ((extractionMode === 'gemini' || extractionMode === 'openai') && !apiKey.trim()) {
      setError(`Please enter your ${extractionMode === 'gemini' ? 'Gemini' : 'OpenAI'} API key for AI Vision mode.`)
      return
    }

    setUploading(true)
    setError('')
    try {
      const { uploadPdf } = await import('../api')
      const created = await uploadPdf({
        file: selectedFile,
        answersFile,
        title: customTitle,
        extractionMode,
        apiKey: apiKey.trim() || undefined,
        onProgress: setUploadStage,
      })
      setSelectedFile(null)
      setAnswersFile(null)
      setCustomTitle('')
      await refresh()
      // Open launch settings immediately so user can go straight to the test
      setLaunchTarget(created)
    } catch (err) {
      setError(err.message)
    } finally {
      setUploading(false)
      setUploadStage('')
    }
  }

  const handleCreateSample = async () => {
    setUploading(true)
    setError('')
    try {
      const created = await createSampleAssessment()
      await refresh()
      setLaunchTarget(created)
    } catch (err) {
      setError(err.message)
    } finally {
      setUploading(false)
    }
  }

  const handleLaunchConfirm = async () => {
    if (!launchTarget) return
    setLaunching(true)
    try {
      const fullAssessment = await getAssessment(launchTarget.id)
      const attempt = await createAttempt(launchTarget.id, {
        mode: testMode,
        timeLimitMinutes: testMode === 'timed' && customMinutes ? Number(customMinutes) : null,
        randomize,
      })
      setLaunchTarget(null)
      onStartAttempt(fullAssessment, attempt)
    } catch (err) {
      setError(err.message)
    } finally {
      setLaunching(false)
    }
  }

  const handleResume = async (meta) => {
    if (!meta.latest_attempt) return
    try {
      const [fullAssessment, attempt] = await Promise.all([
        getAssessment(meta.id),
        getAttempt(meta.latest_attempt.id),
      ])
      if (attempt.status === 'completed') {
        onOpenReport(fullAssessment, attempt)
      } else {
        onStartAttempt(fullAssessment, attempt)
      }
    } catch (err) {
      setError(err.message)
    }
  }

  const handleDelete = async (id, title) => {
    if (!window.confirm(`Delete "${title}" and its saved attempts?`)) return
    try {
      await deleteAssessment(id)
      await refresh()
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col">
      {/* Top Navbar */}
      <header className="bg-uworld-navy text-white shadow-md">
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-sky-500/20 border border-sky-400/40 flex items-center justify-center">
              <BookOpen className="w-5 h-5 text-sky-300" />
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight">PDF → UWorld Assessment Studio</h1>
              <p className="text-xs text-slate-300">
                Verbatim PDF extraction • Timer • USMLE Lab Values • Source PDF Verification
              </p>
            </div>
          </div>

          {IS_STATIC_MODE ? (
            onLockVault && (
              <button
                onClick={onLockVault}
                className="px-3.5 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold flex items-center gap-1.5 transition"
              >
                <Lock className="w-4 h-4 text-sky-300" />
                Lock Vault
              </button>
            )
          ) : (
            <button
              onClick={handleCreateSample}
              disabled={uploading}
              className="px-3.5 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold flex items-center gap-1.5 transition disabled:opacity-50"
            >
              <Sparkles className="w-4 h-4 text-amber-300" />
              Load Sample USMLE Block
            </button>
          )}
        </div>
      </header>

      <main
        className="max-w-6xl w-full mx-auto px-6 py-8 flex-1 grid grid-cols-1 content-start lg:grid-cols-12 gap-8"
      >
        {/* Left: PDF Upload Panel */}
        <section className="lg:col-span-5 space-y-4">
          {IS_STATIC_MODE && uploadsStatus === 'needs-old-password' && (
            <LockedUploadsNotice
              onResolved={() => {
                setUploadsStatus(getUploadsStatus())
                refresh()
              }}
            />
          )}
          <form
            onSubmit={handleUpload}
            className="bg-white rounded-xl shadow-sm border border-slate-200 p-6 space-y-5"
          >
            <div>
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Upload className="w-4 h-4 text-uworld-blue" />
                Import Exam PDF
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {IS_STATIC_MODE
                  ? 'Converted in your browser and saved only on this device. The PDF is never sent anywhere.'
                  : 'Extracts questions, lab tables, embedded figures, and answer keys verbatim.'}
              </p>
            </div>

            {/* Drop zone */}
            <div
              onDragOver={(e) => {
                e.preventDefault()
                setDragOver(true)
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault()
                setDragOver(false)
                handleFileChosen(e.dataTransfer.files?.[0])
              }}
              onClick={() => fileInputRef.current?.click()}
              className={`border-2 border-dashed rounded-xl p-6 text-center cursor-pointer transition ${
                dragOver
                  ? 'border-blue-500 bg-blue-50'
                  : selectedFile
                  ? 'border-emerald-400 bg-emerald-50/40'
                  : 'border-slate-300 hover:border-uworld-blue hover:bg-slate-50'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="application/pdf,.pdf"
                className="hidden"
                onChange={(e) => handleFileChosen(e.target.files?.[0])}
              />
              {selectedFile ? (
                <div className="space-y-1">
                  <FileText className="w-8 h-8 text-emerald-600 mx-auto" />
                  <p className="text-sm font-semibold text-slate-800 truncate">{selectedFile.name}</p>
                  <p className="text-xs text-slate-500">
                    {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB • Click to change
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <Upload className="w-8 h-8 text-slate-400 mx-auto" />
                  <p className="text-sm font-medium text-slate-700">
                    Drop a PDF here or click to browse
                  </p>
                  <p className="text-xs text-slate-400">
                    {IS_STATIC_MODE
                      ? 'Needs a PDF with selectable text. Scanned PDFs work only in the local app.'
                      : 'Supports digital exam PDFs, lab tables, ECG/radiology images, and scanned PDFs'}
                  </p>
                </div>
              )}
            </div>

            {/* Answer document */}
            <div>
              <label htmlFor="answers-file" className="block text-xs font-semibold text-slate-700 mb-1">
                Answer Document (optional, PDF or Word)
              </label>
              {answersFile ? (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-400 bg-emerald-50/40 px-3 py-2 text-xs">
                  <span className="font-medium text-slate-800 truncate">{answersFile.name}</span>
                  <button
                    type="button"
                    onClick={() => setAnswersFile(null)}
                    className="text-slate-500 hover:text-red-600 font-semibold"
                  >
                    Remove
                  </button>
                </div>
              ) : (
                <input
                  id="answers-file"
                  type="file"
                  accept={ANSWER_ACCEPT}
                  onChange={(e) => handleAnswersChosen(e.target.files?.[0])}
                  className="w-full text-xs text-slate-500 file:mr-3 file:px-3 file:py-2 file:rounded-lg file:border-0 file:bg-slate-100 file:text-slate-700 file:font-semibold file:cursor-pointer"
                />
              )}
              <p className="text-[11px] text-slate-500 mt-1">
                If answers are in a separate file, add it here. They are matched by question number.
              </p>
            </div>

            {/* Title */}
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Assessment Title (optional)
              </label>
              <input
                type="text"
                value={customTitle}
                onChange={(e) => setCustomTitle(e.target.value)}
                placeholder="e.g., NBME Form 12 — Block 1"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            {/* Extraction Mode (the static site always uses the native engine) */}
            {!IS_STATIC_MODE && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Transcription Engine
              </label>
              <div className="space-y-2">
                {[
                  {
                    id: 'auto',
                    title: 'Exact Local Native (Recommended)',
                    desc: 'Zero-hallucination native PDF text, tables & high-DPI figure crops.',
                  },
                  {
                    id: 'gemini',
                    title: 'Gemini Vision API (Scanned PDFs)',
                    desc: 'Strict verbatim transcription using your Gemini API key.',
                  },
                  {
                    id: 'openai',
                    title: 'OpenAI Vision API (Scanned PDFs)',
                    desc: 'Strict verbatim transcription using your OpenAI GPT-4o key.',
                  },
                ].map((opt) => (
                  <label
                    key={opt.id}
                    className={`flex items-start gap-2.5 p-2.5 rounded-lg border cursor-pointer transition ${
                      extractionMode === opt.id
                        ? 'border-uworld-blue bg-blue-50/50'
                        : 'border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="radio"
                      name="extractionMode"
                      value={opt.id}
                      checked={extractionMode === opt.id}
                      onChange={() => setExtractionMode(opt.id)}
                      className="mt-0.5"
                    />
                    <div>
                      <div className="text-xs font-semibold text-slate-800">{opt.title}</div>
                      <div className="text-[11px] text-slate-500">{opt.desc}</div>
                    </div>
                  </label>
                ))}
              </div>
            </div>
            )}

            {/* Optional API Key */}
            {(extractionMode === 'gemini' || extractionMode === 'openai') && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {extractionMode === 'gemini' ? 'Google Gemini API Key' : 'OpenAI API Key'}
                </label>
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="Paste API key (used only for this extraction, never saved)"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            )}

            {IS_STATIC_MODE && uploadsStatus === 'unavailable' && (
              <p className="text-xs text-amber-700">
                This browser is blocking storage, so uploads cannot be saved. Private browsing is a common cause.
              </p>
            )}

            {error && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={!selectedFile || uploading || (IS_STATIC_MODE && uploadsStatus !== 'ready')}
              className="w-full py-2.5 rounded-lg bg-uworld-navy hover:bg-uworld-navyDark text-white font-semibold text-sm shadow transition disabled:opacity-50"
            >
              {uploading ? uploadStage || 'Extracting Questions & Figures...' : 'Convert PDF & Start Assessment'}
            </button>
          </form>
        </section>

        {/* Right: Imported Question Banks */}
        <section className="lg:col-span-7 min-w-0 space-y-4">
          <input
            ref={cardAnswersInputRef}
            type="file"
            accept={ANSWER_ACCEPT}
            aria-label="Answer document for this assessment"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = '' // allow choosing the same file again
              handleCardAnswers(file)
            }}
          />
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900">
              Your Imported Assessments ({assessments.length})
            </h2>
          </div>

          {loading ? (
            <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-sm text-slate-500">
              Loading assessments...
            </div>
          ) : assessments.length === 0 ? (
            <div className="bg-white rounded-xl border border-slate-200 p-10 text-center space-y-3">
              <FileText className="w-10 h-10 text-slate-300 mx-auto" />
              <p className="text-sm font-medium text-slate-700">No PDF assessments imported yet</p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                {IS_STATIC_MODE ? (
                  'Upload an exam PDF to get started.'
                ) : (
                  <>
                    Upload any exam PDF on the left, or click{' '}
                    <button
                      onClick={handleCreateSample}
                      className="text-uworld-blue font-semibold underline"
                    >
                      Load Sample USMLE Block
                    </button>{' '}
                    to try the UWorld interface right away.
                  </>
                )}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {assessments.map((a) => {
                const latest = a.latest_attempt
                return (
                  <div
                    key={a.id}
                    className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 hover:border-slate-300 transition"
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <h3 className="font-bold text-slate-900 text-base truncate">{a.title}</h3>
                        <p className="text-xs text-slate-500 truncate mt-0.5">{a.filename}</p>

                        <div className="flex flex-wrap items-center gap-2 mt-3 text-xs">
                          <span className="px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 font-medium">
                            {a.question_count} Questions
                          </span>
                          <span className="px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 font-medium">
                            {a.page_count} Pages
                          </span>
                          {a.uploaded && (
                            <span className="px-2.5 py-0.5 rounded-full bg-sky-50 text-sky-700 font-medium">
                              On this device
                            </span>
                          )}
                          {a.image_count > 0 && (
                            <span className="px-2.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-medium inline-flex items-center gap-1">
                              <ImageIcon className="w-3 h-3" /> {a.image_count} Figure{a.image_count > 1 ? 's' : ''}
                            </span>
                          )}
                          {a.extraction_method !== 'screenshot' && (
                          <span
                            className={`px-2.5 py-0.5 rounded-full font-medium inline-flex items-center gap-1 ${
                              a.avg_verbatim_score >= 98
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-amber-50 text-amber-700'
                            }`}
                          >
                            <ShieldCheck className="w-3.5 h-3.5" />
                            {a.avg_verbatim_score}% Verbatim
                          </span>
                          )}
                        </div>

                        {a.warnings?.length > 0 && (
                          <div className="mt-2.5 text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5">
                            {a.warnings.map((w) => (
                              <p key={w}>{w}</p>
                            ))}
                          </div>
                        )}

                        <button
                          onClick={() => {
                            setAnswersTargetId(a.id)
                            cardAnswersInputRef.current?.click()
                          }}
                          disabled={answersNotice?.kind === 'busy' || (IS_STATIC_MODE && uploadsStatus !== 'ready')}
                          className="mt-3 text-xs font-semibold text-uworld-blue hover:underline flex items-center gap-1 disabled:opacity-50"
                        >
                          <KeyRound className="w-3.5 h-3.5" />
                          Add answer document
                        </button>
                        {answersNotice?.id === a.id && (
                          <p
                            role="status"
                            className={`mt-1.5 text-xs ${
                              { busy: 'text-slate-500', done: 'text-emerald-700', error: 'text-red-700' }[answersNotice.kind]
                            }`}
                          >
                            {answersNotice.text}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-col items-end gap-2 shrink-0">
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => {
                              setTestMode('tutor')
                              setCustomMinutes('')
                              setRandomize(false)
                              setLaunchTarget(a)
                            }}
                            className="px-3.5 py-1.5 rounded-lg bg-uworld-navy hover:bg-uworld-navyDark text-white text-xs font-semibold flex items-center gap-1.5 transition"
                          >
                            <Play className="w-3.5 h-3.5" />
                            Start Test
                          </button>
                          {(!IS_STATIC_MODE || a.uploaded) && (
                            <button
                              onClick={() => handleDelete(a.id, a.title)}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition"
                              title="Delete assessment"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>

                        {latest && (
                          <button
                            onClick={() => handleResume(a)}
                            className="text-xs font-semibold text-uworld-blue hover:underline flex items-center gap-1"
                          >
                            {latest.status === 'completed' ? (
                              <>
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                View Last Report ({latest.mode})
                              </>
                            ) : (
                              <>
                                <RotateCcw className="w-3.5 h-3.5" />
                                Resume ({Object.keys(latest.answers || {}).length}/{a.question_count})
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      </main>

      {/* Launch Test Configuration Modal */}
      {launchTarget && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full overflow-hidden">
            <div className="bg-uworld-navy text-white px-5 py-3.5">
              <h3 className="font-bold text-base">Configure Test Block</h3>
              <p className="text-xs text-slate-300 truncate">{launchTarget.title}</p>
            </div>
            <div className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-2">Test Mode</label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { id: 'tutor', label: 'Tutor', desc: 'Instant feedback' },
                    { id: 'timed', label: 'Timed', desc: 'Exam countdown' },
                    { id: 'untimed', label: 'Untimed', desc: 'End review' },
                  ].map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setTestMode(m.id)}
                      className={`p-2.5 rounded-lg border text-left transition ${
                        testMode === m.id
                          ? 'border-uworld-navy bg-blue-50 ring-1 ring-uworld-navy'
                          : 'border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <div className="text-xs font-bold text-slate-900">{m.label}</div>
                      <div className="text-[11px] text-slate-500">{m.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              {testMode === 'timed' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1 flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" />
                    Block Time Limit (minutes)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={300}
                    value={customMinutes}
                    onChange={(e) => setCustomMinutes(e.target.value)}
                    placeholder={`Default: ${Math.max(1, Math.ceil((launchTarget.question_count * 90) / 60))} min (90s / question)`}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              )}

              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={randomize}
                  onChange={(e) => setRandomize(e.target.checked)}
                  className="rounded"
                />
                Randomize question order
              </label>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setLaunchTarget(null)}
                  className="px-4 py-2 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={launching}
                  onClick={handleLaunchConfirm}
                  className="px-5 py-2 rounded-lg bg-uworld-navy hover:bg-uworld-navyDark text-white text-xs font-semibold shadow disabled:opacity-50"
                >
                  {launching ? 'Starting...' : 'Begin Block'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
