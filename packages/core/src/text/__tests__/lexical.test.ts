import { describe, expect, it } from 'vitest'

import {
  diceCoefficient,
  editDistance,
  PREFIX_MATCH_SCORE,
  similarity,
  stemPlural,
  tokenize,
  tokenizeQuery,
  tokenMatch,
} from '../lexical.js'

describe('lexical primitives', () => {
  it('tokenizes camelCase, snake_case, and drops stopwords/single chars', () => {
    expect(tokenize('speedLimit_in_a_zone')).toEqual(['speed', 'limit', 'zone'])
    const q = tokenizeQuery('alphaLabel v2')
    expect(q.tokens).toEqual(['alpha', 'label', 'v2'])
    expect(q.adjacency).toEqual([0, 1, PREFIX_MATCH_SCORE])
  })

  it('stems regular English plurals without mangling short or -ss/-us words', () => {
    expect(stemPlural('bikes')).toBe('bike')
    expect(stemPlural('pedestrians')).toBe('pedestrian')
    expect(stemPlural('categories')).toBe('category')
    expect(stemPlural('buses')).toBe('bus')
    expect(stemPlural('class')).toBe('class')
    expect(stemPlural('bus')).toBe('bus')
  })

  it('ranks exact > prefix > trigram similarity and rejects unrelated pairs', () => {
    expect(tokenMatch('pedestrian', 'pedestrian')).toBe(1)
    expect(tokenMatch('ped', 'pedestrian')).toBe(PREFIX_MATCH_SCORE)
    expect(tokenMatch('motorwy', 'motorway')).toBeGreaterThan(0)
    expect(tokenMatch('motorwy', 'motorway')).toBeLessThan(PREFIX_MATCH_SCORE)
    expect(tokenMatch('quantum', 'bicycle')).toBe(0)
    expect(diceCoefficient('motorway', 'motorway')).toBe(1)
  })

  it('computes exact Levenshtein edit distance and normalized similarity', () => {
    expect(editDistance('kitten', 'sitting')).toBe(3)
    expect(editDistance('', 'abc')).toBe(3)
    expect(similarity('motorway', 'motoway')).toBeCloseTo(7 / 8)
    expect(similarity('', '')).toBe(1)
  })
})
