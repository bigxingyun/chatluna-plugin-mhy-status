import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { open } from '../src/storage.js'
import { observation, transition, detectors } from '../src/detect.js'
import { validate, ids, subscribed } from '../src/config.js'
import { canManage, modify, commands } from '../src/commands.js'
import { merge } from '../src/settings.js'
import { monitor } from '../src/monitor.js'
import { route } from '../index.js'
import { sceneResponses, lookupCloud } from '../src/client-evidence.js'
import { cloudResult, cloudSource, cloudURL } from '../src/genshin-cloud.js'

const user = { platform: 'onebot', selfId: '42', kind: 'user', id: '7' }
const group = { ...user, kind: 'channel', id: '8', guildId: 'g' }
function setup(t, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mhy-test-'))
  const db = open(dir)
  const life = new AbortController()
  t.after(() => {
    life.abort()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  let config = validate({ GI: { stage: 'live', servers: ['A', 'B'], source: 'local', targets: [user], ...overrides } })
  const env = {
    db,
    dir,
    life,
    calls: 0,
    now: Date.now(),
    results: { A: 'entered', B: 'entered' },
    sent: [],
    fail: false
  }
  const options = {
    db,
    config: () => config,
    signal: life.signal,
    clock: () => env.now,
    warn: () => {},
    detectors: {
      GI: async () => {
        env.calls++
        if (env.error) throw Error('timeout')
        return new Map(
          Object.entries(env.results).map(([name, result]) => [name, { result, at: new Date(env.now).toISOString() }])
        )
      }
    },
    send: async (target, text) => {
      if (env.fail) throw Error('offline')
      env.sent.push([target.id, text])
    }
  }
  env.restart = () => {
    env.worker = monitor(options)
    env.worker.reconcile(null, config)
  }
  env.update = (patch) => {
    const prev = config
    config = validate({ ...config, GI: { ...config.GI, ...patch } })
    env.worker.reconcile(prev, config)
  }
  env.advance = (ms) => {
    env.now += ms
    return env.worker.tick()
  }
  env.restart()
  return env
}

test('cloud request is anonymous and rejects ambiguous or unsuccessful responses', async (t) => {
  const ok = (value) => ({ retcode: 0, data: { application_maintenance: value } })
  let body = ok(null)
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, cloudURL)
    assert.equal(opts.credentials, 'omit')
    assert.equal(opts.redirect, 'error')
    assert.deepEqual(Object.keys(opts.headers).sort(), ['x-rpc-app_version', 'x-rpc-cg_game_biz', 'x-rpc-client_type'])
    assert.equal(opts.headers['x-rpc-cg_game_biz'], 'hk4e_cn')
    return Response.json(body)
  })
  const read = () => detectors('.', new AbortController().signal).GI(cloudSource)
  assert.equal((await read()).get('天空岛').result, 'cloud-clear')
  body = ok({ message: '模拟公告' })
  assert.equal((await read()).get('天空岛').result, 'cloud-notice')
  for (const doc of [
    null,
    { retcode: 0, data: {} },
    { ...ok(null), retcode: -1 },
    ok({}),
    ok([]),
    ok(false),
    ok(0),
    ok('')
  ]) {
    assert.throws(() => cloudResult(doc))
  }
  body = { retcode: 0, data: {} }
  await assert.rejects(read(), /缺少维护字段/)
  const at = new Date().toISOString()
  assert.equal(observation({ at, result: 'cloud-clear' }, Date.now(), 10000), undefined)
  assert.equal(observation({ at, result: 'entered' }, Date.now(), 10000, true), undefined)
})

