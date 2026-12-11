import React, { useRef, useState } from 'react'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { api, errorMessage } from '@/lib/apiClient'
import { Sparkles, CheckCircle2, Plus, Trash2, Edit3, AlertTriangle, RefreshCw, X } from 'lucide-react'

const LANGUAGE_OPTIONS = ['English', 'Hindi', 'Spanish', 'French', 'German']

export default function ExamAiModal({ examId, onQuestionsAdded }) {
  const [open, setOpen] = useState(false)
  const [topic, setTopic] = useState('')
  const [syllabusText, setSyllabusText] = useState('')
  const [difficulty, setDifficulty] = useState('MEDIUM')
  const [count, setCount] = useState(5)
  const [language, setLanguage] = useState('English')
  const [loading, setLoading] = useState(false)
  const [inserting, setInserting] = useState(false)
  const [generated, setGenerated] = useState([])
  const [warning, setWarning] = useState('')
  const [error, setError] = useState('')
  const [editingIdx, setEditingIdx] = useState(null)
  const abortRef = useRef(null)
  const idemKeyRef = useRef(null)

  const handleOpenChange = (nextOpen) => {
    if (!nextOpen && abortRef.current) {
      abortRef.current.abort()
      abortRef.current = null
      setLoading(false)
    }
    setOpen(nextOpen)
  }

  const runGenerate = async (reuseIdemKey = false) => {
    const trimmedTopic = topic.trim()
    if (trimmedTopic.length < 2) {
      setError('Please provide a subject topic (at least 2 characters).')
      return
    }
    const parsedCount = Math.min(50, Math.max(1, parseInt(count, 10) || 5))

    if (abortRef.current) {
      abortRef.current.abort()
    }
    const controller = new AbortController()
    abortRef.current = controller

    if (!reuseIdemKey || !idemKeyRef.current) {
      idemKeyRef.current = typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    }

    setLoading(true)
    setError('')
    setWarning('')
    setEditingIdx(null)
    try {
      const res = await api.post(
        `/exams/${examId}/generate-questions`,
        {
          topic: trimmedTopic,
          syllabusText: syllabusText.trim(),
          difficulty,
          count: parsedCount,
          language
        },
        {
          signal: controller.signal,
          headers: { 'Idempotency-Key': idemKeyRef.current },
          timeout: 75000
        }
      )
      const list = Array.isArray(res.data?.questions) ? res.data.questions : []
      if (list.length === 0) {
        setError('No valid questions were returned for this topic. Try refining your prompt and retry.')
        setGenerated([])
        return
      }
      setGenerated(list)
      if (res.data?.warning) {
        setWarning(res.data.warning)
      }
    } catch (err) {
      if (err?.name === 'CanceledError' || err?.name === 'AbortError' || err?.code === 'ERR_CANCELED') {
        setError('Question generation was cancelled.')
      } else {
        setError(errorMessage(err, 'Failed to generate questions. Please retry.'))
      }
    } finally {
      abortRef.current = null
      setLoading(false)
    }
  }

  const handleGenerate = async (e) => {
    e.preventDefault()
    await runGenerate(false)
  }

  const handleCancelGenerate = () => {
    if (abortRef.current) {
      abortRef.current.abort()
      abortRef.current = null
    }
  }

  const handleUpdateQuestionText = (idx, value) => {
    setGenerated((prev) => prev.map((q, i) => (i === idx ? { ...q, questionText: value } : q)))
  }

  const handleUpdateOption = (idx, optIdx, value) => {
    setGenerated((prev) =>
      prev.map((q, i) => {
        if (i !== idx) return q
        const nextOpts = [...(q.options || [])]
        nextOpts[optIdx] = value
        return { ...q, options: nextOpts }
      })
    )
  }

  const handleSetCorrect = (idx, optIdx) => {
    setGenerated((prev) => prev.map((q, i) => (i === idx ? { ...q, correctOptionIndex: optIdx } : q)))
  }

  const handleDiscard = (idx) => {
    setGenerated((prev) => prev.filter((_, i) => i !== idx))
    if (editingIdx === idx) setEditingIdx(null)
  }

  const handleInsertAll = async () => {
    if (generated.length === 0 || inserting) return
    const invalidIdx = generated.findIndex(
      (q) => !q.questionText?.trim() || !Array.isArray(q.options) || q.options.length !== 4 || q.options.some((o) => !String(o || '').trim())
    )
    if (invalidIdx !== -1) {
      setError(`Question ${invalidIdx + 1} needs a question stem and 4 non-empty options before saving.`)
      return
    }
    setInserting(true)
    setError('')
    try {
      await api.post(`/exams/${examId}/questions/bulk`, { questions: generated })
      const addedCount = generated.length
      setOpen(false)
      setGenerated([])
      setWarning('')
      setTopic('')
      setSyllabusText('')
      onQuestionsAdded?.(`Added ${addedCount} AI-generated questions to the exam.`)
    } catch (err) {
      setError(errorMessage(err, 'Failed to save generated questions to exam.'))
    } finally {
      setInserting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="gap-1.5 text-xs font-[420] rounded-[40px] px-3.5 h-9 bg-[rgba(82,102,235,0.10)] hover:bg-[rgba(82,102,235,0.16)] text-[#28253b] border-transparent cursor-pointer"
        >
          <Sparkles className="w-3.5 h-3.5 text-[#5266eb]" /> AI Generate Questions
        </Button>
      </DialogTrigger>

      <DialogContent className="max-w-2xl font-sans max-h-[90vh] overflow-y-auto bg-[#ffffff] border-0">
        <DialogHeader className="border-b border-[#e9eaf2] pb-3">
          <DialogTitle className="text-base font-[480] text-[#28253b] flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#5266eb]" />
            AI MCQ Generator & Question Assistant
          </DialogTitle>
        </DialogHeader>

        {error && (
          <div className="p-3 bg-[#edecfb] text-xs text-[#28253b] rounded-[12px] font-[420] flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#5266eb] shrink-0" />
              <span>{error}</span>
            </div>
            {!loading && generated.length === 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => runGenerate(false)}
                className="h-7 px-3 rounded-[40px] text-xs font-[420] bg-white border-transparent text-[#28253b] shrink-0"
              >
                <RefreshCw className="w-3 h-3 mr-1" /> Retry
              </Button>
            )}
          </div>
        )}

        {warning && (
          <div className="p-3 bg-[#fbfbff] text-xs text-[#554e7b] rounded-[12px] font-[360] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#5266eb] shrink-0" />
            <span>{warning}</span>
          </div>
        )}

        {generated.length === 0 ? (
          <form onSubmit={handleGenerate} className="space-y-4 pt-1">
            <div className="space-y-1.5">
              <Label className="text-xs font-[420] text-[#554e7b]">Exam Topic or Chapter</Label>
              <Input
                required
                minLength={2}
                maxLength={200}
                disabled={loading}
                placeholder="e.g. Process Scheduling & Synchronization, Relational Algebra, RSA Cryptography"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                className="h-10 text-xs border border-[#c3c3cc]/60 rounded-xl bg-white"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-[420] text-[#554e7b]">Syllabus Excerpt or Specific Concepts (Optional)</Label>
              <textarea
                rows={3}
                disabled={loading}
                placeholder="Paste key learning objectives, formulas, or lecture notes to focus and ground the generator..."
                value={syllabusText}
                onChange={(e) => setSyllabusText(e.target.value)}
                className="w-full text-xs p-3 border border-[#c3c3cc]/60 rounded-xl focus:outline-none focus:border-[#5266eb] font-sans text-[#28253b] bg-white"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <Label className="text-xs font-[420] text-[#554e7b]">Target Difficulty</Label>
                <select
                  disabled={loading}
                  value={difficulty}
                  onChange={(e) => setDifficulty(e.target.value)}
                  className="w-full h-10 text-xs border border-[#c3c3cc]/60 rounded-xl px-2.5 bg-white font-[420] text-[#28253b] outline-none focus:border-[#5266eb]"
                >
                  <option value="EASY">EASY</option>
                  <option value="MEDIUM">MEDIUM</option>
                  <option value="HARD">HARD</option>
                  <option value="MIXED">MIXED</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-[420] text-[#554e7b]">Questions (1–50)</Label>
                <Input
                  type="number"
                  min={1}
                  max={50}
                  disabled={loading}
                  value={count}
                  onChange={(e) => setCount(e.target.value)}
                  className="h-10 text-xs border border-[#c3c3cc]/60 rounded-xl bg-white font-[420] text-[#28253b]"
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-[420] text-[#554e7b]">Language</Label>
                <select
                  disabled={loading}
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  className="w-full h-10 text-xs border border-[#c3c3cc]/60 rounded-xl px-2.5 bg-white font-[420] text-[#28253b] outline-none focus:border-[#5266eb]"
                >
                  {LANGUAGE_OPTIONS.map((lang) => (
                    <option key={lang} value={lang}>{lang}</option>
                  ))}
                </select>
              </div>
            </div>

            {loading && (
              <div className="space-y-2.5 pt-2" aria-busy="true" aria-label="Generating questions">
                {[1, 2, 3].map((item) => (
                  <div key={item} className="p-3.5 rounded-[12px] bg-[#fbfbff] animate-pulse space-y-2">
                    <div className="h-3 w-28 rounded bg-[#edecfb]" />
                    <div className="h-3.5 w-5/6 rounded bg-[#edecfb]" />
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <div className="h-7 rounded bg-[#edecfb]/70" />
                      <div className="h-7 rounded bg-[#edecfb]/70" />
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="pt-2 flex items-center gap-3">
              {loading && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleCancelGenerate}
                  className="h-10 px-4 rounded-[40px] text-xs font-[420] bg-[rgba(82,102,235,0.10)] text-[#28253b] border-transparent cursor-pointer"
                >
                  <X className="w-3.5 h-3.5 mr-1" /> Cancel
                </Button>
              )}
              <Button
                type="submit"
                disabled={loading}
                className="flex-1 h-10 flex items-center justify-center gap-2 cursor-pointer"
              >
                <Sparkles className="w-4 h-4" />
                {loading ? 'Synthesizing MCQs...' : 'Generate Questions Preview'}
              </Button>
            </div>
          </form>
        ) : (
          <div className="space-y-4 pt-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-[480] text-[#28253b]">
                Previewing {generated.length} Question{generated.length === 1 ? '' : 's'} for &ldquo;{topic}&rdquo;
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setGenerated([])
                  setWarning('')
                  setEditingIdx(null)
                }}
                className="text-xs font-[420] rounded-[40px] px-3.5 h-8 bg-[rgba(82,102,235,0.10)] hover:bg-[rgba(82,102,235,0.16)] text-[#28253b] border-transparent"
              >
                <RefreshCw className="w-3 h-3 mr-1" /> Regenerate
              </Button>
            </div>

            <div className="space-y-3 max-h-96 overflow-y-auto pr-1">
              {generated.map((q, idx) => {
                const isEditing = editingIdx === idx
                return (
                  <div key={idx} className="p-3.5 bg-[#fbfbff] rounded-[12px] space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-[480] text-[#5266eb]">
                        Question {idx + 1} ({q.marks || 1} Mark)
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Badge className="text-[10px] font-[420] bg-[#edecfb] text-[#28253b] border-0">
                          {q.difficulty || difficulty}
                        </Badge>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setEditingIdx(isEditing ? null : idx)}
                          aria-label={`Edit question ${idx + 1}`}
                          className="h-7 px-2 rounded-[40px] text-[11px] font-[420]"
                        >
                          <Edit3 className="w-3 h-3 mr-1" /> {isEditing ? 'Done' : 'Edit'}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => handleDiscard(idx)}
                          aria-label={`Discard question ${idx + 1}`}
                          className="h-7 px-2 rounded-[40px] text-[11px] font-[420]"
                        >
                          <Trash2 className="w-3 h-3" />
                        </Button>
                      </div>
                    </div>

                    {isEditing ? (
                      <Input
                        value={q.questionText}
                        onChange={(e) => handleUpdateQuestionText(idx, e.target.value)}
                        className="text-xs bg-white border border-[#c3c3cc]/60 rounded-lg"
                      />
                    ) : (
                      <p className="text-xs font-[480] text-[#28253b]">{q.questionText}</p>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
                      {(q.options || []).map((opt, i) => {
                        const isCorrect = i === q.correctOptionIndex
                        return (
                          <div
                            key={i}
                            onClick={() => handleSetCorrect(idx, i)}
                            className={`text-xs px-2.5 py-2 rounded-lg font-[420] flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                              isCorrect
                                ? 'bg-[#edecfb] text-[#28253b] font-[480]'
                                : 'bg-white text-[#554e7b] hover:bg-[#edecfb]/50'
                            }`}
                          >
                            <div className="flex items-center gap-2 flex-1 min-w-0">
                              <span className="font-mono text-[11px] shrink-0">{String.fromCharCode(65 + i)}.</span>
                              {isEditing ? (
                                <input
                                  type="text"
                                  value={opt}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={(e) => handleUpdateOption(idx, i, e.target.value)}
                                  className="flex-1 min-w-0 bg-white border border-[#c3c3cc]/60 rounded px-1.5 py-0.5 text-xs text-[#28253b]"
                                />
                              ) : (
                                <span className="truncate">{opt}</span>
                              )}
                            </div>
                            {isCorrect && <CheckCircle2 className="w-3.5 h-3.5 text-[#5266eb] shrink-0" />}
                          </div>
                        )
                      })}
                    </div>

                    {q.explanation && (
                      <p className="text-[11px] text-[#554e7b] font-[360] leading-relaxed">
                        Rationale: {q.explanation}
                      </p>
                    )}
                  </div>
                )
              })}
            </div>

            <div className="pt-2 flex items-center justify-end gap-3 border-t border-[#e9eaf2]">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => handleOpenChange(false)}
                className="text-xs font-[420] rounded-[40px] px-4 h-9 bg-[rgba(82,102,235,0.10)] text-[#28253b] border-transparent"
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={inserting || generated.length === 0}
                onClick={handleInsertAll}
                className="px-4 h-9 flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                {inserting ? 'Saving...' : `Insert ${generated.length} Question${generated.length === 1 ? '' : 's'} into Exam`}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
