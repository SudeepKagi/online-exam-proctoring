import React from 'react'
import { Card, CardHeader, CardTitle, CardContent, CardFooter } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ShieldCheck, ShieldAlert, PauseCircle, PlayCircle, Clock, ZoomIn, UserCheck } from 'lucide-react'
import { formatViolationType, getViolationLabel } from '@/shared/violationTypes'

export default function CandidateCard({
  candidate,
  onInspectHistory,
  onToggleSuspend,
  onZoomSnapshot,
  actionLoading
}) {
  const isSuspended = candidate.attemptStatus === 'SUSPENDED'
  const isFinalized = ['SUBMITTED', 'TIMED_OUT', 'TERMINATED'].includes(candidate.attemptStatus)
  const isSubmitted = isFinalized
  const snapshotUrl = candidate.latestSnapshotUrl
  const hasSnapshot = Boolean(snapshotUrl)
  const needsIdentityApproval = candidate.faceStatus === 'PENDING_APPROVAL' || candidate.faceStatus === 'NO_REFERENCE' || (!candidate.faceVerified && candidate.faceStatus && candidate.faceStatus !== 'MATCH')

  return (
    <Card
      data-slot="card"
      data-testid="candidate-card"
      onClick={(e) => {
        if (!e.target.closest('button')) onInspectHistory(candidate)
      }}
      className="border-0 bg-white hover:bg-[#fbfbff] transition shadow-xs hover:shadow-md rounded-[16px] overflow-hidden flex flex-col justify-between font-sans cursor-pointer"
    >
      <CardHeader className="p-3.5 pb-2.5 flex flex-row items-start justify-between bg-[#fbfbff] border-0">
        <div className="min-w-0 pr-2">
          <CardTitle className="text-xs font-[480] text-[#28253b] truncate" title={candidate.studentName}>
            {candidate.studentName}
          </CardTitle>
          <p className="text-[10px] text-[#554e7b] font-mono mt-0.5">
            USN: {candidate.institutionId || '—'}
          </p>
        </div>
        <div className="flex flex-col items-end gap-1 shrink-0">
          <Badge
            variant="outline"
            className={`text-[10px] shrink-0 font-[420] border-0 ${
              isSuspended ? 'bg-[#edecfb] text-[#554e7b]' :
              isSubmitted ? 'bg-[#edecfb] text-[#5266eb]' :
              candidate.attemptStatus === 'IN_PROGRESS' ? 'bg-[rgba(82,102,235,0.08)] text-[#28253b]' :
              'bg-[#fbfbff] text-[#70707d]'
            }`}
          >
            {candidate.attemptStatus}
          </Badge>
          {needsIdentityApproval && (
            <Badge
              variant="outline"
              className="text-[9px] font-[420] border-0 bg-[#edecfb] text-[#5266eb] flex items-center gap-1 py-0 px-1.5"
            >
              <UserCheck className="w-2.5 h-2.5" /> ID Review
            </Badge>
          )}
        </div>
      </CardHeader>

      <CardContent className="p-3.5 pt-2.5 space-y-2.5">
        {/* Violation Screenshot Thumbnail or Clean Status */}
        <div
          onClick={() => hasSnapshot && onZoomSnapshot({
            studentName: candidate.studentName,
            institutionId: candidate.institutionId,
            snapshotDataUrl: snapshotUrl,
            eventType: candidate.latestViolationType || 'VIOLATION_SCREENSHOT',
            description: candidate.latestViolationReason || null,
            createdAt: candidate.lastActiveAt
          })}
          className={`aspect-video rounded-[12px] relative overflow-hidden flex flex-col items-center justify-center text-xs group transition ${
            hasSnapshot ? 'cursor-pointer shadow-inner bg-[#fbfbff]' : 'bg-[#edecfb] text-[#554e7b]'
          }`}
        >
          {hasSnapshot ? (
            <>
              <img
                src={snapshotUrl}
                alt={`${candidate.studentName} Violation Screenshot`}
                className="w-full h-full object-cover transition group-hover:scale-105"
              />
              <div className="absolute inset-0 bg-[#28253b]/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center text-white gap-1 text-[11px] font-[420]">
                <ZoomIn className="w-3.5 h-3.5" /> Inspect Screenshot
              </div>
              <div className="absolute bottom-1.5 right-1.5 bg-[#28253b]/80 text-white text-[9px] font-mono px-2 py-0.5 rounded-[40px] max-w-[90%] truncate">
                {candidate.latestViolationType ? formatViolationType(candidate.latestViolationType) : 'Screenshot'}
              </div>
            </>
          ) : candidate.violationCount > 0 ? (
            <div className="px-3 text-center space-y-1">
              <ShieldAlert className="w-5 h-5 text-[#5266eb] mx-auto" />
              <span className="text-[11px] font-[480] text-[#28253b] block truncate">
                {candidate.latestViolationType ? getViolationLabel(candidate.latestViolationType) : 'Violation Logged'}
              </span>
              {candidate.latestViolationReason && (
                <span className="text-[10px] font-[360] text-[#554e7b] line-clamp-2 block leading-tight">
                  {candidate.latestViolationReason}
                </span>
              )}
            </div>
          ) : (
            <>
              <ShieldCheck className="w-5 h-5 text-[#5266eb]" />
              <span className="text-[10px] font-mono text-[#554e7b] mt-1">Clean Session</span>
            </>
          )}
        </div>

        <div className="flex items-center justify-between text-xs pt-1">
          <div className="flex items-center space-x-1.5 text-[#554e7b]">
            <Clock className="w-3 h-3 text-[#554e7b]" />
            <span className="text-[10px] text-[#554e7b] font-[360]">
              {candidate.lastActiveAt ? new Date(candidate.lastActiveAt).toLocaleTimeString() : 'Not active'}
            </span>
          </div>
          <Badge
            variant="outline"
            className={`text-[10px] font-mono border-0 ${
              candidate.violationCount > 0 ? 'bg-[#edecfb] text-[#5266eb]' : 'bg-[#edecfb]/60 text-[#554e7b]'
            }`}
          >
            {candidate.violationCount} Violations
          </Badge>
        </div>
      </CardContent>

      <CardFooter className="p-3 pt-0 grid grid-cols-2 gap-2 border-0 mt-1">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => onInspectHistory(candidate)}
          className="text-[11px] h-7 px-2 font-[420] rounded-[40px]"
        >
          Audit History
        </Button>
        <Button
          size="sm"
          disabled={actionLoading || !candidate.attemptId || isSubmitted}
          variant={isSuspended ? 'primary' : 'secondary'}
          onClick={() => onToggleSuspend(candidate)}
          className="text-[11px] h-7 px-2 font-[420] rounded-[40px]"
        >
          {isSuspended ? <PlayCircle className="w-3 h-3 mr-1" /> : <PauseCircle className="w-3 h-3 mr-1" />}
          {isSuspended ? 'Resume' : 'Suspend'}
        </Button>
      </CardFooter>
    </Card>
  )
}
