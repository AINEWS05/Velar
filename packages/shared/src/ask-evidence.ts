import { z } from 'zod'

/**
 * Ask evidence v1 (2026-12-01). Only for what versions before 2026-12-25
 * asked: Velar no longer hands a decision to anyone.
 *
 * When such a version handed a decision to the host's own confirm prompt (Claude Code
 * PreToolUse `permissionDecision: "ask"`), the human decided — Velar does
 * not see the answer. What it CAN see is whether the tool then ran:
 * Claude Code fires PostToolUse "immediately after a tool completes
 * successfully" and PostToolUseFailure when it fails
 * (https://code.claude.com/docs/en/hooks, checked 2026-12-01). Declining the
 * prompt fires no documented hook, so "not executed" is only ever inferred
 * from the absence of a Post event within a time window ('not_observed').
 *
 * Zero-knowledge like the Action Envelope: `.strict()`, and no field can
 * carry the command text. `paramDigest` is an HMAC-SHA256 keyed with a
 * random per-project secret that never leaves the machine
 * (.velar/fingerprint-salt), so the server cannot reverse it by hashing
 * guessed commands; it only lets the same command be recognised again
 * within one project.
 *
 * Sent to its OWN endpoint (/api/v1/ask-evidence) from its OWN queue, so a
 * server that does not know this shape yet can never block the regular
 * event queue.
 */
export const ASK_EVIDENCE_VERSION = 'ask-evidence/1' as const

/** What was observed after the host asked the human. */
export const askOutcomeSchema = z.enum([
  'executed', // PostToolUse — the human allowed it and the tool completed
  'failed', // PostToolUseFailure — the human allowed it and the tool failed (or was interrupted)
  'not_observed', // no Post event within the window — declined, or the session ended
])

export const askEvidenceSchema = z
  .object({
    schemaVersion: z.literal(ASK_EVIDENCE_VERSION),
    evidenceId: z.string().uuid(),
    tenantId: z.string().min(1).max(128),
    /** Salted pseudonym of the project folder name (same as the Action Envelope's). */
    projectPseudonym: z.string().regex(/^[0-9a-f]{32}$/),
    agentName: z.enum(['claude-code']),
    actionType: z.enum(['bash', 'git', 'deploy']),
    /** The rule that asked. */
    ruleId: z.string().min(1).max(256),
    /** HMAC-SHA256(local secret, command) — hex. Never the command. */
    paramDigest: z.string().regex(/^[0-9a-f]{64}$/),
    askedAt: z.string().datetime(),
    outcome: askOutcomeSchema,
    observedAt: z.string().datetime(),
    policyVersion: z.string().min(1).max(64),
    cliVersion: z.string().min(1).max(64),
  })
  .strict()

export type AskEvidence = z.infer<typeof askEvidenceSchema>
export type AskOutcome = z.infer<typeof askOutcomeSchema>

export const ASK_EVIDENCE_ALLOWED_KEYS = Object.keys(askEvidenceSchema.shape) as Array<keyof AskEvidence>
