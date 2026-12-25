import React, { useState } from 'react'
import Dashboard from './components/Dashboard'
import PasswordGate from './components/PasswordGate'
import ScoreReport from './components/ScoreReport'
import TestInterface from './components/TestInterface'
import { IS_STATIC_MODE, isVaultUnlocked, lockVault } from './staticStore'

export default function App() {
  const [unlocked, setUnlocked] = useState(!IS_STATIC_MODE || isVaultUnlocked())
  const [view, setView] = useState('dashboard') // 'dashboard' | 'test' | 'report' | 'review'
  const [activeAssessment, setActiveAssessment] = useState(null)
  const [activeAttempt, setActiveAttempt] = useState(null)
  const [reviewStartIdx, setReviewStartIdx] = useState(0)

  if (IS_STATIC_MODE && !unlocked) {
    return <PasswordGate onUnlocked={() => setUnlocked(true)} />
  }

  const handleLock = () => {
    lockVault()
    setUnlocked(false)
    setView('dashboard')
    setActiveAssessment(null)
    setActiveAttempt(null)
  }

  const handleStartAttempt = (assessment, attempt) => {
    setActiveAssessment(assessment)
    setActiveAttempt(attempt)
    setView('test')
  }

  const handleEndBlock = (assessment, finishedAttempt) => {
    setActiveAssessment(assessment)
    setActiveAttempt(finishedAttempt)
    setView('report')
  }

  const handleOpenReport = (assessment, attempt) => {
    setActiveAssessment(assessment)
    setActiveAttempt(attempt)
    setView('report')
  }

  const handleReviewQuestion = (idx) => {
    setReviewStartIdx(idx)
    setView('review')
  }

  const handleBackToDashboard = () => {
    setView('dashboard')
    setActiveAssessment(null)
    setActiveAttempt(null)
  }

  if (view === 'test' && activeAssessment && activeAttempt) {
    return (
      <TestInterface
        assessment={activeAssessment}
        attempt={activeAttempt}
        reviewMode={false}
        onEndBlock={handleEndBlock}
        onExitToDashboard={handleBackToDashboard}
      />
    )
  }

  if (view === 'review' && activeAssessment && activeAttempt) {
    return (
      <TestInterface
        assessment={activeAssessment}
        attempt={activeAttempt}
        reviewMode={true}
        initialIndex={reviewStartIdx}
        onEndBlock={handleEndBlock}
        onExitToDashboard={handleBackToDashboard}
      />
    )
  }

  if (view === 'report' && activeAssessment && activeAttempt) {
    return (
      <ScoreReport
        assessment={activeAssessment}
        attempt={activeAttempt}
        onReviewQuestion={handleReviewQuestion}
        onBackToDashboard={handleBackToDashboard}
      />
    )
  }

  return (
    <Dashboard
      onStartAttempt={handleStartAttempt}
      onOpenReport={handleOpenReport}
      onLockVault={IS_STATIC_MODE ? handleLock : null}
    />
  )
}