test('cloud signal stays trial-only, distinct from admission and unavailable on failures', async (t) => {
  const options = {
    source: cloudSource,
    stage: 'trial',
    servers: ['天空岛'],
    targets: [user, { ...group, test: true }]
  }
  for (const cfg of [{ GI: { ...options, stage: 'live' } }, { GI: { ...options, servers: ['A'] } }, { HSR: options }])
    assert.throws(() => validate(cfg), /cloud-cn/)
  const e = setup(t, options)
  e.results = { 天空岛: 'cloud-clear' }
  await e.worker.tick()
  assert.match(e.worker.cached('GI', undefined, user), /云端未报告全局维护/)
  assert.match(await e.worker.query('GI'), /天空岛能否进入尚未核实/)
  e.restart()
  e.results.天空岛 = 'cloud-notice'
  await e.advance(299999)
  assert.equal(e.calls, 1)
  await e.advance(1)
  assert.match(e.sent[1][1], /检测到全局维护信息/)
  e.error = true
  await e.advance(30000)
  assert.match(await e.worker.query('GI'), /状态未知/)
  assert.equal(e.sent.length, 2)
  e.error = false
  e.results.天空岛 = 'cloud-clear'
  await e.advance(30000)
  assert.match(e.sent[2][1], /已撤下/)
  assert.deepEqual(
    e.sent.map(([id]) => id),
    ['8', '8', '8']
  )
  for (const [, text] of e.sent) assert.doesNotMatch(text, /开服|停服|正常开放/)
  assert.deepEqual(
    e.db
      .prepare('SELECT game FROM samples')
      .all()
      .map((r) => r.game),
    Array(3).fill('GI_CLOUD')
  )
  e.update({ source: 'local' })
  e.results.天空岛 = 'entered'
  await e.worker.tick()
  assert.match(e.sent[3][1], /监控已启用/)
  assert.doesNotMatch(e.sent[3][1], /已开服/)
})

test('client timeline matches mainland scene responses only against earlier cloud samples', async (t) => {
  const lines = [
    '2026-01-01 12:00:00 EnterSceneDoneRsp',
    'cn_gf01',
    '2026-01-01 12:00:01 EnterSceneDone',
    '2026-01-01 12:00:02 EnterSceneDoneRsp',
    '2026-01-01 12:00:02 EnterSceneDoneRsp',
    'cn_gf01 cn_qd01',
    '2026-01-01 12:00:03 EnterSceneDoneRsp',
    'cn_qd01',
    '2026-01-01 12:00:04 EnterSceneDoneRsp'
  ]
  const now = Date.parse('2026-01-01T04:00:02Z')
  assert.deepEqual(await Array.fromAsync(sceneResponses(lines)), [now])
  const e = setup(t)
  const add = e.db.prepare('INSERT INTO samples VALUES(?,?,?,?,?)')
  add.run('GI_CLOUD', '天空岛', now - 1000, now - 1000, 'cloud-notice')
  add.run('GI', '天空岛', now, now, 'entered')
  add.run('GI_CLOUD', '天空岛', now + 1000, now + 1000, 'cloud-clear')
  const lookup = lookupCloud(e.db)
  assert.equal(lookup(now - 2000), undefined)
  assert.equal(lookup(now).result, 'cloud-notice')
})

test('six games start unavailable; missing origin does not send', async (t) => {
  assert.equal(ids.length, 6)
  const e = setup(t, { source: '' })
  await e.worker.tick()
  assert.match(await e.worker.query(), /原神.*暂不可用/)
  assert.equal(e.calls, 0)
  assert.equal(e.sent.length, 0)
  e.update({ source: 'local' })
  await e.worker.tick()
  assert.match(e.sent[0][1], /监控已启用/)
})

test('shared cache, dynamic cadence, merge, per-server duration, warm restart', async (t) => {
  const e = setup(t)
  await Promise.all([e.worker.tick(), e.worker.query('GI'), e.worker.tick()])
  assert.equal(e.calls, 1)
  assert.equal(e.sent.length, 1)
  assert.match(e.sent[0][1], /A、B/)
  e.restart()
  await e.advance(299999)
  assert.equal(e.calls, 1)
  e.results.A = 'maintenance'
  await e.advance(1)
  assert.match(e.sent[1][1], /已停服/)
  await e.advance(29999)
  assert.equal(e.calls, 2)
  await e.advance(1)
  assert.equal(e.calls, 3)
  e.results.B = 'maintenance'
  await e.advance(270000)
  e.results = { A: 'entered', B: 'entered' }
  await e.advance(30000)
  assert.equal(e.sent.length, 4)
  assert.match(e.sent[3][1], /A · 停服约 5 分钟/)
  assert.match(e.sent[3][1], /B · 停服不足 1 分钟/)
  await e.advance(30000)
  assert.equal(e.calls, 5)
  const byServer = e.db.prepare('SELECT server,count(*) AS n FROM samples GROUP BY server ORDER BY server').all()
  assert.deepEqual(
    byServer.map((r) => [r.server, r.n]),
    [
      ['A', 5],
      ['B', 4]
    ]
  )
})

