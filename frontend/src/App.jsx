import React, { lazy, Suspense, useEffect } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { AuthProvider, useAuth } from '@/context/AuthContext'
import ErrorBoundary from '@/components/common/ErrorBoundary'
import { api } from '@/lib/apiClient'
import { verifySebSession, isSebBrowser } from '@/lib/sebClient'

function lazyWithRetry(importer) {
  return lazy(async () => {
    const key = 'proctornet_chunk_reload'
    try {
      const mod = await importer()
      try { sessionStorage.removeItem(key) } catch (_) {}
      return mod
    } catch (err) {
      const msg = String(err?.message || '')
      const isChunkErr = /dynamically imported module|ChunkLoadError|Loading chunk/i.test(msg)
      if (isChunkErr && typeof window !== 'undefined') {
        try {
          if (!sessionStorage.getItem(key)) {
            sessionStorage.setItem(key, '1')
            window.location.reload()
            return new Promise(() => {})
          }
        } catch (_) {}
      }
      throw err
    }
  })
}

const LandingPage = lazyWithRetry(() => import('@/pages/LandingPage'))
const LoginPage = lazyWithRetry(() => import('@/pages/auth/LoginPage'))
const ForgotPasswordPage = lazyWithRetry(() => import('@/pages/auth/ForgotPasswordPage'))
const OnboardingPage = lazyWithRetry(() => import('@/pages/auth/OnboardingPage'))
const PendingApprovalPage = lazyWithRetry(() => import('@/pages/auth/PendingApprovalPage'))
const SettingsPage = lazyWithRetry(() => import('@/pages/common/SettingsPage'))
const AdminDashboardPage = lazyWithRetry(() => import('@/pages/admin/AdminDashboardPage'))
const AdminUsersPage = lazyWithRetry(() => import('@/pages/admin/AdminUsersPage'))
const AdminExamsPage = lazyWithRetry(() => import('@/pages/admin/AdminExamsPage'))
const AdminSebConfigPage = lazyWithRetry(() => import('@/pages/admin/AdminSebConfigPage'))
const FacultyExamsPage = lazyWithRetry(() => import('@/pages/faculty/FacultyExamsPage'))
const ExamManagePage = lazyWithRetry(() => import('@/pages/faculty/ExamManagePage'))
const LiveConsolePage = lazyWithRetry(() => import('@/pages/invigilator/LiveConsolePage')) // terms-ok: internal import
const StudentDashboardPage = lazyWithRetry(() => import('@/pages/student/StudentDashboardPage'))
const StudentExamStartPage = lazyWithRetry(() => import('@/pages/student/StudentExamStartPage'))
const StudentSebCheckPage = lazyWithRetry(() => import('@/pages/student/StudentSebCheckPage'))
const PreExamCheckPage = lazyWithRetry(() => import('@/pages/student/PreExamCheckPage'))
const SebRequiredPage = lazyWithRetry(() => import('@/pages/student/SebRequiredPage'))
const SebHandoffPage = lazyWithRetry(() => import('@/pages/student/SebHandoffPage'))
const SebDiagnosticsPage = lazyWithRetry(() => import('@/pages/public/SebDiagnosticsPage'))
const ExamArenaPage = lazyWithRetry(() => import('@/pages/student/ExamArenaPage'))
const StudentResultsPage = lazyWithRetry(() => import('@/pages/student/StudentResultsPage'))
const PrivacyPage = lazyWithRetry(() => import('@/pages/common/PrivacyPage'))
const NotFoundPage = lazyWithRetry(() => import('@/pages/common/NotFoundPage'))

function ProtectedRoute({ children, allowedRoles }) {
  const { user, loading } = useAuth()
  if (loading) {
    return <div className="min-h-screen bg-[#fbfcfd] flex items-center justify-center text-xs text-[#554e7b] font-[420]">Loading session...</div>
  }
  if (!user) {
    if (isSebBrowser()) {
      return <Navigate to="/seb/enter" replace />
    }
    return <Navigate to="/login" replace />
  }

  const status = user.status
  if (status === 'PENDING_SETUP' || status === 'REJECTED') {
    return <Navigate to="/onboarding" replace />
  }
  if (status === 'PENDING_APPROVAL') {
    return <Navigate to="/pending-approval" replace />
  }

  if (allowedRoles && !allowedRoles.includes(user.role?.toUpperCase())) {
    const role = user.role?.toUpperCase()
    if (role === 'ADMIN') return <Navigate to="/admin/dashboard" replace />
    if (role === 'FACULTY') return <Navigate to="/faculty/exams" replace />
    if (role === 'INVIGILATOR') return <Navigate to="/invigilator/console" replace /> // terms-ok: internal role guard
    return <Navigate to="/student/dashboard" replace />
  }
  return children
}

