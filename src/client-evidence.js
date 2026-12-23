import { cloudGame } from './genshin-cloud.js'

// A scene response may also follow a teleport. Keep it outside the status machine.
export async function* sceneResponses(lines) {
  let region
  let last
  for await (const line of lines) {
    const regions = new Set(line.match(/(?:cn_(?:gf|qd)\d+|os_(?:asia|usa|euro|cht))/gi)?.map((s) => s.toLowerCase()))
    if (regions.size) region = regions.size === 1 ? [...regions][0] : undefined
    if (region !== 'cn_gf01' || !line.includes('EnterSceneDoneRsp')) continue
    const match = line.match(/\b(20\d\d[-/]\d\d[-/]\d\d)[ T](\d\d:\d\d:\d\d)/)
    if (!match) continue
    const at = Date.parse(match[1].replaceAll('/', '-') + 'T' + match[2] + '+08:00')
    if (!Number.isFinite(at) || at === last) continue
    last = at
    yield at
  }
}

export function lookupCloud(db) {
  const latest = db.prepare(
    'SELECT observed, result FROM samples WHERE game=? AND server=? AND observed<=? ORDER BY observed DESC LIMIT 1'
  )
  return (at) => latest.get(cloudGame, '天空岛', at)
}
