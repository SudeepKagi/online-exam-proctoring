/**
 * AUTO-GENERATED from shared/violationTypes.json - DO NOT EDIT MANUALLY.
 * Run "node scripts/generate-violation-types.js" to regenerate.
 */

const VIOLATION_TYPES = Object.freeze({
  "TAB_SWITCH": "TAB_SWITCH",
  "FULLSCREEN_EXIT": "FULLSCREEN_EXIT",
  "MULTIPLE_FACES": "MULTIPLE_FACES",
  "NO_FACE": "NO_FACE",
  "FACE_MISMATCH": "FACE_MISMATCH",
  "AUDIO_DETECTED": "AUDIO_DETECTED",
  "VOICE_DETECTED": "VOICE_DETECTED",
  "SUSPICIOUS_OBJECT": "SUSPICIOUS_OBJECT",
  "DEVTOOLS_OPENED": "DEVTOOLS_OPENED",
  "KEYBOARD_SHORTCUT": "KEYBOARD_SHORTCUT",
  "CLIPBOARD_COPY": "CLIPBOARD_COPY",
  "CLIPBOARD_PASTE": "CLIPBOARD_PASTE",
  "CLIPBOARD_CUT": "CLIPBOARD_CUT",
  "PRINT_SCREEN": "PRINT_SCREEN",
  "SCREENSHOT_KEY": "SCREENSHOT_KEY",
  "CONTEXT_MENU": "CONTEXT_MENU",
  "WINDOW_RESIZE": "WINDOW_RESIZE",
  "WINDOW_BLUR": "WINDOW_BLUR",
  "IP_CHANGE": "IP_CHANGE",
  "VM_DETECTED": "VM_DETECTED",
  "CAMERA_DISCONNECTED": "CAMERA_DISCONNECTED",
  "VPN_DISCONNECT": "VPN_DISCONNECT",
  "VPN_IP_MISMATCH": "VPN_IP_MISMATCH",
  "UNAUTHORIZED_APPLICATION": "UNAUTHORIZED_APPLICATION",
  "VIRTUAL_CAMERA_DETECTED": "VIRTUAL_CAMERA_DETECTED",
  "REMOTE_SESSION_DETECTED": "REMOTE_SESSION_DETECTED",
  "VIRTUAL_MACHINE_DETECTED": "VIRTUAL_MACHINE_DETECTED",
  "MULTIPLE_DISPLAYS": "MULTIPLE_DISPLAYS"
})

const CLIENT_VIOLATION_MAP = Object.freeze({
  "TAB_SWITCH": "TAB_SWITCH",
  "FULLSCREEN_EXIT": "FULLSCREEN_EXIT",
  "MULTIPLE_FACES": "MULTIPLE_FACES",
  "MULTIPLE_FACES_DETECTED": "MULTIPLE_FACES",
  "NO_FACE": "NO_FACE",
  "NO_FACE_DETECTED": "NO_FACE",
  "FACE_MISMATCH": "FACE_MISMATCH",
  "FACE_NOT_MATCHED": "FACE_MISMATCH",
  "AUDIO_DETECTED": "AUDIO_DETECTED",
  "VOICE_DETECTED": "VOICE_DETECTED",
  "SUSPICIOUS_OBJECT": "SUSPICIOUS_OBJECT",
  "DEVTOOLS_OPEN": "DEVTOOLS_OPENED",
  "DEVTOOLS_OPENED": "DEVTOOLS_OPENED",
  "KEYBOARD_SHORTCUT": "KEYBOARD_SHORTCUT",
  "CLIPBOARD_COPY": "CLIPBOARD_COPY",
  "COPY_ATTEMPT": "CLIPBOARD_COPY",
  "CLIPBOARD_PASTE": "CLIPBOARD_PASTE",
  "PASTE_ATTEMPT": "CLIPBOARD_PASTE",
  "CLIPBOARD_CUT": "CLIPBOARD_CUT",
  "CUT_ATTEMPT": "CLIPBOARD_CUT",
  "PRINT_SCREEN": "PRINT_SCREEN",
  "SCREENSHOT_KEY": "PRINT_SCREEN",
  "CONTEXT_MENU": "CONTEXT_MENU",
  "WINDOW_RESIZE": "WINDOW_RESIZE",
  "WINDOW_BLUR": "WINDOW_BLUR",
  "IP_CHANGE": "IP_CHANGE",
  "VM_DETECTED": "VM_DETECTED",
  "CAMERA_DISCONNECTED": "CAMERA_DISCONNECTED",
  "VPN_DISCONNECT": "VPN_DISCONNECT",
  "VPN_IP_MISMATCH": "VPN_IP_MISMATCH",
  "UNAUTHORIZED_APPLICATION": "UNAUTHORIZED_APPLICATION",
  "VIRTUAL_CAMERA_DETECTED": "VIRTUAL_CAMERA_DETECTED",
  "REMOTE_SESSION_DETECTED": "REMOTE_SESSION_DETECTED",
  "VIRTUAL_MACHINE_DETECTED": "VIRTUAL_MACHINE_DETECTED",
  "MULTIPLE_DISPLAYS": "MULTIPLE_DISPLAYS"
})