function OnboardingGuard({ children }) {
  const { user, loading } = useAuth()
  if (loading) return null
  if (!user) {
    if (isSebBrowser()) {
      return <Navigate to="/seb/enter" replace />
    }
    return <Navigate to="/login" replace />
  }
  if (user.status === 'ACTIVE') {
    const role = user.role?.toUpperCase()
    if (role === 'ADMIN') return <Navigate to="/admin/dashboard" replace />
    if (role === 'FACULTY') return <Navigate to="/faculty/exams" replace />
    if (role === 'INVIGILATOR') return <Navigate to="/invigilator/console" replace /> // terms-ok: internal role guard
    return <Navigate to="/student/dashboard" replace />
  }
  return children
}

export default function App() {
  useEffect(() => {
    // Proof by use: verify Safe Exam Browser on app start before any login
    verifySebSession(api).catch(() => { })
  }, [])

  return (
    <BrowserRouter>
      <AuthProvider>
        <ErrorBoundary>
          <Suspense fallback={<div className="min-h-screen bg-[#fbfcfd] flex items-center justify-center text-xs text-[#554e7b] font-[420]">Loading view...</div>}>
            <Routes>
              {/* Public Landing Page */}
              <Route path="/" element={<LandingPage />} />

              {/* Role-Specific Tabbed Login Gate */}
              <Route path="/login" element={<LoginPage />} />
              <Route path="/admin/login" element={<LoginPage />} />
              <Route path="/faculty/login" element={<LoginPage />} />
              <Route path="/invigilator/login" element={<LoginPage />} /> {/* // terms-ok: internal route */}
              <Route path="/invigilator-login" element={<LoginPage />} /> {/* // terms-ok: internal route */}
              <Route path="/student/login" element={<LoginPage />} />
              <Route path="/forgot-password" element={<ForgotPasswordPage />} />
              <Route path="/seb/enter" element={<SebHandoffPage />} />
              <Route path="/seb/handoff" element={<SebHandoffPage />} />
              <Route path="/seb/diagnostics" element={<SebDiagnosticsPage />} />

              {/* Onboarding & Approval Queue */}
              <Route path="/onboarding" element={<OnboardingGuard><OnboardingPage /></OnboardingGuard>} />
              <Route path="/pending-approval" element={<OnboardingGuard><PendingApprovalPage /></OnboardingGuard>} />

              {/* Common Settings Routes */}
              <Route path="/settings" element={<ProtectedRoute allowedRoles={['STUDENT', 'FACULTY', 'ADMIN']}><SettingsPage /></ProtectedRoute>} />
              <Route path="/student/settings" element={<ProtectedRoute allowedRoles={['STUDENT']}><SettingsPage /></ProtectedRoute>} />
              <Route path="/faculty/settings" element={<ProtectedRoute allowedRoles={['FACULTY', 'ADMIN']}><SettingsPage /></ProtectedRoute>} />

              {/* Role Base Aliases */}
              <Route path="/admin" element={<Navigate to="/admin/dashboard" replace />} />
              <Route path="/faculty" element={<Navigate to="/faculty/exams" replace />} />
              <Route path="/invigilator" element={<Navigate to="/invigilator/console" replace />} /> {/* // terms-ok: internal route */}
              <Route path="/student" element={<Navigate to="/student/dashboard" replace />} />
              <Route path="/student/enrollment" element={<Navigate to="/student/dashboard" replace />} />

              {/* Admin Routes */}
              <Route path="/admin/dashboard" element={<ProtectedRoute allowedRoles={['ADMIN']}><AdminDashboardPage /></ProtectedRoute>} />
              <Route path="/admin/users" element={<ProtectedRoute allowedRoles={['ADMIN']}><AdminUsersPage /></ProtectedRoute>} />
              <Route path="/admin/exams" element={<ProtectedRoute allowedRoles={['ADMIN']}><AdminExamsPage /></ProtectedRoute>} />
              <Route path="/admin/seb" element={<ProtectedRoute allowedRoles={['ADMIN']}><AdminSebConfigPage /></ProtectedRoute>} />
              <Route path="/admin/settings/seb" element={<ProtectedRoute allowedRoles={['ADMIN']}><AdminSebConfigPage /></ProtectedRoute>} />

              {/* Faculty Routes */}
              <Route path="/faculty/dashboard" element={<ProtectedRoute allowedRoles={['FACULTY', 'ADMIN']}><FacultyExamsPage /></ProtectedRoute>} />
              <Route path="/faculty/exams" element={<ProtectedRoute allowedRoles={['FACULTY', 'ADMIN']}><FacultyExamsPage /></ProtectedRoute>} />
              <Route path="/faculty/exams/:id" element={<ProtectedRoute allowedRoles={['FACULTY', 'ADMIN']}><ExamManagePage /></ProtectedRoute>} />

              {/* Invigilator Routes */}
              <Route path="/invigilator/dashboard" element={<ProtectedRoute allowedRoles={['INVIGILATOR', 'FACULTY', 'ADMIN']}><LiveConsolePage /></ProtectedRoute>} /> {/* // terms-ok: internal route */}
              <Route path="/invigilator/console" element={<ProtectedRoute allowedRoles={['INVIGILATOR', 'FACULTY', 'ADMIN']}><LiveConsolePage /></ProtectedRoute>} /> {/* // terms-ok: internal route */}

              {/* Student Routes */}
              <Route path="/student/dashboard" element={<ProtectedRoute allowedRoles={['STUDENT']}><StudentDashboardPage /></ProtectedRoute>} />
              <Route path="/student/secure-browser" element={<ProtectedRoute allowedRoles={['STUDENT', 'FACULTY', 'ADMIN']}><StudentSebCheckPage /></ProtectedRoute>} />
              <Route path="/student/exams" element={<ProtectedRoute allowedRoles={['STUDENT']}><StudentDashboardPage /></ProtectedRoute>} />
              <Route path="/student/exams/:id/start" element={<ProtectedRoute allowedRoles={['STUDENT']}><StudentExamStartPage /></ProtectedRoute>} />
              <Route path="/student/exams/:id/seb-required" element={<ProtectedRoute allowedRoles={['STUDENT']}><SebRequiredPage /></ProtectedRoute>} />
              <Route path="/student/exams/:id/pre-check" element={<ProtectedRoute allowedRoles={['STUDENT']}><PreExamCheckPage /></ProtectedRoute>} />
              <Route path="/student/exams/:id/lobby" element={<ProtectedRoute allowedRoles={['STUDENT']}><PreExamCheckPage /></ProtectedRoute>} />
              <Route path="/student/exams/:id/security" element={<ProtectedRoute allowedRoles={['STUDENT']}><PreExamCheckPage /></ProtectedRoute>} />
              <Route path="/student/exams/:id/arena" element={<ProtectedRoute allowedRoles={['STUDENT']}><ExamArenaPage /></ProtectedRoute>} /> {/* // terms-ok: internal route */}
              <Route path="/student/exams/:id/exam" element={<ProtectedRoute allowedRoles={['STUDENT']}><ExamArenaPage /></ProtectedRoute>} />
              <Route path="/student/exams/:id/results" element={<ProtectedRoute allowedRoles={['STUDENT', 'FACULTY', 'ADMIN']}><StudentResultsPage /></ProtectedRoute>} />
              <Route path="/student/results/:attemptId" element={<ProtectedRoute allowedRoles={['STUDENT', 'FACULTY', 'ADMIN']}><StudentResultsPage /></ProtectedRoute>} />
              <Route path="/student/results" element={<ProtectedRoute allowedRoles={['STUDENT']}><StudentDashboardPage /></ProtectedRoute>} />

              {/* Public Privacy & Compliance Route */}
              <Route path="/privacy" element={<PrivacyPage />} />

              {/* Custom Enterprise 404 Route */}
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </Suspense>
        </ErrorBoundary>
      </AuthProvider>
    </BrowserRouter>
  )
}
