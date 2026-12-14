import { randomUUID } from 'node:crypto'
import { PeopleError } from './contracts.js'
import type { PeopleConfig } from './config.js'
import type { PeopleStore } from './store.js'
import { bindPhotos } from './photos.js'
import { resolveActiveAccount } from './session.js'

type Task = { account_id:string; draft_id:string; change_id:string; media_ids:string[]; story_version:number; photo_version:number }
type Permission = {allowed:boolean;authorizationVersion:number}

export async function processPhotoUpdates(store:PeopleStore, config:PeopleConfig) {
  // Claim outside network I/O. A restart releases work by lease expiry.
  const tasks = await store.pool.query<Task>(`WITH due AS (
    SELECT account_id,draft_id FROM person_photo_updates WHERE state='pending' AND next_check<=clock_timestamp()
    ORDER BY next_check, change_id LIMIT 8 FOR UPDATE SKIP LOCKED
  ) UPDATE person_photo_updates u SET next_check=clock_timestamp()+interval '45 seconds'
    FROM due WHERE u.account_id=due.account_id AND u.draft_id=due.draft_id RETURNING u.*`)
  const results=await Promise.allSettled(tasks.rows.map(async task=>{
    const {account_id:account,draft_id:draft,change_id:change,story_version:storyVersion,photo_version:photoVersion}=task
    const finish=(result:Parameters<PeopleStore['applyPhotoUpdate']>[3])=>store.applyPhotoUpdate(account,draft,change,result)
    const allowed=async()=>{
      const context=await resolveActiveAccount(config,account,randomUUID()) as {storyStorage?:Permission;personPhotoStorage?:Permission}
      return context.storyStorage?.allowed===true && context.storyStorage.authorizationVersion===storyVersion &&
        context.personPhotoStorage?.allowed===true && context.personPhotoStorage.authorizationVersion===photoVersion
    }
    try{
      await store.photoTarget(account,draft)
      if(!await allowed())return finish('discard')
      const binding=await bindPhotos(config,account,draft,task.media_ids,{storyVersion,photoVersion})
      if(!binding.pending)return finish(await allowed()?binding:'discard')
    }catch(error){
      if(!(error instanceof PeopleError))throw error
      if(error.code==='CONTENT_REJECTED')return finish('rejected')
      if(error.code==='NOT_FOUND'||error.code==='AUTHORIZATION_CHANGED'||error.code==='PHOTO_PERMISSION_REQUIRED')return finish('discard')
      if(error.code==='PHOTO_SELECTION_INVALID'&&!error.details?.retryable)return finish('unavailable')
      if(error.code!=='PHOTO_SELECTION_INVALID')throw error
    }
    await store.pool.query(`UPDATE person_photo_updates SET next_check=clock_timestamp()+
      CASE WHEN created_at>clock_timestamp()-interval '5 minutes' THEN interval '12 seconds'
           WHEN created_at>clock_timestamp()-interval '1 hour' THEN interval '1 minute' ELSE interval '5 minutes' END
      WHERE account_id=$1 AND draft_id=$2 AND change_id=$3 AND state='pending'`,[account,draft,change])
  }))
  if(results.some(result=>result.status==='rejected'))throw new Error('One or more photo checks could not finish')
}
