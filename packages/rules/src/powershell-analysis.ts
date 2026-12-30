import type { FileWrite, ShellAnalysis, ShellCommand, DynamicFinding, InlineCode, AnalyzeOptions, NameCondition, WordOrigin } from './shell-analysis'
import { AGENT_VARIABLE_RE, analyzeShellCommandWith, commandBasename, ENVIRONMENT_VARIABLE_RE, inlinePrograms, insideProject, joinDir, outputOriginOf, readsProgram, PROGRAM_VARIABLE_RE, REPO_ROOT_DIR, TOOL_VARIABLE_RE, WHOLE_WORD_ORIGINS } from './shell-analysis'
import { dataWords, listingOf } from './listing'
import { areRebuildable } from './rebuildable'

/** For the tests only: see all-parts.ts. */
export * as allParts from './all-parts'

/**
 * PowerShell-aware command analysis (2026-12-01), the PowerShell counterpart
 * of shell-analysis.ts. Produces the SAME ShellAnalysis shape, with cmdlets
 * and aliases mapped onto the bash-shaped command the existing structural
 * rules already understand:
 *
 *   Remove-Item / rm / del / ri / rd / erase / rmdir  -Recurse -Force P  → rm -r -f P
 *   Get-Content / gc / cat / type / Select-String -Path P                → cat P
 *   Set-Content / Add-Content / Out-File P                               → tee P
 *   Copy-Item / Move-Item                                                → cp / mv
 *   Invoke-Expression / iex                                              → eval (dynamic)
 *   [IO.File]::ReadAllText(P) / ::Delete(P) / ::WriteAllText(P)          → cat / rm / tee
 *
 * Why hand-written (not a library): there is no maintained PowerShell parser
 * for JavaScript. The one npm candidate found on 2026-12-01
 * (`@unipty/powershell-parser` 0.2.0, first published 2026-08) is an adapter
 * around PowerShell's own .NET parser, which would mean starting
 * powershell.exe on every hook call (hundreds of ms, and absent on most
 * macOS/Linux machines). So this is a deliberately small lexer with the same
 * rule as the bash pre-scan: it resolves what is statically certain
 * (quotes, backtick escapes, string concatenation of literals, variables
 * assigned earlier in the same command, -EncodedCommand) and reports
 * everything else as DYNAMIC. When unsure it reports `unparseable`.
 *
 * `parseError` is set only for text PowerShell itself would refuse to parse
 * (unterminated quote/bracket, the reserved `<` operator, `if`/`for`/`while`
 * without `(`). PowerShell parses a whole script before running any of it,
 * so such text runs nothing in PowerShell — evaluate() relies on that when
 * the shell is unknown (bash or PowerShell).
 */

export interface PowerShellAnalysis extends ShellAnalysis {
  parseError: boolean
}

const MAX_DEPTH = 4
const MAX_LEN = 64 * 1024

const SQ = new Set(["'", '\u2018', '\u2019', '\u201A', '\u201B'])
const DQ = new Set(['"', '\u201C', '\u201D', '\u201E'])

// ── level 1: split into statements / pipeline stages ─────────────────────

interface Stage {
  raw: string
}
interface Statement {
  stages: Stage[]
}

