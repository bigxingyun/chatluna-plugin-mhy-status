import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { sceneResponses, lookupCloud } from '../src/client-evidence.js'
import { stamp, label } from '../src/message.js'
import { isCloudStatus } from '../src/genshin-cloud.js'

const [file, sqlite] = process.argv.slice(2)
if (!file) throw Error('用法：node scripts/client-check.js <原神 output_log.txt> [status.sqlite]')
const db = sqlite ? new DatabaseSync(sqlite, { readOnly: true }) : undefined
try {
  const lookup = db && lookupCloud(db)
  const lines = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity })
  let count = 0
  for await (const at of sceneResponses(lines)) {
    count++
    const sample = lookup?.(at)
    const comparison =
      sample && isCloudStatus(sample.result)
        ? '上次云端采样 · ' +
          stamp(sample.observed) +
          ' · ' +
          label[sample.result] +
          ' · 相隔 ' +
          Math.round((at - sample.observed) / 1000) +
          ' 秒'
        : '无此前的云端样本'
    console.log(stamp(at), 'cn_gf01 · 收到场景完成响应', lookup ? comparison : '')
  }
  console.log('共', count, '条。时间按北京时间解析。场景切换也会触发响应，无法单独据此确定开服时刻。')
} finally {
  db?.close()
}