test('no polling without a subscriber; query uses one detection, subscribed targets immediately receive changes', async (t) => {
  const e = setup(t, { targets: [] })
  await e.worker.tick()
  assert.equal(e.calls, 0)
  await e.worker.query('GI')
  await e.advance(301000)
  assert.equal(e.calls, 1)
  e.update({ targets: [user] })
  await e.worker.tick()
  e.now += 300000
  e.results.A = 'maintenance'
  await Promise.all([e.worker.query('GI'), e.worker.query('GI'), e.worker.tick()])
  assert.equal(e.calls, 3)
  assert.equal(e.sent.length, 2)
  await e.worker.tick()
  assert.equal(e.sent.length, 2)
  e.update({ targets: [] })
  await e.advance(600000)
  assert.equal(e.calls, 3)
})

test('trial gates delivery, filters excluded servers, preserves regular subscription', async (t) => {
  const e = setup(t, { stage: 'trial', targets: [user, { ...group, test: true, exclude: ['A'] }] })
  assert.match(await e.worker.query('GI'), /测试中/)
  assert.deepEqual(
    e.sent.map((x) => x[0]),
    ['8']
  )
  assert.match(e.sent[0][1], /B/)
  assert.doesNotMatch(e.sent[0][1], /A/)
  e.update({ stage: 'live' })
  await e.worker.tick()
  assert.equal(e.calls, 1)
  assert.deepEqual(
    e.sent.map((x) => x[0]),
    ['8', '7']
  )
  e.update({ targets: [user, { ...group, test: true, exclude: ['A'] }, { ...user, id: '9' }] })
  await e.worker.tick()
  assert.equal(e.calls, 1)
  assert.deepEqual(
    e.sent.map((x) => x[0]),
    ['8', '7', '9']
  )
})

test('unknown and timeout never flip server state; recovery alone is silent', async (t) => {
  const e = setup(t)
  await e.worker.tick()
  e.error = true
  await e.advance(300000)
  assert.match(await e.worker.query('GI'), /未知/)
  assert.equal(e.worker.state('GI', 'A').status, 'online')
  e.error = false
  e.results.A = 'unknown'
  await e.advance(30000)
  e.results.A = 'entered'
  await e.advance(30000)
  assert.equal(e.sent.length, 1)
})

test('reconnect sends only latest; a full offline cycle does not duplicate', async (t) => {
  const e = setup(t)
  await e.worker.tick()
  e.fail = true
  e.results.A = 'maintenance'
  await e.advance(300000)
  e.results.A = 'entered'
  await e.advance(30000)
  e.fail = false
  e.worker.wake()
  await e.worker.tick()
  assert.equal(e.sent.length, 1)
  e.fail = true
  e.results.A = 'maintenance'
  await e.advance(300000)
  e.fail = false
  e.worker.wake()
  await e.worker.tick()
  assert.equal(e.sent.length, 2)
  assert.match(e.sent[1][1], /停服/)
})

test('stale, future, out-of-order, invalid and contradictory samples are ignored', () => {
  const now = Date.now()
  for (const offset of [-310000, 6000])
    assert.equal(observation({ at: new Date(now + offset).toISOString(), result: 'entered' }, now, 300000), undefined)
  assert.equal(observation({ at: new Date().toISOString(), result: 'reachable' }, now, 300000), undefined)
  for (const at of [now, now - 1])
    assert.ok(transition({ at: now, status: 'online' }, { at, status: 'offline' }, now).failed)
})

