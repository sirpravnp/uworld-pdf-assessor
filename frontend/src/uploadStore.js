// PDFs uploaded on the static site, and answers added to published assessments,
// kept in this browser's IndexedDB.
//
// Each upload is encrypted with a random data key. The data key is itself stored
// encrypted under the site password, so changing the site password only means
// re-encrypting that one key (see recoverUploads), never losing the uploads.

const DB_NAME = 'uworld_pdf_uploads'
const KEY_ID = 'data-key'
const ITERATIONS = 310000

let passwordKey = null // { key, salt } for the current site password
let dataKey = null

const asPromise = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })

async function withStore(name, mode, fn) {
  const open = indexedDB.open(DB_NAME, 1)
  open.onupgradeneeded = () => {
    open.result.createObjectStore('keys', { keyPath: 'id' })
    open.result.createObjectStore('uploads', { keyPath: 'id' })
  }
  const db = await asPromise(open)
  try {
    const tx = db.transaction(name, mode)
    const committed = new Promise((resolve, reject) => {
      tx.oncomplete = resolve
      tx.onabort = () => reject(tx.error)
    })
    committed.catch(() => {}) // also reported by the await below
    const result = await asPromise(fn(tx.objectStore(name)))
    await committed
    return result
  } finally {
    db.close()
  }
}

async function derivePasswordKey(password, salt) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, [
    'deriveKey',
  ])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

async function encrypt(key, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  return { iv, data: await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes) }
}

const decrypt = (key, { iv, data }) => crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data)

const importDataKey = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])

const getKeyRecord = () => withStore('keys', 'readonly', (s) => s.get(KEY_ID))

async function writeKeyRecord(rawDataKey, method) {
  const record = { id: KEY_ID, salt: passwordKey.salt, ...(await encrypt(passwordKey.key, rawDataKey)) }
  await withStore('keys', 'readwrite', (s) => s[method](record))
}

async function loadUploads() {
  const records = await withStore('uploads', 'readonly', (s) => s.getAll())
  const uploads = await Promise.all(
    records.map(async (r) => JSON.parse(new TextDecoder().decode(await decrypt(dataKey, r))))
  )
  return uploads.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''))
}

// Returns { uploads, needsOldPassword }.
export async function openUploads(password) {
  let record = await getKeyRecord()
  const salt = record?.salt || crypto.getRandomValues(new Uint8Array(16))
  passwordKey = { salt, key: await derivePasswordKey(password, salt) }

  if (!record) {
    try {
      await writeKeyRecord(crypto.getRandomValues(new Uint8Array(32)), 'add')
    } catch (err) {
      if (err?.name !== 'ConstraintError') throw err
      return openUploads(password) // another tab created the key first
    }
    record = await getKeyRecord()
  }

  let raw
  try {
    raw = await decrypt(passwordKey.key, record)
  } catch {
    return { uploads: [], needsOldPassword: true }
  }
  dataKey = await importDataKey(raw)
  return { uploads: await loadUploads(), needsOldPassword: false }
}

// After a site password change: open the data key with the old password and
// store it again under the current one.
export async function recoverUploads(oldPassword) {
  const record = await getKeyRecord()
  let raw
  try {
    raw = await decrypt(await derivePasswordKey(oldPassword, record.salt), record)
  } catch {
    throw new Error('That is not the password these uploads were saved with.')
  }
  await writeKeyRecord(raw, 'put')
  dataKey = await importDataKey(raw)
  return loadUploads()
}

export async function discardLockedUploads() {
  await withStore('uploads', 'readwrite', (s) => s.clear())
  const raw = crypto.getRandomValues(new Uint8Array(32))
  await writeKeyRecord(raw, 'put')
  dataKey = await importDataKey(raw)
}

export function closeUploads() {
  passwordKey = null
  dataKey = null
}

export const canSaveUploads = () => Boolean(dataKey)

export async function saveUpload(record) {
  if (!dataKey) throw new Error('Uploads are locked on this device, so this PDF cannot be saved.')
  const sealed = await encrypt(dataKey, new TextEncoder().encode(JSON.stringify(record)))
  try {
    await withStore('uploads', 'readwrite', (s) => s.put({ id: record.id, ...sealed }))
  } catch (err) {
    if (err?.name === 'QuotaExceededError') {
      throw new Error('This browser is out of storage space. Delete an uploaded assessment and try again.')
    }
    throw err
  }
  // Ask the browser not to clear this data when space runs low (best effort)
  navigator.storage?.persist?.().catch(() => {})
}

export const deleteUpload = (id) => withStore('uploads', 'readwrite', (s) => s.delete(id))
