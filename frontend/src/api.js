import {
  IS_STATIC_MODE,
  staticAddAnswers,
  staticCreateAttempt,
  staticDeleteAssessment,
  staticGetAssessment,
  staticGetAttempt,
  staticListAssessments,
  staticUpdateAttempt,
  staticUpdateQuestion,
  staticUploadPdf,
} from './staticStore'

const API_BASE = '/api'

async function handleResponse(res) {
  if (!res.ok) {
    let msg = `Request failed (${res.status})`
    try {
      const data = await res.json()
      if (data.detail) msg = data.detail
    } catch {
      // ignore
    }
    throw new Error(msg)
  }
  return res.json()
}

export async function listAssessments() {
  if (IS_STATIC_MODE) return staticListAssessments()
  const res = await fetch(`${API_BASE}/assessments`)
  return handleResponse(res)
}

export async function getAssessment(id) {
  if (IS_STATIC_MODE) return staticGetAssessment(id)
  const res = await fetch(`${API_BASE}/assessments/${id}`)
  return handleResponse(res)
}

export async function uploadPdf({ file, answersFile, title, extractionMode, apiKey, onProgress }) {
  if (IS_STATIC_MODE) return staticUploadPdf({ file, answersFile, title, onProgress })
  const form = new FormData()
  form.append('file', file)
  if (answersFile) form.append('answers_file', answersFile)
  if (title) form.append('title', title)
  form.append('extraction_mode', extractionMode || 'auto')
  if (apiKey) form.append('api_key', apiKey)

  const res = await fetch(`${API_BASE}/assessments/upload`, {
    method: 'POST',
    body: form,
  })
  return handleResponse(res)
}

export async function addAnswers(id, { file, onProgress }) {
  if (IS_STATIC_MODE) return staticAddAnswers(id, { file, onProgress })
  const form = new FormData()
  form.append('file', file)
  const res = await fetch(`${API_BASE}/assessments/${id}/answers`, { method: 'POST', body: form })
  return handleResponse(res)
}

export async function createSampleAssessment() {
  if (IS_STATIC_MODE) {
    throw new Error('Sample generation runs in local mode.')
  }
  const res = await fetch(`${API_BASE}/assessments/sample`, { method: 'POST' })
  return handleResponse(res)
}

export async function deleteAssessment(id) {
  if (IS_STATIC_MODE) return staticDeleteAssessment(id)
  const res = await fetch(`${API_BASE}/assessments/${id}`, { method: 'DELETE' })
  return handleResponse(res)
}

export async function updateQuestion(assessmentId, questionId, payload) {
  if (IS_STATIC_MODE) return staticUpdateQuestion(assessmentId, questionId, payload)
  const res = await fetch(`${API_BASE}/assessments/${assessmentId}/questions/${questionId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  return handleResponse(res)
}

export async function createAttempt(assessmentId, { mode, timeLimitMinutes, randomize }) {
  if (IS_STATIC_MODE) return staticCreateAttempt(assessmentId, { mode, timeLimitMinutes, randomize })
  const res = await fetch(`${API_BASE}/assessments/${assessmentId}/attempts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode,
      time_limit_minutes: timeLimitMinutes || null,
      randomize: Boolean(randomize),
    }),
  })
  return handleResponse(res)
}

export async function getAttempt(attemptId) {
  if (IS_STATIC_MODE) return staticGetAttempt(attemptId)
  const res = await fetch(`${API_BASE}/attempts/${attemptId}`)
  return handleResponse(res)
}

export async function updateAttempt(attemptId, payload) {
  if (IS_STATIC_MODE) return staticUpdateAttempt(attemptId, payload)
  const res = await fetch(`${API_BASE}/attempts/${attemptId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  return handleResponse(res)
}
