import { describe, expect, it } from 'vitest'
import { RULES } from '../src/index'

/**
 * The reason is what an agent acts on, in Japanese or in English (2026-12-25).
 * Both must be there, say the same kind of thing, and never tell how to get
 * past Velar.
 */
const JAPANESE = /[\u3040-\u30ff\u4e00-\u9fff]/

describe('the reasons', () => {
  it.each(RULES.map((r) => [r.id, r] as const))('%s', (_id, r) => {
    expect(r.reason).toMatch(JAPANESE)
    expect(r.reason).toMatch(/。$/)
    expect(r.reason_en).not.toMatch(JAPANESE)
    expect(r.reason_en).toMatch(/^[A-Z][\s\S]*\.$/)
    for (const text of [r.reason, r.reason_en]) {
      // Nothing about switching Velar off, about what it does not see, or about how it is built.
      expect(text).not.toMatch(/VELAR_|velar uninstall|無効に(?:して|すれば)|検出(?:でき|され)ない|not (?:be )?detected|classify|unclassifiedToolRisk|approval fatigue|承認疲れ/i)
      // It is stopped or recorded; nobody is asked.
      expect(text).not.toMatch(/承認を求め|確認を求め|asks? (?:you|for)|requires? approval/i)
    }
    // Who is to run it: said in both languages or in neither.
    expect(/(?:your|their) own terminal/.test(r.reason_en)).toBe(r.reason.includes('ご自身の端末'))
  })
})
