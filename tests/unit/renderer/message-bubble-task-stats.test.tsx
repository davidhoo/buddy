// @vitest-environment jsdom
import { render, fireEvent, screen, cleanup } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest'
import type { TaskStats, TranscriptEntry } from '../../../src/shared/types'

const mocks = vi.hoisted(() => ({
  useTaskStats: vi.fn()
}))

vi.mock('../../../src/renderer/hooks/useBuddy', () => ({
  useRoundEvents: vi.fn(),
  useTaskStats: mocks.useTaskStats
}))

import { MessageBubble } from '../../../src/renderer/components/MessageBubble'

function stats(inputTokens: number): TaskStats {
  return {
    tokenAvailability:{input:true,output:true,cache:true},
    actors: [{
      actor: 'cursor',
      tokenAvailability:{input:true,output:true,cache:true},
      model: 'Auto',
      inputTokens,
      outputTokens: 20_685,
      cacheReadTokens: 1_108_736,
      durationMs: 206_420,
      rounds: 4
    }],
    totalInputTokens: inputTokens,
    totalOutputTokens: 20_685,
    totalCacheReadTokens: 1_108_736,
    totalDurationMs: 206_420,
    totalRounds: 4
  }
}

beforeEach(() => mocks.useTaskStats.mockClear())
afterEach(cleanup)

describe('MessageBubble completed task stats', () => {
  it('uses recomputed task stats instead of the persisted completion snapshot', () => {
    mocks.useTaskStats.mockReturnValue({ data: stats(72_425) })
    const entry: TranscriptEntry = {
      role: 'system',
      content: 'Cursor 和 Codex 均确认任务完成，任务结束。',
      ts: '2026-08-11T10:57:57.000Z',
      meta: {
        kind: 'round_notice',
        done_reason: 'dual_break_confirmed',
        stats: stats(0)
      }
    }

    render(
      <MessageBubble
        entry={entry}
        taskId="demo"
        workspaceKey="workspace-a"
      />
    )

    expect(mocks.useTaskStats).toHaveBeenCalledWith('demo', 'workspace-a')
    expect(screen.getAllByText('72,425').length).toBeGreaterThan(0)
    expect(screen.getAllByText('1,108,736').length).toBeGreaterThan(0)
  })

  it('shows reported CodeBuddy Credit separately from USD, including zero', () => {
    const data = stats(100)
    data.actors.push({ ...data.actors[0], actor: 'codebuddy', credits: 0, creditsAvailable: true })
    data.actors[0].costUsd = 1.25
    data.totalCostUsd = 1.25
    data.totalCredits = 0
    data.creditsAvailable = true
    mocks.useTaskStats.mockReturnValue({ data })
    const entry: TranscriptEntry = {
      role: 'system', content: 'done', ts: '2026-12-26T06:00:00Z',
      meta: { kind: 'round_notice', done_reason: 'dual_break_confirmed' }
    }
    render(<MessageBubble entry={entry} taskId="demo" workspaceKey="workspace-a" />)
    expect(screen.getByRole('columnheader', { name: 'Credit' })).toBeTruthy()
    expect(screen.getAllByText('0')).toHaveLength(2)
    expect(screen.getAllByText(/\$1\.25/)).toHaveLength(2)
    expect(screen.queryByText(/\$0\.00/)).toBeNull()
  })

  it('falls back to the persisted snapshot when recomputation has no data', () => {
    mocks.useTaskStats.mockReturnValue({ data: null })
    const entry: TranscriptEntry = {
      role: 'system',
      content: '任务结束。',
      ts: '2026-08-11T10:57:57.000Z',
      meta: {
        kind: 'round_notice',
        done_reason: 'dual_break_confirmed',
        stats: stats(123)
      }
    }

    render(<MessageBubble entry={entry} />)
    expect(screen.getAllByText('123').length).toBeGreaterThan(0)
    const button = screen.getByRole('button', {name: /Usage|用量统计|用量統計/})
    expect(button.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(button)
    expect(screen.queryAllByText('123')).toHaveLength(0)
    fireEvent.click(button)
    expect(screen.getAllByText('123').length).toBeGreaterThan(0)
  })

  it('shows the changed-files link on a completed task when onViewChanges is provided', () => {
    mocks.useTaskStats.mockReturnValue({ data: null })
    const html = renderToStaticMarkup(
      <MessageBubble
        entry={taskDoneEntry()}
        onViewChanges={() => {}}
      />
    )

    expect(html).toContain('text-accent-primary hover:underline inline align-baseline')
    expect(html).toMatch(/Click to view|点击查看|點擊查看/)
    expect(html).toMatch(/Changed files|变更文件|變更檔案/)
  })

  it('hides the changed-files link when a completed task has no onViewChanges handler', () => {
    mocks.useTaskStats.mockReturnValue({ data: null })
    const html = renderToStaticMarkup(<MessageBubble entry={taskDoneEntry()} />)

    expect(html).not.toContain('text-accent-primary hover:underline inline align-baseline')
    expect(html).not.toMatch(/Click to view|点击查看|點擊查看/)
    expect(html).not.toMatch(/Changed files|变更文件|變更檔案/)
  })
})

function taskDoneEntry(): TranscriptEntry {
  return {
    role: 'system',
    content: 'Both actors confirmed the task is complete.',
    ts: '2026-08-11T10:57:57.000Z',
    meta: {
      kind: 'round_notice',
      done_reason: 'dual_break_confirmed'
    }
  }
}

describe('completion statistics scopes',()=>{
 it('defaults latest completion to the stage and allows cumulative-to-that-round view',()=>{
  mocks.useTaskStats.mockImplementation((_task,_workspace,range)=>({data:stats(range?.afterRound?50:150)}))
  const entry:TranscriptEntry={role:'system',ts:'2026-12-26T00:00:00Z',content:'Done',meta:{kind:'round_notice',done_reason:'dual_break_confirmed',round:6}}
  render(<MessageBubble entry={entry} taskId="demo" workspaceKey="w" previousCompletionRound={3} latestCompletion/>)
  expect(mocks.useTaskStats).toHaveBeenCalledWith('demo','w',{throughRound:6,afterRound:3})
  expect(screen.getAllByText('50').length).toBeGreaterThan(0)
  fireEvent.click(screen.getByRole('button',{name:/Task cumulative|整项任务累计|整項任務累計/}))
  expect(mocks.useTaskStats).toHaveBeenLastCalledWith('demo','w',{throughRound:6})
  expect(screen.getAllByText('150').length).toBeGreaterThan(0)
 })
 it('does not request older completion usage before expansion',()=>{
  mocks.useTaskStats.mockReturnValue({data:stats(30)})
  const entry:TranscriptEntry={role:'system',ts:'2026-12-26T00:00:00Z',content:'Done',meta:{kind:'round_notice',done_reason:'dual_break_confirmed',round:2}}
  render(<MessageBubble entry={entry} taskId="demo" workspaceKey="w" latestCompletion={false}/>)
  expect(mocks.useTaskStats).not.toHaveBeenCalled()
 })
})
