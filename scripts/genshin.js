import { readNotice, noticeText } from '../src/genshin.js'
import { detectors } from '../src/detect.js'
import { cloudSource } from '../src/genshin-cloud.js'
import { label, stamp } from '../src/message.js'
const cloud = process.argv.includes('--cloud')
try {
  const signal = AbortSignal.timeout(15000)
  if (cloud) {
    const row = (await detectors('.', signal).GI(cloudSource)).get('天空岛')
    console.log('【试运行】《云·原神》国服', stamp(Date.parse(row.at)), label[row.result], '· 天空岛能否进入尚未核实')
  } else console.log(noticeText(await readNotice(signal)))
} catch (e) {
  console.error(cloud ? '云·原神维护状态未知：' : '无法读取原神官方维护预告：', e.cause?.code || e.message)
  process.exitCode = 1
}
