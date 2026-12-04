import {createHash} from 'node:crypto'
import {writeFile} from 'node:fs/promises'
import {isAbsolute} from 'node:path'
import {pathToFileURL} from 'node:url'

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const reason=/^[a-z][a-z0-9_]{0,79}$/
const windowsEvidenceError='Evidence download requires macOS or Linux and a private output directory.'
export function reviewCommand(args){
  const [operation,...values]=args
  if(operation==='list'&&values.length<=2){
    const [state='pending',cursor]=values
    if(!['pending','approved','rejected','invalidated'].includes(state)||cursor&&!uuid.test(cursor))throw Error('Invalid review list arguments')
    return{path:'?'+new URLSearchParams({state,limit:'20',...(cursor?{cursor}:{})})}
  }
  if(operation==='evidence'&&values.length===2){
    const [id,output]=values
    if(!uuid.test(id)||!isAbsolute(output))throw Error('Evidence requires a case ID and an absolute output path')
    return{path:'/'+id+'/content',output}
  }
  if((operation==='decide'&&values.length===5)||(operation==='restrict'&&values.length===4)){
    const [id,version,...rest]=values
    const [decision,code,command]=operation==='decide'?rest:[undefined,...rest]
    if(!uuid.test(id)||!(/^[1-9][0-9]*$/).test(version)||Number(version)>2147483647
      ||operation==='decide'&&!['approve','reject'].includes(decision)||typeof code!=='string'||!reason.test(code)||!uuid.test(command))throw Error('Invalid review decision arguments')
    return{path:'/'+id+(operation==='decide'?'/decisions':'/restrictions'),method:'POST',headers:{'Content-Type':'application/json','If-Match':'"v'+version+'"','Idempotency-Key':command},body:JSON.stringify({...(decision?{decision}:{}),reasonCode:code})}
  }
  throw Error('Use list [state] [cursor], evidence CASE_ID /absolute/file.webp, decide CASE_ID VERSION approve|reject REASON_CODE COMMAND_ID, or restrict CASE_ID VERSION REASON_CODE COMMAND_ID')
}

export async function runReview(args,env=process.env){
  const command=reviewCommand(args)
  if(command.output&&process.platform==='win32')throw Error(windowsEvidenceError)
  const raw=env.MEDIA_REVIEW_ORIGIN,token=env.MEDIA_REVIEW_OPERATOR_TOKEN
  if(!raw||!token||!/^[a-f0-9]{64}$/i.test(token))throw Error('Configure private MEDIA_REVIEW_ORIGIN and MEDIA_REVIEW_OPERATOR_TOKEN')
  const origin=new URL(raw)
  if(origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash
    ||origin.protocol!=='https:'&&!(origin.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(origin.hostname)))throw Error('Use a private HTTPS service origin or an explicit loopback test origin')
  const response=await fetch(new URL('/internal/v1/media-reviews'+command.path,origin),{
    method:command.method??'GET',headers:{Authorization:'Bearer '+token,...command.headers},body:command.body,redirect:'error',signal:AbortSignal.timeout(15000),
  })
  if(!response.ok){
    const body=await response.json().catch(()=>null)
    const code=typeof body?.error?.code==='string'&&/^[A-Z_]{1,80}$/.test(body.error.code)?body.error.code:'REVIEW_REQUEST_FAILED'
    throw Error('Review request '+response.status+' '+code)
  }
  if(command.output){
    const bytes=Buffer.from(await response.arrayBuffer()),sha=response.headers.get('x-content-sha256')
    if(response.headers.get('content-type')?.split(';')[0]!=='image/webp'||bytes.length>1048576||bytes.length<12
      ||bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WEBP'||createHash('sha256').update(bytes).digest('hex')!==sha)throw Error('Review evidence integrity check failed')
    await writeFile(command.output,bytes,{flag:'wx',mode:0o600})
    return{saved:true,version:response.headers.get('x-review-version'),sha256:sha}
  }
  return response.json()
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(JSON.stringify(await runReview(process.argv.slice(2)),null,2))}
  catch(error){
    const canReport=error instanceof Error&&(error.message===windowsEvidenceError||error.message.startsWith('Review request '))
    console.error(canReport?error.message:'Media review command failed. Check private configuration, arguments, connectivity and the original command ID.')
    process.exitCode=1
  }
}
