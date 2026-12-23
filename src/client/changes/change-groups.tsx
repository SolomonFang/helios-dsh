import { useContext, useState } from 'react'
import type { ChangeFile, RunSnapshot } from '../../domain.js'
import type { HeliosTranslate } from '../copy.js'
import { DiffDrawer, type HistoricalDiffReader } from '../diff-drawer.js'
import { Icon } from '../icons.js'
import { AfterSidebarOpen, SidebarDiff } from '../sidebar-diff.js'
import { basename, changeTypeKeys, shortSourceBranch } from './shared.js'

const GROUP_LIMIT = 8

export interface ChangeGroupsProps {
  getHistoricalDiff?: HistoricalDiffReader | undefined
  run: RunSnapshot
  expanded: ReadonlySet<string>
  onToggle: (sourcePath: string) => void
  t: HeliosTranslate
}

function splitPath(path: string): { directory: string; name: string } {
  const slash = path.lastIndexOf('/')
  return slash < 0 ? { directory: '', name: path } : { directory: path.slice(0, slash + 1), name: path.slice(slash + 1) }
}

function FileRow({ file, onOpen, t }: { file: ChangeFile; onOpen: (trigger: HTMLButtonElement) => void; t: HeliosTranslate }) {
  const path = splitPath(file.path)
  const paths = file.fromPath ? `${file.fromPath} → ${file.path}` : file.path
  const detail = file.binary ? t('card.changes.binary') : `${t('card.changes.additions', { count: file.additions ?? 0 })} ${t('card.changes.deletions', { count: file.deletions ?? 0 })}`
  const label = `${t('card.diff.title', { path: paths })} · ${t(changeTypeKeys[file.changeType])} · ${detail}`
  return (
    <li>
      <button
        type="button"
        className="helios-change-item"
        aria-haspopup="dialog"
        aria-label={label}
        title={label}
        onClick={event => onOpen(event.currentTarget)}
      >
        <span className="helios-change-badge" data-type={file.changeType}>{t(changeTypeKeys[file.changeType])}</span>
        <span className="helios-change-path" title={file.path}>
          {file.fromPath ? (
            <>
              <del className="helios-change-dir">{file.fromPath}</del>
              <span className="helios-change-arrow" aria-hidden="true">→</span>
              <span className="helios-change-name">{file.path}</span>
            </>
          ) : (
            <>
              {path.directory ? <span className="helios-change-dir">{path.directory}</span> : null}
              <span className="helios-change-name">{path.name}</span>
            </>
          )}
        </span>
        <span className="helios-diff-stat">
          {file.binary
            ? t('card.changes.binary')
            : <><span data-kind="add">{t('card.changes.additions', { count: file.additions ?? 0 })}</span>{' '}<span data-kind="del">{t('card.changes.deletions', { count: file.deletions ?? 0 })}</span></>}
        </span>
        <Icon className="helios-change-chevron" name="chevron" size={13} />
      </button>
    </li>
  )
}

export function ChangeGroups({ run, expanded, onToggle, getHistoricalDiff, t }: ChangeGroupsProps) {
  const openSidebar = useContext(SidebarDiff)
  const afterOpen = useContext(AfterSidebarOpen)
  const [selected, select] = useState<{ sourcePath: string; path: string; trigger: HTMLButtonElement } | null>(null)
  const changes = run.changes
  const file = selected && changes?.sets.find(set => set.sourcePath === selected.sourcePath)?.files.find(item => item.path === selected.path)
  if (!changes || !changes.sets.length) {
    return <div className="helios-changes-empty" role="status">{t('card.changes.empty')}</div>
  }
  return (
    <div className="helios-change-groups">
      {changes.sets.map(set => {
        const open = expanded.has(set.sourcePath)
        const files = open ? set.files : set.files.slice(0, GROUP_LIMIT)
        const target = run.repositoryTargets?.find(item => item.sourcePath === set.sourcePath)
        const sourceBranch = shortSourceBranch(target?.sourceBranch)
        return (
          <section className="helios-change-group" key={set.sourcePath}>
            <header className="helios-change-group-head">
              <div className="helios-change-repo-main">
                <div className="helios-change-repo-title">
                  <strong title={set.sourcePath}>{basename(set.sourcePath)}</strong>
                  <span className="helios-chip">{set.isolated ? t('card.changes.worktreeChip') : t('card.changes.originalChip')}</span>
                  {sourceBranch ? <span className="helios-chip" title={t('card.repository.sourceBranch', { branch: sourceBranch })}>{sourceBranch}</span> : null}
                </div>
                <div className="helios-change-repo-path" title={set.sourcePath}>{set.sourcePath}</div>
                {set.isolated ? <div className="helios-change-repo-path" title={set.path}>{set.path}</div> : null}
              </div>
              <div className="helios-change-repo-stats">
                {t('card.changes.summary', { files: set.fileCount, additions: set.additions, deletions: set.deletions })}
              </div>
            </header>
            <div className="helios-change-repo-meta">
              <span>{t('card.changes.base', { base: set.base === 'HEAD' ? 'HEAD' : set.base.slice(0, 12) })}</span>
              {target?.deliveryBranch ? <span>{target.deliveryBranch}</span> : null}
              {!set.isolated ? <span>{t('card.changes.nonIsolated')}</span> : null}
            </div>
            {set.error ? <div role="alert" className="helios-repository-warning">{t('card.changes.error', { message: set.error })}</div> : null}
            {set.files.length ? (
              <>
                <ul className="helios-change-list">
                  {files.map(file => (
                    <FileRow
                      key={file.path}
                      file={file}
                      t={t}
                      onOpen={trigger => {
                        if (openSidebar(run, set.sourcePath, file)) afterOpen()
                        else select({ sourcePath: set.sourcePath, path: file.path, trigger })
                      }}
                    />
                  ))}
                </ul>
                {set.files.length > GROUP_LIMIT ? (
                  <button className="helios-link-button" type="button" aria-expanded={open} onClick={() => onToggle(set.sourcePath)}>
                    {open ? t('card.changes.less') : t('card.changes.more', { count: set.files.length })}
                  </button>
                ) : null}
              </>
            ) : set.error ? null : <div className="helios-changes-empty">{t('card.changes.emptyRepository')}</div>}
            {set.truncated ? <div className="helios-changes-summary">{t('card.changes.truncated')}</div> : null}
            {set.warnings.length ? (
              <ul className="helios-preflight-warnings">
                {set.warnings.map((warning, index) => <li key={`${index}-${warning}`}>{warning}</li>)}
              </ul>
            ) : null}
          </section>
        )
      })}
      {selected && file && <DiffDrawer file={file} sourcePath={selected.sourcePath} trigger={selected.trigger} getHistoricalDiff={getHistoricalDiff} onClose={() => select(null)} t={t} />}
      {changes.warnings.length ? (
        <ul className="helios-preflight-warnings">
          {changes.warnings.map((warning, index) => <li key={`${index}-${warning}`}>{warning}</li>)}
        </ul>
      ) : null}
    </div>
  )
}
