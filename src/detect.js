import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { games } from './config.js'
import { cloudSource, cloudHeaders, cloudURL, cloudResult, isCloudStatus } from './genshin-cloud.js'
import { gatewaySource, gatewayServer, isGatewayStatus, readGateway } from './hsr-gateway.js'

// Observation contract: a failed request, an unavailable login endpoint or
// a version release alone carries no information about entering a region.
export function observation(record, now, maxAge, cloud = false, gateway = false) {
  if (!record || !(gateway ? isGatewayStatus(record.result) : cloud ? isCloudStatus(record.result) : ['entered', 'maintenance'].includes(record.result))) return
  if (typeof record.at !== 'string' || !/T.*(?:Z|[+-]\d\d:\d\d)$/.test(record.at)) return
  const time = Date.parse(record.at)
  if (!Number.isFinite(time) || time > now + 5000 || now - time >= maxAge) return
  const opensAt = gateway && record.result === 'gateway-maintenance' && typeof record.opensAt === 'string'
    ? Date.parse(record.opensAt) : NaN
  return { at: time, status: cloud || gateway ? record.result : record.result === 'entered' ? 'online' : 'offline',
    ...(Number.isFinite(opensAt) ? { opensAt } : {}) }
}

async function read(source, file, signal, headers) {
  if (source === 'local') return JSON.parse(await readFile(file, { encoding: 'utf8', signal }))
  const response = await fetch(source, { signal, headers, credentials: 'omit', redirect: 'error', cache: 'no-store' })
  if (!response.ok) throw Error('HTTP ' + response.status)
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 262144) throw Error('观测记录超过 256 KiB')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}

export function detectors(dir, lifetime) {
  return Object.fromEntries(
    Object.keys(games).map((id) => [
      id,
      async (source, options) => {
        const signal = AbortSignal.any([lifetime, AbortSignal.timeout(8000)])
        if (id === 'GI' && source === cloudSource) {
          const result = cloudResult(await read(cloudURL, null, signal, cloudHeaders))
          return new Map([['天空岛', { result, at: new Date().toISOString() }]])
        }
        if (id === 'HSR' && source === gatewaySource) {
          const row = await readGateway(options, signal)
          return new Map([[gatewayServer, { ...row, at: new Date().toISOString() }]])
        }
        const doc = await read(source, join(dir, id + '.json'), signal)
        if (doc?.game !== id || doc.region !== 'CN' || !Array.isArray(doc.servers)) throw Error('观测源游戏或区域不符')
        const records = new Map()
        for (const row of doc.servers) {
          if (records.has(row.name)) throw Error('区服记录重复')
          records.set(row.name, row)
        }
        return records
      }
    ])
  )
}

export function transition(prev, sample, now) {
  if (!sample || (prev && (sample.at < prev.at || (sample.at === prev.at && sample.status !== prev.status)))) {
    return { ...prev, failed: true, checked: now }
  }
  const next = { ...sample, checked: now }
  if (sample.status === prev?.status) {
    next.since = prev.since
    next.duration = prev.duration
  } else if (['online', 'gateway-ready'].includes(prev?.status)) {
    next.since = sample.at
  } else if (prev?.since != null) {
    next.duration = sample.at - prev.since
  }
  return next
}