const CANONICAL_SEVERITY = Object.freeze({
  "TAB_SWITCH": "HIGH",
  "FULLSCREEN_EXIT": "HIGH",
  "MULTIPLE_FACES": "HIGH",
  "NO_FACE": "MEDIUM",
  "FACE_MISMATCH": "CRITICAL",
  "AUDIO_DETECTED": "MEDIUM",
  "VOICE_DETECTED": "HIGH",
  "SUSPICIOUS_OBJECT": "HIGH",
  "DEVTOOLS_OPENED": "CRITICAL",
  "KEYBOARD_SHORTCUT": "MEDIUM",
  "CLIPBOARD_COPY": "MEDIUM",
  "CLIPBOARD_PASTE": "HIGH",
  "CLIPBOARD_CUT": "MEDIUM",
  "PRINT_SCREEN": "HIGH",
  "SCREENSHOT_KEY": "HIGH",
  "CONTEXT_MENU": "MEDIUM",
  "WINDOW_RESIZE": "LOW",
  "WINDOW_BLUR": "LOW",
  "IP_CHANGE": "CRITICAL",
  "VM_DETECTED": "CRITICAL",
  "CAMERA_DISCONNECTED": "CRITICAL",
  "VPN_DISCONNECT": "CRITICAL",
  "VPN_IP_MISMATCH": "CRITICAL",
  "UNAUTHORIZED_APPLICATION": "HIGH",
  "VIRTUAL_CAMERA_DETECTED": "CRITICAL",
  "REMOTE_SESSION_DETECTED": "CRITICAL",
  "VIRTUAL_MACHINE_DETECTED": "HIGH",
  "MULTIPLE_DISPLAYS": "MEDIUM"
})

const FLAG_COOLDOWNS = Object.freeze({
  "TAB_SWITCH": 2000,
  "FULLSCREEN_EXIT": 2000,
  "MULTIPLE_FACES": 15000,
  "NO_FACE": 15000,
  "FACE_MISMATCH": 15000,
  "AUDIO_DETECTED": 10000,
  "VOICE_DETECTED": 10000,
  "SUSPICIOUS_OBJECT": 5000,
  "DEVTOOLS_OPENED": 5000,
  "KEYBOARD_SHORTCUT": 1500,
  "CLIPBOARD_COPY": 1500,
  "CLIPBOARD_PASTE": 1500,
  "CLIPBOARD_CUT": 1500,
  "PRINT_SCREEN": 2000,
  "SCREENSHOT_KEY": 2000,
  "CONTEXT_MENU": 1500,
  "WINDOW_RESIZE": 3000,
  "WINDOW_BLUR": 4000,
  "IP_CHANGE": 10000,
  "VM_DETECTED": 10000,
  "CAMERA_DISCONNECTED": 5000,
  "VPN_DISCONNECT": 10000,
  "VPN_IP_MISMATCH": 10000,
  "UNAUTHORIZED_APPLICATION": 5000,
  "VIRTUAL_CAMERA_DETECTED": 5000,
  "REMOTE_SESSION_DETECTED": 5000,
  "VIRTUAL_MACHINE_DETECTED": 10000,
  "MULTIPLE_DISPLAYS": 5000,
  "DEFAULT": 3000
})

const LEGACY_VIOLATION_LABELS = Object.freeze({
  "SCREEN_SHARE_ENDED": "Screen share ended (legacy)",
  "SCREEN_SHARE_STOPPED": "Screen share ended (legacy)",
  "SCREEN_RECORDING": "Screen recording (legacy)"
})

const HUMAN_VIOLATION_LABELS = Object.freeze({
  "TAB_SWITCH": "Tab Switch / Hidden Window",
  "FULLSCREEN_EXIT": "Fullscreen Mode Exited",
  "MULTIPLE_FACES": "Multiple Faces Detected",
  "NO_FACE": "No Face Visible in Camera",
  "FACE_MISMATCH": "Face Identity Mismatch",
  "AUDIO_DETECTED": "Background Audio Detected",
  "VOICE_DETECTED": "Voice / Speech Detected",
  "SUSPICIOUS_OBJECT": "Restricted Object Detected",
  "DEVTOOLS_OPENED": "Developer Tools Opened",
  "DEVTOOLS_OPEN": "Developer Tools Opened",
  "KEYBOARD_SHORTCUT": "Restricted Keyboard Shortcut",
  "CLIPBOARD_COPY": "Clipboard Copy Attempt",
  "CLIPBOARD_PASTE": "Clipboard Paste Attempt",
  "CLIPBOARD_CUT": "Clipboard Cut Attempt",
  "PRINT_SCREEN": "Screenshot Attempt",
  "SCREENSHOT_KEY": "Screenshot Attempt",
  "CONTEXT_MENU": "Right-Click Context Menu",
  "WINDOW_RESIZE": "Examination Window Resized",
  "WINDOW_BLUR": "Window Focus Lost",
  "IP_CHANGE": "Network IP Address Changed",
  "VM_DETECTED": "Virtual Machine Detected",
  "CAMERA_DISCONNECTED": "Camera Stream Disconnected",
  "VPN_DISCONNECT": "VPN Tunnel Disconnected",
  "VPN_IP_MISMATCH": "VPN IP Mismatch",
  "UNAUTHORIZED_APPLICATION": "Unauthorized Application Detected",
  "VIRTUAL_CAMERA_DETECTED": "Virtual Camera Detected",
  "REMOTE_SESSION_DETECTED": "Remote Desktop Session Detected",
  "VIRTUAL_MACHINE_DETECTED": "Virtual Machine Detected",
  "MULTIPLE_DISPLAYS": "Multiple Displays Detected"
})

