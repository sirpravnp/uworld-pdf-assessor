import React, { useState } from 'react'
import { Calculator as CalcIcon, X } from 'lucide-react'

export default function CalculatorModal({ open, onClose }) {
  const [display, setDisplay] = useState('0')
  const [prev, setPrev] = useState(null)
  const [op, setOp] = useState(null)
  const [fresh, setFresh] = useState(true)

  if (!open) return null

  const inputDigit = (d) => {
    if (fresh) {
      setDisplay(d === '.' ? '0.' : d)
      setFresh(false)
    } else {
      if (d === '.' && display.includes('.')) return
      setDisplay(display === '0' && d !== '.' ? d : display + d)
    }
  }

  const compute = (a, b, operator) => {
    switch (operator) {
      case '+': return a + b
      case '-': return a - b
      case '*': return a * b
      case '/': return b === 0 ? NaN : a / b
      default: return b
    }
  }

  const handleOp = (nextOp) => {
    const val = parseFloat(display)
    if (prev !== null && op && !fresh) {
      const res = compute(prev, val, op)
      const str = Number.isNaN(res) ? 'Error' : String(Number(res.toPrecision(10)))
      setDisplay(str)
      setPrev(Number.isNaN(res) ? null : res)
    } else {
      setPrev(val)
    }
    setOp(nextOp)
    setFresh(true)
  }

  const handleEquals = () => {
    if (prev === null || !op) return
    const val = parseFloat(display)
    const res = compute(prev, val, op)
    setDisplay(Number.isNaN(res) ? 'Error' : String(Number(res.toPrecision(10))))
    setPrev(null)
    setOp(null)
    setFresh(true)
  }

  const handleClear = () => {
    setDisplay('0')
    setPrev(null)
    setOp(null)
    setFresh(true)
  }

  const handleSqrt = () => {
    const val = parseFloat(display)
    setDisplay(val < 0 ? 'Error' : String(Number(Math.sqrt(val).toPrecision(10))))
    setFresh(true)
  }

  const handleSign = () => {
    const val = parseFloat(display)
    setDisplay(String(-val))
  }

  const btn =
    'py-2.5 rounded text-sm font-semibold bg-slate-100 hover:bg-slate-200 active:bg-slate-300 text-slate-800 transition'
  const opBtn =
    'py-2.5 rounded text-sm font-semibold bg-uworld-navy/10 hover:bg-uworld-navy/20 text-uworld-navy transition'

  return (
    <div className="fixed top-16 right-8 w-64 bg-white rounded-lg shadow-2xl border border-slate-300 z-50 overflow-hidden select-none">
      <div className="bg-uworld-navy text-white px-3 py-2 flex items-center justify-between text-xs font-semibold">
        <div className="flex items-center gap-1.5">
          <CalcIcon className="w-3.5 h-3.5 text-sky-300" />
          <span>Calculator</span>
        </div>
        <button onClick={onClose} className="p-0.5 hover:bg-white/15 rounded">
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="p-3 bg-slate-50">
        <div className="bg-white border border-slate-300 rounded px-3 py-2 text-right font-mono text-xl text-slate-900 truncate mb-2.5">
          {display}
        </div>
        <div className="grid grid-cols-4 gap-1.5">
          <button onClick={handleClear} className="py-2.5 rounded text-xs font-bold bg-red-100 hover:bg-red-200 text-red-700">C</button>
          <button onClick={handleSign} className={opBtn}>±</button>
          <button onClick={handleSqrt} className={opBtn}>√</button>
          <button onClick={() => handleOp('/')} className={opBtn}>÷</button>

          {['7', '8', '9'].map((d) => (
            <button key={d} onClick={() => inputDigit(d)} className={btn}>{d}</button>
          ))}
          <button onClick={() => handleOp('*')} className={opBtn}>×</button>

          {['4', '5', '6'].map((d) => (
            <button key={d} onClick={() => inputDigit(d)} className={btn}>{d}</button>
          ))}
          <button onClick={() => handleOp('-')} className={opBtn}>−</button>

          {['1', '2', '3'].map((d) => (
            <button key={d} onClick={() => inputDigit(d)} className={btn}>{d}</button>
          ))}
          <button onClick={() => handleOp('+')} className={opBtn}>+</button>

          <button onClick={() => inputDigit('0')} className={`${btn} col-span-2`}>0</button>
          <button onClick={() => inputDigit('.')} className={btn}>.</button>
          <button onClick={handleEquals} className="py-2.5 rounded text-sm font-bold bg-uworld-navy hover:bg-uworld-navyDark text-white">=</button>
        </div>
      </div>
    </div>
  )
}
