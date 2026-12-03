import { marked, Tokenizer } from 'marked'
import DOMPurify from 'dompurify'

marked.setOptions({ breaks: true, gfm: true })

// marked's GFM autolink only backpedals trailing ASCII punctuation, so CJK
// punctuation (，。（） etc.) right after a bare URL gets swallowed into the
// link. Such characters can never appear unencoded in a URL, so trim the
// match at the first non-ASCII-printable char, then re-run the default
// tokenizer on the trimmed text to keep escaping / www. handling intact.
const defaultUrl = Tokenizer.prototype.url
const NON_URL_CHAR = /[^\x21-\x7e]/

marked.use({
  tokenizer: {
    url(src: string) {
      const token = defaultUrl.call(this, src)
      if (!token) return undefined
      if (!token.href.startsWith('mailto:')) {
        const cut = token.raw.search(NON_URL_CHAR)
        if (cut > 0) return defaultUrl.call(this, token.raw.slice(0, cut))
      }
      return token
    },
  },
})

// ---------------------------------------------------------------------------
// Local file paths
//
// Actor output frequently references files it produced, e.g.
//   汇总输出：/Users/david/工作/周报/report.md
// Those paths (plus `file://` URLs, Markdown links to absolute paths, and
// inline-code paths) are rendered as anchors carrying `data-local-path`.
// Clicking one is intercepted (see handleLocalFileLinkClick) and the path is
// opened with the OS default application via the main process — a file opens
// in its default viewer/editor, a directory opens in Finder.
// ---------------------------------------------------------------------------

// Roots that unambiguously denote the local filesystem. A bare path under one
// of them is linkified even without a file extension (e.g. an output folder).
const KNOWN_LOCAL_ROOTS = [
  '/Users/',
  '/home/',
  '/Volumes/',
  '/tmp/',
  '/private/',
  '/var/',
  '/opt/',
  '/mnt/',
  '/media/',
  '/usr/',
  '/etc/',
  '/System/',
  '/Library/',
  '/Applications/',
]

// Characters that may appear in a bare path. CJK ideographs (and other
// Unicode letters/numbers) are valid in file names; CJK punctuation is in
// \p{P} and therefore excluded, so a trailing ，。；：、）etc. is never
// swallowed into the path.
const BARE_PATH_RE = /^\/[\p{L}\p{N}._\-+@%(),&=\/]+/u
const FILE_URL_RE = /^file:\/{1,3}[\p{L}\p{N}._\-+@%(),&=\/]+/iu

export function isLocalFilePath(path: string): boolean {
  if (path.length < 2 || !path.startsWith('/') || path.startsWith('//')) return false
  const segments = path.split('/').filter(Boolean)
  if (segments.length === 0) return false
  if (KNOWN_LOCAL_ROOTS.some((root) => path.startsWith(root))) return true
  if (path.endsWith('/')) return segments.length >= 2
  const last = segments[segments.length - 1]
  return /.+\.[A-Za-z0-9][A-Za-z0-9_-]{0,15}$/.test(last)
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function stripLineSuffix(path: string): string {
  const match = /:\d+(?::\d+)?$/.exec(path)
  if (!match) return path
  const stripped = path.slice(0, match.index)
  return isLocalFilePath(stripped) ? stripped : path
}

/** Resolve a link href to a decoded absolute local path, or null. */
export function localPathFromHref(href: string): string | null {
  if (!href) return null
  const trimmed = href.trim()
  if (/^file:/i.test(trimmed)) {
    let rest = trimmed.slice('file:'.length)
    if (rest.startsWith('//')) {
      rest = rest.slice(2)
      const slash = rest.indexOf('/')
      if (slash < 0) return null
      const host = rest.slice(0, slash)
      if (host && host.toLowerCase() !== 'localhost') return null
      rest = rest.slice(slash)
    }
    if (!rest.startsWith('/')) return null
    const decoded = safeDecode(rest.split('#')[0])
    return decoded.length > 1 ? stripLineSuffix(decoded) : null
  }
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    const decoded = safeDecode(trimmed.split('#')[0])
    return decoded.length > 1 ? stripLineSuffix(decoded) : null
  }
  return null
}

export function toFileUrl(path: string): string {
  return 'file://' + path.split('/').map((segment) => encodeURIComponent(segment)).join('/')
}

interface LocalPathMatch {
  /** Exact source text consumed (rendered as the link text). */
  raw: string
  /** Decoded absolute path to open. */
  path: string
}

function trimBarePath(candidate: string): string {
  let path = candidate
  for (;;) {
    if (path.length <= 1) break
    const last = path[path.length - 1]
    if (last === '.' || last === ',') {
      path = path.slice(0, -1)
      continue
    }
    if (last === ')') {
      const opens = path.split('(').length - 1
      const closes = path.split(')').length - 1
      if (closes > opens) {
        path = path.slice(0, -1)
        continue
      }
    }
    break
  }
  return path
}

