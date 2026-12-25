// Static-mode encrypted vault & localStorage store for GitHub Pages

import {
  canSaveUploads,
  closeUploads,
  deleteUpload,
  discardLockedUploads,
  openUploads,
  recoverUploads,
  saveUpload,
} from './uploadStore'

export const IS_STATIC_MODE = import.meta.env.VITE_STATIC_MODE === 'true'

const ATTEMPTS_KEY = 'uworld_pdf_static_attempts_v1'
const EDITS_KEY = 'uworld_pdf_static_question_edits_v1'

let publishedAssessments = [] // As decrypted from the vault, before anything saved on this device
let savedAnswers = {} // Published assessment id -> answers added on this device
let unlockedAssessments = null // Array of full Assessment objects in memory only
let uploadsStatus = 'ready' // 'ready' | 'needs-old-password' | 'unavailable'

function base64ToBytes(b64) {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function isVaultUnlocked() {
  return Array.isArray(unlockedAssessments)
}

export function lockVault() {
  unlockedAssessments = null
  publishedAssessments = []
  savedAnswers = {}
  closeUploads()
}

export async function unlockVaultWithPassword(password) {
  const res = await fetch('./vault.enc.json', { cache: 'no-store' })
  if (!res.ok) {
    throw new Error('Could not load encrypted assessment vault (vault.enc.json).')
  }
  const vault = await res.json()
  const salt = base64ToBytes(vault.salt)
  const iv = base64ToBytes(vault.iv)
  const ciphertext = base64ToBytes(vault.ciphertext)
  const iterations = vault.iterations || 310000

  const enc = new TextEncoder()
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    'PBKDF2',
    false,
    ['deriveKey']
  )
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  )

  let plainBuf
  try {
    plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext)
  } catch {
    throw new Error('Incorrect password. Please try again.')
  }

  const jsonStr = new TextDecoder().decode(plainBuf)
  const parsed = JSON.parse(jsonStr)
  publishedAssessments = parsed.assessments || []

  // Uploads are a bonus: a browser that blocks storage can still open the vault
  let records = []
  try {
    const opened = await openUploads(password)
    records = opened.uploads
    uploadsStatus = opened.needsOldPassword ? 'needs-old-password' : 'ready'
  } catch (err) {
    console.error(err)
    uploadsStatus = 'unavailable'
  }
  unlockedAssessments = combineWithSaved(records)
  return unlockedAssessments
}

const SUMMARY_PREFIX = 'Matched answers for' // same as backend/answer_key.py

function applyAnswers(assessment, matched) {
  const warnings = (assessment.warnings || []).filter((w) => !w.startsWith(SUMMARY_PREFIX))
  const questions = assessment.questions.map((q) => ({ ...q, ...matched.updates[q.id] }))
  // Answers can arrive in several documents, so judge by the combined result
  const complete = questions.every((q) => q.correct_answer)
  return { ...assessment, questions, warnings: complete ? warnings : [matched.summary, ...warnings] }
}

// Saved records are either whole uploads, or answers added to a published
// assessment (these have `answers_for`). Manual edits go on last.
function combineWithSaved(records) {
  savedAnswers = Object.fromEntries(records.filter((r) => r.answers_for).map((r) => [r.answers_for, r.matched]))
  const published = publishedAssessments.map((a) => (savedAnswers[a.id] ? applyAnswers(a, savedAnswers[a.id]) : a))
  return [...records.filter((r) => !r.answers_for), ...applyLocalQuestionEdits(published)]
}

export const getUploadsStatus = () => uploadsStatus

export async function staticRecoverUploads(oldPassword) {
  const records = await recoverUploads(oldPassword)
  uploadsStatus = 'ready'
  unlockedAssessments = combineWithSaved(records)
}

export async function staticDiscardLockedUploads() {
  await discardLockedUploads()
  uploadsStatus = 'ready'
}

export async function staticUploadPdf({ file, answersFile, title, onProgress }) {
  if (!canSaveUploads()) throw new Error('This browser is not able to save uploads right now.')
  const { extractPdfInBrowser } = await import('./pdfImport')
  const result = await extractPdfInBrowser({ file, answersFile, title, onProgress })
  const extracted = { ...result.assessment, uploaded: true }
  const assessment = result.matched ? applyAnswers(extracted, result.matched) : extracted
  onProgress?.('Saving on this device...')
  await saveUpload(assessment)
  unlockedAssessments = [assessment, ...(unlockedAssessments || [])]
  return assessment
}

export async function staticAddAnswers(id, { file, onProgress }) {
  if (!canSaveUploads()) throw new Error('This browser is not able to save answers right now.')
  const { matchAnswersInBrowser } = await import('./pdfImport')
  const matched = await matchAnswersInBrowser({
    answersFile: file,
    questions: staticGetAssessment(id).questions,
    onProgress,
  })
  // Read again: the assessment may have been edited while the PDF was processed
  const updated = applyAnswers(staticGetAssessment(id), matched)
  if (updated.uploaded) {
    await saveUpload(updated)
  } else {
    const updates = { ...savedAnswers[id]?.updates }
    for (const [questionId, update] of Object.entries(matched.updates)) {
      updates[questionId] = { ...updates[questionId], ...update }
    }
    const combined = { ...matched, updates }
    await saveUpload({ id: `answers:${id}`, answers_for: id, matched: combined })
    savedAnswers[id] = combined
    dropEditedAnswers(id, matched.updates)
  }
  unlockedAssessments = unlockedAssessments.map((a) => (a.id === id ? updated : a))
  return { summary: matched.summary }
}

