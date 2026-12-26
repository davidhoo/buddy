import { actorColorVar, actorOptionLabel } from '../lib/format'
import { useT } from '../hooks/useI18n'

export function TurnHeader({ actor, implementer, round, timestamp, whole }: {
  actor: string; implementer?: string; round?: number; timestamp?: string; whole?: boolean
}) {
  const t = useT()
  return <div className="turn-header" title={timestamp}>
    <span className="turn-dot" style={{ background: actorColorVar(actor) }} />
    <strong>{actorOptionLabel(actor, t)}</strong>
    {implementer && <span>{t(actor === implementer ? 'statusBar.summary.implementer' : 'statusBar.summary.reviewer')}</span>}
    {round != null && <span>· {t('turn.round', { n: round })}</span>}
    {whole && <span>· {t('turn.whole')}</span>}
  </div>
}
