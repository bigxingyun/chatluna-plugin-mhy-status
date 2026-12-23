import { readGateway, gatewayDefaults } from '../src/hsr-gateway.js'
import { label, stamp } from '../src/message.js'
const [version = gatewayDefaults.version, seed = gatewayDefaults.seed] = process.argv.slice(2)
try {
  const row = await readGateway({ version, seed }, AbortSignal.timeout(10000))
  console.log('【试运行】星铁国服', label[row.result] ?? '状态未知', '·', stamp(Date.now()))
  console.log('retcode:', row.retcode)
  if (row.host) console.log('网关：', row.host + ':' + row.port, '（实际登录尚未验证）')
  if (row.opensAt) console.log('预计开放：', stamp(Date.parse(row.opensAt)))
  if (row.result === 'unknown') process.exitCode = 1
} catch (e) {
  console.error('星铁网关状态未知：', e.cause?.code || e.message)
  process.exitCode = 1
}
