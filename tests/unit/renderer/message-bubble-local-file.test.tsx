// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptEntry } from '../../../src/shared/types'

vi.mock('../../../src/renderer/hooks/useBuddy', () => ({
  useRoundEvents: vi.fn(),
  useTaskStats: vi.fn(() => ({ data: null })),
}))

import { MessageBubble } from '../../../src/renderer/components/MessageBubble'

const REPORT = '/Users/david/SynologyDrive/工作/周报/2026/用户增长服务组工作周报_11月27日-12月3日.md'

const openPath = vi.fn()

beforeEach(() => {
  openPath.mockReset()
  openPath.mockResolvedValue(undefined)
  ;(window as unknown as { api: unknown }).api = { openPath }
})

afterEach(cleanup)

function entry(content: string): TranscriptEntry {
  return { role: 'claude', content, ts: '2026-12-03T10:00:00.000Z' }
}

describe('MessageBubble local file links', () => {
  it('opens the reported file with the default application when clicked', () => {
    render(<MessageBubble entry={entry(`汇总输出：${REPORT}`)} />)
    fireEvent.click(screen.getByText(REPORT))
    expect(openPath).toHaveBeenCalledWith(REPORT)
  })

  it('alerts the user when the file cannot be opened', async () => {
    openPath.mockRejectedValue(new Error('The file does not exist'))
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})
    render(<MessageBubble entry={entry(`汇总输出：${REPORT}`)} />)
    fireEvent.click(screen.getByText(REPORT))
    await waitFor(() => {
      expect(alert).toHaveBeenCalledWith(expect.stringContaining('The file does not exist'))
    })
    alert.mockRestore()
  })
})
