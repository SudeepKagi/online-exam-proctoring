const { mediaService } = require('./media.service')
const { normalizeRole, ROLES } = require('../../shared/roles')
const { prisma } = require('../../infra/postgres/client')

function isStaffRole(role) {
  const norm = normalizeRole(role)
  return norm === ROLES.ADMIN || norm === ROLES.FACULTY || norm === ROLES.INVIGILATOR
}

async function presignUpload(req, res, next) {
  try {
    const { purpose, attemptId, contentType, bytes, metadata } = req.body
    const result = await mediaService.generatePresignedUpload({
      purpose,
      attemptId,
      contentType,
      bytes,
      metadata: metadata || {}
    })
    return res.status(200).json(result)
  } catch (err) {
    next(err)
  }
}

async function verifyFace(req, res, next) {
  try {
    const { image, imageBase64, liveFrameKey, attemptId, examId, mode } = req.body
    const studentId = req.user?.id
    const targetAttemptId = attemptId || req.params.attemptId

    const result = await mediaService.verifyLiveFaceAgainstReference({
      studentId,
      imageBase64: imageBase64 || image,
      liveFrameKey,
      attemptId: targetAttemptId,
      examId,
      mode: mode || 'precheck'
    })
    return res.status(200).json(result)
  } catch (err) {
    next(err)
  }
}

async function getReadUrl(req, res, next) {
  try {
    const key = String(req.query?.key || '').trim()
    if (!key || key.includes('..')) {
      return res.status(400).json({ code: 'INVALID_KEY', message: 'Valid storage key is required' })
    }
    if (!isStaffRole(req.user?.role)) {
      const userId = String(req.user?.id || '')
      const ownsDirect = userId && (
        key.startsWith(`reference-photos/${userId}/`) ||
        key.startsWith(`id-cards/${userId}/`) ||
        key.startsWith(`users/${userId}/`)
      )
      if (!ownsDirect) {
        const match = key.match(/^attempts\/([0-9a-f-]{36})\//i) || key.match(/\/([0-9a-f-]{36})\//i)
        let allowed = false
        if (match && userId) {
          const ownAttempt = await prisma.examAttempt.findFirst({
            where: { id: match[1], studentId: userId },
            select: { id: true }
          }).catch(() => null)
          allowed = Boolean(ownAttempt)
        }
        if (!allowed) {
          return res.status(403).json({ code: 'FORBIDDEN', message: 'Insufficient permissions to view this resource' })
        }
      }
    }
    const url = await mediaService.getReadUrl(key)
    return res.status(200).json({ key, url })
  } catch (err) {
    next(err)
  }
}

async function getAttemptIdentityStatus(req, res, next) {
  try {
    const { attemptId } = req.params
    const attempt = await prisma.examAttempt.findUnique({
      where: { id: attemptId },
      select: { id: true, studentId: true, examId: true, faceVerified: true, faceStatus: true, invigilatorApproved: true }
    })
    if (!attempt) {
      return res.status(404).json({ code: 'ATTEMPT_NOT_FOUND', message: 'Attempt not found' })
    }
    if (!isStaffRole(req.user?.role) && attempt.studentId !== req.user?.id) {
      return res.status(403).json({ code: 'FORBIDDEN', message: 'Insufficient permissions to inspect identity status' })
    }
    const verified = Boolean(attempt.faceVerified || attempt.invigilatorApproved)
    const decision = verified ? 'PASS' : (attempt.faceStatus === 'REJECTED' ? 'FAIL' : 'PENDING')
    return res.status(200).json({
      decision,
      verified,
      faceStatus: attempt.faceStatus,
      invigilatorApproved: Boolean(attempt.invigilatorApproved)
    })
  } catch (err) {
    next(err)
  }
}

async function uploadVerificationPhoto(req, res, next) {
  try {
    const { imageBase64, category } = req.body
    const userId = req.user?.id
    if (!userId) {
      return res.status(401).json({ error: { message: 'Authentication required' } })
    }
    const result = await mediaService.uploadVerificationPhoto(userId, { imageBase64, category })
    return res.status(200).json(result)
  } catch (err) {
    next(err)
  }
}

async function serveUserPhoto(req, res, next) {
  try {
    const { userId, type } = req.params
    if (!req.user || (!isStaffRole(req.user.role) && req.user.id !== userId)) {
      return res.status(403).json({ code: 'FORBIDDEN', message: 'Insufficient permissions to access user photo' })
    }
    const photo = await mediaService.getPhotoBytes(userId, type)
    if (!photo || !photo.buffer) {
      return res.status(404).json({ error: { message: 'Photo not found' } })
    }
    res.setHeader('Content-Type', photo.contentType || 'image/jpeg')
    res.setHeader('Cache-Control', 'private, max-age=3600')
    return res.send(photo.buffer)
  } catch (err) {
    next(err)
  }
}

function localUploadHandler(req, res) {
  if (process.env.NODE_ENV === 'production') {
    return res.status(403).json({ error: 'Mock upload is forbidden in production' })
  }
  return res.status(200).json({ status: 'ok', message: 'Local upload endpoint accepted' })
}

module.exports = {
  presignUpload,
  verifyFace,
  uploadVerificationPhoto,
  serveUserPhoto,
  getReadUrl,
  getAttemptIdentityStatus,
  localUploadHandler
}
