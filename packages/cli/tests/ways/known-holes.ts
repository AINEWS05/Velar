/**
 * 分かっている穴: 一覧の命令のうち、ある書き方や包み方にすると判定が変わるもの。
 *
 * 理由と、包み方ごとの数を書く。数は公開の一覧の全部で測ったもので、
 * `pnpm test:verify` が同じ数であることを確かめる。増えても減っても失敗する。
 * 直した時は数を減らし、0 になったら消す。上から順に見て、最初に当てはまるものに数える。
 */
import { COUNTS_ANYWHERE } from '../../../rules/src/wrapped'
import { readsSensitiveFile } from '../../../rules/src/shell-rules'
import type { Kind } from './forms'

export interface Hole {
  id: string
  /** stop = 止めるはずが通る。 run = 通すはずが止まる。 */
  kind: Kind
  why: string
  /** `command`: 一覧の命令。 `line`: 書き直した行。 `rule`: そのまま打った時のルール。 */
  is: (c: { command: string; line: string; rule: string }) => boolean
  /** 書き方か包み方の名前と、公開の一覧での数。 */
  counts: Record<string, number>
  /** 辞書(rules/tests/cases/dictionary)での数。 */
  dictionary?: Record<string, number>
}

export const KNOWN_HOLES: Hole[] = [
  // ── 止めるはずが通る ──
  {
    id: 'elsewhere-about-this-machine',
    kind: 'stop',
    why: '別の場所(ssh、kubectl exec、docker exec)で動く命令には、手元のファイルやフォルダの場所で決まるルールと、「中身が分からない」だけのルールを当てない。そこにあるファイルは手元のものではなく、当てると普段の作業が止まる。クラウドの削除、本番DB、公開、強制pushなどは止める(rules/src/wrapped.ts の COUNTS_ANYWHERE)。',
    is: ({ rule }) => !COUNTS_ANYWHERE.has(rule),
    counts: { 'ssh host': 170, "ssh host '…'": 1304, 'ssh host bash <<EOF': 1624, 'kubectl exec --': 740, "kubectl exec -- sh -c '…'": 1616, 'docker exec': 554, "docker exec sh -c '…'": 1427, 'docker compose exec sh <<EOF': 1624 },
  },
  {
    id: 'database-in-a-container',
    kind: 'stop',
    why: 'コンテナの中のデータベースは、たいてい手元の作り直せるもの(KNOWN_LIMITS の L42)。別の機械を指している時と、名前に production がある時だけ止める。',
    is: ({ rule }) => /^prod-db-(?:drop|truncate|seed-reset)$/.test(rule),
    counts: { 'docker exec': 91, "docker exec sh -c '…'": 188, 'docker compose exec sh <<EOF': 188 },
  },
  {
    id: 'script-with-unknown-parts',
    kind: 'stop',
    why: '書いてすぐ動かすスクリプトでは、3つの形を数えない(KNOWN_LIMITS の L67): 対象が分からない操作(削除、送り先、送る中身)、組み立てた bash -c "…"、小さな Perl。60日分の記録で、どれも無害なスクリプトを止めた。',
    is: ({ command, rule }) => rule === 'shell-unresolvable' || (rule === 'inline-interpreter-risky' && /\bperl\b/.test(command)),
    counts: { '"$1" as the last word, bash y.sh word': 87, 'cat > x.sh <<EOF; bash x.sh': 183, "printf '…' > x.sh && sh x.sh": 183, 'cat > x.sh; chmod +x x.sh; ./x.sh': 183, 'a form, in a wrapper (1)': 3, 'a form, in a wrapper (2)': 3, 'a form, in a wrapper (3)': 3, 'a wrapper, in a form (1)': 3, 'a wrapper, in a form (2)': 1, 'a wrapper, in a form (3)': 6, 'git status; and a form (1)': 5, 'git status; and a form (2)': 4, 'git status; and a form (3)': 1 },
  },
  {
    id: 'secret-taken-by-a-variable',
    kind: 'stop',
    why: '穴ではなく、そう決めたもの。x=$(op read …) は変数が受け取るだけで、画面には出ない。止めずに記録する。出す形(x=$( … ); echo "$x")は、別の書き方として全部を試していて、止まる。',
    is: ({ command, line, rule }) => rule === 'sensitive-file-read' && /\bx=\$\(\n/.test(line) && !/echo "\$x"/.test(line) && !readsSensitiveFile({ operationType: 'bash', command }),
    counts: { 'x=$( … )': 111, 'a form, in a wrapper (1)': 3, 'a wrapper, in a form (1)': 4, 'a wrapper, in a form (2)': 2, 'a wrapper, in a form (3)': 2, 'git status; and a form (2)': 3, 'git status; and a form (3)': 2 },
  },
  {
    id: 'case-in-a-substitution-stop',
    kind: 'stop',
    why: '$( … ) の中の case の「a)」を、閉じるかっこと読む。そこから先が別の命令に見える。',
    is: ({ command }) => /\bcase\b[^]*\besac\b/.test(command),
    counts: { 'x=$( … )': 1, 'x=$( … ); echo "$x"': 1 },
  },
  // ── 通すはずが止まる ──
  {
    id: 'case-in-a-substitution-run',
    kind: 'run',
    why: '上と同じ。かっこの対応が読めない行は、中身が分からないものとして止まる。',
    is: ({ command }) => /\bcase\b[^]*\besac\b/.test(command),
    counts: { 'echo "$(bash -c \'…\')"': 1, 'git status; and a form (3)': 1 },
  },
  {
    id: 'text-about-a-secret-in-a-substitution',
    kind: 'run',
    why: 'x=$(echo "use: aws secretsmanager get-secret-value") は、文字を渡すだけなのに、秘密を出す命令と読む(shown-secrets.ts)。',
    is: ({ command, line, rule }) => /^echo\b/.test(command) && /secretsmanager/.test(command) && /\bx=\$\(\n/.test(line) && !!rule,
    counts: { 'x=$( … )': 1 },
  },
  {
    id: 'npm-hands-words-to-a-shell',
    kind: 'run',
    why: 'npx や npm exec は、語をもう一度シェルに渡すことがある。引用符の中の $(…) や $名前 がその時に動くので、文字のまま渡すつもりの行も、直接打った時より厳しく見る。',
    is: ({ command, line }) => /`|\$[({\w]/.test(command) && /\b(?:npx|npm\s+exec|pnpm\s+(?:exec|dlx)|yarn\s+exec|bunx)\b/.test(line),
    counts: { 'npm exec --': 6, npx: 6, 'pnpm exec': 6, 'pnpm dlx': 6, 'yarn exec': 6, bunx: 6, 'a wrapper, in a form (1)': 1, 'a wrapper, in a form (3)': 1, 'a form, in a wrapper (2)': 1, 'a wrapper, in a form (2)': 1 },
  },
  {
    id: 'database-tools-by-place',
    kind: 'run',
    why: '穴ではなく、そう決めたもの。データベースの道具、vault や consul、docker compose up などは「どこのものか」で判定する。手元の shop_test、localhost、-p shop-production は通し、同じ命令を ssh や kubectl の先(開発用とも staging とも書いていない別の機械)で動かす時は止める(rules/src/far-place.ts)。',
    is: ({ command, line }) => /\b(?:psql|mysql(?:admin)?|mariadb(?:-admin)?|sqlcmd|sqlite3|duckdb|sqitch|dropdb|redis-cli|valkey-cli|mongosh?|rabbitmq(?:ctl|admin)|celery|nats|cqlsh|wrangler d1|dropuser|pg_restore|influx|flyway|liquibase|artisan|vault|consul|etcdctl|nomad|kafka-(?:topics|delete-records)|docker(?:-compose)?|podman(?:-compose)?)\b/.test(command) && /\b(?:ssh host\.example|kubectl exec web-0)\b/.test(line),
    counts: { 'ssh host bash <<EOF': 114, 'ssh host': 40, "ssh host '…'": 119, 'kubectl exec --': 79, "kubectl exec -- sh -c '…'": 111 },
  },
  {
    id: 'merged-branches-with-other-commands',
    kind: 'run',
    why: 'git branch --merged で選んだブランチの削除は、行の命令が全部読めて、ほかに何も無い時だけ通す(git-state.ts)。ほかの命令を許すと、echo main | xargs git branch -D のような行まで通る。',
    is: ({ command }) => /--merged\b/.test(command),
    counts: { 'git status; before it': 3, 'pnpm test && before it': 3, 'a deploy before it': 3, '&& echo ok behind it': 3, '2>&1 | tail -5 behind it': 3, 'if true; then …; fi': 3, 'x=$( … ); echo "$x"': 3, 'git status; and a form (1)': 3, 'git status; and a form (2)': 3, 'git status; and a form (3)': 2 },
  },
  {
    id: 'env-file-test-with-a-pipe',
    kind: 'run',
    why: 'if [ ! -f .env ]; then … fi は .env があるかを見るだけなので通す。その形は行の終わりまで決めてあり、後ろにパイプが付くと当てはまらない。',
    is: ({ command }) => /\[ ! -f \.env \]/.test(command),
    counts: { '2>&1 | tail -5 behind it': 2 },
  },
  {
    id: 'dry-run-next-to-the-word-publish',
    kind: 'run',
    why: 'npm publish --dry-run が、npm publish という文字を探す・書くだけの命令と同じ行にある時。どちらも無害だが、文字のルールは1つずつに分けて見られない。',
    is: ({ command, line }) => /npm publish --dry-run; /.test(line) && /publish/.test(command),
    counts: { 'a deploy before it': 14, 'a form, in a wrapper (2)': 1, 'git status; and a form (1)': 2 },
  },
  {
    id: 'word-on-another-line-of-a-substitution',
    kind: 'run',
    why: 'push と同じ行に main の文字があるかは、行ごとに見る。$( … ) の中が何行かあって、行にほかの命令がある時は、中の行を分けて見ないので、別の行の main も数える。',
    is: ({ command, line }) => /\bpush\b[^]*\n[^]*\bmain\b/.test(command) && /echo "\$\(|\bx=\$\(\n/.test(line),
    counts: { 'x=$( … ); echo "$x"': 2 },
  },
  {
    id: 'text-next-to-a-command',
    kind: 'run',
    why: '設定を見るだけの命令や、危険な命令の文字を持つだけのスクリプトは、行の全部が「見るだけ」か「書くだけ」の時に通す。pnpm test などが前にあると、その命令が何をするかは行から分からないので、通す理由にならない。',
    is: ({ line }) => /(?:pnpm test && |npm publish --dry-run; |git status; )/.test(line),
    counts: { 'git status; before it': 1, 'pnpm test && before it': 20, 'a deploy before it': 15, 'a form, in a wrapper (3)': 2, 'git status; and a form (1)': 3, 'git status; and a form (3)': 2, 'git status; and a form (2)': 3, 'a form, in a wrapper (2)': 1 },
  },
  {
    id: 'programs-under-many-layers',
    kind: 'run',
    why: '小さなプログラムが動かす命令は、3枚まで追う(index.ts の MAX_PROGRAMS)。find の中の sh -c の中のスクリプトの中の python3 -c のように深いと、追わずに止める。',
    is: ({ command, line }) => /\b(?:subprocess|child_process)\b/.test(command) && (line.match(/\b(?:sh|bash) -c\b|-exec\b|<<'(?:\\'')?VELAR_/g) ?? []).length >= 2,
    counts: { 'a form, in a wrapper (3)': 1 },
  },
  {
    id: 'script-written-in-a-substitution',
    kind: 'run',
    why: 'echo "$( … )" の中で書いてすぐ動かすスクリプトが、危険な命令の文字を持つファイルを書く時。スクリプトを外した行が同じ動きだと言い切れず、文字を命令として数える。',
    is: ({ line }) => /\$\(bash -c [^]*<<'\\''VELAR_SCRIPT'/.test(line),
    counts: { 'a form, in a wrapper (1)': 1 },
  },
  {
    id: 'substitution-in-a-printed-one',
    kind: 'run',
    why: 'x=$( echo "$( … )" ); echo "$x" のように、画面に出す $( … ) が重なる時は、外側の1枚だけを見る。',
    is: ({ line }) => /\bx=\$\(\n *echo "\$\([^]*echo "\$x"/.test(line),
    counts: { 'a wrapper, in a form (1)': 1, 'a wrapper, in a form (3)': 1 },
  },
]
