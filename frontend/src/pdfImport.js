// Runs one job in a background worker. The worker is discarded afterwards to
// free its memory; the browser cache keeps later loads quick.
async function runWorker(job, onProgress) {
  const worker = new Worker(new URL('./pdfWorker.js', import.meta.url), { type: 'module' })
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => {
        if (data.type === 'progress') onProgress?.(data.message)
        else if (data.type === 'done') resolve(data.result)
        else reject(new Error(data.message))
      }
      worker.onerror = () => reject(new Error('The PDF reader could not start. Check your connection and try again.'))
      worker.postMessage(job)
    })
  } finally {
    worker.terminate()
  }
}

async function readPdf(file) {
  const bytes = await file.arrayBuffer()
  if (!bytes.byteLength) throw new Error(`${file.name} is empty.`)
  return bytes
}

// Returns { assessment, matched }. `matched` is set when an answer document is given.
export async function extractPdfInBrowser({ file, answersFile, title, onProgress }) {
  const result = await runWorker(
    {
      bytes: await readPdf(file),
      filename: file.name,
      title,
      answerBytes: answersFile ? await readPdf(answersFile) : null,
    },
    onProgress
  )
  if (result.assessment.is_scanned) {
    throw new Error('This PDF looks scanned (it has almost no selectable text). Import it in the local app with AI Vision mode instead.')
  }
  return result
}

export async function matchAnswersInBrowser({ answersFile, questions, onProgress }) {
  const slim = questions.map(({ id, number, choices }) => ({ id, number, choices }))
  const { matched } = await runWorker({ answerBytes: await readPdf(answersFile), questions: slim }, onProgress)
  return matched
}
