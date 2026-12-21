// Synthetic staff-test data. Excluded from package-console.py.
export function queueFixture() {
  const now=Date.now(), time=delta=>new Date(now+delta*1000).toISOString()
  const row=(purpose,signal,more={})=>({
    purpose, signal, seen:signal==='unseen'?null:time(-4),
    waiting:0,scheduled:0,running:0,expired:0,retried:0,oldest:null,next:null,
    failed:0,blocked:0,lastSuccess:null,plansDue:null,...more,
  })
  const noOutcomes={failed:null,blocked:null}
  return {at:time(0),rows:[
    row('text_reply','recent',{waiting:3,running:2,expired:1,retried:1,oldest:time(-485),failed:2,blocked:1,lastSuccess:time(-75)}),
    row('letter_reply','recent',{scheduled:7,next:time(36000),lastSuccess:time(-120)}),
    row('offline_life','inactive',{plansDue:0}),
    row('gather_reply','recent',{waiting:1,oldest:time(-380)}),row('photo_reply','unseen'),row('story_branch','unseen'),
    row('encounters','recent',{scheduled:4,next:time(360),running:null,expired:null,retried:null,...noOutcomes}),
    row('chat_push','stale',{seen:time(-90),waiting:1,oldest:time(-65),...noOutcomes}),
  ]}
}
