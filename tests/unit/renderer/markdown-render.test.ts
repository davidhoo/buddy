// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { handleLocalFileLinkClick, renderMarkdown } from '../../../src/renderer/lib/markdown'

const REPORT = '/Users/david/SynologyDrive/工作/周报/2026/用户增长服务组工作周报_11月27日-12月3日.md'

const openPath = vi.fn()

beforeEach(() => {
  openPath.mockReset()
  openPath.mockResolvedValue(undefined)
  ;(window as unknown as { api: unknown }).api = { openPath }
})

describe('renderMarkdown local file links', () => {
  it('keeps the local-path anchor through sanitization', () => {
    const html = renderMarkdown(`汇总输出：${REPORT}`)
    expect(html).toContain(`data-local-path="${REPORT}"`)
    expect(html).toContain('href="file:///Users/david/SynologyDrive/')
  })

  it('still strips dangerous link schemes', () => {
    const html = renderMarkdown('[x](javascript:alert(1))')
    expect(html).not.toContain('javascript:')
  })
})

describe('handleLocalFileLinkClick', () => {
  function anchorFrom(markdown: string): HTMLAnchorElement {
    const container = document.createElement('div')
    container.innerHTML = renderMarkdown(markdown)
    const anchor = container.querySelector('a')
    if (!anchor) throw new Error('expected an anchor')
    return anchor
  }

  it('opens a bare local path with the default application', () => {
    const anchor = anchorFrom(`汇总输出：${REPORT}`)
    const preventDefault = vi.fn()
    const handled = handleLocalFileLinkClick({ target: anchor, preventDefault })
    expect(handled).toBe(true)
    expect(preventDefault).toHaveBeenCalled()
    expect(openPath).toHaveBeenCalledWith(REPORT)
  })

  it('decodes a file:// href when data-local-path is absent', () => {
    const anchor = anchorFrom('[report](file:///Users/david/My%20Docs/a.md)')
    anchor.removeAttribute('data-local-path')
    const handled = handleLocalFileLinkClick({ target: anchor, preventDefault: vi.fn() })
    expect(handled).toBe(true)
    expect(openPath).toHaveBeenCalledWith('/Users/david/My Docs/a.md')
  })

  it('reports open failures through onError', async () => {
    openPath.mockRejectedValue(new Error('The file does not exist'))
    const anchor = anchorFrom(`汇总输出：${REPORT}`)
    const onError = vi.fn()
    handleLocalFileLinkClick({ target: anchor, preventDefault: vi.fn() }, onError)
    await vi.waitFor(() => {
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'The file does not exist' }))
    })
  })

  it('leaves external links to the default navigation handling', () => {
    const anchor = anchorFrom('see https://example.com, ok')
    const preventDefault = vi.fn()
    const handled = handleLocalFileLinkClick({ target: anchor, preventDefault })
    expect(handled).toBe(false)
    expect(preventDefault).not.toHaveBeenCalled()
    expect(openPath).not.toHaveBeenCalled()
  })

  it('ignores clicks that are not on a link', () => {
    const container = document.createElement('div')
    container.innerHTML = renderMarkdown('plain text')
    const handled = handleLocalFileLinkClick({
      target: container.querySelector('p'),
      preventDefault: vi.fn(),
    })
    expect(handled).toBe(false)
    expect(openPath).not.toHaveBeenCalled()
  })
})