/** Index after the bracket that closes `open` at src[i], honouring quotes; -1 if unbalanced. */
function matchBracket(src: string, i: number): number {
  const open = src[i]
  const close = open === '(' ? ')' : open === '{' ? '}' : ']'
  let depth = 0
  for (let k = i; k < src.length; k++) {
    const c = src[k]
    if (c === '`') {
      k++
      continue
    }
    if (SQ.has(c)) {
      const e = skipSingle(src, k)
      if (e < 0) return -1
      k = e - 1
      continue
    }
    if (DQ.has(c)) {
      const e = skipDouble(src, k)
      if (e < 0) return -1
      k = e - 1
      continue
    }
    if (c === '#' && (k === 0 || /[\s;({]/.test(src[k - 1]))) {
      const e = src.indexOf('\n', k)
      k = e < 0 ? src.length : e
      continue
    }
    if (c === open) depth++
    else if (c === close) {
      depth--
      if (depth === 0) return k + 1
    }
  }
  return -1
}

/** End index (exclusive) of a single-quoted string starting at i; -1 if unterminated. `''` is an escaped quote. */
function skipSingle(src: string, i: number): number {
  for (let k = i + 1; k < src.length; k++) {
    if (SQ.has(src[k])) {
      if (SQ.has(src[k + 1] ?? '')) {
        k++
        continue
      }
      return k + 1
    }
  }
  return -1
}

/** End index (exclusive) of a double-quoted string starting at i; -1 if unterminated. */
function skipDouble(src: string, i: number): number {
  for (let k = i + 1; k < src.length; k++) {
    const c = src[k]
    if (c === '`') {
      k++
      continue
    }
    if (c === '$' && src[k + 1] === '(') {
      const e = matchBracket(src, k + 1)
      if (e < 0) return -1
      k = e - 1
      continue
    }
    if (DQ.has(c)) {
      if (DQ.has(src[k + 1] ?? '')) {
        k++
        continue
      }
      return k + 1
    }
  }
  return -1
}

/** Here-string `@'…'@` / `@"…"@` starting at i (the `@`); returns end index or -1. */
function skipHereString(src: string, i: number): number {
  const q = src[i + 1]
  const nl = src.indexOf('\n', i)
  if (nl < 0) return -1
  const re = q === "'" ? /\r?\n'@/g : /\r?\n"@/g
  re.lastIndex = nl
  const m = re.exec(src)
  return m ? m.index + m[0].length : -1
}

function split(src: string): { statements: Statement[]; parseError: boolean } {
  const statements: Statement[] = []
  let stages: Stage[] = []
  let cur = ''
  let parseError = false
  const endStage = () => {
    stages.push({ raw: cur.trim() })
    cur = ''
  }
  const endStatement = () => {
    endStage()
    const kept = stages.filter((s) => s.raw !== '')
    if (kept.length > 0) statements.push({ stages: kept })
    stages = []
  }
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (c === '`') {
      if (src[i + 1] === '\n') {
        i += 2
        continue
      }
      if (src[i + 1] === '\r' && src[i + 2] === '\n') {
        i += 3
        continue
      }
      cur += c + (src[i + 1] ?? '')
      i += 2
      continue
    }
    if (c === '<' && src[i + 1] === '#') {
      const e = src.indexOf('#>', i + 2)
      if (e < 0) {
        parseError = true
        break
      }
      i = e + 2
      continue
    }
    if (c === '#' && (cur === '' || /\s$/.test(cur))) {
      const e = src.indexOf('\n', i)
      i = e < 0 ? src.length : e
      continue
    }
    if (c === '@' && (SQ.has(src[i + 1] ?? '') || DQ.has(src[i + 1] ?? '')) && /^[ \t]*\r?\n/.test(src.slice(i + 2))) {
      const e = skipHereString(src, i)
      if (e < 0) {
        parseError = true
        break
      }
      cur += src.slice(i, e)
      i = e
      continue
    }
    if (SQ.has(c) || DQ.has(c)) {
      const e = SQ.has(c) ? skipSingle(src, i) : skipDouble(src, i)
      if (e < 0) {
        parseError = true
        break
      }
      cur += src.slice(i, e)
      i = e
      continue
    }
    if (c === '(' || c === '{' || c === '[') {
      const e = matchBracket(src, i)
      if (e < 0) {
        parseError = true
        break
      }
      cur += src.slice(i, e)
      i = e
      continue
    }
    if (c === ')' || c === '}' || c === ']') {
      parseError = true
      break
    }
    if (c === '<') {
      // Reserved for future use in PowerShell: a parse error, nothing runs.
      parseError = true
      break
    }
    if (c === '\n' || c === ';' || (c === '\r' && src[i + 1] === '\n')) {
      endStatement()
      i += c === '\r' ? 2 : 1
      continue
    }
    if ((c === '&' && src[i + 1] === '&') || (c === '|' && src[i + 1] === '|')) {
      endStatement()
      i += 2
      continue
    }
    if (c === '|') {
      endStage()
      i++
      continue
    }
    if (c === '&' && !/[>]$/.test(cur) && cur.trim() !== '' && /^\s*(?:$|[;\n])/.test(src.slice(i + 1))) {
      // Trailing `&` = background job (PowerShell 7).
      endStatement()
      i++
      continue
    }
    cur += c
    i++
  }
  endStatement()
  return { statements, parseError }
}

// ── level 2: tokens of one stage ──────────────────────────────────────────

type TokKind = 'word' | 'param' | 'call' | 'redirect' | 'group' | 'block' | 'type'
interface Tok {
  kind: TokKind
  /** Value with quotes removed; null when it cannot be known statically. */
  value: string | null
  raw: string
  /** Unquoted wildcard characters were present (PowerShell -Path wildcard semantics). */
  glob?: boolean
  /** Contents of (…) / $(…) / @(…) / {…}. */
  inner?: string
  /** For `param` tokens written `-Name:value`. */
  attached?: string | null
  /** Where an unknown value (null) comes from. */
  origin?: WordOrigin
}

/** Built-in locations mapped to the bash-shaped spelling isRiskyTarget()/isSensitivePath() understand. */
const KNOWN_VARS: Record<string, string> = {
  home: '~',
  'env:userprofile': '~',
  'env:homepath': '~',
  'env:systemroot': 'C:/Windows',
  'env:windir': 'C:/Windows',
  'env:programfiles': 'C:/Program Files',
  'env:programfiles(x86)': 'C:/Program Files (x86)',
  'env:systemdrive': 'C:',
  'env:appdata': '~/AppData/Roaming',
  'env:localappdata': '~/AppData/Local',
  pshome: 'C:/Windows/System32/WindowsPowerShell/v1.0',
  profile: '~/Documents/PowerShell/Microsoft.PowerShell_profile.ps1',
  true: 'True',
  false: 'False',
  null: '',
}

type Vars = Map<string, string | null>

interface NestedText {
  text: string
  dir: string | null | undefined
  /** How often the line had moved here, for a block `{…}`: it may run later, somewhere else. */
  moves?: number
}

const MOVE_RE = /(?<![\w$-])(?:cd|chdir|sl|set-location|push-location|pushd|pop-location|popd)(?![\w-])[ \t]*([^\s;|&(){}]*)/gi
/** Keeps a program that is part of this one, and follows the folder it moves to. */
function nest(ctx: Ctx, text: string, isBlock = false): void {
  const moves = [...text.matchAll(MOVE_RE)]
  if (moves.length > 0) ctx.moves++
  ctx.nested.push({ text, dir: ctx.dir, moves: isBlock ? ctx.moves : undefined })
  if (moves.length === 0) return
  const target = moves.length === 1 && !/^p/i.test(moves[0][0]) && /^[\w./\\~-]+$/.test(moves[0][1]) && !moves[0][1].startsWith('-') ? normalizePsPath(moves[0][1]) : null
  ctx.dir = target === null ? null : ctx.dir === undefined ? target : joinDir(ctx.dir, target)
  ctx.cwdChanged = true
}

interface Ctx {
  vars: Vars
  depth: number
  /** The text being analyzed. */
  source: string
  dynamic: DynamicFinding[]
  /** Programs inside this one, with the folder the line was in there. */
  nested: NestedText[]
  /** Command text to analyze with the BASH analyzer (wsl / bash -c inside PowerShell). */
  nestedBash: NestedText[]
  parseError: boolean
  /** Set-Alias / New-Alias seen earlier in this command. */
  aliases: Map<string, string>
  /** Set-Location / cd seen earlier: wildcards are no longer expanded (we cannot list the new folder). */
  cwdChanged: boolean
  moves: number
  /** Where that cd moved to; null = not fixed text, or more than one. */
  dir?: string | null
}

/** A variable set earlier on the line to something unknown holds another command's output; any other unknown one is a plain variable. */
function varOrigin(name: string, ctx: Ctx): WordOrigin {
  return ctx.vars.has(name.toLowerCase()) ? 'substitution' : 'variable'
}

const ORIGIN_ORDER: WordOrigin[] = ['fixed', 'temp-path', 'temp-child', 'repo-root', 'project-files', 'tool-prefix', 'agent-env', 'branch-name', 'variable', 'substitution', 'home-files', 'secret-files']

/** The stricter of two origins. */
function worse(a: WordOrigin, b: WordOrigin): WordOrigin {
  return ORIGIN_ORDER.indexOf(b) > ORIGIN_ORDER.indexOf(a) ? b : a
}

/** What a `$(…)` prints, told from the bash reading of it (`mktemp`, `git ls-files` … are the same programs in Git Bash). */
const outputOrigin = (inner: string, ctx: Ctx): WordOrigin => outputOriginOf(inner, ctx.source, ctx.depth)
/** What is known about an output holds only when it is the whole word. */
const wholeWord = (origin: WordOrigin, text: string): WordOrigin => (WHOLE_WORD_ORIGINS.has(origin) && text !== '$(…)' ? 'substitution' : origin)

/** Methods that only reformat a value: `(Get-Date).ToString('yyyyMMdd')`. Any other call on `( … )` can run or write anything. */
const VALUE_METHODS = new Set(['tostring', 'trim', 'trimstart', 'trimend', 'split', 'replace', 'substring', 'tolower', 'toupper', 'startswith', 'endswith', 'contains', 'indexof', 'padleft', 'padright', 'adddays', 'addhours', 'addminutes', 'addmonths', 'addyears', 'touniversaltime', 'tolocaltime', 'gettype', 'equals', 'compareto'])

function varValue(name: string, ctx: Ctx): string | null {
  const key = name.toLowerCase()
  if (ctx.vars.has(key)) return ctx.vars.get(key) ?? null
  if (key in KNOWN_VARS) return KNOWN_VARS[key]
  return null
}

const SPECIAL_ESCAPES: Record<string, string> = { '0': '\0', a: '\x07', b: '\b', e: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' }

/** Reads `$name`, `${name}`, `$env:NAME`, `$script:x` at src[i] (src[i] === '$'). Returns [name, end] or null. */
function readVar(src: string, i: number): [string, number] | null {
  if (src[i + 1] === '{') {
    const e = src.indexOf('}', i + 2)
    if (e < 0) return null
    return [src.slice(i + 2, e), e + 1]
  }
  const m = /^\$((?:[A-Za-z]+:)?[A-Za-z0-9_?]+(?:\([^)]*\))?|[$?^_])/.exec(src.slice(i))
  return m ? [m[1], i + m[0].length] : null
}

/**
 * Expands the body of a double-quoted string. `$(…)` is a subexpression: its
 * code is analyzed (nested) and its value is unknown. Unknown variables make
 * the value unknown, except that known locations ($HOME, $env:USERPROFILE…)
 * are spelled out so path rules still see them.
 */
function expandDouble(body: string, ctx: Ctx): { value: string; known: boolean; origin: WordOrigin } {
  let out = ''
  let known = true
  let origin: WordOrigin = 'fixed'
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (c === '`') {
      const n = body[i + 1] ?? ''
      out += SPECIAL_ESCAPES[n] ?? n
      i++
      continue
    }
    if (DQ.has(c) && DQ.has(body[i + 1] ?? '')) {
      out += '"'
      i++
      continue
    }
    if (c === '$' && body[i + 1] === '(') {
      const e = matchBracket(body, i + 1)
      if (e < 0) {
        ctx.parseError = true
        return { value: out, known: false, origin: 'substitution' }
      }
      ctx.dynamic.push({ kind: 'command-substitution' })
      nest(ctx, body.slice(i + 2, e - 1))
      out += '$(…)'
      known = false
      origin = worse(origin, outputOrigin(body.slice(i + 2, e - 1), ctx))
      i = e - 1
      continue
    }
    if (c === '$') {
      const v = readVar(body, i)
      if (v) {
        const val = varValue(v[0], ctx)
        if (val === null) {
          known = false
          origin = worse(origin, varOrigin(v[0], ctx))
          out += '$' + v[0]
        } else out += val
        i = v[1] - 1
        continue
      }
    }
    out += c
  }
  return { value: out, known, origin: wholeWord(origin, out) }
}

function evalStaticExpr(text: string, ctx: Ctx): string | null {
  // Literal strings and known variables joined with `+` — the only
  // expression form resolved statically. Anything else is unknown.
  const parts: string[] = []
  let i = 0
  const s = text.trim()
  if (s === '') return null
  let expectOperand = true
  while (i < s.length) {
    const c = s[i]
    if (/\s/.test(c)) {
      i++
      continue
    }
    if (expectOperand) {
      if (SQ.has(c)) {
        const e = skipSingle(s, i)
        if (e < 0) return null
        parts.push(s.slice(i + 1, e - 1).replace(/''/g, "'"))
      } else if (DQ.has(c)) {
        const e = skipDouble(s, i)
        if (e < 0) return null
        const d = expandDouble(s.slice(i + 1, e - 1), ctx)
        if (!d.known) return null
        parts.push(d.value)
      } else if (c === '$') {
        const v = readVar(s, i)
        if (!v) return null
        const val = varValue(v[0], ctx)
        if (val === null) return null
        parts.push(val)
        i = v[1]
        expectOperand = false
        continue
      } else if (c === '(') {
        const e = matchBracket(s, i)
        if (e < 0) return null
        const inner = evalStaticExpr(s.slice(i + 1, e - 1), ctx)
        if (inner === null) return null
        parts.push(inner)
        i = e
        expectOperand = false
        continue
      } else return null
      i = SQ.has(c) ? skipSingle(s, i) : skipDouble(s, i)
      expectOperand = false
      continue
    }
    if (c === '+') {
      i++
      expectOperand = true
      continue
    }
    return null
  }
  return expectOperand ? null : parts.join('')
}

const SIMPLE_EXPR_RE = /^\s*(?:[0-9.]+|\$[\w:]+(?:\.\w+)*|'[^']*'|"[^"$`]*"|\s|[+\-*/,]|-(?:eq|ne|gt|lt|ge|le|and|or|not|like|match))*\s*$/i

