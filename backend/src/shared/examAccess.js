'use strict'

const { prisma } = require('../infra/postgres/client')
const { ROLES, normalizeRole } = require('./roles')

/**
 * Verifies whether an authenticated staff member (ADMIN, FACULTY, INVIGILATOR)
 * is authorized to access or manage the specified exam.
 */
async function canAccessExamAsStaff(examId, user) {
  if (!examId || !user) return false
  const role = normalizeRole(user.role)
  const userId = user.id || user.sub

  if (role === ROLES.ADMIN) return true

  if (role === ROLES.INVIGILATOR) {
    if (user.examId && user.examId === examId) return true
    if (!userId) return false
    const assignment = await prisma.examAssignment.findFirst({
      where: { examId, userId },
      select: { examId: true }
    })
    return Boolean(assignment)
  }

  if (role === ROLES.FACULTY && userId) {
    const owned = await prisma.exam.findFirst({
      where: { id: examId, createdById: userId },
      select: { id: true }
    })
    if (owned) return true
    const assignment = await prisma.examAssignment.findFirst({
      where: { examId, userId },
      select: { examId: true }
    })
    return Boolean(assignment)
  }

  return false
}

async function assertStaffExamAccess(examId, user) {
  const allowed = await canAccessExamAsStaff(examId, user)
  if (!allowed) {
    const err = new Error('You do not have permission to access this examination')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
}

module.exports = {
  canAccessExamAsStaff,
  assertStaffExamAccess
}
