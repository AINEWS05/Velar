import { RULES } from '@usevelar/rules'
import { HOOK_INPUT_UNREADABLE_RULE_ID } from './hook-input'
import type { Language } from './language'
import type { Turn } from './turn-summary'

/**
 * The words for the end of a reply (0.8.0). A stop is known by its rule only, so
 * a name says what the rule is about and not what happened: `main` was not
 * necessarily the branch.
 */
type Name = [ja: string, en: string]

const NAMES: Record<string, Name> = {
  [HOOK_INPUT_UNREADABLE_RULE_ID]: ['読み取れなかった操作', 'an operation that could not be read'],

  'velar-self-protection': ['Velar を外す・設定を変える操作', 'removing Velar or changing its settings'],

  'env-file-protection': ['.env の読み書き', 'reading or writing .env'],
  'bash-env-file-reference': ['.env を使う命令', 'a command on .env'],
  'bulk-read-env-files': ['.env を含むフォルダごとの読み取り', 'reading a whole folder with .env in it'],
  'mcp-env-file-argument': ['.env を使う MCP の操作', 'an MCP call on .env'],
  'cloud-credentials-file': ['ログイン情報のファイルの読み書き', 'reading or writing a login file'],
  'sensitive-file-read': ['秘密やログイン情報の読み取り・表示', 'reading or showing a secret or a login file'],
  'ssh-private-key': ['秘密鍵のファイルの読み書き', 'reading or writing a private key'],
  'dotfile-secret-write': ['ログイン情報が入る設定ファイルへの書き込み', 'writing to a settings file for logins'],
  'secret-in-command': ['鍵らしい文字の入った命令', 'a command with what looks like a key'],
  'mcp-secret-like-argument': ['鍵らしい文字の入った MCP の操作', 'an MCP call with what looks like a key'],
  'web-target-secret-like': ['鍵らしい文字の入った URL や検索', 'an address or search with what looks like a key'],

  'prod-db-drop': ['データベースや表、列などの削除・停止', 'deleting a database or a part of one, or shutting it down'],
  'prod-db-truncate': ['表やデータベースの中身すべての削除・書き換え', 'deleting or changing everything in a table or a database'],
  'prod-db-migrate-deploy': ['本番データベースの変更', 'changing a production database'],
  'prod-db-seed-reset': ['本番データベースの作り直し', 'resetting a production database'],
  'mcp-production-db-argument': ['本番データベースへの MCP の操作', 'an MCP call on a production database'],

  'rm-rf-risky-path': ['広い範囲の削除', 'deleting far too much'],
  'rm-recursive-risky-target': ['プロジェクトの外や広い範囲の削除', 'deleting outside the project, or far too much'],
  'find-delete': ['検索した物の一括削除', 'deleting whatever a search finds'],
  'git-clean-force': ['git に無いファイルの一括削除', 'deleting files that git does not have'],
  'git-reset-hard-unsaved': ['保存していない変更が消える操作', 'an operation that loses unsaved changes'],
  'git-branch-delete-unmerged': ['ほかに残っていないコミットが消える操作', 'an operation that loses commits found nowhere else'],
  'git-force-push-protected-branch': ['main やタグの上書き・削除・保護を弱める操作', 'overwriting main or a tag, or deleting or unprotecting main'],
  'disk-format-or-overwrite': ['ディスクの初期化・直接の書き込み', 'formatting or overwriting a disk'],
  'destructive-disk-tool': ['ディスクやファイルを消去する道具', 'a tool that wipes disks or files'],
  'dd-write': ['dd での上書き', 'overwriting with dd'],
  'tar-extract-outside': ['プロジェクトの外への展開', 'unpacking an archive outside the project'],
  'privilege-bits-change': ['権限の危険な変更', 'a dangerous change of permissions'],
  'sensitive-file-modification': ['ログイン情報や起動設定の書き換え', 'changing a login or start-up file'],
  'mcp-destructive-tool-name': ['MCP での削除', 'deleting through MCP'],

  'decode-and-execute': ['暗号のような文字を戻して動かす命令', 'running something that was encoded'],
  'inline-interpreter-risky': ['命令に直接書いた危険な処理', 'a dangerous script inside a command'],
  'shell-unresolvable': ['中身を確かめられない命令', 'a command that cannot be checked'],
  'reverse-shell': ['外からの遠隔操作を許す命令', 'a command that lets others control this machine'],

  'cloud-resource-delete': ['クラウドの物やデータの削除', 'deleting cloud resources or the data in them'],
  'helm-uninstall': ['サーバーの構成(Helm)の削除', 'removing a Helm release'],
  'kubectl-delete-broad': ['Kubernetes の広い範囲やデータの削除・退避', 'draining or deleting much of a Kubernetes cluster'],
  'hosted-repo-delete': ['GitHub や GitLab のリポジトリなどの削除', 'deleting a repository, branch or release on GitHub or GitLab'],
  'docker-volume-delete': ['Docker に保存したデータの削除', 'deleting data kept by Docker'],

  'deploy-to-production': ['本番への公開・本番の変更', 'deploying to production or changing it'],
  'npm-publish': ['パッケージの公開・取り消し・変更', 'publishing, unpublishing or changing a package'],
  'docker-push': ['コンテナのイメージやチャートの送信・削除', 'pushing or deleting a container image or a chart'],
  'kubernetes-apply-prod': ['本番の Kubernetes の変更', 'changing a production Kubernetes cluster'],
  'terraform-apply-or-destroy': ['サーバー構成の適用・削除・更新(Terraform、CDK)', 'applying, destroying or refreshing with Terraform or CDK'],
  'iac-state-surgery': ['Terraform や Pulumi の記録の書き換え・削除', 'editing or deleting the Terraform or Pulumi state'],
  'pulumi-up-destroy-refresh': ['サーバー構成の適用・削除(Pulumi)', 'applying or destroying with Pulumi'],

  'external-http-high-risk-domain': ['持ち出しによく使われる相手への通信', 'talking to a service often used to carry data away'],
  'env-dump-to-network': ['環境変数の外への送信', 'sending environment variables away'],
  'git-push-exfiltration': ['コードをいつもと違う形で送る操作', 'sending code away in an unusual way'],
  'git-remote-change': ['push の送り先の追加・変更', 'adding or changing where git pushes to'],
  'repo-made-public': ['コードやファイルを誰でも見られるようにする操作', 'making code or files public'],
  'packed-repo-upload': ['固めたコードの外への送信', 'sending packed code away'],

  'ci-workflow-write': ['自動処理(CI)の設定の変更', 'changing the CI settings'],
  'git-hooks-write': ['git の設定やフックの変更', 'changing a git hook or setting'],

  'mcp-unknown-tool-default': ['Velar が知らない MCP の道具', 'an MCP tool that Velar does not know'],
  'unclassified-tool-default': ['Velar が知らない道具', 'a tool that Velar does not know'],
}
export const NAMED_RULES = Object.keys(NAMES)

