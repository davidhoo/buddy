import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ListOrdered, CornerDownRight, Trash2, Sparkles, Plus, FileCode2, FileText, File, FileJson, FileArchive, FileSpreadsheet, Image as ImageIcon } from 'lucide-react'
import { TaskDetail, InstructionQueueItem, Attachment, AttachmentMeta, TranscriptEntry,GitStatusResult } from '../../shared/types'
import { MessageBubble } from './MessageBubble'
import { TaskProgressCard } from './TaskProgressCard'
import { RunningStatusMessage } from './RunningStatusMessage'
import { Composer } from './Composer'
import { QueueMenu } from './InstructionQueue'
import { isTaskReadyToStart } from '../lib/taskState'
import { taskActors, decodeErrorText } from '../lib/format'
import { CheckCircle2, ChevronRight, CircleAlert, RotateCw } from 'lucide-react'

import { useT } from '../hooks/useI18n'
import { handleLocalFileLinkClick, renderMarkdown } from '../lib/markdown'

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico'])

const EXT_ICON_MAP: Record<string, typeof File> = {
  json: FileJson,
  zip: FileArchive, tar: FileArchive, gz: FileArchive, rar: FileArchive, '7z': FileArchive,
  csv: FileSpreadsheet, xls: FileSpreadsheet, xlsx: FileSpreadsheet,
  ts: FileCode2, tsx: FileCode2, js: FileCode2, jsx: FileCode2,
  py: FileCode2, go: FileCode2, rs: FileCode2, rb: FileCode2,
  java: FileCode2, c: FileCode2, cpp: FileCode2, h: FileCode2,
  swift: FileCode2, kt: FileCode2,
  md: FileText, txt: FileText, rtf: FileText,
  doc: FileText, docx: FileText, pdf: FileText,
  xml: FileText, yaml: FileText, yml: FileText, toml: FileText,
  png: ImageIcon, jpg: ImageIcon, jpeg: ImageIcon, gif: ImageIcon,
  webp: ImageIcon, svg: ImageIcon, bmp: ImageIcon, ico: ImageIcon,
}

function isImageMeta(a: AttachmentMeta): boolean {
  if (a.mimeType.startsWith('image/')) return true
  if (!a.mimeType) {
    const ext = a.name.split('.').pop()?.toLowerCase() ?? ''
    return IMAGE_EXTS.has(ext)
  }
  return false
}

function resolveMimeType(a: AttachmentMeta): string {
  if (a.mimeType) return a.mimeType
  const ext = a.name.split('.').pop()?.toLowerCase() ?? ''
  if (IMAGE_EXTS.has(ext)) return `image/${ext === 'jpg' ? 'jpeg' : ext}`
  return 'application/octet-stream'
}

function SmallImageThumb({ path, mimeType }: { path: string; mimeType: string }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let revoked = false
    window.api.readFileAsDataURL(path, mimeType).then(url => {
      if (!revoked) setSrc(url)
    }).catch(() => {})
    return () => { revoked = true }
  }, [path, mimeType])

  if (!src) return <div className="w-7 h-7 bg-bg-subtle rounded flex items-center justify-center shrink-0"><ImageIcon size={12} className="text-fg-muted" /></div>
  return <img src={src} alt="" className="w-7 h-7 rounded object-cover shrink-0" />
}

function QueueAttachmentPreviews({ attachments }: { attachments: AttachmentMeta[] }) {
  const imageAtts = attachments.filter(a => isImageMeta(a))
  const fileAtts = attachments.filter(a => !isImageMeta(a))
  if (imageAtts.length === 0 && fileAtts.length === 0) return null
  return (
    <div className="flex items-center gap-1.5 shrink-0 ml-1">
      {imageAtts.map((att, i) => (
        <SmallImageThumb key={`img-${i}`} path={att.path} mimeType={resolveMimeType(att)} />
      ))}
      {fileAtts.map((att, i) => {
        const ext = att.name.split('.').pop()?.toUpperCase() ?? ''
        const Icon = EXT_ICON_MAP[att.name.split('.').pop()?.toLowerCase() ?? ''] ?? File
        return (
          <div key={`file-${i}`} className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-bg-subtle text-[10px] text-fg-muted shrink-0">
            <Icon size={10} />
            <span className="truncate max-w-[80px]">{att.name}</span>
          </div>
        )
      })}
    </div>
  )
}

