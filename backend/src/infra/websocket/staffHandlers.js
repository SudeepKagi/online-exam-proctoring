'use strict'

const { ROLES, normalizeRole } = require('../../shared/roles')
const { logger } = require('../../shared/logging')
const { canAccessExamAsStaff } = require('../../shared/examAccess')

async function handleStaffJoin(socket, data, ack) {
  try {
    const { examId } = data || {}
    if (!examId) return typeof ack === 'function' && ack({ success: false, error: 'examId required' })
    const role = normalizeRole(socket.user?.role)
    if (![ROLES.ADMIN, ROLES.FACULTY, ROLES.INVIGILATOR].includes(role)) {
      return typeof ack === 'function' && ack({ success: false, error: 'Staff role required' })
    }

    if (!socket.authorizedExams.has(examId)) {
      const authorized = await canAccessExamAsStaff(examId, socket.user)
      if (!authorized) return typeof ack === 'function' && ack({ success: false, error: 'Unauthorized exam scope' })
      socket.authorizedExams.add(examId)
    }

    socket.join(`inv:${examId}`)
    logger.info({ userId: socket.user.id, role, examId }, 'Staff joined invigilator room')

    if (typeof ack === 'function') ack({ success: true, examId })
  } catch (err) {
    logger.error({ error: err.message }, 'Error in inv:join')
    if (typeof ack === 'function') ack({ success: false, error: err.message })
  }
}

module.exports = { handleStaffJoin }
