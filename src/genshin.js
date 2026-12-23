// Public information only. A schedule never updates a playable/maintenance observation.
const listURL =
  'https://bbs-api-static.miyoushe.com/painter/wapi/getNewsList?client_type=4&gids=2&type=1&page_size=20&last_id='
const detailURL = 'https://bbs-api.miyoushe.com/post/wapi/getPostFull?post_id='
const local = (time) => new Date(time + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ')

export function schedule(content) {
  const plain = content.replace(/<[^>]+>|&nbsp;|\s+/g, '')
  const match = plain.match(
    /(20\d\d)[年\/.-](\d{1,2})[月\/.-](\d{1,2})日?(\d{1,2})[:：](\d\d)开始[，,]预计(?:约)?(\d{1,2}(?:\.\d+)?)个?小时(?:完成|结束)/
  )
  if (!match) return
  const [year, month, day, hour, minute, hours] = match.slice(1).map(Number)
  const start = Date.UTC(year, month - 1, day, hour - 8, minute)
  const parts = new Date(start + 8 * 3600000)
  if (
    parts.getUTCFullYear() !== year ||
    parts.getUTCMonth() !== month - 1 ||
    parts.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59 ||
    hours <= 0 ||
    hours > 48
  )
    return
  return { start, end: start + hours * 3600000 }
}

export async function readNotice(signal, request = fetch) {
  async function json(url) {
    const response = await request(url, {
      signal,
      redirect: 'error',
      credentials: 'omit',
      headers: { Referer: 'https://www.miyoushe.com/', Accept: 'application/json' }
    })
    if (!response.ok) throw Error('米游社公告 HTTP ' + response.status)
    const payload = await response.json()
    if (payload.retcode !== 0 || !payload.data) throw Error('米游社未返回有效公告')
    return payload.data
  }
  const posts = (await json(listURL)).list
    .map((row) => row.post)
    .filter((p) => /^\d+(?:\.\d+)+版本更新维护预告$/.test(p?.subject) && /^\d+$/.test(p.post_id))
    .sort((a, b) => Number(b.created_at) - Number(a.created_at))
  const selected = posts[0]
  if (!selected) return null
  const post = (await json(detailURL + selected.post_id)).post?.post
  if (String(post?.post_id) !== String(selected.post_id) || post.subject !== selected.subject)
    throw Error('公告详情不匹配')
  return {
    title: post.subject,
    url: 'https://www.miyoushe.com/ys/article/' + post.post_id,
    window: schedule(post.content || '')
  }
}

export function noticeText(notice, now = Date.now()) {
  if (!notice) return '米游社近期公告中未找到原神版本维护预告。'
  const { title, window: period, url } = notice
  const lines = ['《原神》国服 · ' + title]
  if (period) {
    const stage = now < period.start ? '计划尚未开始' : now < period.end ? '当前在预计维护时段内' : '预计时段已过'
    lines.push(local(period.start) + ' 至 ' + local(period.end) + '（北京时间）', stage + '。实际开服需另行确认。')
  } else lines.push('未识别出预计时段，请查看公告原文。')
  return [...lines, url].join('\n')
}

export function publicMaintenance(signal) {
  let pending,
    cache,
    expires = 0
  return async () => {
    if (Date.now() < expires) return noticeText(cache)
    pending ??= readNotice(AbortSignal.any([signal, AbortSignal.timeout(10000)]))
      .then((notice) => {
        cache = notice
        expires = Date.now() + 300000
      })
      .finally(() => {
        pending = undefined
      })
    try {
      await pending
      return noticeText(cache)
    } catch {
      return '暂时无法读取米游社维护公告，实际开服状态未受影响。'
    }
  }
}
