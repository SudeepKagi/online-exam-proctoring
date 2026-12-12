import React from 'react'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Download } from 'lucide-react'
import {
  formatViolationType,
  getViolationLabel,
  getViolationDescription
} from '@/shared/violationTypes'

export default function SnapshotZoomModal({ isOpen, onClose, snapshot }) {
  if (!snapshot) return null

  const handleDownload = () => {
    if (!snapshot.snapshotDataUrl) return
    const a = document.createElement('a')
    a.href = snapshot.snapshotDataUrl
    a.download = `violation_${snapshot.studentName || 'candidate'}_${Date.now()}.jpg`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
  }

  const label = getViolationLabel(snapshot.eventType)
  const code = formatViolationType(snapshot.eventType) || 'VIOLATION'
  const detail = snapshot.description || snapshot.reason || getViolationDescription(snapshot.eventType, snapshot.metadata)

  return (
    <Dialog open={isOpen} onOpenChange={open => !open && onClose()}>
      <DialogContent className="max-w-4xl p-0 overflow-hidden bg-white text-[#28253b] border-0 shadow-[0_4px_20px_rgba(40,37,59,0.08)] rounded-[16px] font-sans">
        <DialogHeader className="p-4 bg-[#fbfbff] border-0 flex flex-row items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center flex-wrap gap-2">
              <DialogTitle className="text-sm font-[480] text-[#28253b]">
                {label} — {snapshot.studentName} ({snapshot.institutionId || '—'})
              </DialogTitle>
              <Badge variant="outline" className="text-[10px] uppercase font-mono bg-[#edecfb] text-[#5266eb] border-0 rounded-[40px]">
                {code}
              </Badge>
            </div>
            <DialogDescription className="text-xs text-[#554e7b] font-[360]">
              {detail} • Captured at {new Date(snapshot.createdAt || Date.now()).toLocaleTimeString()} ({new Date(snapshot.createdAt || Date.now()).toLocaleDateString()})
            </DialogDescription>
          </div>
          <div className="flex items-center space-x-2 shrink-0">
            {snapshot.snapshotDataUrl && (
              <Button size="sm" variant="secondary" onClick={handleDownload} className="text-xs gap-1 rounded-[40px] font-[420]">
                <Download className="w-3.5 h-3.5" /> Download Snapshot
              </Button>
            )}
          </div>
        </DialogHeader>

        <div className="p-4 bg-[#fbfcfd] flex items-center justify-center min-h-[360px] max-h-[75vh] overflow-auto">
          {snapshot.snapshotDataUrl ? (
            <img
              src={snapshot.snapshotDataUrl}
              alt="Screen Snapshot Evidence"
              className="max-w-full max-h-[70vh] object-contain rounded-[12px] shadow-xs"
            />
          ) : (
            <div className="text-[#554e7b] text-xs text-center py-12 font-[360]">
              No screen image data attached to this violation event.
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
