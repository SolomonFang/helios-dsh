import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ChangeFile } from '../domain.js'
import type { HeliosTranslate } from './copy.js'
import { diffLines, diffSource } from './diff-preview.js'
import { Icon } from './icons.js'

export type HistoricalDiffReader = (sourcePath: string, path: string) => Promise<string>

interface Props {
  sourcePath: string
  file: ChangeFile
  trigger: HTMLButtonElement
  onClose: () => void
  getHistoricalDiff?: HistoricalDiffReader | undefined
  t: HeliosTranslate
}

export function DiffDrawer({ file, sourcePath, trigger, getHistoricalDiff, onClose, t }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const content = useRef<HTMLPreElement>(null)
  const title = useId()
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    close.current?.focus()
    return () => {
      node.close()
      if (trigger.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [trigger])

  return (
    <dialog className="helios-diff-drawer" aria-modal="true" aria-labelledby={title} ref={dialog}
      onCancel={event => { event.preventDefault(); onClose() }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        } else if (event.key === 'Tab') {
          event.stopPropagation()
          const controls = [...dialog.current?.querySelectorAll<HTMLElement>('button:not([disabled]), pre[tabindex="0"]') ?? []]
          const last = controls.at(-1) ?? close.current
          if (event.shiftKey && document.activeElement === close.current) { event.preventDefault(); last?.focus() }
          if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); close.current?.focus() }
        }
      }}>
      <header className="helios-diff-header">
        <div><h2 id={title}>{t('card.diff.title', { path: file.path })}</h2><small>{sourcePath}</small></div>
        <button ref={close} type="button" aria-label={t('card.diff.close')} onClick={onClose}><Icon name="x" size={18} /></button>
      </header>
      <DiffBody file={file} sourcePath={sourcePath} getHistoricalDiff={getHistoricalDiff} t={t} content={content} />
    </dialog>
  )
}

export function DiffBody({ file, sourcePath, getHistoricalDiff, t, content }: Pick<Props, 'file' | 'sourcePath' | 'getHistoricalDiff' | 't'> & { content?: React.RefObject<HTMLPreElement | null> }) {
  const [history, setHistory] = useState<string | null>()
  const [reload, setReload] = useState(0)
  const preview = diffSource(file, !!getHistoricalDiff)
  const historical = preview.historical

  useEffect(() => {
    if (!historical || !getHistoricalDiff) return
    let active = true
    setHistory(undefined)
    Promise.resolve().then(() => getHistoricalDiff(sourcePath, file.path)).then(
      text => { if (active) setHistory(text) },
      () => { if (active) setHistory(null) },
    )
    return () => { active = false }
  }, [historical, getHistoricalDiff, sourcePath, file.path, reload])

  const reason = preview.reason
  const text = historical ? history : preview.text
  const loading = historical && history === undefined
  return (
      <div className="helios-diff-body">
        {historical && <p>{t('card.diff.historical')}</p>}
        {preview?.truncated && <p>{t('card.diff.truncated')}</p>}
        {text ? <pre tabIndex={0} ref={content}><code>{diffLines(text).map(({ line, kind }, index) => (
          <span className="helios-diff-line" key={index} data-kind={kind}>{line || '\u00a0'}</span>
        ))}</code></pre> : history === null ? <div role="alert" className="helios-diff-error">
          <p>{t('card.diff.loadFailed')}</p>
          <button type="button" className="helios-link-button" onClick={() => setReload(value => value + 1)}>{t('card.diff.retry')}</button>
        </div> : <p role="status">{loading ? t('card.diff.loading') : text === '' ? t('card.diff.empty') : t(`card.diff.${reason ?? 'unavailable'}`)}</p>}
      </div>
  )
}
