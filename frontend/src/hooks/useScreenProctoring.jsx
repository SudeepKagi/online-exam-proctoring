import { useRef, useCallback, useEffect } from 'react'
import { apiClient } from '@/lib/apiClient'
import { getSocket } from '@/lib/socketClient'
import {
  CANONICAL_SEVERITY,
  FLAG_COOLDOWNS,
  getViolationDescription
} from '@/shared/violationTypes'

// Phase 2 B.2: Policy table of which violations attach a DOM screenshot vs metadata-only.
const SCREENSHOT_POLICY = {
  CLIPBOARD_COPY: true,
  CLIPBOARD_PASTE: true,
  CLIPBOARD_CUT: true,
  PRINT_SCREEN: true,
  SCREENSHOT_KEY: true,
  DEVTOOLS_OPEN: true,
  DEVTOOLS_OPENED: true,
  KEYBOARD_SHORTCUT: true,
  CONTEXT_MENU: true,
  FULLSCREEN_EXIT: true,
  WINDOW_RESIZE: true,
  MULTIPLE_DISPLAYS: true,

  // Metadata-only: Capturing the exam page would mislead since user is away
  TAB_SWITCH: false,
  WINDOW_BLUR: false
}

const SCREENSHOT_MIN_INTERVAL_MS = 10000
const OFFLINE_QUEUE_PREFIX = 'pn_offline_violations_'

