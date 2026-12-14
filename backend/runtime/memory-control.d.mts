import type {Server} from 'node:http'
import type {MemoryPolicy} from './memory-policy.mjs'
export type MemoryModelCredential = {
  accountId:string
  model:string
  apiKey:string
  valid:()=>boolean
  execute<T>(input:{accountId:string,jobId:string,attemptId:string,signal?:AbortSignal},operation:()=>Promise<T>):Promise<T>
}
export function memoryControl(options:{vault:string,masterFile:string,clock?:()=>number,policyFile?:string}):{
  command(input:unknown):Promise<unknown>
  heartbeat():void
  active():MemoryPolicy|null
  credentials(accountId:string,sourceTime:number):MemoryModelCredential|null
  close():void
}
export function serveMemoryControl(control:ReturnType<typeof memoryControl>,socketPath:string):Promise<Server>
