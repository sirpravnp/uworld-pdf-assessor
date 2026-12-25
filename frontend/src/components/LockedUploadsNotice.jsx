import React, { useState } from 'react'
import { staticDiscardLockedUploads, staticRecoverUploads } from '../staticStore'

// Shown when the site password has changed since PDFs were uploaded on this device.
export default function LockedUploadsNotice({ onResolved }) {
  const [oldPassword, setOldPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const run = async (action) => {
    setBusy(true)
    setError('')
    try {
      await action()
      onResolved()
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  const handleDiscard = () => {
    if (!window.confirm('Permanently delete every PDF uploaded on this device?')) return
    run(staticDiscardLockedUploads)
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        run(() => staticRecoverUploads(oldPassword))
      }}
      className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-3 text-xs text-amber-900"
    >
      <p>
        <strong>The site password has changed.</strong> Enter the previous password once to reopen the PDFs you
        uploaded on this device.
      </p>
      <input
        type="password"
        aria-label="Previous site password"
        placeholder="Previous site password"
        value={oldPassword}
        onChange={(e) => setOldPassword(e.target.value)}
        className="w-full rounded-lg border border-amber-300 px-3 py-2 text-sm"
      />
      {error && <p className="text-red-700">{error}</p>}
      <div className="flex items-center justify-between">
        <button
          type="submit"
          disabled={!oldPassword || busy}
          className="px-3.5 py-1.5 rounded-lg bg-uworld-navy text-white font-semibold disabled:opacity-50"
        >
          Reopen uploads
        </button>
        <button type="button" onClick={handleDiscard} disabled={busy} className="font-semibold underline">
          Delete them instead
        </button>
      </div>
    </form>
  )
}