function readOfflineQueue(attemptId) {
  if (!attemptId || typeof localStorage === 'undefined') return []
  try {
    const raw = localStorage.getItem(`${OFFLINE_QUEUE_PREFIX}${attemptId}`)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch (_) {
    return []
  }
}

function writeOfflineQueue(attemptId, queue) {
  if (!attemptId || typeof localStorage === 'undefined') return
  try {
    if (!queue || queue.length === 0) {
      localStorage.removeItem(`${OFFLINE_QUEUE_PREFIX}${attemptId}`)
    } else {
      localStorage.setItem(`${OFFLINE_QUEUE_PREFIX}${attemptId}`, JSON.stringify(queue.slice(-30)))
    }
  } catch (_) {}
}

export function useScreenProctoring({ attemptId, examId, onViolation, enabled = true } = {}) {
  const attemptIdRef = useRef(attemptId)
  const examIdRef = useRef(examId)
  const onViolationRef = useRef(onViolation)
  const enabledRef = useRef(enabled)
  const lastScreenshotTimeRef = useRef(0)
  const lastEventTimeRef = useRef({})
  const lastSupersedingFocusRef = useRef(0)
  const blurTimerRef = useRef(null)
  const resizeTimerRef = useRef(null)
  const lastViewportRef = useRef(
    typeof window !== 'undefined'
      ? { w: window.innerWidth, h: window.innerHeight }
      : { w: 0, h: 0 }
  )
  const devtoolsGeometryFlaggedRef = useRef(false)
  const retryQueueRef = useRef([])
  const isRetryingRef = useRef(false)

  attemptIdRef.current = attemptId
  examIdRef.current = examId
  onViolationRef.current = onViolation
  enabledRef.current = enabled

  const processRetryQueue = useCallback(async () => {
    if (isRetryingRef.current || retryQueueRef.current.length === 0) return
    isRetryingRef.current = true

    while (retryQueueRef.current.length > 0) {
      const item = retryQueueRef.current[0]
      try {
        const { putUrl, postUrl, fields, blob } = item
        if (putUrl) {
          await fetch(putUrl, {
            method: 'PUT',
            headers: { 'Content-Type': 'image/jpeg' },
            body: blob
          })
        } else if (postUrl) {
          const formData = new FormData()
          Object.entries(fields || {}).forEach(([k, v]) => formData.append(k, v))
          formData.append('file', blob)
          await fetch(postUrl, { method: 'POST', body: formData })
        }
        retryQueueRef.current.shift()
      } catch (_) {
        item.retries = (item.retries || 0) + 1
        if (item.retries >= 3) retryQueueRef.current.shift()
        else break
      }
    }
    isRetryingRef.current = false
  }, [])

  const captureAndUploadDomScreenshot = useCallback(async (eventType, logId = null) => {
    const aId = attemptIdRef.current
    const eId = examIdRef.current
    if (!aId || typeof document === 'undefined') return null

    try {
      const { default: html2canvas } = await import('html2canvas')
      const targetElement = document.querySelector('[data-testid="exam-arena"]') || document.body
      const canvas = await html2canvas(targetElement, {
        logging: false,
        useCORS: true,
        scale: 0.65
      })

      const blob = await new Promise((resolve) => {
        canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.6)
      })
      if (!blob) return null

      let snapshotDataUrl = null
      try {
        const dataUrl = canvas.toDataURL('image/jpeg', 0.55)
        if (dataUrl && dataUrl.length <= 180000) {
          snapshotDataUrl = dataUrl
        }
      } catch (_) {}

      let uploadedKey = null
      try {
        const presignRes = await apiClient.post('/media/presign-upload', {
          purpose: 'VIOLATION_SCREENSHOT',
          attemptId: aId,
          contentType: 'image/jpeg',
          bytes: blob.size,
          metadata: { examId: eId, eventType, logId, timestamp: Date.now() }
        })
        const { putUrl, postUrl, fields, key } = presignRes.data || {}
        uploadedKey = key || null
        try {
          if (putUrl && !putUrl.includes('upload-mock')) {
            await fetch(putUrl, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: blob })
          } else if (postUrl && !postUrl.includes('upload-mock')) {
            const formData = new FormData()
            Object.entries(fields || {}).forEach(([k, v]) => formData.append(k, v))
            formData.append('file', blob)
            await fetch(postUrl, { method: 'POST', body: formData })
          }
        } catch (_) {
          retryQueueRef.current.push({ putUrl, postUrl, fields, blob, key, retries: 0 })
          setTimeout(processRetryQueue, 3000)
        }
      } catch (_) {}

      if (logId && (uploadedKey || snapshotDataUrl)) {
        await apiClient.patch(`/proctoring/events/${logId}/evidence`, {
          evidenceKey: uploadedKey,
          snapshotDataUrl
        }).catch(() => {})
      }

      return uploadedKey || null
    } catch (_) {
      return null
    }
  }, [processRetryQueue])

  const flushOfflineViolations = useCallback(async () => {
    const aId = attemptIdRef.current
    if (!aId) return
    const queued = readOfflineQueue(aId)
    if (queued.length === 0) return

    const remaining = []
    for (let idx = 0; idx < queued.length; idx++) {
      try {
        await apiClient.post('/proctoring/events', queued[idx])
      } catch (_) {
        remaining.push(...queued.slice(idx))
        break
      }
    }
    writeOfflineQueue(aId, remaining)
  }, [])

  const recordViolationEvent = useCallback(async (eventType, severity = null, meta = {}) => {
    if (!enabledRef.current) return null
    const aId = attemptIdRef.current
    const eId = examIdRef.current
    if (!aId && !eId) return null

    const now = Date.now()
    const isHeartbeat = eventType === 'HEARTBEAT_SNAPSHOT' || eventType === 'SCREEN_SAMPLE'
    if (!isHeartbeat && !meta?.bypassCooldown) {
      const cooldownMs = FLAG_COOLDOWNS[eventType] ?? FLAG_COOLDOWNS.DEFAULT ?? 1500
      const lastAt = lastEventTimeRef.current[eventType] || 0
      if (now - lastAt < cooldownMs) return null
      lastEventTimeRef.current[eventType] = now
    }

    const resolvedSeverity = severity || CANONICAL_SEVERITY[eventType] || 'MEDIUM'
    const attachesScreenshot = Boolean(SCREENSHOT_POLICY[eventType])
    const canTakeScreenshot = attachesScreenshot && (now - lastScreenshotTimeRef.current >= SCREENSHOT_MIN_INTERVAL_MS)
    const enrichedMeta = {
      ...meta,
      reason: meta.reason || getViolationDescription(eventType, meta),
      source: meta.source || 'browser_proctoring',
      attachesScreenshot: canTakeScreenshot,
      recordedAt: new Date().toISOString()
    }
    delete enrichedMeta.bypassCooldown

    // Notify local listener immediately with exact custom violation reason
    if (!isHeartbeat && onViolationRef.current) {
      onViolationRef.current({
        eventType,
        severity: resolvedSeverity,
        reason: enrichedMeta.reason,
        metadata: enrichedMeta
      })
    }

    let createdLog = null
    const payload = {
      attemptId: aId,
      examId: eId,
      eventType,
      severity: resolvedSeverity,
      reason: enrichedMeta.reason,
      metadata: enrichedMeta
    }

    try {
      const res = await apiClient.post('/proctoring/events', payload)
      createdLog = res.data?.result || res.data
      if (aId) flushOfflineViolations().catch(() => {})
    } catch (_) {
      // Fallback: queue locally and attempt WebSocket delivery so live alerts aren't lost
      if (aId && !isHeartbeat) {
        const queued = readOfflineQueue(aId)
        queued.push(payload)
        writeOfflineQueue(aId, queued)
        try {
          const sock = getSocket()
          if (sock?.connected) {
            sock.emit('violation', { attemptId: aId, eventType, metadata: { ...enrichedMeta, severity: resolvedSeverity } })
          }
        } catch (_) {}
      }
    }

    if (canTakeScreenshot) {
      lastScreenshotTimeRef.current = now
      captureAndUploadDomScreenshot(eventType, createdLog?.id).catch(() => {})
    }

    return createdLog
  }, [captureAndUploadDomScreenshot, flushOfflineViolations])

  useEffect(() => {
    if (!enabled) return

    const markSupersedingEvent = () => {
      lastSupersedingFocusRef.current = Date.now()
      if (blurTimerRef.current) {
        clearTimeout(blurTimerRef.current)
        blurTimerRef.current = null
      }
    }

    const handleOnline = () => {
      flushOfflineViolations().catch(() => {})
    }

    const handleVis = () => {
      if (document.visibilityState === 'hidden') {
        markSupersedingEvent()
        recordViolationEvent('TAB_SWITCH', 'HIGH', {
          reason: 'Candidate switched browser tabs or hid the examination window',
          trigger: 'visibilitychange',
          visibilityState: document.visibilityState
        })
      }
    }

    const handleFull = () => {
      if (!document.fullscreenElement) {
        markSupersedingEvent()
        recordViolationEvent('FULLSCREEN_EXIT', 'HIGH', {
          reason: 'Candidate exited fullscreen examination mode',
          trigger: 'fullscreenchange'
        })
      }
    }

    // Disambiguate true window blur from simultaneous tab switch / fullscreen exit / screenshot shortcuts
    const handleBlur = () => {
      if (blurTimerRef.current) clearTimeout(blurTimerRef.current)
      blurTimerRef.current = setTimeout(() => {
        blurTimerRef.current = null
        if (!enabledRef.current) return
        if (document.visibilityState === 'hidden') return
        if (Date.now() - lastSupersedingFocusRef.current < 600) return
        if (typeof document.hasFocus === 'function' && document.hasFocus()) return
        recordViolationEvent('WINDOW_BLUR', 'LOW', {
          reason: 'Browser window lost input focus while page stayed visible (external window, notification, or secondary monitor)',
          trigger: 'window.blur',
          visibilityState: document.visibilityState,
          dimensions: `${window.innerWidth}x${window.innerHeight}`
        })
      }, 220)
    }

    const handleContextMenu = (e) => {
      e.preventDefault()
      recordViolationEvent('CONTEXT_MENU', 'MEDIUM', {
        reason: 'Right-click context menu blocked during examination',
        trigger: 'contextmenu'
      })
    }

    const handleCopy = (e) => {
      e.preventDefault()
      markSupersedingEvent()
      recordViolationEvent('CLIPBOARD_COPY', 'MEDIUM', {
        reason: 'Clipboard copy action blocked',
        trigger: 'dom_copy'
      })
    }

    const handlePaste = (e) => {
      e.preventDefault()
      markSupersedingEvent()
      recordViolationEvent('CLIPBOARD_PASTE', 'HIGH', {
        reason: 'Clipboard paste action blocked',
        trigger: 'dom_paste'
      })
    }

    const handleCut = (e) => {
      e.preventDefault()
      markSupersedingEvent()
      recordViolationEvent('CLIPBOARD_CUT', 'MEDIUM', {
        reason: 'Clipboard cut action blocked',
        trigger: 'dom_cut'
      })
    }

    const handleBeforePrint = () => {
      markSupersedingEvent()
      recordViolationEvent('KEYBOARD_SHORTCUT', 'HIGH', {
        reason: 'Browser print dialog attempt blocked',
        shortcut: 'Print',
        trigger: 'beforeprint'
      })
    }

    const handleKeyDown = (e) => {
      const upper = (e.key || '').toUpperCase()
      if (e.key === 'PrintScreen') {
        markSupersedingEvent()
        recordViolationEvent('PRINT_SCREEN', 'HIGH', {
          reason: 'PrintScreen screenshot key detected',
          shortcut: 'PrintScreen',
          trigger: 'keydown'
        })
        return
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && upper === 'S') {
        markSupersedingEvent()
        recordViolationEvent('PRINT_SCREEN', 'HIGH', {
          reason: 'Screen snipping shortcut detected',
          shortcut: e.metaKey ? 'Meta+Shift+S' : 'Ctrl+Shift+S',
          trigger: 'keydown'
        })
        return
      }
      if (e.key === 'F12' || ((e.ctrlKey || e.metaKey) && e.shiftKey && ['I', 'J', 'C'].includes(upper)) || (e.metaKey && e.altKey && ['I', 'J', 'C'].includes(upper))) {
        e.preventDefault()
        markSupersedingEvent()
        const combo = e.key === 'F12' ? 'F12' : `${e.metaKey ? 'Cmd' : 'Ctrl'}+${e.altKey ? 'Opt+' : 'Shift+'}${upper}`
        recordViolationEvent('DEVTOOLS_OPENED', 'CRITICAL', {
          reason: `Developer tools shortcut (${combo}) blocked`,
          shortcut: combo,
          trigger: 'keydown'
        })
        return
      }
      if ((e.ctrlKey || e.metaKey) && upper === 'C') {
        e.preventDefault()
        markSupersedingEvent()
        recordViolationEvent('CLIPBOARD_COPY', 'MEDIUM', {
          reason: 'Clipboard copy shortcut blocked',
          shortcut: `${e.metaKey ? 'Cmd' : 'Ctrl'}+C`,
          trigger: 'keydown'
        })
        return
      }
      if ((e.ctrlKey || e.metaKey) && upper === 'V') {
        e.preventDefault()
        markSupersedingEvent()
        recordViolationEvent('CLIPBOARD_PASTE', 'HIGH', {
          reason: 'Clipboard paste shortcut blocked',
          shortcut: `${e.metaKey ? 'Cmd' : 'Ctrl'}+V`,
          trigger: 'keydown'
        })
        return
      }
      if ((e.ctrlKey || e.metaKey) && upper === 'X') {
        e.preventDefault()
        markSupersedingEvent()
        recordViolationEvent('CLIPBOARD_CUT', 'MEDIUM', {
          reason: 'Clipboard cut shortcut blocked',
          shortcut: `${e.metaKey ? 'Cmd' : 'Ctrl'}+X`,
          trigger: 'keydown'
        })
        return
      }
      if ((e.ctrlKey || e.metaKey) && ['P', 'S', 'U'].includes(upper)) {
        e.preventDefault()
        markSupersedingEvent()
        const actionMap = { P: 'Print page', S: 'Save page', U: 'View source' }
        recordViolationEvent('KEYBOARD_SHORTCUT', 'HIGH', {
          reason: `Restricted browser shortcut (${actionMap[upper]}) blocked`,
          shortcut: `${e.metaKey ? 'Cmd' : 'Ctrl'}+${upper}`,
          trigger: 'keydown'
        })
      }
    }

    const handleKeyUp = (e) => {
      if (e.key === 'PrintScreen') {
        markSupersedingEvent()
        recordViolationEvent('PRINT_SCREEN', 'HIGH', {
          reason: 'PrintScreen screenshot key captured on keyup',
          shortcut: 'PrintScreen',
          trigger: 'keyup'
        })
      }
    }

    const handleResize = () => {
      if (resizeTimerRef.current) clearTimeout(resizeTimerRef.current)
      resizeTimerRef.current = setTimeout(() => {
        resizeTimerRef.current = null
        const prev = lastViewportRef.current
        const curW = window.innerWidth
        const curH = window.innerHeight
        lastViewportRef.current = { w: curW, h: curH }

        const widthGap = Math.abs((window.outerWidth || curW) - curW)
        const heightGap = Math.abs((window.outerHeight || curH) - curH)
        const dockedDevtoolsSuspected = widthGap > 220 || heightGap > 220

        if (dockedDevtoolsSuspected && !devtoolsGeometryFlaggedRef.current) {
          devtoolsGeometryFlaggedRef.current = true
          recordViolationEvent('DEVTOOLS_OPENED', 'CRITICAL', {
            reason: 'Docked developer tools or browser sidebar panel detected via viewport gap',
            dimensions: `${curW}x${curH}`,
            trigger: 'resize_heuristic'
          })
          return
        }

        if (!dockedDevtoolsSuspected) {
          devtoolsGeometryFlaggedRef.current = false
        }

        if (Math.abs(curW - prev.w) >= 60 || Math.abs(curH - prev.h) >= 60) {
          recordViolationEvent('WINDOW_RESIZE', 'LOW', {
            reason: `Examination window resized from ${prev.w}x${prev.h} to ${curW}x${curH}`,
            dimensions: `${prev.w}x${prev.h} -> ${curW}x${curH}`,
            trigger: 'resize'
          })
        }
      }, 350)
    }

    const checkExtendedDisplays = () => {
      try {
        if (window.screen && window.screen.isExtended === true) {
          recordViolationEvent('MULTIPLE_DISPLAYS', 'MEDIUM', {
            reason: 'Extended or secondary external monitor detected',
            trigger: 'screen.isExtended'
          })
        }
      } catch (_) {}
    }

    checkExtendedDisplays()

    window.addEventListener('online', handleOnline)
    document.addEventListener('visibilitychange', handleVis)
    document.addEventListener('fullscreenchange', handleFull)
    window.addEventListener('blur', handleBlur)
    window.addEventListener('contextmenu', handleContextMenu)
    document.addEventListener('copy', handleCopy)
    document.addEventListener('paste', handlePaste)
    document.addEventListener('cut', handleCut)
    window.addEventListener('beforeprint', handleBeforePrint)
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('keyup', handleKeyUp)
    window.addEventListener('resize', handleResize)

    return () => {
      if (blurTimerRef.current) clearTimeout(blurTimerRef.current)
      if (resizeTimerRef.current) clearTimeout(resizeTimerRef.current)
      window.removeEventListener('online', handleOnline)
      document.removeEventListener('visibilitychange', handleVis)
      document.removeEventListener('fullscreenchange', handleFull)
      window.removeEventListener('blur', handleBlur)
      window.removeEventListener('contextmenu', handleContextMenu)
      document.removeEventListener('copy', handleCopy)
      document.removeEventListener('paste', handlePaste)
      document.removeEventListener('cut', handleCut)
      window.removeEventListener('beforeprint', handleBeforePrint)
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('keyup', handleKeyUp)
      window.removeEventListener('resize', handleResize)
    }
  }, [enabled, recordViolationEvent, flushOfflineViolations])

  return {
    recordViolationEvent,
    flushOfflineViolations
  }
}

export default useScreenProctoring
