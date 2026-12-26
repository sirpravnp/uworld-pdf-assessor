// Runs the same Python extractor as the local app (backend/extractor.py) inside
// the browser via Pyodide. The PDF is never sent anywhere.
import initPy from '../../backend/__init__.py?raw'
import modelsPy from '../../backend/models.py?raw'
import extractorPy from '../../backend/extractor.py?raw'
import answerKeyPy from '../../backend/answer_key.py?raw'
import docxToPdfPy from '../../backend/docx_to_pdf.py?raw'
import screenshotExamPy from '../../backend/screenshot_exam.py?raw'
import staticMediaPy from '../../backend/static_media.py?raw'

const PYODIDE_URL = 'https://cdn.jsdelivr.net/pyodide/v0.29.5/full/'
const PYODIDE_PACKAGES = ['pymupdf', 'pillow', 'pydantic', 'httpx', 'cryptography', 'charset-normalizer']

// Pure-Python wheels that Pyodide does not bundle. Versions match backend/requirements.txt.
const PYPI_WHEELS = [
  {
    url: 'https://files.pythonhosted.org/packages/18/fe/eebf169301bd1c1c69d639e81ba226d333d35c5ad105b7cd3cfc40a44862/pdfplumber-0.11.5-py3-none-any.whl',
    sha256: 'a6e0921a57e0ef7356001a0fd811250b0e37a0b42630a922ee48f55cdd534070',
  },
  {
    url: 'https://files.pythonhosted.org/packages/eb/9c/e46fe7502b32d7db6af6e36a9105abb93301fa1ec475b5ddcba8b35ae23a/pdfminer.six-20231228-py3-none-any.whl',
    sha256: 'e8d3c3310e6fbc1fe414090123ab01351634b4ecb021232206c4c9a8ca3e3b8f',
  },
]

const progress = (message) => self.postMessage({ type: 'progress', message })

async function fetchVerifiedWheel({ url, sha256 }) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Could not download the PDF reader (${res.status}).`)
  const buf = await res.arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buf))
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')
  if (hex !== sha256) throw new Error('The PDF reader download failed its integrity check.')
  return buf
}

async function loadPython() {
  const { loadPyodide } = await import(/* @vite-ignore */ `${PYODIDE_URL}pyodide.mjs`)
  const wheelsPromise = Promise.all(PYPI_WHEELS.map(fetchVerifiedWheel))
  wheelsPromise.catch(() => {}) // surfaced by the await below
  const py = await loadPyodide({ indexURL: PYODIDE_URL })
  await py.loadPackage(PYODIDE_PACKAGES)
  for (const wheel of await wheelsPromise) py.unpackArchive(wheel, 'wheel')

  py.FS.mkdirTree('/app/backend')
  const sources = {
    __init__: initPy,
    models: modelsPy,
    extractor: extractorPy,
    screenshot_exam: screenshotExamPy,
    docx_to_pdf: docxToPdfPy,
    answer_key: answerKeyPy,
    static_media: staticMediaPy,
  }
  for (const [name, source] of Object.entries(sources)) {
    py.FS.writeFile(`/app/backend/${name}.py`, source)
  }
  return py
}

const SETUP = `
import json, sys, types
sys.path.insert(0, "/app")
# pdfplumber imports pypdfium2 only for page previews, which the extractor never uses
sys.modules.setdefault("pypdfium2", types.ModuleType("pypdfium2"))
from pathlib import Path
from backend.answer_key import match_answers, parse_answer_document
from backend.extractor import extract_pdf_assessment
from backend.static_media import inline_media
`

const EXTRACT = `
_media = Path("/tmp/media")
_assessment = await extract_pdf_assessment(
    pdf_path=Path("/tmp/upload.pdf"),
    original_filename=upload_filename,
    title=upload_title,
    media_root=_media,
    extraction_mode="native",
)
_data = inline_media(_assessment.model_dump(), _media)
questions_json = json.dumps(_data["questions"])
json.dumps(_data, ensure_ascii=False)
`

const MATCH_ANSWERS = `
json.dumps(match_answers(json.loads(questions_json), parse_answer_document(Path("/tmp/answers"))), ensure_ascii=False)
`

// Send `bytes` to convert a PDF, `answerBytes` to read an answer document, or
// both. With answers only, `questions` are the ones to match against.
self.onmessage = async ({ data: { bytes, filename, title, answerBytes, questions } }) => {
  try {
    progress('Loading the PDF reader (slower the first time)...')
    const py = await loadPython()
    await py.runPythonAsync(SETUP)
    const result = {}
    if (bytes) {
      progress('Extracting questions & figures...')
      py.FS.writeFile('/tmp/upload.pdf', new Uint8Array(bytes))
      py.globals.set('upload_filename', filename)
      py.globals.set('upload_title', title || '')
      result.assessment = JSON.parse(await py.runPythonAsync(EXTRACT))
    } else {
      py.globals.set('questions_json', JSON.stringify(questions))
    }
    if (answerBytes) {
      progress('Matching answers...')
      py.FS.writeFile('/tmp/answers', new Uint8Array(answerBytes))
      result.matched = JSON.parse(await py.runPythonAsync(MATCH_ANSWERS))
    }
    self.postMessage({ type: 'done', result })
  } catch (err) {
    console.error(err)
    // Python errors arrive as a full traceback; the last line is the useful one
    const lines = String(err?.message || err).trim().split('\n')
    self.postMessage({ type: 'error', message: lines[lines.length - 1].replace(/^ValueError: /, '') })
  }
}