test('local evidence is scoped to China and exact game', async (t) => {
  const e = setup(t)
  const source = detectors(e.dir, e.life.signal)
  const doc = { game: 'GI', region: 'CN', servers: [{ name: 'A', result: 'maintenance' }] }
  for (const change of [{ region: 'US' }, { game: 'ZZZ' }, { servers: [...doc.servers, ...doc.servers] }]) {
    writeFileSync(join(e.dir, 'GI.json'), JSON.stringify({ ...doc, ...change }))
    await assert.rejects(source.GI('local'))
  }
  writeFileSync(join(e.dir, 'GI.json'), JSON.stringify(doc))
  assert.equal((await source.GI('local')).get('A').result, 'maintenance')
})

test('all servers with exclusions includes new ones, rejects duplicate bot', () => {
  const g = validate({}).GI
  modify(g, user, false)
  modify(g, user, true, '天空岛')
  assert.equal(subscribed(g.targets[0], '天空岛'), false)
  assert.ok(subscribed(g.targets[0], '新增'))
  assert.match(modify(g, { ...user, selfId: 'second' }, false), /已绑定/)
  modify(g, user, false, '天空岛')
  assert.ok(subscribed(g.targets[0], '天空岛'))
  modify(g, user, true)
  assert.equal(g.targets.length, 0)
  assert.throws(() => validate({ GI: { targets: [user, { ...user, selfId: 'second' }] } }), /绑定/)
})

test('merge appends distinct targets, protects against delete vs change', () => {
  const initial = { targets: [user] }
  assert.deepEqual(merge(initial, { targets: [user, group] }, { targets: [] }), { targets: [group] })
  assert.throws(() => merge(initial, { targets: [] }, { targets: [{ ...user, test: true }] }), /冲突/)
})

test('owner/admin, bot admin, rejection when missing role and DM failure', async () => {
  const table = new Map()
  let writes = 0
  const ctx = { command: (n) => ({ action: (fn) => table.set(n.split(' ')[0], fn) }) }
  const s = { platform: 'onebot', userId: '7', selfId: '42', channelId: '8', guildId: 'g', isDirect: false }
  assert.equal(await canManage(ctx, s), false)
  for (const id of ['owner', 'admin']) assert.ok(await canManage(ctx, { ...s, event: { member: { roles: [{ id }] } } }))
  assert.ok(await canManage({ permissions: { levelOf: async () => 5 } }, s))
  commands(
    ctx,
    { get: () => validate({}), edit: () => writes++ },
    {},
    async () => {
      throw Error()
    },
    new AbortController().signal,
    () => {}
  )
  assert.match(await table.get('订阅')({ session: s }, '原神'), /请私聊/)
  assert.match(await table.get('群订阅')({ session: s }, '原神'), /仅群主/)
  assert.equal(writes, 0)
  assert.equal(route(group).target.guildId, 'g')
  assert.equal(route(user).target.userId, '7')
})

test('one-off queries only record the requested region and never poll it in the background', async (t) => {
  const e = setup(t, { targets: [] })
  await e.worker.query('GI', 'B')
  assert.equal(e.worker.state('GI', 'A'), undefined)
  assert.equal(e.worker.state('GI', 'B').status, 'online')
  await e.advance(360000)
  assert.equal(e.calls, 1)
})

test('HTTPS source checks HTTP status, size, and response region without network access', async (t) => {
  const life = new AbortController()
  const source = detectors('.', life.signal).GI
  const url = 'https://example.invalid/test'
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }))
  await assert.rejects(source(url), /503/)
  fetchMock.mock.mockImplementation(async () => new Response('x'.repeat(262145)))
  await assert.rejects(source(url), /256/)
  fetchMock.mock.mockImplementation(async () =>
    Response.json({ game: 'GI', region: 'CN', servers: [{ name: '天空岛', result: 'entered' }] })
  )
  assert.equal((await source(url)).get('天空岛').result, 'entered')
})

test('template override and missing start time', async (t) => {
  const e = setup(t, { templates: { online: '{game} {servers}\n时长：{duration}' } })
  e.results.A = 'maintenance'
  await e.worker.tick()
  e.results.A = 'entered'
  await e.advance(30000)
  assert.equal(e.sent.at(-1)[1], '原神 A')
})
