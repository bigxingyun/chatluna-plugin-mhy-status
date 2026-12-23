import Schema from 'schemastery'
import { cloudSource } from './genshin-cloud.js'
import { gatewaySource, gatewayDefaults, gatewayServer, buildGatewayURL } from './hsr-gateway.js'

export const games = {
  GI: ['原神', '天空岛'],
  HSR: ['崩坏：星穹铁道', '国服', '星铁', '崩铁'],
  ZZZ: ['绝区零', '国服'],
  HI3: ['崩坏3', '国服', '崩坏三'],
  HG2: ['崩坏学园2', '国服', '崩二'],
  TOT: ['未定事件簿', '国服', '未定']
}

export const defaults = {
  initial: '📡 《{game}》监控已启用\n{servers} · {status}\n检测时间：{time}',
  online: '🟢 《{game}》已开服\n区服：{servers}\n{duration}\n检测时间：{time}',
  offline: '🔴 《{game}》已停服\n区服：{servers}\n检测时间：{time}'
}

function templates(global) {
  return Schema.object(
    Object.fromEntries(
      Object.entries({
        initial: '监控启用',
        online: '恢复开放',
        offline: '停止服务'
      }).map(([key, label]) => [
        key,
        Schema.string()
          .role('textarea')
          .default(global ? defaults[key] : '')
          .description(label)
      ])
    )
  ).description((global ? '全局模板' : '专属模板，留空沿用全局') + '。变量 {game} {servers} {status} {time} {duration}')
}

const strings = () => Schema.array(Schema.string()).default([])
const target = Schema.object({
  platform: Schema.string().required().description('平台标识，如 onebot'),
  selfId: Schema.string().required().description('绑定的机器人账号'),
  kind: Schema.union([
    Schema.const('user').description('私聊'),
    Schema.const('channel').description('群聊或频道')
  ]).default('user'),
  id: Schema.string().required().description('用户、群或频道 ID'),
  guildId: Schema.string().default('').description('所属群组 ID，频道按需填写'),
  include: strings().description('指定官服，空列表表示全部及未来新增官服'),
  exclude: strings().description('全服订阅排除的区服'),
  test: Schema.boolean().default(false).description('管理员指定的试运行接收目标')
})

function section([title, primary], id) {
  return Schema.object({
    stage: Schema.union([
      Schema.const('disabled').description('暂不可用'),
      Schema.const('trial').description('试运行'),
      Schema.const('live').description('正式运行')
    ])
      .default('disabled')
      .description('完成真实维护验证后再手动切换到正式运行'),
    source: Schema.string()
      .default('')
      .description(
        (id === 'GI' ? '试运行填 cloud-cn 查询云·原神全局维护信息。' : '') +
          (id === 'HSR' ? '试运行填 gateway-cn 查询星铁国服网关状态。' : '') +
          '可信观测源 HTTPS 地址或 local（本地观测文件）。留空时不检测'
      ),
    servers: Schema.array(Schema.string())
      .default([primary])
      .description('国内官服名称，与观测记录一一对应。“国服”是待核实的默认名称。'),
    ...(id === 'HSR' ? { gateway: Schema.object({
      version: Schema.string().default(gatewayDefaults.version).description('星铁国服客户端游戏版本'),
      seed: Schema.string().default(gatewayDefaults.seed).description('对应版本 dispatch_seed')
    }).description('星铁网关参数（匿名查询）') } : {}),
    targets: Schema.array(target).default([]).description('订阅与测试目标'),
    templates: templates(false)
  }).description(title)
}

export const Config = Schema.object({
  normal: Schema.natural().min(10).max(86400).default(300).description('正常轮询间隔（秒）'),
  maintenance: Schema.natural().min(10).max(86400).default(30).description('停服轮询间隔（秒）'),
  templates: templates(true),
  ...Object.fromEntries(Object.entries(games).map(([id, game]) => [id, section(game, id)])),
  revision: Schema.string().hidden().default('')
})

export const ids = Object.keys(games)
export const keyOf = (t) => JSON.stringify([t.platform, t.kind, t.id])
export const subscribed = (t, server) => (t.include.length ? t.include.includes(server) : !t.exclude.includes(server))
export const enabled = (game) => game.stage !== 'disabled' && !!game.source
export const eligible = (game, t) => enabled(game) && (game.stage === 'live' || t.test)

export function validate(raw) {
  const config = Config(structuredClone(raw ?? {}))
  for (const id of ids) {
    const g = config[id]
    if (g.source === cloudSource) {
      if (id !== 'GI' || g.stage === 'live' || g.servers.length !== 1 || g.servers[0] !== '天空岛')
        throw Error('cloud-cn 仅供原神天空岛订阅试运行，不能用于正式开服推送')
    } else if (g.source === gatewaySource) {
      if (id !== 'HSR' || g.stage === 'live' || g.servers.length !== 1 || g.servers[0] !== gatewayServer)
        throw Error('gateway-cn 仅供星铁国服试运行，不能宣称实际可登录')
      buildGatewayURL(g.gateway)
    } else if (g.source && g.source !== 'local') {
      const u = new URL(g.source)
      if (u.protocol !== 'https:' || u.username || u.password) throw Error('请使用 HTTPS 观测源')
    }
    const names = new Set(g.servers)
    if (!names.size || names.size !== g.servers.length || g.servers.some((s) => !s.trim() || /[\s<>]/.test(s)))
      throw Error(games[id][0] + '：请填写唯一且不含空格的官服名称')
    const seen = new Set()
    for (const t of g.targets) {
      if (![t.id, t.selfId, t.platform].every((v) => v.trim() && v === v.trim()))
        throw Error('请填写平台、机器人和目标 ID')
      if (seen.has(keyOf(t))) throw Error(games[id][0] + '：该目标已绑定机器人，请编辑已有订阅')
      seen.add(keyOf(t))
      if (t.include.length && t.exclude.length) throw Error('指定区服时请清空排除列表')
      if ([...t.include, ...t.exclude].some((s) => !names.has(s))) throw Error('订阅中存在未知区服')
    }
  }
  return config
}
