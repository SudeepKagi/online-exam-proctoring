import React, { useState, useEffect, useCallback, useRef } from 'react'
import { DashboardShell } from '@/components/common/DashboardShell'
import { api, ensureArray, errorMessage } from '@/lib/apiClient'
import { getSocket, registerResyncHandler } from '@/lib/socketClient'
import { useAuth } from '@/context/AuthContext'
import CandidateCard from '@/components/invigilator/CandidateCard'
import ViolationStream from '@/components/invigilator/ViolationStream'
import SnapshotZoomModal from '@/components/invigilator/SnapshotZoomModal'
import CandidateAuditSheet from '@/components/invigilator/CandidateAuditSheet'
import ConsoleKpiBar from '@/components/invigilator/ConsoleKpiBar'
import ConsoleToolbar from '@/components/invigilator/ConsoleToolbar'
import { getViolationDescription } from '@/shared/violationTypes'
import { Loader2 } from 'lucide-react'

const VALID_ATTEMPT_STATUSES = new Set([
  'NOT_STARTED',
  'IN_PROGRESS',
  'SUSPENDED',
  'SUBMITTED',
  'TIMED_OUT',
  'TERMINATED'
])

function pickAttemptStatus(incoming, fallback = 'IN_PROGRESS') {
  if (incoming?.attemptStatus && VALID_ATTEMPT_STATUSES.has(incoming.attemptStatus)) {
    return incoming.attemptStatus
  }
  if (incoming?.status && VALID_ATTEMPT_STATUSES.has(incoming.status)) {
    return incoming.status
  }
  return fallback
}

function upsertCandidateRecord(prev, incoming, options = {}) {
  if (!incoming || (!incoming.attemptId && !incoming.studentId)) return prev
  const { incrementViolation = false } = options
  const idx = prev.findIndex(c =>
    (incoming.attemptId && c.attemptId === incoming.attemptId) ||
    (incoming.studentId && c.studentId === incoming.studentId)
  )

  if (idx === -1) {
    const initialCount = Math.max(
      typeof incoming.violationCount === 'number' ? incoming.violationCount : 0,
      incrementViolation ? 1 : 0
    )
    const created = {
      studentId: incoming.studentId || incoming.attemptId,
      attemptId: incoming.attemptId || null,
      studentName: incoming.studentName || 'Candidate',
      institutionId: incoming.institutionId || '—',
      attemptStatus: pickAttemptStatus(incoming, 'IN_PROGRESS'),
      violationCount: initialCount,
      latestViolationType: incoming.latestViolationType || incoming.eventType || null,
      latestViolationReason: incoming.latestViolationReason || incoming.reason || incoming.description || null,
      latestSnapshotUrl: incoming.latestSnapshotUrl || incoming.snapshotDataUrl || null,
      faceStatus: incoming.faceStatus || null,
      faceVerified: Boolean(incoming.faceVerified),
      invigilatorApproved: Boolean(incoming.invigilatorApproved),
      lastActiveAt: incoming.lastActiveAt || incoming.createdAt || new Date().toISOString()
    }
    return [created, ...prev]
  }

  return prev.map((c, i) => {
    if (i !== idx) return c
    const nextCountBase = incrementViolation ? (c.violationCount || 0) + 1 : (c.violationCount || 0)
    const incomingCount = typeof incoming.violationCount === 'number' ? incoming.violationCount : nextCountBase
    const resolvedViolationCount = Math.max(nextCountBase, incomingCount)

    return {
      ...c,
      attemptId: incoming.attemptId || c.attemptId,
      studentId: incoming.studentId || c.studentId,
      studentName: incoming.studentName && incoming.studentName !== 'Student' ? incoming.studentName : c.studentName,
      institutionId: incoming.institutionId && incoming.institutionId !== '—' ? incoming.institutionId : c.institutionId,
      attemptStatus: pickAttemptStatus(incoming, c.attemptStatus),
      violationCount: resolvedViolationCount,
      latestViolationType: incoming.latestViolationType || incoming.eventType || c.latestViolationType,
      latestViolationReason: incoming.latestViolationReason || incoming.reason || incoming.description || c.latestViolationReason,
      latestSnapshotUrl: incoming.latestSnapshotUrl || incoming.snapshotDataUrl || c.latestSnapshotUrl,
      lastActiveAt: incoming.lastActiveAt || incoming.createdAt || c.lastActiveAt,
      faceStatus: incoming.faceStatus || c.faceStatus,
      faceVerified: incoming.faceVerified ?? c.faceVerified,
      invigilatorApproved: incoming.invigilatorApproved ?? c.invigilatorApproved
    }
  })
}

