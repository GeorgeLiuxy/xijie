import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID,createHash} from 'node:crypto'
import {createServer} from 'node:http'
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {reviewCommand,runReview} from './review.mjs'

test('operator commands keep exact CAS and replay keys and reject unknown operations, paths and body fields',()=>{
  const id=randomUUID(),key=randomUUID()
  const command=reviewCommand(['decide',id,'2','reject','unsafe_content',key])
  assert.equal(command.headers['Idempotency-Key'],key)
  assert.equal(command.headers['If-Match'],'"v2"')
  assert.equal(command.path,'/'+id+'/decisions')
  assert.deepEqual(JSON.parse(command.body),{decision:'reject',reasonCode:'unsafe_content'})
  const restrict=reviewCommand(['restrict',id,'2','unsafe_content',key])
  assert.deepEqual(JSON.parse(restrict.body),{reasonCode:'unsafe_content'})
  for(const args of [['approve',id],['evidence','../other','/private/a.webp'],['evidence',id,'relative.webp'],['decide',id,'01','approve','safe',key],['decide',id,'1','yes','safe',key],['decide',id,'1','approve','private user description',key],['list','any']])assert.throws(()=>reviewCommand(args))
})

test(process.platform==='win32'
  ?'Windows evidence download rejects before the request or any file write'
  :'evidence is integrity-checked, saved privately without overwrite and never exposes storage URLs',async t=>{
  const bytes=Buffer.from('RIFF0000WEBPsynthetic review evidence'),sha=createHash('sha256').update(bytes).digest('hex'),token='b'.repeat(64)
  let corrupt=false,requests=0
  const server=createServer((req,res)=>{
    requests++
    assert.equal(req.headers.authorization,'Bearer '+token)
    assert.match(req.url,/^\/internal\/v1\/media-reviews\/[a-f0-9-]+\/content$/)
    res.writeHead(200,{'Content-Type':'image/webp','X-Content-SHA256':corrupt?'0'.repeat(64):sha,'X-Review-Version':'1'});res.end(bytes)
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const directory=await mkdtemp(join(tmpdir(),'xijie-review-cli-'))
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true})})
  const env={MEDIA_REVIEW_ORIGIN:'http://127.0.0.1:'+server.address().port,MEDIA_REVIEW_OPERATOR_TOKEN:token},path=join(directory,'review.webp'),id=randomUUID()
  if(process.platform==='win32'){
    await assert.rejects(runReview(['evidence',id,path],env),/requires macOS or Linux and a private output directory/)
    assert.equal(requests,0)
    await assert.rejects(stat(path),{code:'ENOENT'})
    return
  }
  assert.equal((await runReview(['evidence',id,path],env)).sha256,sha)
  assert.deepEqual(await readFile(path),bytes)
  assert.equal((await stat(path)).mode&0o777,0o600)
  await assert.rejects(runReview(['evidence',id,path],env),e=>e.code==='EEXIST')
  corrupt=true
  await assert.rejects(runReview(['evidence',id,join(directory,'corrupt.webp')],env),/integrity/)
})

test('review credentials cannot be redirected to arbitrary HTTP or embedded URL credentials',async()=>{
  for(const origin of ['http://example.com','https://user:password@example.com','https://example.com/other','https://example.com/?token=secret'])await assert.rejects(runReview(['list'],{MEDIA_REVIEW_ORIGIN:origin,MEDIA_REVIEW_OPERATOR_TOKEN:'b'.repeat(64)}),/private HTTPS/)
})