const DEFAULT_VIOLATION_DESCRIPTIONS = Object.freeze({
  "TAB_SWITCH": "Candidate switched browser tabs or hid the examination window.",
  "FULLSCREEN_EXIT": "Candidate exited mandatory fullscreen examination mode.",
  "MULTIPLE_FACES": "More than one face appeared in the webcam frame.",
  "NO_FACE": "No candidate face was visible in the webcam frame.",
  "FACE_MISMATCH": "Live webcam face did not match the verified candidate photo.",
  "AUDIO_DETECTED": "Sustained ambient sound exceeded the noise threshold.",
  "VOICE_DETECTED": "Spoken audio activity was detected on the candidate microphone.",
  "DEVTOOLS_OPENED": "Browser developer tools shortcut or panel was triggered.",
  "KEYBOARD_SHORTCUT": "A restricted browser or system shortcut was pressed.",
  "CLIPBOARD_COPY": "Candidate attempted to copy examination content.",
  "CLIPBOARD_PASTE": "Candidate attempted to paste clipboard content.",
  "CLIPBOARD_CUT": "Candidate attempted to cut content.",
  "PRINT_SCREEN": "Screen capture / PrintScreen key sequence detected.",
  "CONTEXT_MENU": "Right-click context menu was triggered during the exam.",
  "WINDOW_RESIZE": "Examination viewport dimensions changed significantly.",
  "WINDOW_BLUR": "Browser window lost input focus while page remained open.",
  "CAMERA_DISCONNECTED": "Webcam hardware or media stream disconnected mid-exam.",
  "MULTIPLE_DISPLAYS": "Extended or secondary display configuration detected."
})

function formatViolationType(type) {
  if (!type || typeof type !== 'string') return ''
  return LEGACY_VIOLATION_LABELS[type] || type
}

function getViolationLabel(type) {
  if (!type || typeof type !== 'string') return 'Integrity Event'
  if (LEGACY_VIOLATION_LABELS[type]) return LEGACY_VIOLATION_LABELS[type]
  const normalized = normalizeViolationType(type) || type.toUpperCase()
  if (HUMAN_VIOLATION_LABELS[normalized]) return HUMAN_VIOLATION_LABELS[normalized]
  if (HUMAN_VIOLATION_LABELS[type]) return HUMAN_VIOLATION_LABELS[type]
  return type
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ')
}

function getViolationDescription(type, metadata = null) {
  const meta = (metadata && typeof metadata === 'object') ? metadata : {}
  const custom = meta.reason || meta.detail || meta.description || meta.message || ''
  const extras = []
  if (meta.shortcut && !String(custom).includes(meta.shortcut)) extras.push(`Key: ${meta.shortcut}`)
  if (meta.dimensions && !String(custom).includes(meta.dimensions)) extras.push(`Viewport: ${meta.dimensions}`)
  if (meta.rmsDb !== undefined && meta.rmsDb !== null && !String(custom).includes('dB')) extras.push(`Audio: ${meta.rmsDb} dB`)
  if (meta.faceCount !== undefined && meta.faceCount !== null && !String(custom).includes('face')) extras.push(`Faces: ${meta.faceCount}`)
  if (custom) {
    return extras.length > 0 ? `${custom} (${extras.join(' · ')})` : String(custom)
  }
  const normalized = normalizeViolationType(type) || (typeof type === 'string' ? type.toUpperCase() : '')
  const fallback = DEFAULT_VIOLATION_DESCRIPTIONS[normalized] || DEFAULT_VIOLATION_DESCRIPTIONS[type] || 'Proctoring integrity policy trigger recorded.'
  return extras.length > 0 ? `${fallback} (${extras.join(' · ')})` : fallback
}

function normalizeViolationType(clientType) {
  if (!clientType || typeof clientType !== 'string') return null
  const mapped = CLIENT_VIOLATION_MAP[clientType] || CLIENT_VIOLATION_MAP[clientType.toUpperCase()]
  return mapped || null
}

function isValidViolationType(type) {
  return Boolean(type && VIOLATION_TYPES[type])
}

module.exports = {
  VIOLATION_TYPES,
  CLIENT_VIOLATION_MAP,
  CANONICAL_SEVERITY,
  FLAG_COOLDOWNS,
  LEGACY_VIOLATION_LABELS,
  HUMAN_VIOLATION_LABELS,
  formatViolationType,
  getViolationLabel,
  getViolationDescription,
  normalizeViolationType,
  isValidViolationType
}
