import { ids, games, keyOf, subscribed, enabled } from './config.js'
import { publicMaintenance } from './genshin.js'

const names = ['订阅', '退订', '我的订阅', '群订阅', '群退订', '群订阅列表', '服务器状态']

export async function canManage(ctx, s) {
  const { platform, selfId, userId: user, guildId: guild, channelId: channel } = s
  const subject = { platform, selfId, user, guild, channel, isDirect: false }
  const authority = await ctx.permissions?.levelOf(subject, s)
  if (authority >= 5) return true
  let member = s.event?.member
  if (!member?.roles && guild && s.bot?.getGuildMember) {
    member = await s.bot.getGuildMember(guild, user).catch(() => null)
  }
  return member?.roles?.some((role) => ['owner', 'admin'].includes(role.id)) ?? false
}

function describe(game, t) {
  const range = t.include.length
    ? t.include.join('、')
    : '全部官服' + (t.exclude.length ? '（排除 ' + t.exclude.join('、') + '）' : '')
  const phase = !enabled(game)
    ? '检测暂不可用，接入后自动启用'
    : game.stage === 'trial'
      ? t.test
        ? '测试目标'
        : '试运行中，正式开放后启用'
      : '已启用'
  return range + ' · ' + phase + ' · 机器人 ' + t.selfId
}

export function modify(game, target, remove, server) {
  const pos = game.targets.findIndex((t) => keyOf(t) === keyOf(target))
  const old = game.targets[pos]
  if (old && old.selfId !== target.selfId)
    return '该游戏已绑定机器人 ' + old.selfId + '，请联系原机器人或在控制台更换绑定。'
  if (remove && (!old || (server && !subscribed(old, server)))) return '未订阅该区服。'
  if (remove && !server) {
    game.targets.splice(pos, 1)
    return '已退订该游戏。'
  }
  const t = old ?? { ...target, include: server ? [server] : [], exclude: [], test: false }
  if (!old) game.targets.push(t)
  else if (remove) {
    if (!t.include.length) t.exclude.push(server)
    else {
      t.include = t.include.filter((n) => n !== server)
      if (!t.include.length) {
        game.targets.splice(pos, 1)
        return '已退订该游戏。'
      }
    }
  } else if (!server) {
    t.include = []
    t.exclude = []
  } else if (!subscribed(t, server)) {
    if (t.include.length) t.include.push(server)
    else t.exclude = t.exclude.filter((n) => n !== server)
  } else return '已订阅，无需重复操作。'
  return (remove ? '已退订 ' + server + '，当前范围：' : '已订阅：') + describe(game, t)
}

export function commands(ctx, settings, monitor, send, signal, warn) {
  const getNotice = publicMaintenance(signal)
  ctx.command('原神维护', { owner: 'mhy-status' }).action(async () => {
    if (!signal.aborted) return getNotice()
  })
  for (const name of names) {
    const group = name.startsWith('群')
    const listing = name === '我的订阅' || name === '群订阅列表'
    const query = name === '服务器状态'
    const remove = name.endsWith('退订')
    const args = listing ? '' : ' [game:string] [server:string]'
    ctx.command(name + args, { owner: 'mhy-status' }).action(async ({ session: s }, title, server) => {
      if (!s?.userId || !s.selfId || !s.platform || signal.aborted) return
      try {
        const cfg = settings.get()
        const id = ids.find((k) => [k, games[k][0], ...games[k].slice(2)].includes(title))
        if (!listing) {
          if (query && !title) return await monitor.query()
          if (!id) return '可选游戏：' + ids.map((k) => games[k][0]).join('、')
          if (server && !cfg[id].servers.includes(server)) return '可选官服：' + cfg[id].servers.join('、')
          if (query) return await monitor.query(id, server)
        }
        if (group) {
          if (s.isDirect || !s.channelId) return '请在群聊或频道内使用。'
          if (!(await canManage(ctx, s))) return '仅群主、管理员或机器人管理员可管理本会话订阅。'
        }
        const target = {
          kind: group ? 'channel' : 'user',
          id: group ? s.channelId : s.userId,
          platform: s.platform,
          selfId: s.selfId,
          guildId: group ? (s.guildId ?? '') : ''
        }
        const privateFromGroup = !group && !s.isDirect
        if (listing) {
          const lines = ids.flatMap((k) =>
            cfg[k].targets
              .filter((t) => keyOf(t) === keyOf(target))
              .map((t) => games[k][0] + ' · ' + describe(cfg[k], t))
          )
          const text = lines.join('\n') || '暂无订阅。'
          if (!privateFromGroup) return text
          try {
            await send(target, text)
          } catch {
            return '请私聊机器人发送「我的订阅」。'
          }
          return '已私聊发送订阅列表。'
        }
        if (privateFromGroup && !remove) {
          const existing = cfg[id].targets.find((t) => keyOf(t) === keyOf(target))
          if (
            !existing ||
            (existing.selfId === target.selfId &&
              (server ? !subscribed(existing, server) : existing.include.length || existing.exclude.length))
          ) {
            try {
              await send(target, '正在为你确认《' + games[id][0] + '》私聊推送通道。')
            } catch {
              return (
                '无法主动发送私聊消息，未创建订阅。请私聊机器人发送「订阅 ' +
                title +
                (server ? ' ' + server : '') +
                '」。'
              )
            }
          }
        }
        if (signal.aborted) return
        const message = await settings.edit(id, (g) => {
          if (server && !g.servers.includes(server)) throw Error('区服列表已变更')
          return modify(g, target, remove, server)
        })
        const reply = '《' + games[id][0] + '》' + (privateFromGroup ? message.split(' · 机器人')[0] : message)
        const cached = !remove && monitor.cached(id, server, target)
        return cached ? reply + '\n' + cached : reply
      } catch (error) {
        warn('指令执行失败：' + name + ' (' + error.name + ')')
        return '操作未确认，请刷新订阅列表后重试。'
      }
    })
  }
}
