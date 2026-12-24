import type { RenderFactorySlot } from '@deepseek-ai/dsh-client-ui-slots/client'

/**
 * Render Markdown through Chat's public, session-independent content Factory.
 * The plain-text fallback keeps historical/test renderers usable when the host
 * does not provide Factory rendering; no untrusted HTML is injected by Helios.
 */
export function MarkdownArtifact({ text, ariaLabel, renderFactorySlot }: {
  text: string
  ariaLabel: string
  renderFactorySlot?: RenderFactorySlot | undefined
}) {
  const fallback = <pre className="helios-markdown-fallback">{text}</pre>
  return (
    <div className="helios-markdown" role="region" tabIndex={0} aria-label={ariaLabel} data-markdown-factory={renderFactorySlot ? 'true' : 'false'}>
      {renderFactorySlot ? (
        <div className="helios-markdown-rendered">
          {renderFactorySlot('conversation.chat.reasoning.content', { text, running: false }, { fallback })}
        </div>
      ) : null}
      {fallback}
    </div>
  )
}
