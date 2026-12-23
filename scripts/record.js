// Use only after checking the actual game client. This writes a local
// observation, not a command to open, close or sign in to the game.
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { ids } from '../src/config.js'
const [game, name, result, base = '.'] = process.argv.slice(2)
if (!ids.includes(game) || !name || !['entered', 'maintenance', 'unknown'].includes(result)) {
  throw Error('用法：node scripts/record.js GI 天空岛 entered|maintenance|unknown [ChatLuna实例目录]')
}
const root = resolve(base, 'data', 'mhy-status')
mkdirSync(root, { recursive: true })
const file = join(root, game + '.json')
const doc = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { game, region: 'CN', servers: [] }
if (doc.game !== game || doc.region !== 'CN') throw Error('观测记录不匹配')
doc.servers = doc.servers.filter((row) => row.name !== name)
doc.servers.push({ name, result, at: new Date().toISOString() })
const tmp = file + '.' + process.pid + '.tmp'
writeFileSync(tmp, JSON.stringify(doc, null, 2), { flag: 'wx' })
renameSync(tmp, file)
console.log('已记录本次客户端观测', file, name, result)
