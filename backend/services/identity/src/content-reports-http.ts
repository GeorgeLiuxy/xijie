import {createHash} from 'node:crypto'
import {Body,Controller,Get,HttpCode,Inject,Optional,Param,Post,Query,Req,Module,type DynamicModule} from '@nestjs/common'
import type {Request} from 'express'
import {parse} from 'cookie'
import {IdentityStore} from './store.js'
import {GovernanceStore,governancePage,issueInput,reviewInput} from './governance.js'
import {ReportStore,ReportError,reportId,reportInput,appealInput,resolutionInput} from './content-reports.js'
import {reportOperator,readReportConfig,ReportGateway,type ReportConfig} from './report-dependencies.js'
export const REPORT_CONFIG=Symbol('ReportConfig')
function page(q:Record<string,unknown>,ops=false){if(Object.keys(q).some(k=>!['limit','cursor',...(ops?['status']:[])].includes(k)))throw new ReportError(400,'INVALID_ARGUMENT');const limit=q.limit===undefined?20:Number(q.limit);if(!Number.isSafeInteger(limit)||limit<1||limit>100||q.status!==undefined&&!['open','reviewing','resolved'].includes(String(q.status)))throw new ReportError(400,'INVALID_ARGUMENT');return{limit,cursor:q.cursor===undefined?undefined:reportId(q.cursor),status:q.status as string|undefined}}
@Controller('v1')
export class ContentReportsController{
 constructor(@Inject(IdentityStore)readonly identity:IdentityStore,@Inject(REPORT_CONFIG)readonly config:ReportConfig,@Optional()@Inject(ReportStore)readonly store?:ReportStore,@Optional()@Inject(GovernanceStore)readonly governance?:GovernanceStore){}
 private actions(){
  if(!this.config.governanceEnabled||!this.governance)throw new ReportError(404,'GOVERNANCE_DISABLED')
  return this.governance
 }
 @Get('accounts/me/governance')
 async myActions(@Req()r:Request,@Query()q:Record<string,unknown>){
  const account=await this.session(r)
  return this.actions().list(governancePage(q),account.accountId)
 }
 @Post('accounts/me/governance/:id/appeal')
 async appealAction(@Req()r:Request,@Param('id')id:string,@Body()body:unknown){
  const account=await this.session(r,true)
  if(Object.keys(r.query).length)throw new ReportError(400,'INVALID_ARGUMENT')
  return {data:await this.actions().appeal(account.accountId,reportId(id),reportId(r.get('Idempotency-Key')),appealInput(body).note)}
 }
 @Get('ops/governance')
 async actionsQueue(@Req()r:Request,@Query()q:Record<string,unknown>){
  const operator=reportOperator(this.config,r.get('Authorization'),'governance:read')
  return this.actions().list(governancePage(q,true),undefined,operator)
 }
 @Post('ops/governance')
 async issueAction(@Req()r:Request,@Body()body:unknown){
  const operator=reportOperator(this.config,r.get('Authorization'),'governance:write')
  if(Object.keys(r.query).length)throw new ReportError(400,'INVALID_ARGUMENT')
  return {data:await this.actions().issue(operator,reportId(r.get('Idempotency-Key')),issueInput(body))}
 }
 @Post('ops/governance/:id/resolve') @HttpCode(200)
 async resolveAction(@Req()r:Request,@Param('id')id:string,@Body()body:unknown){
  const operator=reportOperator(this.config,r.get('Authorization'),'governance:write')
  if(Object.keys(r.query).length)throw new ReportError(400,'INVALID_ARGUMENT')
  const version=/^"v([1-9][0-9]*)"$/.exec(r.get('If-Match')??'')
  if(!version||!Number.isSafeInteger(Number(version[1])))throw new ReportError(428,'PRECONDITION_REQUIRED')
  return {data:await this.actions().resolve(operator,reportId(id),reportId(r.get('Idempotency-Key')),Number(version[1]),reviewInput(body))}
 }
 private reports(){if(!this.config.enabled||!this.store)throw new ReportError(503,'CONTENT_REPORTS_UNAVAILABLE');return this.store}
 private async session(r:Request,write=false){if(write&&(r.get('Origin')!==this.config.origin||!r.get('X-Xijie-Expected-Session')))throw new ReportError(403,'FORBIDDEN');const name=this.config.origin.startsWith('https:')?'__Host-xijie_session':'xijie_dev_session',token=parse(r.get('cookie')??'')[name];if(!token)throw new ReportError(401,'UNAUTHENTICATED');const session=await this.identity.current(createHash('sha256').update(token).digest('hex'));if(!session||r.get('X-Xijie-Expected-Session')!==undefined&&r.get('X-Xijie-Expected-Session')!==session.id)throw new ReportError(401,'UNAUTHENTICATED');return session}
 @Post('content-reports')async create(@Req()r:Request,@Body()body:unknown){const s=await this.session(r,true);return{data:await this.reports().create(s.accountId,reportId(r.get('Idempotency-Key')),reportInput(body))}}
 @Post('content-reports/:id/appeal')
 async appeal(@Req()r:Request,@Param('id')id:string,@Body()body:unknown){
  const session=await this.session(r,true)
  if(Object.keys(r.query).length)throw new ReportError(400,'INVALID_ARGUMENT')
  return {data:await this.reports().appeal(session.accountId, reportId(id), reportId(r.get('Idempotency-Key')), appealInput(body))}
 }
 @Get('content-reports')async list(@Req()r:Request,@Query()q:Record<string,unknown>){const s=await this.session(r),p=page(q);return this.reports().list(s.accountId,p.limit,p.cursor)}
 @Get('content-reports/:id')async read(@Req()r:Request,@Param('id')id:string){const s=await this.session(r);return{data:await this.reports().read(s.accountId,reportId(id))}}
 @Get('ops/content-reports')async operations(@Req()r:Request,@Query()q:Record<string,unknown>){const operator=reportOperator(this.config,r.get('Authorization'),'reports:read');const p=page(q,true);return this.reports().operations(p.status,p.limit,p.cursor,operator)}
 @Get('ops/content-reports/:id/evidence')async evidence(@Req()r:Request,@Param('id')id:string){const operator=reportOperator(this.config,r.get('Authorization'),'reports:evidence');if(Object.keys(r.query).length)throw new ReportError(400,'INVALID_ARGUMENT');return{data:await this.reports().evidence(reportId(id),operator)}}
 @Post('ops/content-reports/:id/resolve')@HttpCode(200)async resolve(@Req()r:Request,@Param('id')id:string,@Body()body:unknown){const operator=reportOperator(this.config,r.get('Authorization'),'reports:resolve'),m=/^"v([1-9][0-9]*)"$/.exec(r.get('If-Match')??'');if(!m||!Number.isSafeInteger(Number(m[1])))throw new ReportError(428,'PRECONDITION_REQUIRED');return{data:await this.reports().resolve(reportId(id),reportId(r.get('Idempotency-Key')),Number(m[1]),resolutionInput(body),operator)}}
}
@Module({})
export class ContentReportsModule{
 static register(identity:IdentityStore,origin:string):DynamicModule{
  const config=readReportConfig(origin),gateway=new ReportGateway(config)
  return {
   module:ContentReportsModule,controllers:[ContentReportsController],
   providers:[
    {provide:IdentityStore,useValue:identity},{provide:REPORT_CONFIG,useValue:config},
    ...(config.enabled?[{provide:ReportStore,useValue:new ReportStore(identity.pool,gateway)}]:[]),
    ...(config.governanceEnabled?[{provide:GovernanceStore,useValue:new GovernanceStore(identity.pool,gateway)}]:[])
   ],
   exports:config.governanceEnabled?[GovernanceStore]:[]
  }
 }
}
