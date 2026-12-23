import { isDeepStrictEqual } from 'node:util'
import { ids, games, keyOf, subscribed, eligible, enabled } from './config.js'
import { observation, transition } from './detect.js'
import { label, render, stamp } from './message.js'
import { cloudGame, cloudSource, isCloudStatus } from './genshin-cloud.js'
import { gatewayGame, gatewaySource, isGatewayStatus, gatewayKey } from './hsr-gateway.js'
const sourceFamily = (status) => isCloudStatus(status) ? 'cloud' : isGatewayStatus(status) ? 'gateway' : 'admission'

const stateKey = (id, server) => JSON.stringify([id, server])
const sentKey = (id, server, target) => JSON.stringify([id, server, keyOf(target)])
const interval = (cfg, state) =>
  (['offline', 'cloud-notice', 'gateway-maintenance'].includes(state?.status) ? cfg.maintenance : cfg.normal) * 1000
const fresh = (cfg, state, now) => state?.status && !state.failed && state.at + interval(cfg, state) > now
const subscribedTo = (game, server) => game.targets.some((t) => subscribed(t, server))
const active = (game, t, server) => eligible(game, t) && subscribed(t, server)

export function monitor({ db, config, detectors, send, signal, warn, clock = Date.now }) {
  const states = new Map(
    db
      .prepare('SELECT * FROM state')
      .all()
      .map((row) => [row.k, JSON.parse(row.body)])
  )
  const saveState = db.prepare('INSERT OR REPLACE INTO state VALUES(?,?)')
  const sample = db.prepare('INSERT OR IGNORE INTO samples VALUES(?,?,?,?,?)')
  const prune = db.prepare('DELETE FROM samples WHERE checked < ?')
  const last = db.prepare('SELECT status FROM sent WHERE k=?')
  const delivered = db.prepare('INSERT OR REPLACE INTO sent VALUES(?,?)')
  const forget = db.prepare('DELETE FROM sent WHERE k=?')
  const inflight = new Map()
  const retry = new Map()
  const due = new Map()
  const resend = new Map()
  let pruneAt = 0
  const state = (id, name) => states.get(stateKey(id, name))

  function reconcile(before, after) {
    for (const id of ids) {
      const old = before?.[id]
      const game = after[id]
      if (
        old &&
        isDeepStrictEqual(game, old) &&
        before.normal === after.normal &&
        before.maintenance === after.maintenance
      )
        continue
      for (const server of new Set([...(old?.servers ?? []), ...game.servers])) {
        const k = stateKey(id, server)
        const cached = states.get(k)
        if (cached && (!game.servers.includes(server) || cached.source !== game.source || !enabled(game) ||
          (game.source === gatewaySource && cached.gatewayKey !== gatewayKey(game.gateway)))) {
          db.prepare('DELETE FROM state WHERE k=?').run(k)
          states.delete(k)
        }
        for (const t of old?.targets ?? []) {
          if (
            !game.servers.includes(server) ||
            !game.targets.some((n) => keyOf(n) === keyOf(t) && active(game, n, server))
          ) {
            forget.run(sentKey(id, server, t))
          }
        }
        due.delete(k)
      }
      resend.delete(id)
      retry.delete(id)
    }
  }

  async function notify(id, cfg) {
    const game = cfg[id]
    let pending = false
    for (const t of game.targets) {
      if (signal.aborted) return
      if (!eligible(game, t)) continue
      const groups = new Map()
      for (const server of game.servers) {
        const row = state(id, server)
        if (!subscribed(t, server) || !fresh(cfg, row, clock())) continue
        const k = sentKey(id, server, t)
        const previous = last.get(k)?.status
        if (previous === row.status) continue
        const event = previous && sourceFamily(previous) === sourceFamily(row.status) ? row.status : 'initial'
        const group = event + ':' + row.status
        if (!groups.has(group)) groups.set(group, [])
        groups.get(group).push({ server, ...row, k })
      }
      for (const [group, rows] of groups) {
        if (signal.aborted) return
        if (cfg !== config()) {
          resend.set(id, 0)
          return
        }
        try {
          await send(t, render(cfg, id, group.split(':')[0], rows))
          if (signal.aborted) return
          for (const r of rows) {
            const current = config()[id]
            if (current.targets.some((n) => keyOf(n) === keyOf(t) && active(current, n, r.server)))
              delivered.run(r.k, r.status)
          }
        } catch {
          pending = true
          warn(id + '：发送未确认，将仅重试最新状态')
        }
      }
    }
    if (pending) resend.set(id, clock() + 30000)
    else resend.delete(id)
  }

  async function check(id, query) {
    const cfg = config()
    const game = cfg[id]
    if (!enabled(game) || signal.aborted) return
    const now = clock()
    const names = game.servers.filter((name) => {
      if (query && query !== true && query !== name) return false
      if (!query && !subscribedTo(game, name)) return false
      const k = stateKey(id, name)
      if (!query && (due.get(k) ?? 0) > now) return false
      const cached = states.get(k)
      if (!fresh(cfg, cached, now)) return true
      due.set(k, cached.at + interval(cfg, cached))
      return false
    })
    let refreshed = false
    if (names.length && (retry.get(id) ?? 0) <= now) {
      let results
      try {
        results = await detectors[id](game.source, game.gateway)
      } catch {
        if (signal.aborted) return
        warn(id + '：读取观测源失败，保留上次确认状态')
      }
      if (signal.aborted || config() !== cfg) return
      const checked = clock()
      if (checked >= pruneAt) {
        prune.run(checked - 90 * 86400000)
        pruneAt = checked + 86400000
      }
      let incomplete = false
      for (const name of names) {
        const k = stateKey(id, name)
        const prev = states.get(k)
        const raw = results?.get(name)
        const cloud = game.source === cloudSource
        const gateway = game.source === gatewaySource
        const ttl = ['maintenance', 'cloud-notice', 'gateway-maintenance'].includes(raw?.result) ? cfg.maintenance : cfg.normal
        const valid = observation(raw, checked, ttl * 1000, cloud, gateway)
        const next = transition(prev, valid, checked)
        next.source = game.source
        if (gateway) next.gatewayKey = gatewayKey(game.gateway)
        if (next.failed) incomplete = true
        else {
          sample.run(cloud ? cloudGame : gateway ? gatewayGame : id, name, next.at, checked, raw.result)
          refreshed = true
        }
        states.set(k, next)
        saveState.run(k, JSON.stringify(next))
        due.set(k, next.failed ? checked + 30000 : Math.max(checked + 1000, next.at + interval(cfg, next)))
      }
      if (incomplete) retry.set(id, checked + 10000)
      else retry.delete(id)
    }
    if (!signal.aborted && config() === cfg && (!query || refreshed)) await notify(id, cfg)
  }

  async function run(id, query = false) {
    if (signal.aborted) return
    const previous = inflight.get(id)
    if (previous) {
      await previous
      // An explicit query may also require servers outside the poll's scope.
      if (query && previous.query !== true && previous.query !== query) return run(id, query)
      return
    }
    const task = check(id, query).finally(() => inflight.delete(id))
    task.query = query
    inflight.set(id, task)
    await task
  }

  async function tick() {
    if (signal.aborted) return
    const cfg = config()
    await Promise.all(
      ids
        .filter((id) => {
          const g = cfg[id]
          if (!enabled(g) || !g.targets.length) return false
          return (
            (resend.get(id) ?? Infinity) <= clock() ||
            g.servers.some((s) => subscribedTo(g, s) && (due.get(stateKey(id, s)) ?? 0) <= clock())
          )
        })
        .map((id) => run(id))
    )
  }

  async function query(id, server) {
    const selected = id ? [id] : ids
    await Promise.all(selected.map((key) => run(key, server || true)))
    return describe(selected, server)
  }

  function describe(selected, server, target) {
    const cfg = config()
    return selected
      .map((key) => {
        const g = cfg[key]
        const title =
          g.source === cloudSource ? '《云·原神》国服全局维护查询，天空岛能否进入尚未核实' :
            g.source === gatewaySource ? '《崩坏：星穹铁道》国服网关查询，实际登录尚未核实' : '《' + games[key][0] + '》'
        if (!enabled(g)) return title + ' 检测暂不可用'
        const items = g.servers
          .filter((s) => (!server || s === server) && (!target || subscribed(target, s)))
          .map((s) => {
            const row = state(key, s)
            return (
              (g.source === cloudSource ? '' : s + ' · ') +
              (fresh(cfg, row, clock()) ? label[row.status] + ' · ' + stamp(row.checked) +
                (row.status === 'gateway-maintenance' && row.opensAt != null ? ' · 预计开放 ' + stamp(row.opensAt) : '') : '状态未知')
            )
          })
        if (!items.length) return ''
        const flag = g.stage === 'trial' ? '（检测功能测试中，结果仅供参考）' : ''
        return title + flag + '\n' + items.join('\n')
      })
      .join('\n')
  }
  return {
    reconcile,
    tick,
    query,
    cached(id, server, target) {
      const game = config()[id]
      const sub = game.targets.find((t) => keyOf(t) === keyOf(target) && t.selfId === target.selfId)
      return sub && enabled(game) ? describe([id], server, sub) : ''
    },
    state,
    wake: () => {
      for (const id of resend.keys()) resend.set(id, 0)
    }
  }
}