function matchLocalPath(src: string): LocalPathMatch | null {
  if (/^file:/i.test(src)) {
    const match = FILE_URL_RE.exec(src)
    if (!match) return null
    const raw = trimBarePath(match[0])
    const path = localPathFromHref(raw)
    return path ? { raw, path } : null
  }
  const match = BARE_PATH_RE.exec(src)
  if (!match) return null
  const raw = trimBarePath(match[0])
  if (!isLocalFilePath(raw)) return null
  return { raw, path: raw }
}

function matchExactLocalPath(text: string): LocalPathMatch | null {
  const trimmed = text.trim()
  const match = matchLocalPath(trimmed)
  if (!match) return null
  if (match.raw === trimmed) return match
  // Tolerate a `:line` / `:line:col` suffix (e.g. `src/foo.ts:42` in code).
  if (/^:\d+(?::\d+)?$/.test(trimmed.slice(match.raw.length))) return match
  return null
}

function localPathAnchor(path: string, innerHtml: string, title?: string | null): string {
  const titleAttr = ` title="${escapeHtml(title || path)}"`
  return `<a href="${escapeHtml(toFileUrl(path))}" data-local-path="${escapeHtml(path)}"${titleAttr}>${innerHtml}</a>`
}

// A slash only starts a bare path when it is not continuing a preceding
// ASCII word/segment (so `a/b`, `example.com/path` and `https://…` are not
// split), while delimiters such as `(`/`=`/CJK text may directly precede it
// (e.g. `已保存至/Users/…/report.md`).
const PATH_CONTINUATION_CHAR = /[A-Za-z0-9._\-/]/u
const PATH_FIRST_CHAR = /[\p{L}\p{N}._+@%(-]/u

function findLocalPathStart(src: string): number | undefined {
  for (let i = 0; i < src.length; i++) {
    const char = src[i]
    if (char !== '/' && src.slice(i, i + 5).toLowerCase() !== 'file:') continue
    if (char === 'f' || char === 'F') {
      if (src[i + 5] !== '/') continue
    } else if (!PATH_FIRST_CHAR.test(src[i + 1] ?? '')) {
      continue
    }
    const prev = i > 0 ? src[i - 1] : ''
    if (prev && PATH_CONTINUATION_CHAR.test(prev)) continue
    return i
  }
  return undefined
}

marked.use({
  extensions: [
    {
      name: 'localPath',
      level: 'inline',
      start: findLocalPathStart,
      tokenizer(src: string) {
        if (this.lexer.state.inLink) return undefined
        const match = matchLocalPath(src)
        if (!match) return undefined
        return { type: 'localPath', raw: match.raw, text: match.raw, path: match.path }
      },
      renderer(token) {
        const path = typeof token.path === 'string' ? token.path : ''
        const text = typeof token.text === 'string' ? token.text : path
        if (!path) return escapeHtml(text)
        return localPathAnchor(path, escapeHtml(text))
      },
    },
  ],
  renderer: {
    link(token) {
      const localPath = localPathFromHref(token.href)
      if (!localPath) return false
      const text = this.parser.parseInline(token.tokens)
      return localPathAnchor(localPath, text, token.title)
    },
    codespan(token) {
      const match = matchExactLocalPath(token.text)
      if (!match) return false
      return localPathAnchor(match.path, `<code>${escapeHtml(token.text.trim())}</code>`)
    },
  },
})

export interface MarkdownClickEventLike {
  target: EventTarget | null
  preventDefault: () => void
}

/**
 * Intercept a click on rendered Markdown. If it landed on a local-file link,
 * prevent the renderer's default navigation (which would load the file://
 * URL in-app) and open the path with the OS default application instead.
 * Returns true when the click was handled.
 */
export function handleLocalFileLinkClick(
  event: MarkdownClickEventLike,
  onError?: (error: unknown) => void,
): boolean {
  const target = event.target as Element | null
  const anchor = target?.closest?.('a')
  if (!anchor) return false
  const localPath =
    anchor.getAttribute('data-local-path') ?? localPathFromHref(anchor.getAttribute('href') ?? '')
  if (!localPath) return false
  event.preventDefault()
  if (typeof window === 'undefined' || !window.api?.openPath) return true
  window.api.openPath(localPath).catch((error: unknown) => {
    console.error('Failed to open local file:', error)
    onError?.(error)
  })
  return true
}

export function renderMarkdown(text: string): string {
  try {
    const raw = marked.parse(text, { async: false }) as string
    return DOMPurify.sanitize(raw, { ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|file):)/i })
  } catch {
    return escapeHtml(text)
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
