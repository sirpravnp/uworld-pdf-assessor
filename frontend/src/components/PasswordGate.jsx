import React, { useState } from 'react'
import { AlertTriangle, BookOpen, Lock, ShieldCheck } from 'lucide-react'
import { unlockVaultWithPassword } from '../staticStore'

export default function PasswordGate({ onUnlocked }) {
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (!password) return
    setLoading(true)
    setError('')
    try {
      await unlockVaultWithPassword(password)
      onUnlocked()
    } catch (err) {
      setError(err.message || 'Incorrect password.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen bg-slate-900 flex items-center justify-center p-4">
      <div className="max-w-md w-full bg-white rounded-2xl shadow-2xl overflow-hidden">
        <div className="bg-uworld-navy text-white px-6 py-6 text-center space-y-2">
          <div className="w-12 h-12 rounded-xl bg-sky-500/20 border border-sky-400/40 flex items-center justify-center mx-auto">
            <BookOpen className="w-6 h-6 text-sky-300" />
          </div>
          <h1 className="text-xl font-bold tracking-tight">UWorld Assessment Studio</h1>
          <p className="text-xs text-slate-300 flex items-center justify-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-emerald-300" />
            AES-256-GCM Encrypted Assessment Vault
          </p>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Site Password
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="password"
                autoFocus
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password to decrypt assessments"
                className="w-full pl-9 pr-3 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={!password || loading}
            className="w-full py-2.5 rounded-lg bg-uworld-navy hover:bg-uworld-navyDark text-white font-semibold text-sm shadow transition disabled:opacity-50"
          >
            {loading ? 'Decrypting Vault...' : 'Unlock Assessments'}
          </button>

          <p className="text-[11px] text-slate-400 text-center">
            Decryption happens locally in your browser. Your progress is saved to this device.
          </p>
        </form>
      </div>
    </div>
  )
}
