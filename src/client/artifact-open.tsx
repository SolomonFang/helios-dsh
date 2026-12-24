import { createContext, useContext, useEffect, useState } from 'react'
import type { RunSnapshot } from '../domain.js'
import type { HeliosTranslate } from './copy.js'
import { stageLabel } from './copy.js'
import { Icon } from './icons.js'

export type OpenArtifact = (sessionId: string, runId: string, stageId: string, attempt: number) => Promise<void>

export const ArtifactOpen = createContext<OpenArtifact | undefined>(undefined)

/** DSH's native, Session-authorized file resource address. */
export function sessionFileAddress(sessionId: string, path: string): string {
  const encode = (segment: string) => encodeURIComponent(segment).replace(/%3A/gi, ':')
  const normalized = path.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
  return `dsh-resource://file/session/${encode(sessionId)}/${normalized.split('/').map(encode).join('/')}`
}

export function ArtifactOpenButton({ run, stageId, attempt, label, t }: {
  run: RunSnapshot
  stageId: string
  attempt: number
  label?: string
  t: HeliosTranslate
}) {
  const open = useContext(ArtifactOpen)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setBusy(false)
    setFailed(false)
  }, [run.id, stageId, attempt])
  if (!open) return null
  const openDocument = async () => {
    if (busy) return
    setBusy(true)
    setFailed(false)
    try {
      await open(run.sessionId, run.id, stageId, attempt)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return <>
    <button
      type="button"
      className="helios-link-button helios-artifact-open"
      disabled={busy}
      aria-busy={busy}
      title={t('card.output.openArtifactAria', { stage: stageLabel(t, stageId) })}
      onClick={() => void openDocument()}
    >
      <Icon name="file" size={13} />{busy ? t('card.output.openArtifactLoading') : label ?? t('card.output.openArtifact')}
    </button>
    {failed ? <span role="alert" className="helios-artifact-open-error">{t('card.output.openArtifactFailed')}</span> : null}
  </>
}
