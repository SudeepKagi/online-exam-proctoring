const express = require('express')
const examsController = require('./exams.controller')
const { authenticateToken, requireRole } = require('../auth/auth.routes')

const examsOpsController = require('./exams.ops.controller')
const { aiLimiter } = require('../../middleware/security')

const router = express.Router()

// Student alias endpoints for seamless frontend routing
router.get('/student/exams', authenticateToken, examsController.getStudentExams)
router.get('/student/exams/:id/lobby', authenticateToken, examsController.getExam)
router.get('/student/exams/:id', authenticateToken, examsController.getExam)

// Faculty alias endpoints
router.get('/faculty/exams', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsController.getFacultyExams)

// Alias for when router is mounted under /faculty or /student
router.get('/exams', authenticateToken, (req, res, next) => {
  if (req.baseUrl.endsWith('/faculty')) return examsController.getFacultyExams(req, res, next)
  if (req.baseUrl.endsWith('/student')) return examsController.getStudentExams(req, res, next)
  return examsController.listExams(req, res, next)
})

// 5-Step Exam Wizard Endpoints — MUST be before /:id to avoid shadowing
router.get('/ai/preflight', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsOpsController.checkAiPreflight)
router.post('/ai/regenerate-question', authenticateToken, requireRole('FACULTY', 'ADMIN'), aiLimiter, examsOpsController.regenerateQuestion)
router.post('/ai/generate-batch', authenticateToken, requireRole('FACULTY', 'ADMIN'), aiLimiter, examsOpsController.generateBatch)
router.post('/generate-from-pdf', authenticateToken, requireRole('FACULTY', 'ADMIN'), aiLimiter, examsController.uploadQuestionsMiddleware, examsOpsController.generateFromPdf)
router.post('/ai/estimate-capacity', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsOpsController.estimateAiCapacity)
router.post('/ai-jobs/start', authenticateToken, requireRole('FACULTY', 'ADMIN'), aiLimiter, examsController.uploadQuestionsMiddleware, examsOpsController.startAiJob)
router.get('/ai-jobs/:jobId', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsOpsController.getAiJob)
router.post('/ai-jobs/:jobId/cancel', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsOpsController.cancelAiJob)
router.post('/ai-jobs/:jobId/retry', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsOpsController.retryAiJob)
router.post('/publish-wizard', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsOpsController.publishWizard)
router.get('/draft', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsOpsController.getDraft)
router.post('/draft', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsOpsController.saveDraft)
router.delete('/draft', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsOpsController.deleteDraft)
router.get('/seb-status', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsOpsController.getInstitutionSebStatus)

// Standard /exams CRUD & Question Management
router.get('/', authenticateToken, examsController.listExams)
router.post('/', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsController.createExam)
router.get('/:id', authenticateToken, examsController.getExam)
router.put('/:id', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsController.updateExam)
router.patch('/:id', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsController.updateExam)
router.delete('/:id', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsController.deleteExam)
router.post('/:id/publish', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsController.publishExam)

// AI Question Generator
router.post('/:id/generate-questions', authenticateToken, requireRole('FACULTY', 'ADMIN'), aiLimiter, examsOpsController.generateQuestions)

// Question Management
router.post('/:id/questions', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsController.addQuestion)
router.post('/:id/questions/bulk', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsController.bulkAddQuestions)
router.post('/:id/questions/upload', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsController.uploadQuestionsMiddleware, examsController.uploadQuestionsExcel)
router.delete('/:id/questions/:questionId', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsController.deleteQuestion)

// Invigilator Management
router.get('/:id/invigilators', authenticateToken, requireRole('FACULTY', 'ADMIN', 'INVIGILATOR'), examsOpsController.listInvigilators)
router.post('/:id/invigilators', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsOpsController.generateInvigilator)
router.delete('/:id/invigilators/:userId', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsOpsController.removeInvigilator)

// Assignment, Attempts & Results
router.post('/:id/assign', authenticateToken, requireRole('FACULTY', 'ADMIN'), examsController.assignUser)
router.get('/:id/attempts', authenticateToken, requireRole('INVIGILATOR', 'FACULTY', 'ADMIN'), examsController.getExamAttempts)
router.get('/:id/results/export', authenticateToken, requireRole('INVIGILATOR', 'FACULTY', 'ADMIN'), examsController.exportResultsCsv)

// Student Pre-Check Consent (§Task 9)
router.get('/:id/consent', authenticateToken, examsController.getExamConsent)
router.post('/:id/consent', authenticateToken, examsController.submitExamConsent)

// Student Readiness Telemetry & Faculty Inspection (§Task 8)
router.post('/:id/readiness', authenticateToken, examsController.reportReadiness)
router.get('/:id/readiness', authenticateToken, requireRole('INVIGILATOR', 'FACULTY', 'ADMIN'), examsController.getExamReadiness)
router.get('/:id/readiness/export', authenticateToken, requireRole('INVIGILATOR', 'FACULTY', 'ADMIN'), examsController.exportReadinessCsv)

// Exam Incidents Full Export (§Task 8)
router.get('/:id/incidents/export', authenticateToken, requireRole('INVIGILATOR', 'FACULTY', 'ADMIN'), examsController.exportExamIncidentsCsv)

module.exports = router

