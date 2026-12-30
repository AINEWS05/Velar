import path from 'node:path'
import { defaultConfigDir, resolveApiBaseUrl, type VelarConfig } from './config'
import type { Language } from './language'
import { plainText } from './plain-text'

/**
 * What `velar login` and `velar init` say of a connected computer (0.8.0): that
 * it is, and in four lines what is sent, what is not, where to, and how to end
 * it. The fields one by one: README, "What Velar sends vs. NEVER sends".
 */
export function connectedText(config: VelarConfig, language: Language, configDir: string = defaultConfigDir()): string {
  const org = plainText(config.orgId, 80)
  const to = plainText(resolveApiBaseUrl(config), 120)
  const file = path.join(configDir, 'config.json')
  return (
    language === 'ja'
      ? [
          `✔ Velar に接続済みです(組織 ${org})。`,
          '  送るもの: 判定の記録(日時、エージェント名、操作の種類、ルールの名前、結果、版)と、元の値に戻せない目印',
          '  送らないもの: 命令、ファイルの場所と中身、プロンプト、出力、鍵やパスワード',
          `  送り先: ${to}`,
          `  外し方: ${file} を消す(危険な操作を止める働きは残ります)`,
        ]
      : [
          `✔ Connected to Velar (org ${org}).`,
          '  Sent: the record of verdicts (time, agent, kind of operation, name of the rule, result, versions) and marks that do not give the original away',
          '  Never sent: commands, names and contents of files, prompts, output, keys and passwords',
          `  Sent to: ${to}`,
          `  To disconnect: delete ${file} (dangerous operations are still stopped)`,
        ]
  ).join('\n')
}
