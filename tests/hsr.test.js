import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildGatewayURL, parseGateway, readGateway, gatewayDefaults, gatewaySource, gatewayGame } from '../src/hsr-gateway.js'
import { validate } from '../src/config.js'
import { observation, detectors } from '../src/detect.js'
import { monitor } from '../src/monitor.js'
import { open } from '../src/storage.js'

const v = n => {
  n = BigInt(n)
  const b = []
  while(n > 127n) { b.push(Number(n & 127n) | 128); n >>= 7n }
  b.push(Number(n))
  return Buffer.from(b)
}
const integer = (f, n) => Buffer.concat([v(f * 8), v(n)])
const string = (f, text) => {
  const b = Buffer.from(text)
  return Buffer.concat([v(f * 8 + 2), v(b.length), b])
}
const encoded = (...parts) => Buffer.concat(parts).toString('base64')
const ready = encoded(integer(5, 23301), string(15, '47.100.223.104'))
const maintenance = encoded(integer(1, 2), string(11, '维护 {LOCALTIME:1797994800}'))

test('builds anonymous 4.8 CN query with no credentials', () => {
  const u = buildGatewayURL(gatewayDefaults, 1700000000123)
  assert.equal(u.hostname, 'prod-gf-cn-dp01.bhsr.com')
  assert.equal(u.searchParams.get('version'), 'CNPRODWin4.8.0')
  assert.equal(u.searchParams.get('t'), '1700000000')
  assert.equal(u.searchParams.get('uid'), '0')
  assert.equal(u.searchParams.get('account_uid'), '0')
  assert.throws(() => buildGatewayURL({ version: '4.8', seed: 'bad' }))
})
test('strict Base64, Protobuf, host and port checks; rejects contradictory fields', () => {
  assert.deepEqual(parseGateway(ready), { result: 'gateway-ready', retcode: 0, host: '47.100.223.104', port: 23301 })
  assert.deepEqual(parseGateway(maintenance), { result: 'gateway-maintenance', retcode: 2, opensAt: '2026-12-23T03:00:00.000Z' })
  assert.equal(parseGateway(encoded(integer(1, 3))).result, 'unknown')
  for (const p of [0, 65536]) assert.equal(parseGateway(encoded(integer(5,p), string(15,'gateway.example'))).result,'unknown')
  assert.equal(parseGateway(encoded(integer(5,23301),string(15,'https://example.com'))).result,'unknown')
  assert.equal(parseGateway(encoded(integer(5,23301),string(15,'999.999.999.999'))).result,'unknown')
  assert.equal(parseGateway(encoded(integer(1,4294967296n),integer(5,23301),string(15,'gateway.example'))).result,'unknown')
  for (const body of ['!!!', encoded(Buffer.from([0x7a, 0x08, 0x41])), encoded(integer(1,0), integer(1,2), integer(5,23301),string(15,'gateway.example'))])
    assert.throws(() => parseGateway(body))
})
test('gateway observations never equal admission or cloud signals', () => {
  const at = new Date().toISOString()
  const row = {at,result:'gateway-ready'}
  assert.equal(observation(row,Date.now(),10000),undefined)
  assert.equal(observation(row,Date.now(),10000,true),undefined)
  assert.equal(observation(row,Date.now(),10000,false,true).status,'gateway-ready')
  assert.equal(observation({at,result:'entered'},Date.now(),10000,false,true),undefined)
  assert.throws(() => validate({HSR:{source:gatewaySource,stage:'live'}}))
  assert.throws(() => validate({GI:{source:gatewaySource,stage:'trial'}}))
  assert.throws(() => validate({HSR:{source:gatewaySource,stage:'trial',servers:['A']}}))
  assert.deepEqual(validate({HSR:{source:gatewaySource,stage:'trial'}}).HSR.gateway,gatewayDefaults)
})
test('real detector contract bounds failures and emits one server sample', async (t) => {
  let response = new Response(ready)
  t.mock.method(globalThis,'fetch',async (url,opts) => {
    assert.equal(url.hostname,'prod-gf-cn-dp01.bhsr.com')
    assert.equal(opts.credentials,'omit')
    assert.equal(opts.redirect,'error')
    return response
  })
  const source = detectors('.',new AbortController().signal).HSR
  assert.equal((await source(gatewaySource,gatewayDefaults)).get('国服').result,'gateway-ready')
  response = new Response('',{status:503})
  await assert.rejects(source(gatewaySource,gatewayDefaults),/503/)
  response = new Response('x'.repeat(262145))
  await assert.rejects(source(gatewaySource,gatewayDefaults),/256/)
})
test('monitor stores gateway separately, observes trial recipients, failure and recovery', async (t) => {
  const dir=mkdtempSync(join(tmpdir(),'mhy-hsr-')), db=open(dir), life=new AbortController()
  t.after(()=>{life.abort();db.close();rmSync(dir,{recursive:true,force:true})})
  const normal={platform:'onebot',selfId:'42',kind:'user',id:'7'}, trial={...normal,id:'8',test:true}
  const cfg=validate({normal:10,maintenance:10,HSR:{source:gatewaySource,stage:'trial',targets:[normal,trial]}})
  const sent=[]
  let now=Date.now(), row=parseGateway(ready), error=false
  const worker=monitor({db,config:()=>cfg,clock:()=>now,signal:life.signal,warn:()=>{},
    detectors:{HSR:async()=>{if(error)throw Error('timeout');return new Map([['国服',{...row,at:new Date(now).toISOString()}]])}},
    send:async(target,text)=>sent.push([target.id,text])})
  worker.reconcile(null,cfg)
  await worker.tick()
  assert.equal(sent.length,1);assert.equal(sent[0][0],'8');assert.match(sent[0][1],/实际登录尚未核实/)
  now+=10000;row=parseGateway(maintenance);await worker.tick()
  assert.equal(sent.length,2);assert.match(sent[1][1],/预计开放/)
  now+=10000;error=true;await worker.tick()
  assert.equal(sent.length,2);assert.match(await worker.query('HSR'),/状态未知/)
  now+=30000;error=false;row=parseGateway(ready);await worker.tick()
  assert.equal(sent.length,3);assert.match(sent[2][1],/网关已返回有效连接信息/)
  assert.deepEqual(db.prepare('SELECT DISTINCT game FROM samples').all().map(x=>x.game),[gatewayGame])
})
