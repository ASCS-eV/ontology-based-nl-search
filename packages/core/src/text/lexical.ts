/**
 * Generic, ontology-agnostic lexical matching primitives — tokenization,
 * Sørensen–Dice trigram similarity, Levenshtein edit distance, and plural
 * stemming. Zero dependencies; browser- and Node-safe.
 *
 * Shared by schema retrieval (`@ontology-search/search`), fuzzy slot
 * validation (`@ontology-search/llm`), and downstream search UIs.
 */

/** Minimum trigram Dice similarity that still counts as a fuzzy token match. */
export const MIN_TRIGRAM_SIMILARITY = 0.5

/** Score awarded to a prefix (non-exact) token match. */
export const PREFIX_MATCH_SCORE = 0.7

/**
 * Generic English function words that carry no schema or search signal.
 * Language-level only — never contains domain, class, or property names.
 */
export const LEXICAL_STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'for',
  'in',
  'is',
  'of',
  'on',
  'or',
  'the',
  'to',
  'with',
])

/**
 * Query tokens plus, for each one, how strongly it is bound to its
 * predecessor in the source text — which decides whether the two may be
 * joined into one span, and what such a join is worth.
 */
export interface QueryTokens {
  tokens: string[]
  /**
   * `adjacency[i]`: the grade of the seam between token *i-1* and token *i*.
   *
   * - `1` — the tokenizer itself made this cut (camelCase, `-`, `_`).
   * - {@link PREFIX_MATCH_SCORE} — whitespace between two words.
   * - `0` — punctuation, or a dropped function word, came between.
   */
  adjacency: number[]
}

const CASE_BOUNDARY = '-'
const IDENTIFIER_SEAM = /^[-_]*$/
const WORD_SEAM = /^\s+$/

function seamGrade(separator: string): number {
  if (IDENTIFIER_SEAM.test(separator)) return 1
  if (WORD_SEAM.test(separator)) return PREFIX_MATCH_SCORE
  return 0
}

/**
 * Tokenize free text or an identifier with seam-adjacency metadata:
 * lowercase, split on non-alphanumerics and camelCase boundaries
 * (`speedLimit` → `speed`, `limit`), drop single-character tokens and
 * {@link LEXICAL_STOPWORDS}.
 */
export function tokenizeQuery(text: string): QueryTokens {
  const normalized = text.replace(/([a-z0-9])([A-Z])/g, `$1${CASE_BOUNDARY}$2`).toLowerCase()
  const tokens: string[] = []
  const adjacency: number[] = []
  const word = /[a-z0-9]+/g
  let previousEnd = -1
  let previousKept = false
  let match: RegExpExecArray | null
  while ((match = word.exec(normalized)) !== null) {
    const raw = match[0]
    const kept = raw.length > 1 && !LEXICAL_STOPWORDS.has(raw)
    if (kept) {
      tokens.push(raw)
      adjacency.push(
        previousKept && previousEnd >= 0 ? seamGrade(normalized.slice(previousEnd, match.index)) : 0
      )
    }
    previousEnd = match.index + raw.length
    previousKept = kept
  }
  return { tokens, adjacency }
}

/**
 * Tokenize free text or an identifier into lowercase words (splitting
 * camelCase, `_`, `-`, and dropping single characters and stopwords).
 */
export function tokenize(text: string): string[] {
  return tokenizeQuery(text).tokens
}

/**
 * Lightweight English singularizer for plural query tokens (`bicycles` →
 * `bicycle`, `pedestrians` → `pedestrian`, `categories` → `category`,
 * `buses` → `bus`, `classes` → `class`). Leaves short tokens (< 4 chars)
 * and words ending in `ss`/`us`/`is` untouched.
 */
export function stemPlural(token: string): string {
  const lower = token.toLowerCase()
  if (lower.length < 4) return lower
  if (lower.endsWith('ies') && lower.length > 4) return `${lower.slice(0, -3)}y`
  if (/(?:shes|ches|xes|zes|ses)$/.test(lower)) return lower.slice(0, -2)
  if (lower.endsWith('s') && !/(?:ss|us|is)$/.test(lower)) return lower.slice(0, -1)
  return lower
}

function trigrams(token: string): Set<string> {
  const padded = `  ${token} `
  const grams = new Set<string>()
  for (let i = 0; i <= padded.length - 3; i++) grams.add(padded.slice(i, i + 3))
  return grams
}

/** Sørensen–Dice coefficient over padded character trigrams (0–1). */
export function diceCoefficient(a: string, b: string): number {
  const ta = trigrams(a)
  const tb = trigrams(b)
  if (ta.size === 0 || tb.size === 0) return 0
  let shared = 0
  for (const t of ta) if (tb.has(t)) shared++
  return (2 * shared) / (ta.size + tb.size)
}

/**
 * Lexical match score between two lowercase tokens:
 * exact (1) > prefix when both have length ≥ 3 (0.7) > trigram Dice ≥ 0.5, else 0.
 */
export function tokenMatch(a: string, b: string): number {
  if (a === b) return 1
  if (a.length >= 3 && b.length >= 3 && (a.startsWith(b) || b.startsWith(a))) {
    return PREFIX_MATCH_SCORE
  }
  const sim = diceCoefficient(a, b)
  return sim >= MIN_TRIGRAM_SIMILARITY ? sim * PREFIX_MATCH_SCORE : 0
}

/**
 * Levenshtein edit distance between two strings.
 * Uses Wagner–Fischer dynamic programming (O(n×m) time, O(min(n,m)) space).
 */
export function editDistance(a: string, b: string): number {
  const la = a.length
  const lb = b.length

  if (la === 0) return lb
  if (lb === 0) return la
  if (a === b) return 0

  if (la < lb) return editDistance(b, a)

  let prev = Array.from({ length: lb + 1 }, (_, j) => j)
  let curr = new Array<number>(lb + 1).fill(0)

  for (let i = 1; i <= la; i++) {
    curr[0] = i
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost)
    }
    ;[prev, curr] = [curr, prev]
  }

  return prev[lb]!
}

/** Normalized Levenshtein similarity score (0–1): `1 - editDistance / maxLen`. */
export function similarity(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length)
  if (maxLen === 0) return 1
  return 1 - editDistance(a, b) / maxLen
}
