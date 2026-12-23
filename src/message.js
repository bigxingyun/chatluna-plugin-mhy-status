import { games, defaults } from './config.js'
import { cloudSource } from './genshin-cloud.js'
import { gatewaySource } from './hsr-gateway.js'

export const label = {
  online: '正常开放',
  offline: '停服中',
  'cloud-clear': '云端未报告全局维护',
  'cloud-notice': '云端有全局维护信息',
  'gateway-ready': '网关已返回有效连接信息',
  'gateway-maintenance': '网关报告停服维护'
}
export const stamp = (time) => new Date(time + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ') + ' UTC+8'

function duration(ms) {
  const mins = Math.floor(ms / 60000)
  if (mins < 1) return '不足 1 分钟'
  return '约 ' + (mins >= 60 ? Math.floor(mins / 60) + ' 小时 ' : '') + (mins % 60) + ' 分钟'
}

export function render(config, id, event, rows) {
  const game = config[id]
  if (game.source === cloudSource) {
    const row = rows[0]
    const info =
      event === 'initial'
        ? label[row.status]
        : row.status === 'cloud-clear'
          ? '全局维护信息已撤下'
          : '检测到全局维护信息'
    return '【试运行】《云·原神》国服 · ' + info + '\n天空岛能否进入尚未核实\n检测时间：' + stamp(row.checked)
  }
  if (game.source === gatewaySource) {
    const row = rows[0]
    const lines = ['【试运行】《崩坏：星穹铁道》国服 · ' + label[row.status]]
    if (row.status === 'gateway-maintenance' && row.opensAt != null) lines.push('预计开放：' + stamp(row.opensAt))
    if (event === 'gateway-ready' && row.duration != null) lines.push('观测到的网关维护时长：' + duration(row.duration))
    lines.push('实际登录尚未核实', '检测时间：' + stamp(row.checked))
    return lines.join('\n')
  }
  const template = game.templates[event].trim() || config.templates[event].trim() || defaults[event]
  const fields = {
    game: games[id][0],
    servers: rows.map((r) => r.server).join('、'),
    status: label[rows[0].status],
    time: stamp(Math.max(...rows.map((r) => r.checked))),
    duration:
      event !== 'online'
        ? ''
        : rows
            .filter((r) => r.duration != null)
            .map((r) => (rows.length > 1 ? r.server + ' · ' : '') + '停服' + duration(r.duration))
            .join('\n')
  }
  const content = template
    .split('\n')
    .filter((line) => fields.duration || !line.includes('{duration}') || /\{(game|servers|status|time)\}/.test(line))
    .join('\n')
    .replace(/\{(game|servers|status|time|duration)\}/g, (_, key) => fields[key])
    .trim()
  return (
    (game.stage === 'trial' ? '【试运行】' : '') + (content || fields.game + ' ' + fields.servers + ' ' + fields.status)
  )
}
