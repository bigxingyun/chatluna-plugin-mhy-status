import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { open } from './src/storage.js'
import { settings } from './src/settings.js'
import { detectors } from './src/detect.js'
import { monitor } from './src/monitor.js'
import { commands } from './src/commands.js'

export { Config } from './src/config.js'
export const name = 'mhy-status'
export const inject = ['koishi', 'chat', 'chatluna_config', 'permissions']

// Same identities as ChatLuna v2's Satori routeOf. Do not let an offline
// transport queue obsolete notices; the monitor reconciles delivery itself.
export function route(t) {
  const isDirect = t.kind === 'user'
  const scope = isDirect ? 'user' : 'channel'
  const key = ['satori', t.platform, t.selfId, scope, isDirect ? ':' + t.id : t.id].join(':')
  const routeHash = createHash('sha256').update(key).digest('hex')
  const now = Date.now()
  return {
    source: 'satori',
    scope,
    canonicalKey: Object.freeze(key.split(':')),
    lane: 'default',
    routeHash,
    id: 'r-' + routeHash.slice(0, 12),
    createdAt: now,
    updatedAt: now,
    target: {
      platform: t.platform,
      selfId: t.selfId,
      isDirect,
      userId: isDirect ? t.id : '',
      ...(!isDirect ? { channelId: t.id, ...(t.guildId ? { guildId: t.guildId } : {}) } : {})
    }
  }
}

export function apply(ctx, initial) {
  const base = ctx.baseUrl ? fileURLToPath(new URL('.', ctx.baseUrl)) : process.cwd()
  const root = join(base, 'data', name)
  const instance = encodeURIComponent(ctx.fiber.entry?.id || 'default').replaceAll('.', '%2E')
  const db = open(join(root, instance))
  const controller = new AbortController()
  const { signal } = controller
  const warn = (text) => ctx.logger.warn(text)
  let timer
  ctx.effect(() => () => {
    controller.abort()
    clearInterval(timer)
    db.close()
  })
  const send = async (target, text) => {
    signal.throwIfAborted()
    const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    const result = await ctx.chat.send(route(target), escaped, { hold: false })
    if (!result?.messageIds?.length) throw Error('目标未确认送达')
  }
  const store = settings(ctx, db, initial, (old, current) => worker.reconcile(old, current))
  const worker = monitor({ db, config: store.get, detectors: detectors(root, signal), send, signal, warn })
  worker.reconcile(null, store.get())
  commands(ctx, store, worker, send, signal, warn)
  const tick = () =>
    worker.tick().catch((e) => {
      if (!signal.aborted) warn('监控任务失败：' + e.name)
    })
  ctx.on('bot-status-updated', (bot) => {
    if (bot.status === 1) {
      worker.wake()
      void tick()
    }
  })
  timer = setInterval(tick, 1000)
  timer.unref()
  void tick()
}
