/**
 * Static prompt core — the query-independent instruction sections of the
 * system prompt (preamble, static sections, rules, examples).
 *
 * The core is byte-stable across calls and leads every composed prompt: a
 * stable prefix is what makes provider-side prompt caching effective (only
 * the small retrieved tail varies per query).
 */
import { EXAMPLES, PREAMBLE, RULES, STATIC_SECTIONS } from './templates.js'

export type PromptMode = 'full' | 'compact'

let cachedCore: string | null = null

const COMPACT_CORE = [
  'You extract structured ontology search slots from a natural-language query and call `submit_slots` ONCE.',
  'Top-level `submit_slots` arguments MUST have all three sibling keys:',
  '  { "slots": { "domains": [...], "filters": {...}, "ranges": {} }, "interpretation": { "summary": "...", "mappedTerms": [{ "input": "...", "mapped": "...", "confidence": "high", "property": "..." }] }, "gaps": [] }',
  'Rules:',
  '- Never write SPARQL. Use ONLY domain names, property keys, and allowed values shown in the ontology reference below.',
  '- Map everyday synonyms to the closest listed allowed value (e.g. plural/singular or common wording).',
  '- Put categorical constraints in `slots.filters` (flat map of property key -> value or array of values), numeric bounds in `slots.ranges`, and unmapped terms in top-level `gaps` (`{ "term", "reason" }`).',
  '- Keep `interpretation.summary` concise (under 15 words).',
].join('\n')

/** The concatenated query-independent prompt sections. Cached; byte-stable. */
export function buildStaticCore(mode: PromptMode = 'full'): string {
  if (mode === 'compact') return COMPACT_CORE
  cachedCore ??= [PREAMBLE, STATIC_SECTIONS, RULES, EXAMPLES].join('\n')
  return cachedCore
}
