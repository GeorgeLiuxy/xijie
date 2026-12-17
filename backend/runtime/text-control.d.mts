import type {Server} from 'node:http'
import type {textModel} from './managed-text.mjs'
export function textControl(opts:{vault:string,masterFile:string,fetcher?:typeof fetch,clock?:()=>number}):{
  command(input:unknown):Promise<unknown>
  heartbeat():void
  credentials(accountId:string,purpose?:'text_reply'|'letter_reply'|'offline_life'):{model:typeof textModel,apiKey:string,purpose:string,valid:(accountId:string)=>boolean}|null
  close():void
}
export function serveTextControl(control:ReturnType<typeof textControl>,socketPath:string):Promise<Server>
