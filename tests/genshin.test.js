import { test } from 'node:test'
import assert from 'node:assert/strict'
import { schedule, readNotice, noticeText, publicMaintenance } from '../src/genshin.js'

const text = '<p>2026/12/16 06:00</p>开始，预计5个小时完成。'
const post = { post_id: '80246600', subject: '7.3版本更新维护预告', created_at: 1797217810, content: text }
const json = (data) => Response.json({ retcode: 0, data })

test('Genshin schedule uses UTC+8 and never promotes a predicted end to an observed reopening', () => {
  const window = schedule(text)
  assert.equal(window.start, Date.parse('2026-12-15T22:00:00Z'))
  assert.equal(window.end, Date.parse('2026-12-16T03:00:00Z'))
  const note = { window, title: post.subject, url: 'link' }
  assert.match(noticeText(note, window.start - 1), /尚未开始/)
  assert.match(noticeText(note, window.start), /预计维护时段内/)
  assert.match(noticeText(note, window.end), /实际开服需另行确认/)
  assert.equal(schedule(text.replace('/12/16', '/02/31')), undefined)
  assert.equal(schedule('维护完成后发放补偿'), undefined)
})
test('official mainland version pre-announcement only, no credentials or redirects', async () => {
  const signal = new AbortController().signal
  const result = await readNotice(signal, async (url, opts) => {
    assert.equal(opts.credentials, 'omit')
    assert.equal(opts.redirect, 'error')
    if (url.includes('getNewsList'))
      return json({
        list: [
          { post: { ...post, subject: '云·原神版本更新维护预告' } },
          { post: { ...post, subject: '7.3版本更新说明' } },
          { post }
        ]
      })
    assert.ok(url.endsWith('post_id=80246600'))
    return json({ post: { post } })
  })
  assert.equal(result.title, post.subject)
  assert.equal(result.url, 'https://www.miyoushe.com/ys/article/80246600')
  assert.equal(await readNotice(signal, async () => json({ list: [] })), null)
  await assert.rejects(
    readNotice(signal, async () => json({ list: [{ post }], post: { post: { ...post, post_id: '123' } } })),
    /不匹配/
  )
})
test('parallel queries share a single public lookup and retain a 5 minute cache', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => json({ list: [{ post }], post: { post } }))
  const lookup = publicMaintenance(new AbortController().signal)
  await Promise.all([lookup(), lookup()])
  assert.match(await lookup(), /7.3版本/)
  assert.equal(request.mock.callCount(), 2)
})
