import React from 'react'
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Clock, ZoomIn, ShieldAlert } from 'lucide-react'
import {
  formatViolationType,
  getViolationLabel,
  getViolationDescription
} from '@/shared/violationTypes'

export default function ViolationStream({ violations = [], onZoomSnapshot }) {
  return (
    <Card
      data-testid="violation-stream"
      className="flex flex-col h-full border-0 bg-white shadow-xs rounded-[16px] overflow-hidden font-sans"
    >
      <CardHeader className="py-3.5 px-4 border-0 bg-[#fbfbff] flex flex-row items-center justify-between shrink-0 rounded-t-[16px]">
        <div className="flex items-center space-x-1.5">
          <ShieldAlert className="w-4 h-4 text-[#5266eb]" />
          <CardTitle className="text-xs font-[500] uppercase text-[#554e7b] tracking-[0.28px]">
            Live Violation Stream
          </CardTitle>
        </div>
        <Badge
          variant="outline"
          data-testid="violation-stream-count"
          className="text-[10px] font-mono text-[#554e7b] bg-[#edecfb] border-0 rounded-[40px]"
        >
          {violations.length} Alerts
        </Badge>
      </CardHeader>

      <CardContent className="flex-1 p-3.5 overflow-y-auto space-y-2.5 min-h-0">
        {violations.length === 0 ? (
          <div className="py-16 text-center text-xs text-[#70707d] font-[360]">
            No live violation alerts recorded. Examination running with clean integrity.
          </div>
        ) : (
          violations.map((v, i) => {
            const label = getViolationLabel(v.eventType)
            const code = formatViolationType(v.eventType)
            const detail = v.description || v.reason || getViolationDescription(v.eventType, v.metadata)
            const meta = (v.metadata && typeof v.metadata === 'object') ? v.metadata : {}
            const isRecentLive = Boolean(v._isLive)

            return (
              <div
                key={`stream-v-${v.id || 'no-id'}-${i}`}
                data-testid="violation-stream-item"
                className={`p-3 rounded-[14px] transition space-y-2 border-0 ${
                  isRecentLive
                    ? 'bg-[#edecfb] ring-1 ring-[#5266eb]/20'
                    : 'bg-[#edecfb]/60 hover:bg-[#edecfb]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <p className="text-xs font-[480] text-[#28253b] truncate">{v.studentName}</p>
                      {isRecentLive && (
                        <span className="text-[9px] font-[500] uppercase tracking-wider px-1.5 py-0.2 rounded-[40px] bg-[#5266eb] text-white shrink-0">
                          Live
                        </span>
                      )}
                    </div>
                    <p className="text-[10px] text-[#554e7b] font-mono">USN: {v.institutionId || '—'}</p>
                  </div>
                  <Badge variant="outline" className="text-[9px] uppercase font-mono shrink-0 bg-[rgba(82,102,235,0.10)] text-[#28253b] border-0 rounded-[40px]">
                    {code}
                  </Badge>
                </div>

                {/* Custom Violation Info */}
                <div className="bg-white/80 rounded-[10px] px-2.5 py-2 space-y-1">
                  <p className="text-[11px] font-[480] text-[#28253b]">{label}</p>
                  <p className="text-[11px] font-[360] text-[#554e7b] leading-snug">{detail}</p>
                  {(meta.shortcut || meta.source || meta.dimensions) && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {meta.shortcut && (
                        <span className="text-[9px] font-mono px-1.5 py-0.5 rounded-[40px] bg-[#edecfb] text-[#28253b]">
                          {meta.shortcut}
                        </span>
                      )}
                      {meta.dimensions && (
                        <span className="text-[9px] font-mono px-1.5 py-0.5 rounded-[40px] bg-[#edecfb] text-[#554e7b]">
                          {meta.dimensions}
                        </span>
                      )}
                      {meta.source && (
                        <span className="text-[9px] font-mono px-1.5 py-0.5 rounded-[40px] bg-[#fbfbff] text-[#554e7b]">
                          {meta.source}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Screen Snapshot Thumbnail */}
                {v.snapshotDataUrl && (
                  <div
                    onClick={() => onZoomSnapshot(v)}
                    className="aspect-video w-full rounded-[10px] overflow-hidden bg-[#fbfbff] relative group cursor-pointer shadow-xs"
                  >
                    <img
                      src={v.snapshotDataUrl}
                      alt={`${v.studentName} violation capture`}
                      className="w-full h-full object-cover transition group-hover:scale-105"
                    />
                    <div className="absolute inset-0 bg-[#28253b]/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center text-white text-[11px] font-[420] gap-1">
                      <ZoomIn className="w-3.5 h-3.5" /> Zoom Snapshot
                    </div>
                    <div className="absolute bottom-1 right-1 bg-[#28253b]/80 text-white text-[8px] font-mono px-1.5 py-0.5 rounded-[40px]">
                      Evidence Capture
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between text-[10px] text-[#554e7b] pt-0.5 font-[360]">
                  <span className="flex items-center gap-1 font-mono">
                    <Clock className="w-3 h-3 text-[#554e7b]" />
                    {new Date(v.createdAt || Date.now()).toLocaleTimeString()}
                  </span>
                  <span className="text-[10px] font-[500] text-[#554e7b] uppercase tracking-wider">
                    {v.severity || 'HIGH'}
                  </span>
                </div>
              </div>
            )
          })
        )}
      </CardContent>
    </Card>
  )
}
