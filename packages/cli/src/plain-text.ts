/**
 * One line of text that came from elsewhere, made harmless for a terminal
 * (0.8.0): no control characters and no escape sequences, nothing that is not
 * seen or that turns the direction of writing, one line, and not longer than
 * `max`. '' when nothing is left. What the text says is not checked.
 */
export function plainText(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const text = value
    // Far more than is shown, so that a huge text costs nothing.
    .slice(0, max * 20)
    // Escape sequences as a whole: without the character in front, `[31m` would stay. First those with a text in them (titles, links), then the others.
    .replace(/(?:\u001b[\]PX^_]|[\u0090\u0098\u009d-\u009f])[^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)?/g, '')
    .replace(/(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]?/g, '')
    .replace(/\u001b[ -/]*[0-~]?/g, '')
    // Before the spaces: U+FEFF is one of them for JavaScript.
    .replace(/\p{Cf}/gu, '')
    .replace(/\s+/gu, ' ')
    .replace(/[\p{Cc}\p{Co}\p{Cs}\p{Cn}]/gu, '')
    // Not more than two marks on one letter: a pile of them runs over the lines around it.
    .replace(/(\p{M}{2})\p{M}+/gu, '$1')
    .trim()
  const letters = [...text]
  return letters.length <= max ? text : `${letters.slice(0, max - 1).join('').trimEnd()}…`
}
