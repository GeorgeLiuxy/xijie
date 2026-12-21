import {PlayStore} from './play-store.js';
import { Pool } from 'pg';
import { requireGiftsSchema } from './schema-readiness.js';
import { readConfig } from './config.js';
import { Dependencies } from './dependencies.js';
import { GiftsStore } from './store.js';
import { ReferralRewardsStore, ReferralRewardsWorker } from './referrals.js';
import {CommerceStore} from './commerce.js';
import {createCommerceIntegration} from './jeepay-provider.js';
import {FinancialOperations} from './financial-operations.js';
const config = readConfig(), pool = new Pool({ connectionString: config.databaseUrl, connectionTimeoutMillis: 5000, statement_timeout: 10000 }), store = new GiftsStore(pool, new Dependencies(config),{returnEnabled:config.returnEnabled});
pool.on('error', () => console.error('Gifts worker database interrupted.'));
const referrals=config.memoriesOrigin?new ReferralRewardsWorker(new ReferralRewardsStore(store)):undefined;
const commerce=new CommerceStore(store,createCommerceIntegration(config.commerce));
const operations=new FinancialOperations(store,commerce);
const play=config.play?new PlayStore(store,config.play):undefined;
let processing:Promise<void>|undefined,scanning:Promise<void>|undefined;
let paymentsTimer:NodeJS.Timeout|undefined,scanTimer:NodeJS.Timeout|undefined;
let nextHeartbeat=0;
function pollPayments(){
    if(stopped||processing||!play)return;
    processing=(async()=>{
        for(let i=0;i<10&&!stopped;i++){
            const worked=await play.tick();
            // A separate scan can keep running while settlement is stalled.
            if(!stopped && performance.now()>=nextHeartbeat){
                await play.heartbeat();
                nextHeartbeat=performance.now()+15000;
            }
            if(!worked)break;
        }
    })()
      .catch(()=>{console.error('Play settlement interrupted. Lease will expire.')}).finally(()=>{processing=undefined});
}
function scanPayments(){
    if(stopped||scanning||!play)return;
    scanning=play.scan().catch(()=>{console.error('Play reconciliation delayed.')}).finally(()=>{scanning=undefined});
}
let stopped = false, active: Promise<void> | undefined, timer: NodeJS.Timeout | undefined, referralTimer:NodeJS.Timeout|undefined, activeReferrals:Promise<void>|undefined,retentionTimer:NodeJS.Timeout|undefined,activeRetention:Promise<void>|undefined;
async function sweepRetention(){if(stopped||activeRetention)return;activeRetention=operations.purgeDue().then(()=>{}).catch(()=>{console.error('Financial retention cleanup will retry.')});try{await activeRetention}finally{activeRetention=undefined}}
async function pollReferrals(){if(stopped||!referrals||activeReferrals)return;activeReferrals=(async()=>{try{await referrals.poll()}catch{console.error('Gifts referral reconciliation will retry.')}})();try{await activeReferrals}finally{activeReferrals=undefined}}
async function tick() { if (stopped || active)
    return; active = (async () => { try {
    const job = await store.claim();
    if (job)
        await store.run(job);
    const financial=await commerce.claim();if(financial)await commerce.run(financial);
}
catch {
    console.error('Gifts job will retry.');
} })(); try {
    await active;
}
finally {
    active = undefined;
} }
async function stop() { if(stopped)return;stopped = true; clearInterval(timer);clearInterval(referralTimer);clearInterval(retentionTimer);clearInterval(paymentsTimer);clearInterval(scanTimer);referrals?.stop();commerce.stop(); await Promise.all([active,activeReferrals,activeRetention,processing,scanning]); await pool.end(); }
try {
    await requireGiftsSchema(pool);
    if(play){
        await play.initialize();
        paymentsTimer=setInterval(pollPayments,500);scanTimer=setInterval(scanPayments,30000);
        pollPayments();scanPayments();
    }
    process.once('SIGINT', () => { void stop(); });
    process.once('SIGTERM', () => { void stop(); });
    timer = setInterval(() => { void tick(); }, 500);
    if(referrals){referralTimer=setInterval(()=>{void pollReferrals()},5000);void pollReferrals();}
    await tick();
    retentionTimer=setInterval(()=>{void sweepRetention()},60000);await sweepRetention();
    console.log('Gifts worker listening.');
}
catch {
    await stop().catch(() => { });
    console.error('Gifts worker startup failed.');
    process.exitCode = 1;
}
