import { describe, it, expect } from 'vitest'
import { marked } from 'marked'
// Registers the local-path tokenizer/renderer on the global marked instance.
// (renderMarkdown itself needs a DOM for DOMPurify, so tests assert on
// marked's output directly.)
import '../../../src/renderer/lib/markdown'

function parse(text: string): string {
  return marked.parse(text, { async: false }) as string
}

const REPORT = '/Users/david/SynologyDrive/工作/周报/2026/用户增长服务组工作周报_11月27日-12月3日.md'

describe('local file path linkification', () => {
  it('linkifies a bare CJK absolute path after a Chinese colon', () => {
    const html = parse(`汇总输出：${REPORT}`)
    expect(html).toContain(`data-local-path="${REPORT}"`)
    expect(html).toContain(`>${REPORT}</a>`)
    expect(html).toContain('href="file:///Users/david/SynologyDrive/')
    expect(html).toContain('%E5%B7%A5%E4%BD%9C')
  })

  it('stops a bare path at following CJK punctuation', () => {
    const html = parse(`已保存到 ${REPORT}，请查收。`)
    expect(html).toContain(`data-local-path="${REPORT}"`)
    expect(html).toContain('</a>，请查收。')
  })

  it('linkifies a path with an extension outside known roots', () => {
    const html = parse('output: /data/build/report.pdf done')
    expect(html).toContain('data-local-path="/data/build/report.pdf"')
  })

  it('linkifies a path glued to CJK text, parentheses, or an equals sign', () => {
    expect(parse(`已保存至${REPORT}`)).toContain(`data-local-path="${REPORT}"`)
    expect(parse('(/Users/david/notes/todo.md)')).toContain('data-local-path="/Users/david/notes/todo.md"')
    expect(parse('output=/Users/david/notes/todo.md')).toContain('data-local-path="/Users/david/notes/todo.md"')
  })

  it('linkifies an extension-less directory under a known root', () => {
    const html = parse('folder: /Users/david/Downloads/reports, ok')
    expect(html).toContain('data-local-path="/Users/david/Downloads/reports"')
    expect(html).toContain('</a>, ok')
  })

  it('does not linkify route-like absolute paths', () => {
    const html = parse('call /api/users or /settings/profile now')
    expect(html).not.toContain('data-local-path')
  })

  it('does not swallow a following :line suffix into the path', () => {
    const html = parse('see /Users/david/project/src/index.ts:42 for details')
    expect(html).toContain('data-local-path="/Users/david/project/src/index.ts"')
    expect(html).toContain('</a>:42')
  })

  it('trims a trailing unbalanced closing paren', () => {
    const html = parse('(see /Users/david/notes/todo.md)')
    expect(html).toContain('data-local-path="/Users/david/notes/todo.md"')
    expect(html).toContain('</a>)')
  })

  it('converts a Markdown link to an absolute path', () => {
    const html = parse(`[周报全文](${REPORT})`)
    expect(html).toContain(`data-local-path="${REPORT}"`)
    expect(html).toContain('>周报全文</a>')
  })

  it('converts a Markdown link to a file:// URL and decodes it', () => {
    const html = parse('[report](file:///Users/david/My%20Docs/a.md)')
    expect(html).toContain('data-local-path="/Users/david/My Docs/a.md"')
    expect(html).toContain('>report</a>')
  })

  it('converts an angle-bracket Markdown link target containing spaces', () => {
    const html = parse('[spaced](</Users/david/My Docs/a b.md>)')
    expect(html).toContain('data-local-path="/Users/david/My Docs/a b.md"')
    expect(html).toContain('>spaced</a>')
  })

  it('strips a :line suffix from a Markdown link target', () => {
    const html = parse('[code](/Users/david/project/src/index.ts:12:3)')
    expect(html).toContain('data-local-path="/Users/david/project/src/index.ts"')
  })

  it('linkifies a bare file:// URL with CJK characters', () => {
    const html = parse(`打开 file:///Users/david/工作/笔记.md 好`)
    expect(html).toContain('data-local-path="/Users/david/工作/笔记.md"')
  })

  it('makes an inline-code path clickable but leaves fenced code untouched', () => {
    const inline = parse('保存在 `/Users/david/notes/todo.md` 里')
    expect(inline).toContain('data-local-path="/Users/david/notes/todo.md"')
    expect(inline).toContain('<code>/Users/david/notes/todo.md</code>')

    const fenced = parse('```\n/Users/david/notes/todo.md\n```')
    expect(fenced).not.toContain('data-local-path')
  })

  it('keeps https URLs and email autolinks working', () => {
    const html = parse('看 https://example.com/a?b=1，好的；mail me a@b.com, ok')
    expect(html).toContain('<a href="https://example.com/a?b=1">https://example.com/a?b=1</a>')
    expect(html).toContain('<a href="mailto:a@b.com">a@b.com</a>')
    expect(html).not.toContain('data-local-path="https')
  })

  it('keeps ordinary relative slashes and emphasis untouched', () => {
    const html = parse('use **a/b** and read/write modes')
    expect(html).not.toContain('data-local-path')
    expect(html).toContain('<strong>a/b</strong>')
  })
})