export default function LiveConsolePage() {
  const { user } = useAuth()
  const [exams, setExams] = useState([])
  const [selectedExamId, setSelectedExamId] = useState('')
  const [candidates, setCandidates] = useState([])
  const [violations, setViolations] = useState([])
  const [filter, setFilter] = useState('ALL')
  const [selectedCandidate, setSelectedCandidate] = useState(null)
  const [auditHistory, setAuditHistory] = useState([])
  const [sheetOpen, setSheetOpen] = useState(false)
  const [zoomSnapshot, setZoomSnapshot] = useState(null)
  const [loading, setLoading] = useState(true)
  const [actionLoading, setActionLoading] = useState(false)
  const [liveConnected, setLiveConnected] = useState(false)

  const selectedCandidateRef = useRef(null)
  const sheetOpenRef = useRef(false)
  selectedCandidateRef.current = selectedCandidate
  sheetOpenRef.current = sheetOpen

  useEffect(() => {
    api.get('/exams').then(res => {
      const list = ensureArray(res.data?.exams || res.data)
      setExams(list)
      const assignedExamId = user?.profileMetadata?.examId
      if (assignedExamId && list.some(e => e.id === assignedExamId)) {
        setSelectedExamId(assignedExamId)
      } else if (list.length > 0) {
        const preferred = list.find(e => e.status === 'ACTIVE' || e.status === 'PUBLISHED') || list[0]
        setSelectedExamId(preferred.id)
      }
    }).catch(() => {})
  }, [user])

  const loadLiveFeed = useCallback(async (examId, { silent = false } = {}) => {
    if (!examId) return
    if (!silent) setLoading(true)
    try {
      const res = await api.get(`/proctoring/exams/${examId}/live`)
      setCandidates(ensureArray(res.data?.candidates))
      setViolations(ensureArray(res.data?.violations))
    } catch (_) {
      if (!silent) {
        try {
          const attRes = await api.get(`/exams/${examId}/attempts`)
          const attList = ensureArray(attRes.data?.attempts || attRes.data)
          setCandidates(attList.map(a => ({
            studentId: a.studentId || a.id,
            attemptId: a.id,
            studentName: a.studentName || a.student?.fullName || 'Candidate',
            institutionId: a.student?.institutionId || '—',
            attemptStatus: a.status || 'IN_PROGRESS',
            violationCount: a.violationCount || 0,
            latestSnapshotUrl: null,
            lastActiveAt: a.startedAt
          })))
        } catch (_) {}
      }
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (selectedExamId) loadLiveFeed(selectedExamId, { silent: false })
  }, [selectedExamId, loadLiveFeed])

  useEffect(() => {
    if (!selectedExamId) return
    const socket = getSocket()
    setLiveConnected(Boolean(socket.connected))

    const joinExamRoom = () => {
      socket.emit('inv:join', { examId: selectedExamId })
    }

    const onConnect = () => {
      setLiveConnected(true)
      joinExamRoom()
      loadLiveFeed(selectedExamId, { silent: true })
    }

    const onDisconnect = () => {
      setLiveConnected(false)
    }

    joinExamRoom()

    const handleViolation = (data) => {
      if (!data) return
      const enriched = {
        ...data,
        id: data.id || data.violationId || `live-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        description: data.description || data.reason || getViolationDescription(data.eventType, data.metadata),
        createdAt: data.createdAt || data.timestamp || new Date().toISOString(),
        _isLive: true
      }

      setViolations(prev => {
        if (enriched.id && prev.some(v => String(v.id) === String(enriched.id))) {
          return prev.map(v => String(v.id) === String(enriched.id) ? { ...v, ...enriched } : v)
        }
        return [enriched, ...prev.slice(0, 49)]
      })

      setCandidates(prev => upsertCandidateRecord(prev, {
        ...enriched,
        latestViolationType: enriched.eventType,
        latestViolationReason: enriched.description,
        latestSnapshotUrl: enriched.snapshotDataUrl
      }, { incrementViolation: true }))

      const activeCand = selectedCandidateRef.current
      if (sheetOpenRef.current && activeCand && (
        (enriched.attemptId && activeCand.attemptId === enriched.attemptId) ||
        (enriched.studentId && activeCand.studentId === enriched.studentId)
      )) {
        setAuditHistory(prev => {
          if (enriched.id && prev.some(l => String(l.id) === String(enriched.id))) return prev
          return [enriched, ...prev]
        })
        setSelectedCandidate(prev => prev ? {
          ...prev,
          violationCount: Math.max((prev.violationCount || 0) + 1, typeof enriched.violationCount === 'number' ? enriched.violationCount : 0),
          latestViolationType: enriched.eventType,
          latestViolationReason: enriched.description,
          latestSnapshotUrl: enriched.snapshotDataUrl || prev.latestSnapshotUrl
        } : prev)
      }
    }

    const handleViolationEvidenceUpdated = (data) => {
      if (!data?.id) return
      setViolations(prev => prev.map(v =>
        String(v.id) === String(data.id)
          ? {
              ...v,
              evidenceKey: data.evidenceKey || v.evidenceKey,
              snapshotDataUrl: data.snapshotDataUrl || v.snapshotDataUrl
            }
          : v
      ))
      if (data.snapshotDataUrl) {
        setCandidates(prev => upsertCandidateRecord(prev, {
          attemptId: data.attemptId,
          studentId: data.studentId,
          latestSnapshotUrl: data.snapshotDataUrl
        }))
      }
      if (sheetOpenRef.current) {
        setAuditHistory(prev => prev.map(l =>
          String(l.id) === String(data.id)
            ? {
                ...l,
                evidenceKey: data.evidenceKey || l.evidenceKey,
                snapshotDataUrl: data.snapshotDataUrl || l.snapshotDataUrl
              }
            : l
        ))
      }
    }

    const handleAttemptUpdated = (data) => {
      if (!data) return
      setCandidates(prev => upsertCandidateRecord(prev, data))
      const activeCand = selectedCandidateRef.current
      if (activeCand && (
        (data.attemptId && activeCand.attemptId === data.attemptId) ||
        (data.studentId && activeCand.studentId === data.studentId)
      )) {
        setSelectedCandidate(prev => prev ? {
          ...prev,
          attemptStatus: pickAttemptStatus(data, prev.attemptStatus),
          violationCount: Math.max(prev.violationCount || 0, typeof data.violationCount === 'number' ? data.violationCount : 0),
          latestViolationType: data.latestViolationType || prev.latestViolationType,
          latestViolationReason: data.latestViolationReason || prev.latestViolationReason,
          latestSnapshotUrl: data.latestSnapshotUrl || prev.latestSnapshotUrl,
          faceStatus: data.faceStatus || prev.faceStatus,
          faceVerified: data.faceVerified ?? prev.faceVerified,
          invigilatorApproved: data.invigilatorApproved ?? prev.invigilatorApproved
        } : prev)
      }
    }

    const handleRosterDelta = (payload) => {
      const deltas = ensureArray(payload?.deltas)
      if (deltas.length === 0) return
      setCandidates(prev => deltas.reduce((acc, d) => upsertCandidateRecord(acc, {
        ...d,
        latestViolationType: d.lastViolation || d.latestViolationType
      }), prev))
    }

    const handleIdentityUpdated = (data) => {
      if (!data) return
      const resolvedFaceStatus = data.faceStatus || (data.status === 'APPROVED' ? 'APPROVED' : data.status === 'REJECTED' ? 'REJECTED' : data.status)
      const normalized = {
        ...data,
        status: undefined,
        faceStatus: resolvedFaceStatus,
        faceVerified: resolvedFaceStatus === 'APPROVED' || Boolean(data.faceVerified),
        invigilatorApproved: resolvedFaceStatus === 'APPROVED' || Boolean(data.invigilatorApproved)
      }
      setCandidates(prev => upsertCandidateRecord(prev, normalized))
      const activeCand = selectedCandidateRef.current
      if (activeCand && (
        (data.attemptId && activeCand.attemptId === data.attemptId) ||
        (data.studentId && activeCand.studentId === data.studentId)
      )) {
        setSelectedCandidate(prev => prev ? {
          ...prev,
          faceStatus: normalized.faceStatus || prev.faceStatus,
          faceVerified: normalized.faceVerified,
          invigilatorApproved: normalized.invigilatorApproved
        } : prev)
      }
    }

    socket.on('connect', onConnect)
    socket.on('disconnect', onDisconnect)
    socket.on('proctoring:violation', handleViolation)
    socket.on('proctoring:violation_updated', handleViolationEvidenceUpdated)
    socket.on('violation:new', handleViolation)
    socket.on('student:violation', handleViolation)
    socket.on('attempt:updated', handleAttemptUpdated)
    socket.on('student:started', handleAttemptUpdated)
    socket.on('student:submitted', handleAttemptUpdated)
    socket.on('student:terminated', handleAttemptUpdated)
    socket.on('student:auto_submitted', handleAttemptUpdated)
    socket.on('roster:delta', handleRosterDelta)
    socket.on('attempt:identity_updated', handleIdentityUpdated)
    socket.on('identity:pending_approval', handleIdentityUpdated)
    socket.on('student:identity_pending', handleIdentityUpdated)
    socket.on('identity:approved', handleIdentityUpdated)
    socket.on('identity:rejected', handleIdentityUpdated)

    const unregisterResync = registerResyncHandler(() => {
      joinExamRoom()
      loadLiveFeed(selectedExamId, { silent: true })
    })

    const onVisibilityOrFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        joinExamRoom()
        loadLiveFeed(selectedExamId, { silent: true })
      }
    }
    if (typeof window !== 'undefined') window.addEventListener('focus', onVisibilityOrFocus)
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityOrFocus)

    // Gentle safety sync so console remains consistent across missed packets or multi-tab edits
    const safetyPoll = setInterval(() => {
      loadLiveFeed(selectedExamId, { silent: true })
    }, 15000)

    return () => {
      clearInterval(safetyPoll)
      unregisterResync()
      if (typeof window !== 'undefined') window.removeEventListener('focus', onVisibilityOrFocus)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityOrFocus)
      socket.off('connect', onConnect)
      socket.off('disconnect', onDisconnect)
      socket.off('proctoring:violation', handleViolation)
      socket.off('proctoring:violation_updated', handleViolationEvidenceUpdated)
      socket.off('violation:new', handleViolation)
      socket.off('student:violation', handleViolation)
      socket.off('attempt:updated', handleAttemptUpdated)
      socket.off('student:started', handleAttemptUpdated)
      socket.off('student:submitted', handleAttemptUpdated)
      socket.off('student:terminated', handleAttemptUpdated)
      socket.off('student:auto_submitted', handleAttemptUpdated)
      socket.off('roster:delta', handleRosterDelta)
      socket.off('attempt:identity_updated', handleIdentityUpdated)
      socket.off('identity:pending_approval', handleIdentityUpdated)
      socket.off('student:identity_pending', handleIdentityUpdated)
      socket.off('identity:approved', handleIdentityUpdated)
      socket.off('identity:rejected', handleIdentityUpdated)
    }
  }, [selectedExamId, loadLiveFeed])

  const handleInspectHistory = async (candidate) => {
    setSelectedCandidate(candidate)
    setSheetOpen(true)
    if (candidate.attemptId) {
      try {
        const res = await api.get(`/proctoring/attempts/${candidate.attemptId}/logs`)
        setAuditHistory(ensureArray(res.data?.logs || res.data))
      } catch (_) {
        setAuditHistory([])
      }
    }
  }

  const handleToggleSuspend = async (candidate) => {
    if (!candidate.attemptId) return
    setActionLoading(true)
    const isSusp = candidate.attemptStatus === 'SUSPENDED'
    const endpoint = isSusp ? `/attempts/${candidate.attemptId}/resume` : `/attempts/${candidate.attemptId}/suspend`
    try {
      await api.post(endpoint)
      const nextStatus = isSusp ? 'IN_PROGRESS' : 'SUSPENDED'
      setCandidates(prev => prev.map(c => c.attemptId === candidate.attemptId ? { ...c, attemptStatus: nextStatus } : c))
      if (selectedCandidate?.attemptId === candidate.attemptId) {
        setSelectedCandidate(prev => ({ ...prev, attemptStatus: nextStatus }))
      }
    } catch (err) {
      alert(errorMessage(err, 'Failed to update candidate state'))
    } finally {
      setActionLoading(false)
    }
  }

  const handleTerminateCandidate = async (candidate) => {
    if (!candidate.attemptId) return
    const confirmed = window.confirm(`Are you sure you want to terminate the exam attempt for ${candidate.studentName || 'this student'}? This action is irreversible.`)
    if (!confirmed) return
    setActionLoading(true)
    try {
      await api.post(`/attempts/${candidate.attemptId}/terminate`, { reason: 'Invigilator manual termination' })
      setCandidates(prev => prev.map(c => c.attemptId === candidate.attemptId ? { ...c, attemptStatus: 'SUBMITTED' } : c))
      if (selectedCandidate?.attemptId === candidate.attemptId) {
        setSelectedCandidate(prev => ({ ...prev, attemptStatus: 'SUBMITTED' }))
      }
    } catch (err) {
      alert(errorMessage(err, 'Failed to terminate candidate attempt'))
    } finally {
      setActionLoading(false)
    }
  }

  const handleApproveIdentity = async (candidate) => {
    if (!candidate.attemptId) return
    setActionLoading(true)
    try {
      await api.post(`/attempts/${candidate.attemptId}/approve-identity`)
      setCandidates(prev => prev.map(c => c.attemptId === candidate.attemptId ? {
        ...c,
        faceVerified: true,
        faceStatus: 'APPROVED',
        invigilatorApproved: true
      } : c))
      if (selectedCandidate?.attemptId === candidate.attemptId) {
        setSelectedCandidate(prev => ({
          ...prev,
          faceVerified: true,
          faceStatus: 'APPROVED',
          invigilatorApproved: true
        }))
      }
    } catch (err) {
      alert(errorMessage(err, 'Failed to approve candidate identity'))
    } finally {
      setActionLoading(false)
    }
  }

  const handleRejectIdentity = async (candidate) => {
    if (!candidate.attemptId) return
    setActionLoading(true)
    try {
      await api.post(`/attempts/${candidate.attemptId}/reject-identity`)
      setCandidates(prev => prev.map(c => c.attemptId === candidate.attemptId ? {
        ...c,
        faceVerified: false,
        faceStatus: 'REJECTED'
      } : c))
      if (selectedCandidate?.attemptId === candidate.attemptId) {
        setSelectedCandidate(prev => ({
          ...prev,
          faceVerified: false,
          faceStatus: 'REJECTED'
        }))
      }
    } catch (err) {
      alert(errorMessage(err, 'Failed to reject candidate identity'))
    } finally {
      setActionLoading(false)
    }
  }

  const pendingIdentityCount = candidates.filter(c =>
    c.faceStatus === 'PENDING_APPROVAL' || c.faceStatus === 'NO_REFERENCE' || (!c.faceVerified && c.faceStatus && c.faceStatus !== 'MATCH' && c.faceStatus !== 'APPROVED')
  ).length

  const filtered = candidates
    .filter(c => {
      if (filter === 'IDENTITY_QUEUE') {
        return c.faceStatus === 'PENDING_APPROVAL' || c.faceStatus === 'NO_REFERENCE' || (!c.faceVerified && c.faceStatus && c.faceStatus !== 'MATCH' && c.faceStatus !== 'APPROVED')
      }
      if (filter === 'NEEDS_ATTENTION') return (c.violationCount > 0) || c.faceStatus === 'PENDING_APPROVAL' || c.attemptStatus === 'SUSPENDED'
      if (filter === 'FLAGGED') return c.violationCount > 0
      if (filter === 'SUSPENDED') return c.attemptStatus === 'SUSPENDED'
      if (filter === 'IN_PROGRESS') return c.attemptStatus === 'IN_PROGRESS'
      return true
    })
    .sort((a, b) => (b.violationCount || 0) - (a.violationCount || 0))

  return (
    <DashboardShell title="Live Proctoring Console">
      <ConsoleKpiBar candidates={candidates} />

      <ConsoleToolbar
        exams={exams}
        selectedExamId={selectedExamId}
        onSelectExamId={setSelectedExamId}
        filter={filter}
        onSelectFilter={setFilter}
        pendingIdentityCount={pendingIdentityCount}
        liveConnected={liveConnected}
      />

      {/* Split View: Left (Feeds Grid) & Right (Violation Stream) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 mt-4 font-sans items-start">
        <div className="lg:col-span-8 xl:col-span-9">
          {loading ? (
            <div className="py-20 text-center text-xs text-[#554e7b] bg-white rounded-[16px] border-0 shadow-xs flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-[#5266eb]" /> Loading live candidate telemetry...
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-20 text-center text-xs text-[#554e7b] bg-white rounded-[16px] border-0 shadow-xs">
              No active candidates match this filter.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3.5">
              {filtered.map(c => (
                <CandidateCard
                  key={c.studentId || c.attemptId}
                  candidate={c}
                  onInspectHistory={handleInspectHistory}
                  onToggleSuspend={handleToggleSuspend}
                  onZoomSnapshot={setZoomSnapshot}
                  actionLoading={actionLoading}
                />
              ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-4 xl:col-span-3 h-[78vh] sticky top-4">
          <ViolationStream violations={violations} onZoomSnapshot={setZoomSnapshot} />
        </div>
      </div>

      <SnapshotZoomModal
        isOpen={!!zoomSnapshot}
        onClose={() => setZoomSnapshot(null)}
        snapshot={zoomSnapshot}
      />

      <CandidateAuditSheet
        isOpen={sheetOpen}
        onClose={() => setSheetOpen(false)}
        candidate={selectedCandidate}
        auditHistory={auditHistory}
        onToggleSuspend={handleToggleSuspend}
        onTerminate={handleTerminateCandidate}
        onApproveIdentity={handleApproveIdentity}
        onRejectIdentity={handleRejectIdentity}
        actionLoading={actionLoading}
      />
    </DashboardShell>
  )
}
