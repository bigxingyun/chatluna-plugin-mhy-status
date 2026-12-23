import { isIP } from 'node:net'

export const gatewaySource = 'gateway-cn'
export const gatewayGame = 'HSR_GATEWAY'
export const gatewayURL = 'https://prod-gf-cn-dp01.bhsr.com/query_gateway'
export const gatewayDefaults = Object.freeze({ version: '4.8.0', seed: '7bdcf87684' })
export const gatewayServer = '国服'
export const isGatewayStatus = (value) => value === 'gateway-ready' || value === 'gateway-maintenance'
export const gatewayKey = (options) => JSON.stringify([options.version, options.seed])

export function buildGatewayURL(options = gatewayDefaults, now = Date.now()) {
  const { version, seed } = options
  if (!/^\d+\.\d+\.\d+$/.test(version) || !/^[0-9a-f]{10}$/i.test(seed)) throw Error('星铁网关版本或 dispatch seed 无效')
  const url = new URL(gatewayURL)
  const params = {
    version: 'CNPRODWin' + version, t: Math.floor(now / 1000), uid: '0',
    language_type: '1', platform_type: '3', dispatch_seed: seed,
    channel_id: '1', sub_channel_id: '1', is_need_url: '1',
    game_version: version, account_type: '1', account_uid: '0'
  }
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value))
  return url
}

// Decode only the top-level wire format. The version-specific mapping below
// is deliberately strict; a malformed/unrecognized response is not admission.
function readVarint(buffer, cursor) {
  let n = 0n
  for (let i = 0; i < 10; i++) {
    if (cursor.p >= buffer.length) throw Error('Protobuf varint incomplete')
    const b = buffer[cursor.p++]
    if (i === 9 && b > 1) throw Error('Protobuf varint overflow')
    n |= BigInt(b & 127) << BigInt(i * 7)
    if (b < 128) return n
  }
  throw Error('Protobuf varint too long')
}

function take(buffer, cursor, length) {
  if (length < 0 || length > buffer.length - cursor.p) throw Error('Protobuf field truncated')
  const value = buffer.subarray(cursor.p, cursor.p + length)
  cursor.p += length
  return value
}

export function decodeGateway(text) {
  const value = text.replace(/\s/g, '')
  if (!value || value.length > 262144 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value))
    throw Error('Invalid gateway Base64')
  const buffer = Buffer.from(value, 'base64')
  if (!buffer.length || buffer.toString('base64') !== value) throw Error('Invalid gateway Base64')
  const cursor = { p: 0 }, fields = new Map()
  while (cursor.p < buffer.length) {
    const tag = readVarint(buffer, cursor)
    if (tag > 0xffffffffn || tag >> 3n === 0n) throw Error('Invalid Protobuf tag')
    const field = Number(tag >> 3n), wire = Number(tag & 7n)
    let raw
    if (wire === 0) raw = readVarint(buffer, cursor)
    else if (wire === 1 || wire === 5) raw = take(buffer, cursor, wire === 1 ? 8 : 4)
    else if (wire === 2) {
      const length = readVarint(buffer, cursor)
      if (length > BigInt(buffer.length - cursor.p)) throw Error('Protobuf length exceeds payload')
      raw = take(buffer, cursor, Number(length))
    } else throw Error('Unsupported Protobuf wire type')
    if (![1, 5, 11, 15].includes(field)) continue
    if (fields.has(field)) throw Error('Ambiguous gateway field ' + field)
    fields.set(field, { wire, raw })
  }
  return fields
}

function integer(fields, field, fallback) {
  if (!fields.has(field)) return fallback
  const entry = fields.get(field)
  if (entry.wire !== 0) throw Error('Unexpected gateway field type ' + field)
  return entry.raw
}
function string(fields, field) {
  if (!fields.has(field)) return ''
  const entry = fields.get(field)
  if (entry.wire !== 2) throw Error('Unexpected gateway field type ' + field)
  return new TextDecoder('utf-8', { fatal: true }).decode(entry.raw).trim()
}
function validHost(host) {
  if (isIP(host)) return true
  return host.length <= 253 && host.includes('.') && !/^[0-9.]+$/.test(host) && host.split('.').every(
    s => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(s)
  )
}
export function parseGateway(text) {
  const fields = decodeGateway(text)
  const rawRetcode = integer(fields, 1, 0n)
  const signed = BigInt.asIntN(32, rawRetcode)
  if (rawRetcode !== BigInt.asUintN(64, signed) && rawRetcode !== BigInt.asUintN(32, signed))
    return { result: 'unknown', retcode: null }
  const retcode = Number(signed)
  if (retcode === 0) {
    const host = string(fields, 15), port = integer(fields, 5, 0n)
    if (!validHost(host) || port < 1n || port > 65535n) return { result: 'unknown', retcode }
    return { result: 'gateway-ready', retcode, host, port: Number(port) }
  }
  if (retcode === 2) {
    const message = string(fields, 11)
    const seconds = message.match(/\{LOCALTIME:(\d+)\}/)?.[1]
    const millis = seconds === undefined ? NaN : Number(seconds) * 1000
    const date = new Date(millis)
    return { result: 'gateway-maintenance', retcode, ...(Number.isFinite(date.getTime()) ? { opensAt: date.toISOString() } : {}) }
  }
  return { result: 'unknown', retcode }
}

export async function readGateway(options, signal, fetcher = fetch) {
  const response = await fetcher(buildGatewayURL(options), {
    signal, credentials: 'omit', redirect: 'error', cache: 'no-store',
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
  })
  if (!response.ok) throw Error('HTTP ' + response.status)
  if (!response.body) throw Error('Empty gateway response')
  let size = 0
  const chunks = []
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 262144) throw Error('Gateway response exceeds 256 KiB')
    chunks.push(chunk)
  }
  return parseGateway(Buffer.concat(chunks).toString('utf8'))
}
