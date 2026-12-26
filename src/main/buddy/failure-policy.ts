import type { FailureCategory } from '../../shared/types'

/** Only infer scheduled retry times from explicit provider instructions, not guesses. */
export function classifyFailure(message: string, now = new Date()): { category: FailureCategory; retry_at?: string } {
  const text = message.slice(0, 32768)
  let category: FailureCategory = 'unknown'
  if (/\b(?:quota exceeded|insufficient.quota|usage limit|usage cap|out of credits|credit balance|daily limit|weekly limit)\b|额度耗尽|用量上限|配额不足/.test(text.toLowerCase())) category = 'quota'
  else if (/\b(?:rate.limit|too many requests|http\s*429|status(?:code)?[\s":=]*429)\b|请求过于频繁|限流/i.test(text)) category = 'rate_limit'
  else if (/\b(?:unauthorized|authentication failed|invalid api key|login required|not authenticated|http\s*401|status(?:code)?[\s":=]*401|forbidden|http\s*403)\b|请先登录|认证失败|登录已过期/i.test(text)) category = 'auth'
  else if (/\b(?:timed out|timeout|etimedout|deadline exceeded)\b|超时/i.test(text)) category = 'timeout'
  else if (/\b(?:econnreset|econnrefused|enotfound|eai_again|network error|connection reset|connection refused|socket hang up|tls handshake|http\s*50[234])\b|网络错误|网络连接失败/i.test(text)) category = 'network'
  else if (/\b(?:enoent|eacces|command not found|unknown (?:argument|option)|invalid launcher)\b|找不到命令|启动器配置/i.test(text)) category = 'configuration'
  if (category !== 'quota' && category !== 'rate_limit') return { category }

  // Retry-After seconds and explicit RFC3339 reset dates are unambiguous.
  let retryMs: number | undefined
  const seconds = text.match(/retry[-_ ]after\s*[:=]?\s*(\d+)(?=\s*(?:$|[,;\r\n]))/i)
  if (seconds) retryMs = now.getTime() + Number(seconds[1]) * 1000
  const relative = text.match(/retry(?:[-_ ]after| in)\s*[:=]?\s*(\d+)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)\b/i)
  if (relative) {
    const unit=relative[2].toLowerCase()
    retryMs=now.getTime()+Number(relative[1])*(unit.startsWith('h')?3600000:unit.startsWith('m')?60000:1000)
  }
  const absolute = text.match(/(?:resets?(?: at)?|retry(?: at| after)?|try again at)\s*[:=]?\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))/i)
  if (absolute) retryMs = Date.parse(absolute[1])
  // Some local CLIs render their own reset clock in the OS timezone (e.g. Codex).
  // Offer it to the user, never automatically opt them in.
  if (retryMs == null) {
    const clock = text.match(/try again at\s+(\d{1,2}):(\d{2})\s*(AM|PM)\b/i)
    if (clock && Number(clock[1]) >= 1 && Number(clock[1]) <= 12 && Number(clock[2]) < 60) {
      const date = new Date(now)
      date.setHours(Number(clock[1]) % 12 + (clock[3].toUpperCase() === 'PM' ? 12 : 0), Number(clock[2]), 0, 0)
      if (date.getTime() <= now.getTime()) date.setDate(date.getDate()+1)
      retryMs = date.getTime()
    }
  }
  // Do not schedule indefinitely or in the past from malformed output.
  if (retryMs != null && Number.isFinite(retryMs) && retryMs > now.getTime() && retryMs - now.getTime() <= 7*86400000) {
    return { category, retry_at: new Date(retryMs).toISOString() }
  }
  return { category }
}