/** For a rule without a name above: what its category is about. */
const OF_CATEGORY: Record<(typeof RULES)[number]['category'], Name> = {
  secrets: ['鍵やパスワードを扱う操作', 'handling keys or passwords'],
  production_db: ['本番データベースの操作', 'an operation on a production database'],
  destructive_command: ['元に戻せない操作', 'an operation that cannot be undone'],
  deploy: ['本番の変更', 'a change of production'],
  exfiltration: ['外への送信', 'sending something away'],
  package_ci_config: ['自動処理や部品の設定の変更', 'changing CI or package settings'],
}
const OTHER: Name = ['危険な操作', 'a dangerous operation']
/** A rule that a person wrote (policy-content.ts): what it is about is not known here. */
const OF_PROJECT: Name = ['velar.yaml に書いたルール', 'a rule in velar.yaml']

export function shortName(ruleId: string, language: Language): string {
  if (ruleId.startsWith('user-')) return OF_PROJECT[language === 'ja' ? 0 : 1]
  const category = RULES.find((r) => r.id === ruleId)?.category
  const name = (Object.hasOwn(NAMES, ruleId) ? NAMES[ruleId] : category && OF_CATEGORY[category]) ?? OTHER
  return name[language === 'ja' ? 0 : 1]
}

/** So many reasons are named; the others are a number. */
const MAX_REASONS = 3
const sum = (numbers: Iterable<number>): number => [...numbers].reduce((a, b) => a + b, 0)

/** One to three lines, or none when nothing was stopped or hidden. */
export function turnLines(turn: Turn, language: Language): string[] {
  const ja = language === 'ja'
  const stops = sum(turn.stopped.values())
  const { late } = turn
  if (stops === 0 && late === 0 && turn.hidden === 0) return []
  const plural = (n: number) => (n === 1 ? '' : 's')
  // With some that no rule stopped, the number says that it leaves them out.
  const byRule = late === 0 ? '' : ja ? 'ルールで' : ' by a rule'
  const lines = [
    ja
      ? `Velar: ${turn.seen}回見て、${byRule}${stops === 0 ? '止めたものはありません' : `${stops}回止めました`}。`
      : `Velar: checked ${turn.seen} operation${plural(turn.seen)}, stopped ${stops === 0 ? 'none' : stops}${byRule}.`,
  ]
  if (stops > 0) {
    // Rules without a name of their own can share one.
    const named = new Map<string, number>()
    for (const [ruleId, n] of turn.stopped) {
      const name = shortName(ruleId, language)
      named.set(name, (named.get(name) ?? 0) + n)
    }
    const all = [...named].sort((a, b) => b[1] - a[1])
    const shown = all.slice(0, MAX_REASONS).map(([name, n]) => (n === 1 ? name : ja ? `${name}(${n}回)` : `${name} (${n} times)`))
    const rest = sum(all.slice(MAX_REASONS).map(([, n]) => n))
    if (rest > 0) shown.push(ja ? `ほか${rest}回` : `${rest} more`)
    lines.push(ja ? `止めた: ${shown.join('、')}` : `Stopped: ${shown.join('; ')}`)
  }
  if (late > 0) lines.push(ja ? `判定が間に合わず止めた: ${late}回。もう一度試せます` : `Stopped because the check took too long: ${late}. You can try again`)
  if (turn.hidden > 0) lines.push(ja ? `隠した: 出力の中の鍵やパスワード ${turn.hidden}個` : `Hidden: ${turn.hidden} key${plural(turn.hidden)} or password${plural(turn.hidden)} in the output of commands`)
  // Never more than three: then what was stopped shares one.
  if (lines.length > 3) lines.splice(1, 2, `${lines[1]}${ja ? '。' : '. '}${lines[2]}`)
  return lines
}