function tokenize(raw: string, ctx: Ctx): Tok[] {
  const toks: Tok[] = []
  let i = 0
  const s = raw
  while (i < s.length) {
    const c = s[i]
    if (/\s/.test(c)) {
      i++
      continue
    }
    // Call operator at the start of a stage.
    if (toks.length === 0 && (c === '&' || c === '.') && /\s|['"$({\u2018\u2019\u201C\u201D]/.test(s[i + 1] ?? '')) {
      toks.push({ kind: 'call', value: c, raw: c })
      i++
      continue
    }
    // Redirections: >, >>, 2>, 2>>, *>, 2>&1, 3>&1 …
    const red = /^(?:[1-6*])?>>?(?:&[12])?/.exec(s.slice(i))
    if (red && (c === '>' || /[1-6*]/.test(c)) && s.slice(i, i + red[0].length).includes('>')) {
      i += red[0].length
      if (red[0].includes('&')) continue
      while (/\s/.test(s[i] ?? '')) i++
      const start = i
      const w = readWord(s, i, ctx)
      i = w.end
      toks.push({ kind: 'redirect', value: w.value, raw: red[0] + ' ' + s.slice(start, i) })
      continue
    }
    if (c === '(' || (c === '$' && s[i + 1] === '(') || (c === '@' && s[i + 1] === '(')) {
      const open = c === '(' ? i : i + 1
      const e = matchBracket(s, open)
      if (e < 0) {
        ctx.parseError = true
        return toks
      }
      const inner = s.slice(open + 1, e - 1)
      const value = c === '(' ? evalStaticExpr(inner, ctx) : null
      if (value === null) {
        if (c !== '(' || !SIMPLE_EXPR_RE.test(inner)) {
          ctx.dynamic.push({ kind: 'command-substitution' })
          nest(ctx, inner)
        }
      }
      // A member access / method call right after the group: (New-Object X).Method(…)
      let end = e
      const mem = /^(?:\.[A-Za-z_]\w*(?:\((?:[^()]|\([^()]*\))*\))?)+/.exec(s.slice(end))
      if (mem) {
        end += mem[0].length
        for (const m of mem[0].matchAll(/\.([A-Za-z_]\w*)\(/g)) if (!VALUE_METHODS.has(m[1].toLowerCase())) ctx.dynamic.push({ kind: 'method-call' })
      }
      toks.push({ kind: 'group', value: mem ? null : value, raw: s.slice(i, end), inner, origin: c === '(' && !mem && SIMPLE_EXPR_RE.test(inner) ? 'variable' : mem ? wholeWord(outputOrigin(inner, ctx), '') : outputOrigin(inner, ctx) })
      i = end
      continue
    }
    if (c === '{') {
      const e = matchBracket(s, i)
      if (e < 0) {
        ctx.parseError = true
        return toks
      }
      const inner = s.slice(i + 1, e - 1)
      nest(ctx, inner, true)
      toks.push({ kind: 'block', value: null, raw: s.slice(i, e), inner })
      i = e
      continue
    }
    if (c === '[' && (toks.length === 0 || /[=(,+]\s*$/.test(s.slice(0, i)))) {
      const e = matchBracket(s, i)
      if (e < 0) {
        ctx.parseError = true
        return toks
      }
      let end = e
      const mem = /^(?:::|\.)[A-Za-z_]\w*(?:\((?:[^()]|\([^()]*\))*\))?(?:\.[A-Za-z_]\w*(?:\((?:[^()]|\([^()]*\))*\))?)*/.exec(s.slice(end))
      if (mem) end += mem[0].length
      toks.push({ kind: 'type', value: null, raw: s.slice(i, end), inner: s.slice(i + 1, e - 1) })
      i = end
      continue
    }
    if (c === '-' && /[A-Za-z]/.test(s[i + 1] ?? '') && (toks.length > 0 || false)) {
      const m = /^-([A-Za-z][\w-]*)(:)?/.exec(s.slice(i))!
      i += m[0].length
      let attached: string | null | undefined
      let origin: WordOrigin | undefined
      if (m[2]) {
        const w = readWord(s, i, ctx)
        attached = w.value
        origin = w.origin
        i = w.end
      }
      toks.push({ kind: 'param', value: m[1], raw: m[0], attached, origin })
      continue
    }
    const start = i
    const w = readWord(s, i, ctx)
    i = w.end
    if (i === start) {
      i++
      continue
    }
    toks.push({ kind: 'word', value: w.value, raw: s.slice(start, i), glob: w.glob, origin: w.origin })
  }
  return toks
}

/** One argument-mode word: barewords, quoted parts, variables and backtick escapes concatenated. */
function readWord(s: string, i: number, ctx: Ctx): { value: string | null; end: number; glob: boolean; origin: WordOrigin } {
  let out = ''
  let known = true
  let origin: WordOrigin = 'fixed'
  let glob = false
  while (i < s.length) {
    const c = s[i]
    if (/\s/.test(c) || c === '|' || c === ';') break
    if (c === '`') {
      out += s[i + 1] ?? ''
      i += 2
      continue
    }
    if (SQ.has(c)) {
      const e = skipSingle(s, i)
      if (e < 0) {
        ctx.parseError = true
        return { value: null, end: s.length, glob, origin: 'substitution' }
      }
      out += s.slice(i + 1, e - 1).replace(/['\u2018\u2019\u201A\u201B]{2}/g, "'")
      i = e
      continue
    }
    if (DQ.has(c)) {
      const e = skipDouble(s, i)
      if (e < 0) {
        ctx.parseError = true
        return { value: null, end: s.length, glob, origin: 'substitution' }
      }
      const d = expandDouble(s.slice(i + 1, e - 1), ctx)
      out += d.value
      known &&= d.known
      origin = worse(origin, d.origin)
      i = e
      continue
    }
    if (c === '$' && s[i + 1] === '(') {
      const e = matchBracket(s, i + 1)
      if (e < 0) {
        ctx.parseError = true
        return { value: null, end: s.length, glob, origin: 'substitution' }
      }
      ctx.dynamic.push({ kind: 'command-substitution' })
      nest(ctx, s.slice(i + 2, e - 1))
      out += '$(…)'
      known = false
      origin = worse(origin, outputOrigin(s.slice(i + 2, e - 1), ctx))
      i = e
      continue
    }
    if (c === '$') {
      const v = readVar(s, i)
      if (v) {
        const val = varValue(v[0], ctx)
        if (val === null) {
          known = false
          origin = worse(origin, varOrigin(v[0], ctx))
          out += '$' + v[0]
        } else out += val
        i = v[1]
        // Member access on a variable ($x.Name) — value unknown.
        const mem = /^(?:\.[A-Za-z_]\w*(?:\((?:[^()]|\([^()]*\))*\))?)+/.exec(s.slice(i))
        if (mem) {
          known = false
          origin = worse(origin, 'variable')
          out += mem[0]
          i += mem[0].length
        }
        continue
      }
    }
    if (c === '(' || c === '{') break
    if (c === '*' || c === '?' || c === '[') glob = true
    out += c
    i++
  }
  return { value: known ? out : null, end: i, glob, origin: wholeWord(origin, out) }
}

// ── level 3: interpret ────────────────────────────────────────────────────

interface CmdletSpec {
  canon: string
  /** Parameter names (lower-case, full). Switches take no value. */
  switches: string[]
  valued: string[]
  /** Positional parameter names, in order. */
  positional: string[]
}

const COMMON_SWITCHES = ['verbose', 'debug', 'whatif', 'confirm', 'passthru', 'force']
const COMMON_VALUED = ['erroraction', 'warningaction', 'informationaction', 'errorvariable', 'warningvariable', 'outvariable', 'outbuffer', 'pipelinevariable', 'informationvariable', 'progressaction']

const SPECS: Array<[string[], CmdletSpec]> = [
  [['remove-item', 'rm', 'del', 'ri', 'rd', 'erase', 'rmdir'], { canon: 'rm', switches: ['recurse'], valued: ['path', 'literalpath', 'filter', 'include', 'exclude', 'credential', 'stream'], positional: ['path'] }],
  [['get-content', 'gc', 'cat', 'type'], { canon: 'cat', switches: ['raw', 'wait', 'asbytestream'], valued: ['path', 'literalpath', 'totalcount', 'head', 'first', 'tail', 'last', 'readcount', 'delimiter', 'encoding', 'filter', 'include', 'exclude', 'stream'], positional: ['path'] }],
  [['select-string', 'sls'], { canon: 'cat', switches: ['simplematch', 'casesensitive', 'quiet', 'list', 'notmatch', 'allmatches', 'raw', 'noemphasis'], valued: ['pattern', 'path', 'literalpath', 'inputobject', 'context', 'encoding', 'include', 'exclude'], positional: ['pattern', 'path'] }],
  [['set-content', 'sc', 'add-content', 'ac'], { canon: 'tee', switches: ['nonewline', 'asbytestream'], valued: ['path', 'literalpath', 'value', 'encoding', 'filter', 'include', 'exclude', 'stream'], positional: ['path', 'value'] }],
  [['out-file'], { canon: 'tee', switches: ['append', 'noclobber', 'nonewline'], valued: ['filepath', 'literalpath', 'encoding', 'inputobject', 'width'], positional: ['filepath'] }],
  [['clear-content', 'clc'], { canon: 'truncate', switches: [], valued: ['path', 'literalpath', 'filter', 'include', 'exclude', 'stream'], positional: ['path'] }],
  [['copy-item', 'cp', 'copy', 'cpi'], { canon: 'cp', switches: ['recurse', 'container'], valued: ['path', 'literalpath', 'destination', 'filter', 'include', 'exclude', 'tosession', 'fromsession'], positional: ['path', 'destination'] }],
  [['move-item', 'mv', 'move', 'mi'], { canon: 'mv', switches: [], valued: ['path', 'literalpath', 'destination', 'filter', 'include', 'exclude'], positional: ['path', 'destination'] }],
  [['invoke-webrequest', 'iwr', 'curl', 'wget', 'invoke-restmethod', 'irm'], { canon: 'curl', switches: ['usebasicparsing', 'usedefaultcredentials', 'skipcertificatecheck'], valued: ['uri', 'method', 'body', 'outfile', 'infile', 'headers', 'contenttype', 'source', 'destination'], positional: ['uri'] }],
  [['start-bitstransfer'], { canon: 'curl', switches: ['asynchronous', 'dynamic', 'suspended'], valued: ['source', 'destination', 'transfertype', 'credential', 'description', 'displayname', 'priority', 'proxyusage', 'proxylist'], positional: ['source', 'destination'] }],
  [['invoke-expression', 'iex'], { canon: 'eval', switches: [], valued: ['command'], positional: ['command'] }],
  [['start-process', 'saps', 'start'], { canon: 'start-process', switches: ['wait', 'nonewwindow', 'usenewenvironment', 'loaduserprofile'], valued: ['filepath', 'argumentlist', 'verb', 'workingdirectory', 'windowstyle', 'credential', 'redirectstandardinput', 'redirectstandardoutput', 'redirectstandarderror'], positional: ['filepath', 'argumentlist'] }],
  [['get-childitem', 'gci', 'ls', 'dir'], { canon: 'ls', switches: ['recurse', 'name', 'directory', 'file', 'hidden', 'system', 'readonly', 'followsymlink'], valued: ['path', 'literalpath', 'filter', 'include', 'exclude', 'depth', 'attributes'], positional: ['path', 'filter'] }],
  [['format-volume', 'clear-disk', 'initialize-disk', 'remove-partition'], { canon: 'wipefs', switches: [], valued: [], positional: [] }],
  [['invoke-command', 'icm'], { canon: 'invoke-command', switches: [], valued: ['scriptblock', 'filepath', 'computername', 'argumentlist', 'session', 'credential'], positional: ['scriptblock'] }],
]
const SPEC_BY_NAME = new Map<string, CmdletSpec>()
for (const [names, spec] of SPECS) for (const n of names) SPEC_BY_NAME.set(n, spec)

const DOTNET_READ = /^(?:ReadAllText|ReadAllLines|ReadAllBytes|ReadLines|OpenRead|OpenText|Open)$/i
const DOTNET_WRITE = /^(?:WriteAllText|WriteAllLines|WriteAllBytes|AppendAllText|AppendAllLines|Create|CreateText|AppendText|OpenWrite)$/i
const EVAL_RE = /\[\s*(?:System\.)?Management\.Automation\.ScriptBlock\s*\]::Create|\[\s*scriptblock\s*\]::Create|\.InvokeScript\s*\(|\$ExecutionContext\b|\bAdd-Type\b|\[\s*(?:System\.)?Reflection\.Assembly\s*\]::Load|\.Invoke\s*\(/i

/** PowerShell path spelling → the bash-shaped path the shared rules match on. */
export function normalizePsPath(p: string): string {
  let v = p.trim()
  const provider = /^(?:Microsoft\.PowerShell\.Core\\)?FileSystem::/i.exec(v)
  if (provider) v = v.slice(provider[0].length)
  v = v.replace(/\\/g, '/')
  if (/^[A-Za-z]:$/.test(v)) v += '/'
  return v
}

function bindParams(spec: CmdletSpec | undefined, args: Tok[]): { named: Map<string, Array<string | null>>; switches: Set<string>; positional: Array<string | null>; unknown: boolean } {
  const named = new Map<string, Array<string | null>>()
  const switches = new Set<string>()
  const positional: Array<string | null> = []
  let unknown = false
  const all = spec ? [...spec.switches, ...COMMON_SWITCHES, ...spec.valued, ...COMMON_VALUED] : []
  const isSwitch = (n: string) => !!spec && [...spec.switches, ...COMMON_SWITCHES].includes(n)
  for (let k = 0; k < args.length; k++) {
    const t = args[k]
    if (t.kind === 'param') {
      const given = (t.value ?? '').toLowerCase()
      const matches = all.filter((n) => n.startsWith(given))
      const name = matches.includes(given) ? given : matches.length === 1 ? matches[0] : given
      if (isSwitch(name)) {
        if (t.attached === undefined || /^(?:\$?true|1)$/i.test(t.attached ?? '')) switches.add(name)
        continue
      }
      let val: string | null
      if (t.attached !== undefined) val = t.attached
      else {
        const nx = args[k + 1]
        k++
        val = nx ? nx.value : null
        if (nx && nx.kind === 'block') unknown = true
      }
      const list = named.get(name) ?? []
      for (const part of splitArray(val)) list.push(part)
      named.set(name, list)
      continue
    }
    if (t.kind === 'redirect') continue
    for (const part of splitArray(t.value)) positional.push(part)
  }
  return { named, switches, positional, unknown }
}

function splitArray(v: string | null): Array<string | null> {
  if (v === null) return [null]
  return v.split(',').map((x) => x.trim()).filter((x) => x !== '')
}

interface Interp {
  /** normalized[k] without the words that are only data, for the entries that have some. */
  withoutData: Map<number, string>
  data: string[]
  commands: ShellCommand[]
  inlineCode: InlineCode[]
  redirectWrites: string[]
  /** The same, each with the folder the line was in. */
  fileWrites: FileWrite[]
  normalized: string[]
}

/** `.\\gradlew.bat publish`, `../bin/x.exe a`: a program, not a number like `.5` (2026-12-29). */
const PROGRAM_PATH_RE = /^\.{1,2}[\\/]/

function recordWrites(toks: Tok[], ctx: Ctx, out: Interp): void {
  for (const t of toks) {
    if (t.kind !== 'redirect' || !t.value) continue
    const to = normalizePsPath(t.value)
    out.redirectWrites.push(to)
    out.fileWrites.push({ path: to, dir: ctx.dir })
  }
}

function decodeEncodedCommand(b64: string | null, ctx: Ctx): string | null {
  if (!b64 || !/^[A-Za-z0-9+/=]+$/.test(b64)) return null
  try {
    const text = Buffer.from(b64, 'base64').toString('utf16le')
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u0008\u000e-\u001f\ufffd]/.test(text)) return null
    return text
  } catch {
    ctx.dynamic.push({ kind: 'unparseable' })
    return null
  }
}

function argStrings(args: Tok[]): string[] {
  // `"s/VERSION/$(…)/"`: the fixed beginning stays visible in front of the unknown part.
  const unknown = (t: Tok) => (t.kind === 'word' ? /^"?([^$`"'(){}]+)[$`]/.exec(t.raw)?.[1] ?? '' : '') + '$?'
  return args.filter((t) => t.kind !== 'redirect').map((t) => (t.kind === 'param' ? t.raw + (t.attached ? t.attached : '') : t.value ?? unknown(t)))
}

/** Where each word of argStrings(args) comes from. A `{ … }` block is code that was analyzed, not an unknown value. */
function argOrigins(args: Tok[]): WordOrigin[] {
  return args.filter((t) => t.kind !== 'redirect').map((t) => {
    if (t.kind === 'param') return t.attached === null ? t.origin ?? 'variable' : 'fixed'
    return t.value === null && t.kind !== 'block' && t.kind !== 'type' ? t.origin ?? 'variable' : 'fixed'
  })
}

/** The unknown arguments of a cmdlet, leaving out the values of the given parameters. */
function unknownTokens(args: Tok[], except: RegExp = /^$/): Array<{ token: Tok; origin: WordOrigin }> {
  const list = args.filter((t) => t.kind !== 'redirect')
  return argOrigins(args).flatMap((origin, k) => {
    const param = list[k].kind === 'param' ? list[k] : list[k - 1]?.kind === 'param' && list[k - 1].attached === undefined ? list[k - 1] : undefined
    return origin !== 'fixed' && !(param && except.test(param.value ?? '')) ? [{ token: list[k], origin }] : []
  })
}
const unknownArgs = (args: Tok[], except?: RegExp): WordOrigin[] => unknownTokens(args, except).map((u) => u.origin)

/** `"$proj\obj"`, `$root\bin\Debug`, `(Join-Path $root 'obj')` → `$proj/obj`: the folder is not known, its name is. Anything else: `$?`. */
function underVariable(raw: string): string {
  const m = /^(?:"\$(\w+)((?:[\\/][\w.-]+)+)"|\$(\w+)((?:[\\/][\w.-]+)+)|\(\s*Join-Path\s+(?:-Path\s+)?\$(\w+)\s+(?:-ChildPath\s+)?(?:'([\w.\\/-]+)'|"([\w.\\/-]+)"|([\w.\\/]+))\s*\))$/i.exec(raw)
  if (!m) return '$?'
  return '$' + (m[1] ?? m[3] ?? m[5]) + '/' + (m[2] ?? m[4] ?? m[6] ?? m[7] ?? m[8]).replace(/\\/g, '/').replace(/^\/+/, '')
}

/** Handles a resolved command name + its argument tokens; pushes canonical commands. */
function interpretCommand(nameWord: string, args: Tok[], pipelineIndex: number, before: ShellCommand[], ctx: Ctx, out: Interp, opts: AnalyzeOptions): void {
  const prevStage = before[before.length - 1]
  const name = commandBasename(nameWord)
  const spec = SPEC_BY_NAME.get(name)
  const b = bindParams(spec, args)
  const get = (p: string): Array<string | null> => b.named.get(p) ?? []
  const pos = (n: string): Array<string | null> => {
    if (!spec) return []
    const idx = spec.positional.indexOf(n)
    if (idx < 0) return []
    // Path-like first positional takes the rest only when it is the last positional.
    if (idx === spec.positional.length - 1) return b.positional.slice(idx)
    return b.positional.slice(idx, idx + 1)
  }
  const values = (...names: string[]) => names.flatMap((n) => [...get(n), ...pos(n)])
  /** See ShellCommand.wild. */
  const wild = new Set<string>()
  const paths = (names: string[], wildcard: boolean) =>
    values(...names)
      .filter((v): v is string => v !== null)
      .flatMap((v) => {
        const n = normalizePsPath(v)
        const ex = wildcard && /[*?[]/.test(v) && opts.expandGlob && !ctx.cwdChanged ? opts.expandGlob(n) : null
        if (ex && ex.length > 0) return [n, ...ex.filter((x) => x !== n)]
        if (wildcard && /[*?[]/.test(v)) wild.add(n)
        return [n]
      })
  /** Unknown words that name login files or the contents of the home folder (`Get-Content $(ls -a | grep env)`). */
  const listed = (): WordOrigin[] => unknownArgs(args).filter((o) => o === 'secret-files' || o === 'home-files')
  /** `-WhatIf`, `-wi`, `-WhatIf:$true`: a cmdlet that knows it does nothing, and any other refuses to start. A program or a script may take no notice. */
  const whatIf =
    (spec ? ['rm', 'cp', 'mv', 'tee', 'truncate', 'wipefs'].includes(spec.canon) : /^[a-z]+-[a-z]\w+$/.test(name) && !/\.\w+$/.test(nameWord)) &&
    args.some((t) => t.kind === 'param' && /^(?:wi|wh|wha|what|whati|whatif)$/i.test(t.value ?? '') && (t.attached === undefined || /^(?:\$?true|1)$/i.test(t.attached ?? '')))
  const push = (cname: string, argv: string[], origins: WordOrigin[] = [], argsFromStdin = false) => {
    const cmd: ShellCommand = { name: cname, argv: [cname, ...argv], pipelineIndex }
    if (cname !== name) cmd.cmdlet = true
    if (whatIf) cmd.whatIf = true
    if (origins.some((o) => o !== 'fixed')) cmd.origins = ['fixed', ...origins]
    if (argsFromStdin) {
      cmd.argsFromStdin = true
      cmd.feed = listingOf(before)
    }
    if (ctx.dir !== undefined) cmd.dir = ctx.dir
    const wildAt = cmd.argv.flatMap((w, k) => (k > 0 && wild.has(w) ? [k] : []))
    if (wildAt.length > 0) cmd.wild = wildAt
    // `$env:CODEX_HOME = 'C:\x'; codex exec …`. PowerShell does not tell upper case from lower case here.
    for (const [k, v] of ctx.vars) {
      const variable = k.startsWith('env:') ? k.slice(4).toUpperCase() : ''
      if (AGENT_VARIABLE_RE.test(variable) || ENVIRONMENT_VARIABLE_RE.test(variable) || TOOL_VARIABLE_RE.test(variable)) (cmd.places ??= {})[variable] = v ?? '$' + variable
    }
    out.commands.push(cmd)
    out.normalized.push([cname, ...argv].join(' '))
  }

  // Native shells / interpreters reached from PowerShell.
  if (name === 'powershell' || name === 'pwsh') {
    const raw = argStrings(args)
    if (pipelineIndex > 0 && raw.length > 0 && readsProgram(name, raw)) ctx.dynamic.push({ kind: 'pipe-to-interpreter' })
    for (let k = 0; k < args.length; k++) {
      const t = args[k]
      if (t.kind !== 'param') continue
      const p = (t.value ?? '').toLowerCase()
      if (/^(?:e|ec|en|enc|enco|encod|encode|encoded|encodedc|encodedco|encodedcom|encodedcomm|encodedcomma|encodedcomman|encodedcommand)$/.test(p)) {
        ctx.dynamic.push({ kind: 'encoded-command' })
        const decoded = decodeEncodedCommand(t.attached ?? args[k + 1]?.value ?? null, ctx)
        if (decoded === null) ctx.dynamic.push({ kind: 'unparseable' })
        else ctx.nested.push({ text: decoded, dir: ctx.dir })
        push(name, raw)
        return
      }
      if (/^(?:c|co|com|comm|comma|comman|command)$/.test(p)) {
        const rest = args.slice(k + 1)
        if (rest.length === 1 && rest[0].kind === 'block') {
          push(name, raw)
          return
        }
        const text = rest.map((r) => (r.kind === 'param' ? r.raw : r.value)).join(' ')
        if (rest.some((r) => r.value === null && r.kind !== 'param')) ctx.dynamic.push({ kind: 'interpreter-string-dynamic' })
        else ctx.nested.push({ text, dir: ctx.dir })
        push(name, raw)
        return
      }
      if (/^(?:f|fi|fil|file)$/.test(p)) {
        push(name, raw)
        return
      }
    }
    // No -Command: powershell.exe treats the rest as a command.
    const rest = args.filter((t) => t.kind !== 'param')
    if (rest.length > 0) {
      if (rest.some((r) => r.value === null)) ctx.dynamic.push({ kind: 'interpreter-string-dynamic' })
      else ctx.nested.push({ text: rest.map((r) => r.value).join(' '), dir: ctx.dir })
    } else if (pipelineIndex > 0) ctx.dynamic.push({ kind: 'pipe-to-interpreter' })
    push(name, raw)
    return
  }
  if (name === 'cmd') {
    const raw = argStrings(args)
    const ci = raw.findIndex((a) => /^\/[ckCK]$/.test(a))
    if (ci >= 0) {
      const text = raw.slice(ci + 1).join(' ')
      if (args.slice(ci + 1).some((t) => t.value === null)) ctx.dynamic.push({ kind: 'interpreter-string-dynamic' })
      // One program: `cd x && git …` works in x.
      else ctx.nested.push({ text: analyzeCmd(text, ctx).join('\n'), dir: ctx.dir })
    } else if (pipelineIndex > 0) ctx.dynamic.push({ kind: 'pipe-to-interpreter' })
    push('cmd', raw)
    return
  }
  if (name === 'wsl' || name === 'bash' || name === 'sh' || name === 'zsh') {
    const raw = argStrings(args)
    if (args.some((t) => t.value === null && t.kind !== 'param')) ctx.dynamic.push({ kind: 'interpreter-string-dynamic' })
    const quote = (a: string) => `'${a.replace(/'/g, `'\\''`)}'`
    if (name === 'wsl') {
      let k = 0
      while (k < raw.length && /^-/.test(raw[k])) k += ['-d', '--distribution', '-u', '--user', '--cd'].includes(raw[k]) ? 2 : raw[k] === '-e' || raw[k] === '--exec' || raw[k] === '--' ? 1 : 1
      if (k < raw.length) ctx.nestedBash.push({ text: raw.slice(k).map(quote).join(' '), dir: ctx.dir })
    } else ctx.nestedBash.push({ text: [name, ...raw].map(quote).join(' '), dir: ctx.dir })
    if (pipelineIndex > 0 && (name === 'wsl' ? raw.length === 0 : readsProgram(name, raw))) ctx.dynamic.push({ kind: 'pipe-to-interpreter' })
    push(name, raw)
    return
  }

  // `… | Select-String 'DROP TABLE'`: what it looks for. Its argv holds the files alone.
  if (name === 'select-string' || name === 'sls') {
    const sought = values('pattern')
    if (sought.every((v) => v !== null)) out.data.push(...(sought as string[]))
  }

  if (!spec) {
    // Unknown cmdlet / native exe: keep argv as written for the shared rules
    // (git clean -fdx, tar -C /, python -c …).
    const raw = argStrings(args)
    push(name, raw, argOrigins(args))
    const isData = dataWords(out.commands[out.commands.length - 1])
    if (isData.length > 0) {
      out.withoutData.set(out.normalized.length - 1, [name, ...raw.map((w, k) => (isData.includes(k + 1) ? 'DATA' : w))].join(' '))
      out.data.push(...isData.map((k) => raw[k - 1]))
    }

    // Inline interpreters.
    const fam = /^python[0-9.]*$/.test(name) ? 'python' : name === 'node' || name === 'nodejs' ? 'node' : name === 'perl' || name === 'ruby' ? name : null
    if (fam) {
      const programs = inlinePrograms(fam, raw)
      if (programs.length > 0) {
        const tokens = args.filter((t) => t.kind !== 'redirect')
        if (programs.some(({ at }) => tokens[at]?.value === null)) ctx.dynamic.push({ kind: 'interpreter-string-dynamic' })
        out.inlineCode.push({ interpreter: fam, code: programs.map(({ at, from }) => raw[at].slice(from)).join('\n'), by: out.commands[out.commands.length - 1] })
      } else if (pipelineIndex > 0 && readsProgram(name, raw)) ctx.dynamic.push({ kind: 'pipe-to-interpreter' })
    }
    return
  }

  switch (spec.canon) {
    case 'rm': {
      const isCmdStyle = ['del', 'erase', 'rd', 'rmdir'].includes(name)
      const raw = argStrings(args)
      const recurse = b.switches.has('recurse') || (isCmdStyle && raw.some((a) => /^\/s$/i.test(a)))
      let p = paths(['path', 'literalpath'], true).filter((x) => !/^\/[sqSQ]$/.test(x))
      if (p.length === 0 && pipelineIndex > 0 && prevStage && prevStage.name === 'ls') {
        const from = prevStage.argv.map((a, k) => ({ a, o: prevStage.origins?.[k] ?? ('fixed' as const) })).slice(1).filter((x) => !x.a.startsWith('-'))
        p = from.map((x) => x.a)
        const flags = recurse || prevStage.argv.includes('-R') ? ['-r', '-f'] : ['-f']
        const like = prevStage.nameTest && 'like' in prevStage.nameTest ? prevStage.nameTest.like : []
        // `Get-ChildItem src -Recurse -Include bin,obj | Remove-Item -Recurse`: these folders, and not `src`.
        if (areRebuildable(like) && from.every((x) => x.o === 'fixed')) {
          push('rm', [...flags, ...(p.length > 0 ? p : ['.']).flatMap((dir) => like.map((n) => `${dir}/${n}`))])
          return
        }
        push('rm', [...flags, ...(p.length > 0 ? p : ['.'])], [...flags.map(() => 'fixed' as const), ...from.map((x) => x.o)])
        return
      }
      const flags = [...(recurse ? ['-r'] : []), ...(b.switches.has('force') ? ['-f'] : [])]
      const unknown = unknownTokens(args, /^(?:e|w|inf|cr)/i)
      const words = unknown.map((u) => underVariable(u.token.raw))
      // Join-Path only puts the two together: as unknown as its variable, unless the line has filled that with something.
      const from = unknown.map((u, k) => (/^\(\s*join-path\b/i.test(u.token.raw) && words[k] !== '$?' && !ctx.vars.has(words[k].slice(1).split('/')[0].toLowerCase()) ? ('variable' as const) : u.origin))
      push('rm', [...flags, ...p, ...words], [...flags.map(() => 'fixed' as const), ...p.map(() => 'fixed' as const), ...from], p.length === 0 && unknown.length === 0 && pipelineIndex > 0)
      return
    }
    case 'cat': {
      const p = paths(['path', 'literalpath'], true)
      const extra = listed()
      const shown = p.length > 0 ? p : values('path').some((v) => v === null) ? ['$?'] : []
      push('cat', [...shown, ...extra.map(() => '$?')], [...shown.map(() => 'fixed' as const), ...extra], shown.length === 0 && extra.length === 0 && pipelineIndex > 0)
      return
    }
    case 'tee':
    case 'truncate': {
      const p = paths(['path', 'literalpath', 'filepath'], false)
      const unknown = spec.canon === 'truncate' ? unknownArgs(args, /^(?:f|i|ex|s|w|e|cr)/i) : []
      push(spec.canon, [...p, ...unknown.map(() => '$?')], [...p.map(() => 'fixed' as const), ...unknown])
      return
    }
    case 'cp':
    case 'mv': {
      const src = paths(['path', 'literalpath'], true)
      const dst = paths(['destination'], false)
      const extra = listed()
      const shown = [...(b.switches.has('recurse') ? ['-r'] : []), ...src, ...dst]
      push(spec.canon, [...shown, ...extra.map(() => '$?')], [...shown.map(() => 'fixed' as const), ...extra], src.length === 0 && extra.length === 0 && pipelineIndex > 0)
      return
    }
    case 'curl': {
      // `curl.exe`, and `curl` in PowerShell 7, is the real curl: its own options, as written.
      if (/^(?:curl|wget)(?:\.exe)?$/i.test(nameWord) && args.some((t) => t.kind === 'param' && !['uri', 'method', 'body', 'outfile', 'infile', 'headers', 'contenttype', 'usebasicparsing', 'form'].some((n) => n.startsWith((t.value ?? '').toLowerCase()) && (t.value ?? '').length > 1))) push(name, argStrings(args), argOrigins(args))
      // `-Form @{file = Get-Item x.zip}`, `-Body ([IO.File]::ReadAllBytes("x.zip"))`
      // A word in a quoted string (`'{"type":"release"}'`) is no command, unless the string has a `$(…)`.
      const outsideStrings = (r: string) => r.replace(/'[^']*'/g, "''").replace(/"[^"$]*"/g, '""')
      const given = args.flatMap((t, k) => (t.kind === 'param' && /^(?:fo|b)/i.test(t.value ?? '') ? [(args[k + 1]?.raw ?? '') + (args[k + 2]?.raw ?? '')] : [])).filter((r) => /\b(?:Get-Item|gi|Get-Content|gc|cat|type|ReadAllBytes|ReadAllText|OpenRead|ReadStream)\b/i.test(outsideStrings(r)))
      const inBody = given.flatMap((r) => r.match(/[^\s"'(){}=;,@$]+\.[A-Za-z0-9]{1,8}(?=["')\s;}]|$)/g) ?? []).map(normalizePsPath)
      // -InFile uploads a file: shown as `curl -T <file>` so the secret-read rules see the path (2026-12-20).
      const infile = values('infile').filter((v): v is string => v !== null).map(normalizePsPath)
      const urls = values('uri', 'source').filter((v): v is string => v !== null)
      const destination = values('destination').filter((v): v is string => v !== null)
      // `Start-BitsTransfer -Source app.zip -Destination https://… -TransferType Upload`
      const uploads = name === 'start-bitstransfer' && (values('transfertype').some((v) => v === null || /^upload/i.test(v)) || destination.some((d) => /^https?:/i.test(d)))
      // A call to the API of GitHub or GitLab: what it asks for matters (a repository made public).
      const api = urls.some((u) => /\bapi\.github\.com\/|\/api\/(?:v[34]|graphql)\b/i.test(u))
      const asked = api ? [...values('method').flatMap((v) => (v ? ['-X', v] : [])), ...values('body').flatMap((v) => (v && !v.startsWith('@') ? ['-d', v] : []))] : []
      // `-OutFile x`, `Start-BitsTransfer … -Destination x`: the file it writes.
      const saved = [...values('outfile').filter((v): v is string => v !== null), ...(uploads ? [] : destination)].map(normalizePsPath)
      const shown = [...(uploads ? [...urls.flatMap((f) => ['-T', normalizePsPath(f)]), ...destination] : urls), ...asked, ...[...infile, ...inBody].flatMap((f) => ['-T', f]), ...saved.flatMap((f) => ['-o', f])]
      const unknown = unknownArgs(args, /^(?:o$|outf|dest|time|e|w)/i)
      // `"http://localhost:3000/$(…)"`: the host is on the line even though the path is not.
      const partial = args.filter((t) => t.kind === 'word' && t.value === null).map((t) => /^["']?(https?:\/\/[^$"'`(]+)/i.exec(t.raw)?.[1]).filter((u): u is string => u !== undefined)
      shown.push(...partial)
      push('curl', [...shown, ...unknown.map(() => '$?')], [...shown.map(() => 'fixed' as const), ...unknown])
      const sent = args.flatMap((t, k) => (t.kind === 'param' && /^(?:b|fo|h)/i.test(t.value ?? '') ? [(args[k + 1]?.raw ?? '') + ' ' + (args[k + 2]?.raw ?? '')] : []))
      if (sent.length > 0) out.commands[out.commands.length - 1].sent = sent.join('\n')
      return
    }
    case 'eval': {
      ctx.dynamic.push({ kind: 'eval' })
      const cmd = values('command')
      for (const c of cmd) if (c !== null) nest(ctx, c)
      push('eval', cmd.map((c) => c ?? '$?'))
      return
    }
    case 'start-process': {
      const file = values('filepath')[0]
      const argList = values('argumentlist')
      if (file === undefined || file === null || argList.some((a) => a === null)) {
        ctx.dynamic.push({ kind: 'variable-command' })
        push('start-process', argStrings(args), argOrigins(args))
        return
      }
      const fakeArgs: Tok[] = (argList as string[]).flatMap((a) => a.split(/\s+/).filter(Boolean)).map((a) => (a.startsWith('-') && /[A-Za-z]/.test(a[1] ?? '') ? { kind: 'param' as const, value: a.slice(1), raw: a } : { kind: 'word' as const, value: a, raw: a }))
      interpretCommand(file, fakeArgs, pipelineIndex, before, ctx, out, opts)
      return
    }
    case 'invoke-command': {
      if (values('filepath').length > 0) push('invoke-command', argStrings(args))
      else push('invoke-command', [])
      return
    }
    case 'ls': {
      const p = values('path', 'literalpath').filter((v): v is string => v !== null).map(normalizePsPath)
      // Windows does not hide a name for its leading dot.
      const flags = b.switches.has('recurse') ? ['-R', '-a'] : ['-a']
      const unknown = unknownArgs(args, /^(?:f|i|e|d|a|w)/i)
      push('ls', [...flags, ...p, ...unknown.map(() => '$?')], [...flags.map(() => 'fixed' as const), ...p.map(() => 'fixed' as const), ...unknown])
      const like = [...values('filter'), ...get('include')].filter((v): v is string => v !== null)
      if (like.length > 0) out.commands[out.commands.length - 1].nameTest = { like }
      return
    }
    default:
      push(spec.canon, argStrings(args), argOrigins(args))
  }
}

function interpretDotnet(raw: string, pipelineIndex: number, ctx: Ctx, out: Interp): void {
  const m = /^\[\s*(?:System\.)?IO\.(File|Directory)\s*\]::(\w+)\s*\(([\s\S]*)\)\s*$/i.exec(raw.trim())
  if (!m) return
  const [, kind, method, argText] = m
  const first = argText.split(',')[0] ?? ''
  const pathVal = evalStaticExpr(first, ctx)
  const p = pathVal === null ? '$?' : normalizePsPath(pathVal)
  const push = (name: string, argv: string[]) => {
    const cmd: ShellCommand = { name, argv: [name, ...argv], pipelineIndex, cmdlet: true }
    if (argv.includes('$?')) cmd.origins = ['fixed', ...argv.map((a) => (a === '$?' ? ('variable' as const) : ('fixed' as const)))]
    if (ctx.dir !== undefined) cmd.dir = ctx.dir
    out.commands.push(cmd)
    out.normalized.push([name, ...argv].join(' '))
  }
  if (/^delete$/i.test(method)) push('rm', kind.toLowerCase() === 'directory' && /,\s*\$?true\s*$/i.test(argText) ? ['-r', '-f', p] : ['-f', p])
  else if (DOTNET_READ.test(method)) push('cat', [p])
  else if (DOTNET_WRITE.test(method)) push('tee', [p])
  else if (/^(?:copy|move|replace)$/i.test(method)) {
    const second = evalStaticExpr(argText.split(',')[1] ?? '', ctx)
    push(/^move$/i.test(method) ? 'mv' : 'cp', [p, second === null ? '$?' : normalizePsPath(second)])
  }
}

function statementKeyword(raw: string): string | null {
  const m = /^(if|elseif|else|foreach|for|while|do|switch|try|catch|finally|function|filter|param|return|throw|exit|break|continue|trap|begin|process|end|until)\b/i.exec(raw)
  return m ? m[1].toLowerCase() : null
}

/**
 * `cmd /c` text → PowerShell-analyzable command strings. cmd's `^` escape
 * is removed, `%VAR%` makes a command name unknown, and `&`, `&&`, `||`, `|`
 * separate commands. Each resulting command is re-quoted for the PowerShell
 * analyzer, whose alias table covers del/erase/rd/rmdir/type/copy/move.
 */
function analyzeCmd(text: string, ctx: Ctx): string[] {
  const out: string[] = []
  let cur = ''
  let quote = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '"') {
      quote = !quote
      cur += c
      continue
    }
    if (!quote && c === '^') {
      cur += text[i + 1] ?? ''
      i++
      continue
    }
    if (!quote && (c === '&' || c === '|')) {
      out.push(cur)
      cur = ''
      if (text[i + 1] === c) i++
      continue
    }
    cur += c
  }
  out.push(cur)
  return out
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      if (/%[^%\s]+%/.test(s.split(/\s+/)[0] ?? '')) ctx.dynamic.push({ kind: 'variable-command' })
      // cmd /s /q flags become plain words; `format c:` is a disk format.
      return s.replace(/^format(\.com)?\s+[A-Za-z]:/i, 'Format-Volume').replace(/%([^%\s]+)%/g, (_m, v: string) => '$env:' + v).replace(/\//g, (m, off: number, str: string) => (/\s/.test(str[off - 1] ?? ' ') ? '/' : m))
    })
}

/** `Where-Object { $_.Name -like '*.log' }`, `? Name -match env`: undefined = something else is asked for as well, or not this. */
function nameConditionOf(text: string): NameCondition | undefined {
  const m = /^\s*(?:\{\s*(?:\$_|\$PSItem)\.)?(?:-Property\s+)?(?:Name|FullName|PSChildName|PSPath)\s+-[ic]?(like|match|eq)\s+(?:'([^']*)'|"([^"$`]*)"|([\w.*?-]+))\s*\}?\s*$/i.exec(text)
  if (!m) return undefined
  const value = m[2] ?? m[3] ?? m[4]
  return m[1].toLowerCase() === 'match' ? { match: value } : { like: [value] }
}

/** `$_ -match 'terraform destroy'`, `$line -like '*x*'`: text that something is compared with, wherever it stands. */
const COMPARED_RE = /(?:\$[\w:]+(?:\.\w+){0,4}|\))\s+-[ic]?(?:not)?(?:match|like|eq|ne|contains|in)\s+(?:'((?:[^']|'')*)'|"([^"$`]*)")/gi
const comparedTexts = (source: string): string[] => [...source.matchAll(COMPARED_RE)].map((m) => m[1] ?? m[2] ?? '').filter((t) => t !== '')

const LISTS_NAMES = new Set(['get-childitem', 'gci', 'ls', 'dir', 'get-item', 'gi', 'resolve-path', 'rvpa'])
/** Shows, counts or picks what it is given, and opens nothing. */
const SHOWS_ONLY_RE = /^(?:(?:select-object|select|sort-object|sort|measure-object|measure|format-table|ft|format-list|fl|format-wide|fw|out-string|out-null|out-host)(?![\w-])[^{}()`]*|(?:where-object|where|\?)\s*\{\s*\$_[^{}()|;&`\n]*\}|(?:where-object|where)\s+[\w-][^{}()`]*)$/i

/** `Test-Path .env`, `Get-ChildItem .env* | Select-Object Name`: says whether a file is there and how large, and does not open it. */
const showsNames = (name: string, later: Array<{ raw: string }>, ctx: Ctx, assigned: boolean): boolean =>
  name === 'test-path' || (LISTS_NAMES.has(name) && ctx.depth === 0 && !assigned && later.every((s) => SHOWS_ONLY_RE.test(s.raw.trim())))

/** Takes the names of `.env` files out of the text that the rules search for words. */
function leaveOutEnvNames(args: Tok[], out: Interp): void {
  const names = args.flatMap((t) => (t.kind !== 'redirect' && t.value !== null && /\.env(?![a-z0-9])/i.test(t.value ?? '') ? [t.value as string] : []))
  if (names.length === 0) return
  const last = out.normalized.length - 1
  const shown = out.withoutData.get(last) ?? out.normalized[last]
  out.withoutData.set(last, shown.split(' ').map((w) => (/\.env(?![a-z0-9])/i.test(w) ? 'DATA' : w)).join(' '))
  out.data.push(...names)
}

/** `… | ForEach-Object { Remove-Item $_.FullName -Recurse }` is `… | Remove-Item -Recurse`. */
const EACH_REMOVED_RE =
  /^(?:foreach-object|foreach|%)\s*(?:-process\s+)?\{\s*((?:remove-item|ri|rm|rd|del|rmdir|erase)(?:\s+-(?!(?:literal)?path\b)[\w:$]+)*)\s+(?:-(?:literal)?path\s+)?\$_(?:\.(?:FullName|PSPath))?((?:\s+-[\w:$]+(?:\s+SilentlyContinue)?)*)\s*;?\s*\}$/i

function interpretStatement(stmt: Statement, ctx: Ctx, out: Interp, opts: AnalyzeOptions, assigned = false): void {
  if (stmt.stages.length > 1) stmt = { ...stmt, stages: stmt.stages.map((s, k) => { const m = k > 0 ? EACH_REMOVED_RE.exec(s.raw.trim()) : null; return m ? { ...s, raw: m[1] + m[2] } : s }) }
  // The commands of the stages so far; empty again after one that is not a command.
  let prev: ShellCommand[] = []
  for (let idx = 0; idx < stmt.stages.length; idx++) {
    const raw = stmt.stages[idx].raw
    if (EVAL_RE.test(raw)) ctx.dynamic.push({ kind: 'eval' })
    const kw = idx === 0 ? statementKeyword(raw) : null
    if (kw) {
      if (['if', 'elseif', 'while', 'for', 'foreach', 'switch', 'until'].includes(kw)) {
        const after = raw.slice(kw.length).replace(/^\s*(?:-\w+\s*)*/, '')
        if (!after.startsWith('(')) ctx.parseError = true
      }
      // Conditions `(…)` and bodies `{…}` are analyzed as code that runs
      // (conservative). They are statements, not values fed to a command,
      // so they are not command substitutions. A function body is analyzed
      // as if it ran; a later call by name is an unknown command.
      const body = raw.slice(kw.length)
      for (let k = 0; k < body.length; k++) {
        const ch = body[k]
        if (SQ.has(ch) || DQ.has(ch)) {
          const e = SQ.has(ch) ? skipSingle(body, k) : skipDouble(body, k)
          if (e < 0) {
            ctx.parseError = true
            break
          }
          k = e - 1
          continue
        }
        if (ch === '(' || ch === '{') {
          const e = matchBracket(body, k)
          if (e < 0) {
            ctx.parseError = true
            break
          }
          let inner = body.slice(k + 1, e - 1)
          if (kw === 'foreach' && ch === '(') inner = inner.replace(/^\s*\$[\w:]+\s+in\s+/i, '')
          if (kw === 'for' && ch === '(') inner = inner.split(';').join('\n')
          nest(ctx, inner, ch === '{')
          k = e - 1
        }
      }
      prev = []
      continue
    }
    // Assignment: $x = …
    const asg = /^\$((?:[A-Za-z]+:)?[\w?]+|\{[^}]+\})\s*([+]?=)(?!=)\s*([\s\S]*)$/.exec(raw)
    if (asg && idx === 0) {
      const name = asg[1].replace(/^\{|\}$/g, '').toLowerCase()
      const rhs = asg[3]
      const value = evalStaticExpr(rhs, ctx)
      const before = ctx.vars.get(name)
      ctx.vars.set(name, asg[2] === '+=' ? (before != null && value !== null ? before + value : null) : value)
      // `$env:PATH = "$(…);$env:PATH"`, `$env:NODE_OPTIONS = Get-Content …`. Re-reading an environment variable is not output.
      if (value === null && name.startsWith('env:') && PROGRAM_VARIABLE_RE.test(name.slice(4)) && /\(|^\s*[A-Za-z&]/.test(rhs.replace(/\[(?:System\.)?Environment\]::GetEnvironmentVariable\([^()]*\)/gi, ''))) {
        ctx.dynamic.push({ kind: 'program-variable' })
      }
      if (value === null && rhs.trim() !== '') {
        // RHS is itself a pipeline (`$x = Get-Content .env`) or expression: analyze it.
        const nestedStmt: Statement = { stages: [{ raw: rhs }, ...stmt.stages.slice(1)] }
        interpretStatement(nestedStmt, ctx, out, opts, true)
        return
      }
      continue
    }
    if (/^\[/.test(raw)) {
      // `[IO.File]::ReadAllText('a') > b`: what is read, and what is written.
      interpretDotnet(raw.replace(/\)\s*\d?>{1,2}[^)]*$/, ')'), idx, ctx, out)
      recordWrites(tokenize(raw, ctx), ctx, out)
      prev = []
      continue
    }
    const toks = tokenize(raw, ctx)
    if (toks.length === 0) continue
    let head = toks[0]
    let args = toks.slice(1)
    let nameWord: string | null = null
    // `'text' > file`, `(…) > file`: an expression writes too.
    if (head.kind !== 'call' && !(head.kind === 'word' && head.value !== null && (PROGRAM_PATH_RE.test(head.raw) || !/^[\d.$]/.test(head.raw)) && !SQ.has(head.raw[0]) && !DQ.has(head.raw[0]))) recordWrites(args, ctx, out)
    if (head.kind === 'call') {
      const target = toks[1]
      args = toks.slice(2)
      if (!target) continue
      if (target.kind === 'block') {
        recordWrites(args, ctx, out)
        prev = []
        continue
      }
      if (target.value === null) {
        ctx.dynamic.push({ kind: 'variable-command' })
        out.commands.push({ name: '$?', argv: ['$?', ...argStrings(args)], pipelineIndex: idx })
        out.normalized.push('$? ' + argStrings(args).join(' '))
        prev = []
        continue
      }
      nameWord = target.value
      head = target
    } else if (head.kind === 'word') {
      if (head.value === null) {
        // `$x` or `$(…)` at the start of a stage: an expression whose value is
        // output, not run — unless piped into an interpreter later.
        if (/^\$\(/.test(head.raw)) ctx.dynamic.push({ kind: 'command-substitution' })
        prev = []
        continue
      }
      if ((/^[\d.]/.test(head.value) && !PROGRAM_PATH_RE.test(head.value)) || SQ.has(head.raw[0]) || DQ.has(head.raw[0]) || head.raw.startsWith('$')) {
        // A string/number/variable at the start of a stage is an expression (output, not run).
        prev = []
        continue
      }
      nameWord = head.value
    } else {
      // (…) group / {…} block / [type] at stage start: expression.
      if (head.kind === 'type') interpretDotnet(head.raw, idx, ctx, out)
      prev = []
      continue
    }
    if (head.glob && /[*?]/.test(nameWord)) ctx.dynamic.push({ kind: 'glob-command' })
    const lower = commandBasename(nameWord)
    if (['set-alias', 'sal', 'new-alias', 'nal'].includes(lower)) {
      const vals = args.filter((t) => t.kind === 'word').map((t) => t.value)
      const nameParam = args.findIndex((t) => t.kind === 'param' && /^n/i.test(t.value ?? ''))
      const valParam = args.findIndex((t) => t.kind === 'param' && /^v/i.test(t.value ?? ''))
      const aName = nameParam >= 0 ? args[nameParam + 1]?.value : vals[0]
      const aVal = valParam >= 0 ? args[valParam + 1]?.value : vals[1]
      if (aName) {
        if (aVal) ctx.aliases.set(aName.toLowerCase(), aVal)
        else ctx.dynamic.push({ kind: 'variable-command' })
      }
    }
    if (['set-location', 'sl', 'cd', 'chdir', 'push-location', 'pushd', 'pop-location', 'popd'].includes(lower)) {
      const target = args.find((t) => t.kind !== 'param' && t.kind !== 'redirect')
      const text = target?.value ? normalizePsPath(target.value) : null
      // A second move could be relative to the first or to a popped folder: not followed.
      const root = target?.origin === 'repo-root' && insideProject(ctx.dir)
      ctx.dir = root ? REPO_ROOT_DIR : text === null || text === '-' || lower.startsWith('pop') ? null : ctx.dir === undefined ? text : joinDir(ctx.dir, text)
      ctx.cwdChanged = true
      ctx.moves++
    }
    const aliased = ctx.aliases.get(lower)
    if (aliased) nameWord = aliased
    const before = out.commands.length
    interpretCommand(nameWord, args, idx, prev, ctx, out, opts)
    const added = out.commands.length > before ? out.commands[out.commands.length - 1] : undefined
    if (added && showsNames(lower, stmt.stages.slice(idx + 1), ctx, assigned)) leaveOutEnvNames(args, out)
    if (added && ['where-object', 'where', '?'].includes(lower)) added.nameTest = nameConditionOf(args.map((t) => t.raw).join(' '))
    if (added) prev.push(added)
    else prev = []
    // Redirect targets (kept in the normalized text too, so `>> .gitignore` stays visible to text rules).
    const reds = args.filter((t) => t.kind === 'redirect')
    recordWrites(reds, ctx, out)
    if (reds.length > 0 && out.normalized.length > 0) {
      const last = out.normalized.length - 1
      const shown = ' ' + reds.map((t) => t.raw).join(' ')
      out.normalized[last] += shown
      if (out.withoutData.has(last)) out.withoutData.set(last, out.withoutData.get(last)! + shown)
    }
    // Pipe into iex / powershell reading stdin.
    if (idx > 0 && ['invoke-expression', 'iex'].includes(commandBasename(nameWord)) && args.length === 0) ctx.dynamic.push({ kind: 'pipe-to-interpreter' })
  }
}

const cache = new Map<string, PowerShellAnalysis>()

export function analyzePowerShellCommand(command: string, opts: AnalyzeOptions = {}): PowerShellAnalysis {
  const key = command
  const cacheable = !opts.expandGlob
  if (cacheable) {
    const hit = cache.get(key)
    if (hit) return hit
  }
  const res = analyzePs(command, 0, new Map(), opts)
  if (cacheable) {
    if (cache.size > 128) cache.clear()
    cache.set(key, res)
  }
  return res
}

function analyzePs(command: string, depth: number, vars: Vars, opts: AnalyzeOptions, dir?: string | null): PowerShellAnalysis {
  const empty: Interp = { commands: [], inlineCode: [], redirectWrites: [], fileWrites: [], normalized: [], withoutData: new Map(), data: [] }
  if (command.length > MAX_LEN || depth > MAX_DEPTH) {
    return { commands: [], normalized: command, dynamic: [{ kind: 'unparseable' }], inlineCode: [], redirectWrites: [], parseError: false }
  }
  const ctx: Ctx = { vars, depth, source: command, dynamic: [], nested: [], nestedBash: [], parseError: false, aliases: new Map(), cwdChanged: dir !== undefined, moves: 0, dir }
  const sp = split(command)
  ctx.parseError = sp.parseError
  const out = empty
  for (const st of sp.statements) interpretStatement(st, ctx, out, opts)
  const extra: string[] = []
  const extraWithoutData: string[] = []
  let hasData = out.withoutData.size > 0
  const addText = (inner: ShellAnalysis) => {
    if (!inner.normalized) return
    extra.push(inner.normalized)
    extraWithoutData.push(inner.withoutData ?? inner.normalized)
    if (inner.withoutData !== undefined) hasData = true
    if (inner.data) out.data.push(...inner.data)
  }
  const seen = new Set<string>()
  for (const { text, dir: met, moves } of ctx.nested) {
    const at = moves !== undefined && ctx.moves > moves ? null : met
    const key = `${at}\0${text}`
    if (seen.has(key)) continue
    seen.add(key)
    const inner = analyzePs(text, depth + 1, new Map(vars), opts, at)
    out.commands.push(...inner.commands)
    ctx.dynamic.push(...inner.dynamic)
    out.inlineCode.push(...inner.inlineCode)
    out.redirectWrites.push(...inner.redirectWrites)
    out.fileWrites.push(...(inner.fileWrites ?? []))
    addText(inner)
    if (inner.parseError) ctx.parseError = true
  }
  for (const { text, dir: at } of ctx.nestedBash) {
    const inner = analyzeShellCommandWith(text, { ...opts, depth: depth + 1 }, at)
    out.commands.push(...inner.commands)
    ctx.dynamic.push(...inner.dynamic)
    out.inlineCode.push(...inner.inlineCode)
    out.redirectWrites.push(...inner.redirectWrites)
    out.fileWrites.push(...(inner.fileWrites ?? []))
    addText(inner)
  }
  if (ctx.parseError) ctx.dynamic.push({ kind: 'unparseable' })
  if (depth === 0) out.data.push(...comparedTexts(command))
  const normalized = [out.normalized.join(' ; '), ...extra].filter(Boolean).join(' ; ')
  const result: PowerShellAnalysis = { commands: out.commands, normalized, dynamic: ctx.dynamic, inlineCode: out.inlineCode, redirectWrites: out.redirectWrites, parseError: ctx.parseError }
  if (out.fileWrites.length > 0) result.fileWrites = out.fileWrites
  if (out.data.length > 0) result.data = out.data
  if (hasData) result.withoutData = [out.normalized.map((t, k) => out.withoutData.get(k) ?? t).join(' ; '), ...extraWithoutData].filter(Boolean).join(' ; ')
  return result
}

/** For the bash analyzer: `powershell -Command …` / `pwsh -enc …` / `cmd /c …` nested inside a bash command line. */
export function analyzePowerShellNested(argvText: string, depth: number, opts: AnalyzeOptions, dir?: string | null): PowerShellAnalysis {
  return analyzePs(argvText, depth, new Map(), opts, dir)
}
