import type { NormalizedOperation } from '@usevelar/shared'
import { toolTable } from './parts'
import { shellCommandsOf, VIEW_OF } from './shell-rules'

/**
 * Asks the table of tools, verbs and targets (tool-table.ts). It is loaded only
 * when one of its tools and one of the words of that tool stand on the line.
 */

/** The rules that a line of the table can answer with. */
export type ListedRule =
  | 'cloud-resource-delete'
  | 'deploy-to-production'
  | 'docker-push'
  | 'hosted-repo-delete'
  | 'iac-state-surgery'
  | 'kubectl-delete-broad'
  | 'kubernetes-apply-prod'
  | 'npm-publish'
  | 'prod-db-drop'
  | 'prod-db-migrate-deploy'
  | 'repo-made-public'
  | 'terraform-apply-or-destroy'

/** Every way in which the table takes a name for production has one of these in it (isProduction in release-tools.ts). */
const PRODUCTION = 'prod|prd|live'
/**
 * Tools of the table, and the words of theirs that it knows, on every line that
 * a hook sees: so the text is cut into words once, and only the expression of a
 * tool that stands there is asked. A name with a sign in it goes by its first
 * word (`drizzle-kit`, `manage.py`, `C:\tools\gh.exe`). Both are looked for
 * anywhere: one can come from a variable. The third expression is what must
 * stand there as well. For the lines of the table that only stop in production
 * it is a word for that: without one the table is not even read, because these
 * are everyday commands. An expression is only made for a tool that is there:
 * all of them together took longer than the rest of this file.
 */
const MAY_BE: Array<[tools: string, words: string, and?: string]> = [
  ['npm pnpm yarn', String.raw`\bun?depr|\bdepr|\bdist-?t|\baccess\b|\bowner\b|\bauthor\b|\bteam\b|\btag\b`],
  ['gh glab', String.raw`\brelease\b|\bissue\b|\bsecret\b`],
  ['gh', String.raw`\bworkflow\b`, PRODUCTION],
  ['cargo gem', String.raw`\bown|\bundo\b`],
  ['deno dart flutter pod hf huggingface crane skopeo buildah', String.raw`publish|\blish\b|\btrunk\b|\bupload|\bpush\b|\bdelete\b|\bcopy\b`],
  ['terraform tofu terragrunt pulumi', String.raw`\brefresh\b|\bworkspace\b|\bstack\b|\bstate\b`],
  ['pulumi', String.raw`\bcancel\b`, PRODUCTION],
  ['kubectl oc k', String.raw`\bdrain\b`],
  ['kubectl oc k', String.raw`\bcreate\b|\bexpose\b|\brun\b|\btaint\b`, PRODUCTION],
  ['docker podman', String.raw`\b(?:node|config|secret)\b`, PRODUCTION],
  ['gcloud', String.raw`\bdeploy\b`],
  ['gcloud az aws', String.raw`\binstances\b|\brestart\b|\bfunction-code\b|\bpublish-version\b|\bupdate-function|\bsync\b`, PRODUCTION],
  ['vercel vc', String.raw`\bpromote\b|\brollback\b|\b(?:rm|remove|delete)\b`],
  ['heroku', String.raw`\brollback\b|\bpg:reset\b|\baddons:destroy\b|\bconfig:(?:unset|remove)\b`],
  ['netlify ntl firebase', String.raw`:(?:delete|(?:un)?set|secrets|databases|remove|disable|destroy)\b`],
  ['wrangler doctl bq rclone', String.raw`\b(?:delete|del|d|rm|remove|destroy|sync|purge|link)\b`],
  ['supabase', String.raw`\bpush\b|\bdelete\b|\bdeploy\b|\bunset\b`],
  ['fly flyctl', String.raw`\bdestroy\b|\b(?:rm|remove|delete)\b`],
  ['fly flyctl', String.raw`\brestart\b|\bscale\b`, PRODUCTION],
  ['neon neonctl pscale turso sam eksctl vault consul influx', String.raw`\b(?:delete|rm|destroy|disable)\b`],
  ['railway argocd flux', String.raw`\b(?:delete|rm|remove|down)\b`],
  ['railway argocd', String.raw`\bup\b|\bsync\b`, PRODUCTION],
  ['cdk cdktf', String.raw`\b(?:deploy|apply|destroy)\b`],
  ['etcdctl nomad mc mcli s3cmd azcopy', String.raw`\b(?:del|stop|rb|rm|remove)\b`],
  ['flyway liquibase convex eas', String.raw`\bclean\b|\bdrop-?all\b|\bdeploy\b|\bsubmit\b`],
  ['convex eas', String.raw`\bimport\b|\bupdate\b`, PRODUCTION],
  ['artisan', String.raw`\b(?:migrate:fresh|db:wipe)\b`, String.raw`--force|prod|prd|live`],
  ['sst serverless sls copilot stripe gsutil', String.raw`\b(?:deploy|remove|delete|rsync)\b`, PRODUCTION],
  ['knex sequelize typeorm drizzle', String.raw`\bmigrate:(?:rollback|down)\b|\bdb:(?:drop|migrate:undo|seed:undo)|\bschema:drop\b|\bmigration:revert\b|\bpush\b`, PRODUCTION],
  ['manage django mix', String.raw`\bflush\b|\becto\.(?:drop|reset|rollback)\b`, PRODUCTION],
  ['rsync dropuser pg_restore mysqladmin mariadb mongorestore ansible', PRODUCTION],
]
const WORDS = new Map<string, number[]>()
MAY_BE.forEach(([tools], k) => tools.split(' ').forEach((tool) => WORDS.set(tool, [...(WORDS.get(tool) ?? []), k])))
/** One of the tools of the table is named in the text, whatever else is there: its commands are judged by where they run (far-place.ts). */
export const namesTool = (text: string): boolean => text.toLowerCase().split(/\W+/).some((word) => WORDS.has(word))
const MADE = new Map<string, RegExp>()
function stands(words: string | undefined, command: string): boolean {
  if (words === undefined) return true
  let re = MADE.get(words)
  if (re === undefined) MADE.set(words, (re = new RegExp(words, 'i')))
  return re.test(command)
}

let lookedAt: string | undefined
let mayBe = false
/** The rules ask one after the other about the same text. */
function mayBeListed(command: string): boolean {
  if (command !== lookedAt) {
    lookedAt = command
    mayBe = command.toLowerCase().split(/\W+/).some((word) => WORDS.get(word)?.some((k) => stands(MAY_BE[k][1], command) && stands(MAY_BE[k][2], command)) === true)
  }
  return mayBe
}

const LINES = new WeakMap<NormalizedOperation, ReadonlySet<ListedRule>>()
const NONE: ReadonlySet<ListedRule> = new Set()

/** The rules that the table answers this line with. */
export function listedRules(op: NormalizedOperation): ReadonlySet<ListedRule> {
  // The text of this view: in the one without quotes, `rel""ease` is a word as well.
  const { command } = op
  if (!command || !mayBeListed(command)) return NONE
  const line = VIEW_OF.get(op) ?? op
  let rules = LINES.get(line)
  if (rules === undefined) LINES.set(line, (rules = toolTable().rulesFor(shellCommandsOf(line), line)))
  return rules
}
