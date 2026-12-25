import React, { useMemo, useState } from 'react'
import { FlaskConical, Search, X } from 'lucide-react'
import { LAB_CATEGORIES } from '../data/labValues'

export default function LabValuesModal({ open, onClose, darkMode }) {
  const [activeTab, setActiveTab] = useState('serum')
  const [search, setSearch] = useState('')
  const [showSI, setShowSI] = useState(false)

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) {
      const cat = LAB_CATEGORIES.find((c) => c.id === activeTab) || LAB_CATEGORIES[0]
      return cat.groups
    }
    // Search across ALL categories when typing
    const allMatches = []
    for (const cat of LAB_CATEGORIES) {
      for (const grp of cat.groups) {
        const rows = grp.rows.filter(
          (r) =>
            r.name.toLowerCase().includes(q) ||
            r.ref.toLowerCase().includes(q) ||
            r.si.toLowerCase().includes(q)
        )
        if (rows.length > 0) {
          allMatches.push({ title: `${cat.label} — ${grp.title}`, rows })
        }
      }
    }
    return allMatches
  }, [activeTab, search])

  if (!open) return null

  return (
    <div
      className={`fixed top-12 right-0 bottom-10 w-[440px] max-w-[92vw] z-40 shadow-2xl border-l flex flex-col ${
        darkMode
          ? 'bg-slate-900 border-slate-700 text-slate-100'
          : 'bg-white border-slate-300 text-slate-900'
      }`}
    >
      {/* Header */}
      <div className="bg-uworld-navy text-white px-4 py-2.5 flex items-center justify-between">
        <div className="flex items-center gap-2 font-semibold text-sm">
          <FlaskConical className="w-4 h-4 text-sky-300" />
          <span>Lab Values</span>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-1.5 text-xs text-slate-200 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={showSI}
              onChange={(e) => setShowSI(e.target.checked)}
              className="rounded"
            />
            SI Units
          </label>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-white/15 transition"
            title="Close Lab Values"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Search bar */}
      <div className={`p-2.5 border-b ${darkMode ? 'border-slate-700' : 'border-slate-200'}`}>
        <div className="relative">
          <Search className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search all lab values (e.g., potassium, TSH, MCV)..."
            className={`w-full pl-8 pr-8 py-1.5 text-xs rounded border focus:outline-none focus:ring-2 focus:ring-blue-500 ${
              darkMode
                ? 'bg-slate-800 border-slate-600 text-slate-100 placeholder-slate-400'
                : 'bg-slate-50 border-slate-300 text-slate-900'
            }`}
          />
          {search && (
            <button
              onClick={() => setSearch('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Category tabs */}
      {!search && (
        <div
          className={`flex border-b text-xs font-medium overflow-x-auto ${
            darkMode ? 'border-slate-700 bg-slate-800/60' : 'border-slate-200 bg-slate-100'
          }`}
        >
          {LAB_CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              onClick={() => setActiveTab(cat.id)}
              className={`px-3 py-2 whitespace-nowrap border-b-2 transition ${
                activeTab === cat.id
                  ? 'border-blue-600 text-blue-600 dark:text-sky-400 bg-white dark:bg-slate-900'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              {cat.label}
            </button>
          ))}
        </div>
      )}

      {/* Lab table */}
      <div className="flex-1 overflow-y-auto p-3 space-y-4 text-xs">
        {filteredGroups.length === 0 ? (
          <p className="text-center text-slate-400 py-8">No matching lab values found.</p>
        ) : (
          filteredGroups.map((group) => (
            <div key={group.title}>
              <h4
                className={`font-semibold uppercase tracking-wide text-[11px] mb-1.5 pb-1 border-b ${
                  darkMode
                    ? 'text-sky-300 border-slate-700'
                    : 'text-uworld-navy border-slate-200'
                }`}
              >
                {group.title}
              </h4>
              <table className="w-full border-collapse">
                <thead>
                  <tr className={darkMode ? 'text-slate-400' : 'text-slate-500'}>
                    <th className="text-left py-1 font-medium">Test</th>
                    <th className="text-right py-1 font-medium">Reference Range</th>
                    {showSI && <th className="text-right py-1 pl-2 font-medium">SI</th>}
                  </tr>
                </thead>
                <tbody>
                  {group.rows.map((row) => (
                    <tr
                      key={row.name}
                      className={`border-t ${
                        darkMode
                          ? 'border-slate-800 hover:bg-slate-800/60'
                          : 'border-slate-100 hover:bg-slate-50'
                      }`}
                    >
                      <td className="py-1.5 pr-2 font-medium">{row.name}</td>
                      <td className="py-1.5 text-right font-mono text-[11px]">{row.ref}</td>
                      {showSI && (
                        <td className="py-1.5 pl-2 text-right font-mono text-[11px] text-slate-400">
                          {row.si}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))
        )}
      </div>
    </div>
  )
}
