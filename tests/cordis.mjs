import { createRequire, registerHooks } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
const pluginDir = process.env.MHY_PACKAGE_DIR || fileURLToPath(new URL('../', import.meta.url))
const pluginUrl = pathToFileURL(join(pluginDir, 'index.js')).href

const req = createRequire(resolve(process.env.CHATLUNA_V2_DIR ?? '../v2-mirror-cordis4', 'package.json'))
const base = resolve(process.env.CHATLUNA_V2_DIR ?? '../v2-mirror-cordis4')
const url = pathToFileURL(join(base, 'packages/runtime/config/src/mhy-config-test.mjs')).href
const { outputFiles } = req('esbuild').buildSync({
  absWorkingDir: base,
  entryPoints: ['packages/runtime/config/src/index.ts'],
  alias: Object.fromEntries(
    ['protocol', 'schema', 'utils'].map((k) => ['@chatluna/' + k, './packages/core/' + k + '/src'])
  ),
  write: false,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  bundle: true,
  loader: { '.yml': 'text' }
})
registerHooks({
  resolve(spec, ctx, next) {
    return spec === url ? { url, shortCircuit: true } : next(spec, ctx)
  },
  load(spec, ctx, next) {
    return spec === url ? { format: 'module', source: outputFiles[0].text, shortCircuit: true } : next(spec, ctx)
  }
})
const { default: Configuration } = await import(url)
const load = (name) => import(pathToFileURL(req.resolve(name)))
const { Context } = await load('cordis')
const { default: Loader } = await load('@cordisjs/plugin-loader')
const { default: Include } = await load('@cordisjs/plugin-include')
const ctx = new Context()
const dir = mkdtempSync(join(tmpdir(), 'mhy-test-'))
ctx.baseUrl = pathToFileURL(dir).href + '/'
const file = join(dir, 'chatluna.yml')
const commands = new Map()
const sent = []
try {
  await ctx.plugin((await load('@cordisjs/plugin-logger')).default)
  await ctx.plugin(Loader, { baseUrl: ctx.baseUrl })
  ctx.provide('koishi', {})
  ctx.provide('permissions', { levelOf: async () => 1 })
  ctx.provide('chat', {
    send: async (route, text) => {
      sent.push({ route, text })
      return { messageIds: ['ok'] }
    }
  })
  ctx.loader.builtins.configuration = Configuration
  ctx.reflect.accessor('command', {
    get: () => (n) => ({
      action(fn) {
        commands.set(n.split(' ')[0], fn)
      }
    })
  })
  ctx.loader.builtins.include = Include
  writeFileSync(
    file,
    '- id: config\n  name: cordis:configuration\n- id: monitor\n  name: ' +
      pluginUrl +
      '\n  config:\n    GI: { stage: trial, source: local }\n'
  )
  await ctx.loader.root.create({ id: 'app', name: 'cordis:include', config: { path: pathToFileURL(file).href } })
  await ctx.loader.await()
  const id = 'app:monitor'
  const entry = ctx.loader.resolve(id)
  await entry.fiber.await()
  assert.equal(commands.size, 8)
  assert.ok(commands.has('原神维护'))
  const s = { platform: 'onebot', selfId: '100', isDirect: true, userId: '123' }
  const invoke = (name, ...args) => commands.get(name)({ session: s }, ...args)
  const draft = structuredClone(entry.options.config)
  const reply = await invoke('订阅', '原神')
  assert.match(reply, /已订阅/)
  assert.match(readFileSync(file, 'utf8'), /123/)
  await ctx.chatluna_config.save({ id, options: { config: { ...draft, normal: 600 } } })
  assert.equal(entry.options.config.GI.targets[0].id, '123')
  assert.equal(entry.options.config.normal, 600)
  assert.match(readFileSync(file, 'utf8'), /123/)
  assert.match(await invoke('我的订阅'), /原神/)
  const version = structuredClone(entry.options.config)
  version.GI.targets[0].test = true
  await ctx.chatluna_config.save({ id, options: { config: version } })
  const root = join(dir, 'data', 'mhy-status')
  mkdirSync(root, { recursive: true })
  writeFileSync(
    join(root, 'GI.json'),
    JSON.stringify({ game: 'GI', region: 'CN', servers: [{ name: '天空岛', result: 'entered', at: new Date() }] })
  )
  assert.match(await invoke('服务器状态', '原神'), /测试中/)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].route.target.userId, '123')
  const stale = structuredClone(entry.options.config)
  assert.match(await invoke('退订', '原神'), /已退订/)
  stale.GI.targets[0].selfId = 'other'
  await assert.rejects(ctx.chatluna_config.save({ id, options: { config: stale } }), /冲突/)
  assert.match(await invoke('我的订阅'), /暂无/)
  assert.doesNotMatch(readFileSync(file, 'utf8'), /other/)
  await entry.fiber.restart()
  await delay(40)
  assert.match(await invoke('我的订阅'), /暂无/)
  assert.match(await invoke('订阅', '原神'), /已订阅/)
  assert.equal(entry.options.config.normal, 600)
  const before = structuredClone(entry.options.config)
  const replies = await Promise.all(['绝区零', '未定事件簿'].map((title) => invoke('订阅', title)))
  for (const result of replies) assert.match(result, /已订阅/)
  await ctx.chatluna_config.save({ id, options: { config: { ...before, templates: { online: '{game} {servers}' } } } })
  const saved = req('js-yaml')
    .load(readFileSync(file, 'utf8'))
    .find((row) => row.id === 'monitor').config
  for (const key of ['GI', 'ZZZ', 'TOT']) assert.equal(saved[key].targets[0].id, '123')
  assert.equal(saved.templates.online, '{game} {servers}')
  // Exercise the real loader, config service, commands and send route for HSR.
  // Use a deterministic gateway fixture; do not contact live accounts.
  const fetchOriginal = globalThis.fetch
  try {
    globalThis.fetch = async (url, options) => {
      assert.equal(new URL(url).hostname, 'prod-gf-cn-dp01.bhsr.com')
      assert.equal(options.credentials, 'omit')
      const host = Buffer.from('47.100.223.104')
      const body = Buffer.concat([Buffer.from([0x28, 0x85, 0xb6, 0x01, 0x7a, host.length]), host])
      return new Response(body.toString('base64'))
    }
    const config = structuredClone(entry.options.config)
    config.HSR = { ...config.HSR, stage: 'trial', source: 'gateway-cn', servers: ['国服'], targets: [] }
    await ctx.chatluna_config.save({ id, options: { config } })
    assert.match(await invoke('订阅', '星铁'), /已订阅/)
    const hsrTrial = structuredClone(entry.options.config)
    hsrTrial.HSR.targets[0].test = true
    await ctx.chatluna_config.save({ id, options: { config: hsrTrial } })
    assert.match(await invoke('服务器状态', '星铁', '国服'), /网关已返回有效连接信息/)
    assert.ok(sent.some(({ text, route }) => text.includes('网关已返回有效连接信息') && route.target.userId === '123'))
    assert.match(readFileSync(file, 'utf8'), /gateway-cn/)
  } finally {
    globalThis.fetch = fetchOriginal
  }
  console.log(
    'HSR gateway integration OK; ChatLuna ConfigurationService + Cordis 4 Loader + YAML + subscription, merge, delivery, conflict and restart OK'
  )
} finally {
  await ctx.fiber.dispose()
  if (resolve(dir).startsWith(resolve(tmpdir(), 'mhy-test-')))
    rmSync(dir, { recursive: true, force: true, maxRetries: 2 })
}
