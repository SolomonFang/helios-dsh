/**
 * Canonical form of an acceptance-criterion text used for equality checks.
 *
 * A model echoing the baseline back re-renders it: it wraps `<script setup>` or
 * a placeholder such as `___er-212281_中文___` in Markdown code ticks, adds `*`
 * emphasis, and reflows whitespace. The meaning is unchanged, so a byte
 * comparison fails an otherwise correct stage and forces a whole re-run.
 * Removing only presentation markers lets a real rewrite still reach the
 * rejection it deserves.
 *
 * Underscores are deliberately preserved: placeholders such as
 * `___er-212281_中文___` use them as data, not as emphasis.
 */
export function normalizeCriterionText(text: string): string {
  return text
    .replace(/[`*]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
}