interface ChatAreaProps {
  searchJump?:{taskKey:string;index:number;nonce:number}|null
  gitStatus?:GitStatusResult|null
  task: TaskDetail | null
  hasAnyTasks: boolean
  onSendMessage: (message: string, actor?: string, attachments?: Attachment[]) => void
  onStartTask: (actor?: string) => void
  onInterrupt: () => void
  onEnqueueInstruction: (content: string, attachments?: Attachment[]) => void
  onInterruptAndInsert: (itemId: string) => void
  onDequeueInstruction: (itemId: string) => void
  onEditInstruction: (item: InstructionQueueItem) => void
  onClearInstructionQueue: () => void
  onCreateTask: () => void
  onRetryHealthCheck: () => void
  isRetryingHealthCheck: boolean
  onViewChanges?: () => void
  draft: string
  onDraftChange: (value: string) => void
  attachments: Attachment[]
  onAttachmentsChange: (attachments: Attachment[]) => void
}

export function ChatArea({ task, searchJump,gitStatus,hasAnyTasks, onSendMessage, onStartTask, onInterrupt, onEnqueueInstruction, onInterruptAndInsert, onDequeueInstruction, onEditInstruction, onClearInstructionQueue, onCreateTask, onRetryHealthCheck, isRetryingHealthCheck, onViewChanges, draft, onDraftChange, attachments, onAttachmentsChange }: ChatAreaProps) {
  const t = useT()
  const transcriptRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const [showScrollBtn, setShowScrollBtn] = useState(false)
  const [queueExpanded, setQueueExpanded] = useState(true)
  const [briefExpanded, setBriefExpanded] = useState(false)
  const [navPreview, setNavPreview] = useState('')
  // Keep the expensive Markdown/tool DOM bounded for long conversations.
  // Older pages remain navigable via the current turn markers.
  const HISTORY_WINDOW=80
  const [historyWindows,setHistoryWindows]=useState<Record<string,number>>({})
  const latestEntries=useRef(0)
  const visibleEndRef=useRef(0)
  const pendingJump=useRef<{taskKey:string;index:number}|null>(null)
  const followBottom = useRef(true)
  const readingPositions = useRef(new Map<string, { top: number; follow: boolean }>())
  const taskKey = task ? JSON.stringify([task.workspace_key, task.task_id]) : ''
  const status = task?.state?.status
  const isRunning = status?.startsWith('RUNNING_') || status === 'PINGING' || false
  const activeRun = task?.state?.active_run
  const { impl } = taskActors(task?.settings)
  const activeInHistory = !!activeRun?.run_id && !!task?.transcript.some(entry => entry.meta?.run_id === activeRun.run_id)
  const incompleteRun = useMemo(() => {
    if (!task || !['PAUSED', 'FAILED'].includes(task.state.status)) return undefined
    const events = task.events ?? []
    let last: (typeof events)[number] | undefined
    for (let i=events.length-1; i>=0; i--) {
      if (['actor.started','actor.completed','actor.failed','actor.interrupted'].includes(events[i].type)) { last=events[i]; break }
    }
    if (!last || !['actor.failed','actor.interrupted'].includes(last.type)) return undefined
    const run = last.run_id ?? (typeof last.payload.run_id === 'string' ? last.payload.run_id : undefined)
    if (!run || task.transcript.some(entry => entry.meta?.run_id === run && entry.role !== 'system')) return undefined
    const start = task.events.find(e => e.type === 'actor.started' && e.run_id === run)
    return start?.actor ? { actor: start.actor, started_at: start.ts, run_id: run } : undefined
  }, [task])
  const shownRun = isRunning && !activeInHistory ? activeRun : incompleteRun

  const scrollToBottom = useCallback(() => {
    const el = transcriptRef.current
    if (el) {
      followBottom.current = true
      setHistoryWindows(prev=>{if(!(taskKey in prev))return prev;const {[taskKey]:_,...rest}=prev;return rest})
      el.scrollTop = el.scrollHeight
      setShowScrollBtn(false)
    }
  }, [taskKey])

  useEffect(() => {
    const el = transcriptRef.current
    const saved = readingPositions.current.get(taskKey)
    followBottom.current = saved?.follow ?? true
    setBriefExpanded(false)
    setNavPreview('')
    if (!el) return
    if (followBottom.current) scrollToBottom()
    else { el.scrollTop = saved?.top ?? 0; setShowScrollBtn(true) }
    const handleScroll = () => {
      const near = el.scrollHeight - el.scrollTop - el.clientHeight < 60 && visibleEndRef.current>=latestEntries.current
      followBottom.current = near
      if(!near&&latestEntries.current>HISTORY_WINDOW){
        setHistoryWindows(prev=>taskKey in prev?prev:{...prev,[taskKey]:latestEntries.current})
      }
      setShowScrollBtn(!near)
      readingPositions.current.set(taskKey, { top: el.scrollTop, follow: near })
      if (readingPositions.current.size > 64) readingPositions.current.delete(readingPositions.current.keys().next().value!)
    }
    el.addEventListener('scroll', handleScroll, { passive: true })
    const selectionChanged = () => {
      const selection = window.getSelection()
      if (selection && !selection.isCollapsed && selection.anchorNode && el.contains(selection.anchorNode)) {
        followBottom.current = false
        if(latestEntries.current>HISTORY_WINDOW)setHistoryWindows(prev=>taskKey in prev?prev:{...prev,[taskKey]:latestEntries.current})
        setShowScrollBtn(true)
      }
    }
    document.addEventListener('selectionchange', selectionChanged)
    return () => {
      el.removeEventListener('scroll', handleScroll)
      document.removeEventListener('selectionchange', selectionChanged)
    }
  }, [taskKey, scrollToBottom])

  // Streaming child updates never rerender the whole conversation. Observe
  // only content height; respect users reading earlier messages.
  useEffect(() => {
    const content = contentRef.current
    if (!content || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (followBottom.current) scrollToBottom()
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [taskKey, scrollToBottom])

  const entries = useMemo(() => {
    const transcript = task?.transcript ?? []
    const rows: Array<{ index: number; entry: TranscriptEntry; readyWith?: TranscriptEntry; previousCompletionRound?:number }> = []
    let previousCompletionRound=0
    for (let i = 0; i < transcript.length; i++) {
      const entry = transcript[i]
      const next = transcript[i + 1]
      if (entry.role === 'system' && entry.meta?.kind === 'health_check' && entry.content === 'health_check.started' &&
          next?.role === 'system' && next.meta?.kind === 'health_check' && next.content === 'health_check.passed') {
        rows.push({ index: i, entry, readyWith: next }); i++
      } else {
        rows.push({index:i,entry,previousCompletionRound})
        if(entry.role==='system'&&(entry.meta?.done_reason==='dual_break_confirmed'||entry.meta?.stage_done_reason==='dual_break_confirmed')&&typeof entry.meta.round==='number')previousCompletionRound=entry.meta.round
      }
    }
    return rows
  }, [task?.transcript])
  const historyEnd=Math.min(entries.length,historyWindows[taskKey]??entries.length)
  const historyStart=Math.max(0,historyEnd-HISTORY_WINDOW)
  latestEntries.current=entries.length
  visibleEndRef.current=historyEnd
  const visibleEntries=entries.slice(historyStart,historyEnd)
  const latestCompletion=useMemo(()=>[...entries].reverse().find(row=>row.entry.role==='system'&&(row.entry.meta?.done_reason==='dual_break_confirmed'||row.entry.meta?.stage_done_reason==='dual_break_confirmed'))?.index,[entries])
  const isLatestPage=historyEnd===entries.length
  const navRows = useMemo(() => entries.filter(row => row.entry.role !== 'system'), [entries])
  const focusTurn = (index:number) => {
    const target = contentRef.current?.querySelector<HTMLElement>(`[data-turn-index="${index}"]`)
    if (!target || !transcriptRef.current) return
    followBottom.current = false;setShowScrollBtn(true)
    const el = transcriptRef.current
    el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top - 12
    target.focus({ preventScroll: true })
  }
  const jumpTo = (index: number) => {
    followBottom.current=false;setShowScrollBtn(true)
    const ordinal=entries.findIndex(row=>row.index===index)
    if(ordinal<0)return
    if(ordinal>=historyStart&&ordinal<historyEnd){
      if(entries.length>HISTORY_WINDOW)setHistoryWindows(prev=>taskKey in prev?prev:{...prev,[taskKey]:historyEnd})
      focusTurn(index)
    }else{
      pendingJump.current={taskKey,index}
      const end=Math.min(entries.length,Math.max(HISTORY_WINDOW,ordinal+Math.floor(HISTORY_WINDOW/2)+1))
      setHistoryWindows(prev=>({...prev,[taskKey]:end}))
    }
  }
  useLayoutEffect(()=>{
    if(pendingJump.current){const target=pendingJump.current;pendingJump.current=null;if(target.taskKey===taskKey)focusTurn(target.index)}
  },[historyStart,historyEnd,taskKey])


  const lastSearchJump=useRef<number|null>(null)
  useEffect(()=>{
    if(searchJump&&searchJump.taskKey===taskKey&&lastSearchJump.current!==searchJump.nonce&&entries.some(row=>row.index===searchJump.index)){
      lastSearchJump.current=searchJump.nonce;jumpTo(searchJump.index)
    }
  },[searchJump,taskKey,entries])
  const isReady = isTaskReadyToStart(task?.state)
  const hasTranscript = (task?.transcript?.length ?? 0) > 0
  const taskText = (task?.task_text || '').trim()
  const showTaskBrief = !!task && !!taskText
  const longBrief = taskText.length > 400 || taskText.split("\n").length > 6

  return (
    <div className="conversation-shell flex-1 flex flex-col bg-bg-elevated min-w-0">
      <div className="conversation-scroll-wrap flex-1 min-h-0 relative">
      <div ref={transcriptRef} className="conversation-scroll overflow-y-auto px-6 py-4 h-full min-h-0">
        <div ref={contentRef} className="conversation-column" key={taskKey}>
        {!task ? (
          !hasAnyTasks ? (
            <div className="flex items-center justify-center h-full min-h-[60vh]">
              <div className="text-center text-fg-muted max-w-xs">
                <Sparkles size={36} strokeWidth={1.25} className="mx-auto mb-4 text-fg-muted/60" />
                <div className="text-lg font-medium mb-2">{t('chat.onboarding.title')}</div>
                <div className="text-sm leading-relaxed mb-2">{t('chat.onboarding.desc')}</div>
                <div className="text-xs text-fg-muted/70 mb-5">{t('chat.onboarding.cliHint')}</div>
                <button
                  type="button"
                  onClick={() => onCreateTask()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg bg-accent-primary text-fg-inverse hover:bg-accent-primary-hover transition-colors cursor-pointer"
                >
                  <Plus size={16} />
                  {t('chat.onboarding.createTask')}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-center h-full min-h-[60vh]">
              <div className="text-center text-fg-muted">
                <div className="text-lg font-medium mb-2">{t('chat.empty.title')}</div>
                <div className="text-sm">{t('chat.empty.desc')}</div>
              </div>
            </div>
          )
        ) : (
          <>
            {showTaskBrief && historyStart===0 && (
              <div className="flex mb-5 justify-end">
                <div className="message msg-human task-brief-card">
                  <div className="message-head">
                    <span className="role">{t('chat.taskBrief')}</span>
                  </div>
                  <div
                    className={`message-body ${longBrief && !briefExpanded ? "conversation-clamp" : ""}`}
                    dangerouslySetInnerHTML={{ __html: renderMarkdown(taskText) }}
                    onClick={(event) => {
                      handleLocalFileLinkClick(event, (error) => {
                        window.alert(t('chat.openLocalFileFail', {
                          message: error instanceof Error ? error.message : String(error)
                        }))
                      })
                    }}
                  />
                  {longBrief && <button type="button" className="turn-summary" aria-expanded={briefExpanded} onClick={() => setBriefExpanded(v => !v)}>{t(briefExpanded ? 'common.collapse' : 'common.expand')}</button>}
                </div>
              </div>
            )}
            {!hasTranscript && !isRunning && (
              <div className="flex items-center justify-center h-full min-h-[45vh]">
                <div className="text-center text-fg-muted">
                  <div className="text-lg font-medium mb-2">{t(status === 'CANCELLED' ? 'status.CANCELLED' : 'chat.created.title')}</div>
                  {status !== 'CANCELLED' && <div className="text-sm">{t('chat.created.desc')}</div>}
                </div>
              </div>
            )}
            {historyStart>0&&<button type="button" className="turn-summary mx-auto mb-4 block" onClick={()=>jumpTo(entries[historyStart-1].index)}>{t('turn.historyEarlier',{n:historyStart})}</button>}
            {visibleEntries.map(({ entry, index, readyWith,previousCompletionRound }) => (
              <div className="conversation-turn" key={index} data-turn-index={index} tabIndex={-1}>
                {readyWith ? <details className="health-ready">
                  <summary><CheckCircle2 size={14} /><span>{t('turn.ready')}</span><ChevronRight size={12} className="health-chevron"/></summary>
                  <MessageBubble entry={entry} />
                  <MessageBubble entry={readyWith} />
                </details> : <MessageBubble
                  entry={entry}
                  previousCompletionRound={previousCompletionRound}
                  latestCompletion={index===latestCompletion}
                  taskId={task.task_id}
                  workspaceKey={task.workspace_key}
                  implementer={impl}
                  onRetryHealthCheck={onRetryHealthCheck}
                  isRetryingHealthCheck={isRetryingHealthCheck}
                  onViewChanges={onViewChanges}
                />}
              </div>
            ))}
            {!isLatestPage&&<button type="button" className="turn-summary mx-auto mt-4 block" onClick={()=>jumpTo(entries[historyEnd].index)}>{t('turn.historyLater',{n:entries.length-historyEnd})}</button>}
            {isLatestPage && shownRun?.actor && (
              <RunningStatusMessage
                key={shownRun.run_id ?? shownRun.started_at}
                actor={shownRun.actor}
                startedAt={shownRun.started_at}
                round={task.state.round + 1}
                workspace={task.workspace_key}
                task={task.task_id}
                run={shownRun.run_id}
                implementer={impl}
                incomplete={!isRunning}
              />
            )}
            {isLatestPage && !isRunning && task.latest_failure && !task.state.health_check?.failed_actor && ['FAILED','PAUSED'].includes(task.state.status) && (
              <div className="conversation-error" role="alert">
                <CircleAlert size={15} /><div className="min-w-0 flex-1">{decodeErrorText(task.latest_failure.message)}</div>
                <button type="button" className="turn-summary" onClick={() => onStartTask(task.latest_failure?.actor)}><RotateCw size={13}/>{t('health_check.retry')}</button>
              </div>
            )}
          </>
        )}
        </div>
      </div>
      {navRows.length >= 6 && <>
        <nav aria-label={t('turn.jump')} className="conversation-nav" onMouseLeave={() => setNavPreview('')}>
          {navRows.map(({entry,index}) => {
            const preview = entry.content.replace(/\s+/g, ' ').slice(0, 100)
            return <button key={index} type="button" aria-label={`${t('turn.jump')} ${index + 1}: ${preview}`}
              className={entry.role === 'human' ? 'human-tick' : ''}
              onMouseEnter={() => setNavPreview(preview)} onFocus={() => setNavPreview(preview)} onBlur={() => setNavPreview('')}
              onClick={() => { setNavPreview(''); jumpTo(index) }} />
          })}
        </nav>
        {navPreview && <div className="conversation-nav-preview" role="tooltip">{navPreview}</div>}
      </>}
      </div>

      {(showScrollBtn||!isLatestPage) && (
        <div className="flex justify-center -mt-2 mb-1 relative z-10">
          <button
            type="button"
            onClick={scrollToBottom}
            aria-label={t('chat.scrollToBottom')}
            title={t('chat.scrollToBottom')}
            className="w-8 h-8 rounded-full bg-bg-elevated border border-border-primary shadow-md flex items-center justify-center text-fg-muted hover:text-fg-primary hover:border-accent transition-colors cursor-pointer"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M4 6L8 10L12 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </button>
        </div>
      )}

      {task&&<div className="conversation-column px-6 pb-2"><TaskProgressCard key={taskKey} task={task} gitStatus={gitStatus} onJump={jumpTo} onViewChanges={onViewChanges}/></div>}
      {task?.state?.archived_at?<div className="conversation-column px-6 pb-4 text-sm text-fg-muted">{t('sidebar.archivedReadOnly')}</div>:!task && !hasAnyTasks ? null : (
      <div className="conversation-composer px-6 pb-4"><div className="conversation-column">
        {(task?.state?.instruction_queue?.length ?? 0) > 0 && (
          <div className="queue-tray -mb-px relative z-[2]">
            <div className="border-t border-l border-r border-b-0 border-border rounded-t-lg bg-bg-elevated px-3 py-2 space-y-0.5">
              <button className="turn-summary" type="button" aria-expanded={queueExpanded} onClick={() => setQueueExpanded(v => !v)}><ChevronRight size={13} className={queueExpanded ? 'rotate-90' : ''}/>{t('turn.queue', { n: task!.state.instruction_queue!.length })}</button>
              {queueExpanded && task!.state.instruction_queue!.map((item) => {
                const cleanedContent = item.content.replace(/\n*\[Attachments\]\n(?:- .*\n?)+/g, '').trim()
                const hasAttachments = (item.attachments?.length ?? 0) > 0
                return (
                  <div key={item.id} className="flex items-center gap-2 px-1 py-1 text-xs group">
                    <ListOrdered size={14} className="text-fg-muted shrink-0" />
                    <span className="flex-1 truncate text-fg-secondary">{cleanedContent}</span>
                    {hasAttachments && item.attachments && (
                      <QueueAttachmentPreviews attachments={item.attachments} />
                    )}
                  <div className="flex items-center gap-1.5 shrink-0 opacity-60 group-hover:opacity-100 transition-opacity">
                    <button
                      onClick={() => onInterruptAndInsert(item.id)}
                      title={t('queue.interruptAndInsert')}
                      className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:text-accent text-fg-muted transition-colors cursor-pointer"
                    >
                      <CornerDownRight size={13} />
                      <span className="text-[11px]">{t('queue.interruptAndInsert')}</span>
                    </button>
                    <button
                      onClick={() => onDequeueInstruction(item.id)}
                      title={t('common.delete')}
                      className="p-1 rounded hover:text-danger text-fg-muted transition-colors cursor-pointer"
                    >
                      <Trash2 size={12} />
                    </button>
                    <QueueMenu
                      item={item}
                      onEdit={onEditInstruction}
                      onClearQueue={onClearInstructionQueue}
                    />
                  </div>
                </div>
              )})}
            </div>
          </div>
        )}
        {status !== 'CANCELLED' && <Composer
          onSend={onSendMessage}
          onStart={onStartTask}
          onInterrupt={onInterrupt}
          onEnqueueInstruction={onEnqueueInstruction}
          isRunning={isRunning}
          isReady={isReady}
          settings={task?.settings ?? null}
          taskState={task?.state ?? null}
          taskId={task?.task_id}
          workspaceKey={task?.workspace_key}
          draft={draft}
          onDraftChange={onDraftChange}
          attachments={attachments}
          onAttachmentsChange={onAttachmentsChange}
        />}
      </div></div>
      )}
    </div>
  )
}
