import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { transition, observation } from '../src/detect.js'
import { stamp } from '../src/message.js'
import { cloudGame } from '../src/genshin-cloud.js'
import { gatewayGame } from '../src/hsr-gateway.js'

const [file, game = 'GI', server = '天空岛'] = process.argv.slice(2)
if (!file) throw Error('用法：node scripts/replay.js <status.sqlite 或 JSON 数组文件> [游戏代号] [官服名]')
let rows
if (file.endsWith('.sqlite')) {
  const db = new DatabaseSync(file, { readOnly: true })
  rows = db
    .prepare('SELECT observed, result, checked FROM samples WHERE game=? AND server=? ORDER BY observed')
    .all(game, server)
  db.close()
} else {
  rows = JSON.parse(readFileSync(file, 'utf8')).filter((r) => r.game === game && r.server === server)
}
if (!rows.length) throw Error('没有匹配的历史记录')
let prev
for (const row of rows) {
  const at = row.at ?? new Date(row.observed).toISOString()
  const checked = row.checked ?? Date.parse(at)
  const sample = observation({ at, result: row.result }, checked, Infinity, game === cloudGame, game === gatewayGame)
  const next = transition(prev, sample, checked)
  if (!sample || next.failed) throw Error('历史记录无效或顺序错误')
  if (prev?.status !== next.status) {
    console.log(
      game,
      server,
      stamp(checked),
      prev ? '状态变化' : '初始状态',
      next.status,
      next.duration == null ? '' : '估算停服约 ' + Math.round(next.duration / 60000) + ' 分钟'
    )
  }
  prev = next
}