// Edits are applied over added answers, so an older edit would hide the new ones.
function dropEditedAnswers(assessmentId, updates) {
  const edits = loadEditsMap()
  for (const [questionId, update] of Object.entries(updates)) {
    const edit = edits[`${assessmentId}::${questionId}`]
    if (edit) for (const field of Object.keys(update)) delete edit[field]
  }
  localStorage.setItem(EDITS_KEY, JSON.stringify(edits))
}

export async function staticDeleteAssessment(id) {
  if (!staticGetAssessment(id).uploaded) throw new Error('Only PDFs uploaded on this device can be deleted here.')
  await deleteUpload(id)
  unlockedAssessments = unlockedAssessments.filter((a) => a.id !== id)
  saveAttempts(loadAttempts().filter((att) => att.assessment_id !== id))
  return { deleted: true }
}

function loadEditsMap() {
  try {
    return JSON.parse(localStorage.getItem(EDITS_KEY) || '{}')
  } catch {
    return {}
  }
}

function applyLocalQuestionEdits(assessments) {
  const edits = loadEditsMap()
  return assessments.map((a) => ({
    ...a,
    questions: (a.questions || []).map((q) => {
      const patch = edits[`${a.id}::${q.id}`]
      return patch ? { ...q, ...patch } : q
    }),
  }))
}

function loadAttempts() {
  try {
    return JSON.parse(localStorage.getItem(ATTEMPTS_KEY) || '[]')
  } catch {
    return []
  }
}

function saveAttempts(list) {
  localStorage.setItem(ATTEMPTS_KEY, JSON.stringify(list))
}

export function staticListAssessments() {
  const assessments = unlockedAssessments || []
  const attempts = loadAttempts()
  return assessments.map((a) => {
    const mine = attempts
      .filter((att) => att.assessment_id === a.id)
      .sort((x, y) => (y.updated_at || '').localeCompare(x.updated_at || ''))
    const { questions, page_images, ...meta } = a
    return {
      ...meta,
      attempt_count: mine.length,
      latest_attempt: mine[0] || null,
    }
  })
}

export function staticGetAssessment(id) {
  const found = (unlockedAssessments || []).find((a) => a.id === id)
  if (!found) throw new Error('Assessment not found.')
  return found
}

export async function staticUpdateQuestion(assessmentId, questionId, payload) {
  const current = staticGetAssessment(assessmentId)
  if (current.uploaded) {
    const updated = {
      ...current,
      questions: current.questions.map((q) => (q.id === questionId ? { ...q, ...payload } : q)),
    }
    await saveUpload(updated)
    unlockedAssessments = unlockedAssessments.map((a) => (a.id === assessmentId ? updated : a))
    return updated
  }

  const edits = loadEditsMap()
  const key = `${assessmentId}::${questionId}`
  edits[key] = { ...(edits[key] || {}), ...payload }
  localStorage.setItem(EDITS_KEY, JSON.stringify(edits))

  unlockedAssessments = (unlockedAssessments || []).map((a) => {
    if (a.id !== assessmentId) return a
    return {
      ...a,
      questions: a.questions.map((q) => (q.id === questionId ? { ...q, ...payload } : q)),
    }
  })
  return staticGetAssessment(assessmentId)
}

export function staticCreateAttempt(assessmentId, { mode, timeLimitMinutes, randomize }) {
  const assessment = staticGetAssessment(assessmentId)
  const qIds = assessment.questions.map((q) => q.id)
  if (randomize) {
    for (let i = qIds.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[qIds[i], qIds[j]] = [qIds[j], qIds[i]]
    }
  }

  let timeLimitSeconds = 0
  if (mode === 'timed') {
    timeLimitSeconds =
      timeLimitMinutes && timeLimitMinutes > 0
        ? Math.floor(timeLimitMinutes * 60)
        : Math.max(60, qIds.length * 90)
  }

  const now = new Date().toISOString()
  const attempt = {
    id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    assessment_id: assessmentId,
    mode: mode || 'tutor',
    time_limit_seconds: timeLimitSeconds,
    elapsed_seconds: 0,
    current_index: 0,
    status: 'in_progress',
    question_order: qIds,
    answers: {},
    submitted: {},
    strikethroughs: {},
    flagged: {},
    notes: {},
    highlights: {},
    question_times: {},
    created_at: now,
    updated_at: now,
  }
  const list = loadAttempts()
  list.unshift(attempt)
  saveAttempts(list)
  return attempt
}

export function staticGetAttempt(attemptId) {
  const found = loadAttempts().find((a) => a.id === attemptId)
  if (!found) throw new Error('Attempt not found.')
  return found
}

export function staticUpdateAttempt(attemptId, payload) {
  const list = loadAttempts()
  const idx = list.findIndex((a) => a.id === attemptId)
  if (idx === -1) throw new Error('Attempt not found.')
  const updated = {
    ...list[idx],
    ...payload,
    updated_at: new Date().toISOString(),
  }
  list[idx] = updated
  saveAttempts(list)
  return updated
}
