import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual as same } from 'node:util'
import { keyOf, validate } from './config.js'

// Treat each destination as one editable record. Conflicting edits must not
// silently rebind a bot, restore an unsubscribe, or grant trial access.
export function merge(base, saved, draft, path = []) {
  if (same(base, draft) || same(saved, draft)) return saved
  if (same(base, saved)) return draft
  if (path.at(-1) === 'targets') {
    const maps = [base, saved, draft].map((list) => new Map(list.map((t) => [keyOf(t), t])))
    const keys = new Set([...maps[1].keys(), ...maps[2].keys()])
    return [...keys].map((k) => merge(...maps.map((m) => m.get(k)), [...path, k])).filter(Boolean)
  }
  if (!path.includes('targets') && [base, saved, draft].every((x) => x && typeof x === 'object' && !Array.isArray(x))) {
    return Object.fromEntries(
      Object.keys(draft)
        .filter((k) => k !== 'revision')
        .map((k) => [k, merge(base[k], saved[k], draft[k], [...path, k])])
    )
  }
  throw Error('配置冲突：' + path.slice(0, 2).join('.') + ' 已变更，请刷新后重新编辑')
}

export function settings(ctx, db, initial, update) {
  const entry = ctx.fiber.entry
  let current = validate(initial)
  const get = db.prepare('SELECT body FROM versions WHERE rev=?')
  const insert = db.prepare('INSERT OR REPLACE INTO versions(rev,body) VALUES(?,?)')
  function remember(c) {
    insert.run(c.revision, JSON.stringify(c))
    db.exec('DELETE FROM versions WHERE rowid NOT IN (SELECT rowid FROM versions ORDER BY rowid DESC LIMIT 32)')
  }
  remember(current)
  let staged
  let queue = Promise.resolve()
  // Cordis runs this hook synchronously before the loader commits the edited
  // entry. Only touch this instance. Throwing cancels the host transaction.
  ctx.on('internal/update', (raw) => {
    const incoming = validate(raw)
    if (same(incoming, current)) {
      staged = undefined
      return
    }
    const row = get.get(incoming.revision)
    if (!row) throw Error('草稿版本已过期，请刷新后重试')
    const base = JSON.parse(row.body)
    const next = validate(merge(base, current, incoming))
    next.revision = randomUUID()
    const document = (entry.options.config ??= {})
    for (const key of Object.keys(next)) {
      if (!same(next[key], incoming[key])) document[key] = structuredClone(next[key])
    }
    remember(next)
    staged = next
  })
  // Only publish a new configuration after ChatLuna has flushed the file.
  // On error the host restores the old document and notifies listeners.
  ctx.on('chatluna/config-change', (event) => {
    if (!staged || (event.ids.length && !event.ids.includes(entry.id) && !event.ids.includes(entry.options.id))) return
    const next = staged
    staged = undefined
    if (!event.ok) return
    const previous = current
    current = next
    update(previous, next)
  })
  async function edit(id, change) {
    const service = ctx.chatluna_config
    if (!entry?.id || !service?.save) throw Error('缺少原生配置写入服务')
    const revision = service.fileStamp()
    const draft = validate(entry.options.config)
    if (!same(draft, current)) throw Error('配置正在变更，请稍后重试')
    const result = change(draft[id])
    if (same(draft, current)) return result
    validate(draft)
    const config = structuredClone(entry.options.config ?? {})
    config[id] = { ...config[id], targets: draft[id].targets }
    await service.save({ id: entry.id, options: { config }, by: 'mhy-status:command', revision })
    return result
  }
  return {
    get: () => current,
    edit(id, change) {
      const operation = queue.then(() => edit(id, change))
      queue = operation.catch(() => {})
      return operation
    }
  }
}
