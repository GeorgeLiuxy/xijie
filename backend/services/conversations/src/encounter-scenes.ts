export const encounterOpenings={
  postcards:['gust','wet_ink','sorting_table'],
  lantern:['tilted_frame','torn_shade','workbench'],
  leaves:['scattered_pattern','brittle_leaves','sheltered_step'],
} as const
export type Activity=keyof typeof encounterOpenings
export type Opening=typeof encounterOpenings[Activity][number]
export type Outcome='completed'|'adapted'|'deferred'|'abandoned'
export type PastScene={id:string;activity:Activity;opening:Opening|null;outcome:Outcome|null}
export const pursuits=['market','music','garden'] as const
export type Pursuit=typeof pursuits[number]
export type Role='first'|'second'
export type Exchange='joined'|'declined'|'traded'|'collaborated'
export type PracticeStep='variation'|'sharing'
export type PastOuting=PastScene & {pursuit:Pursuit|null;lead_person:string|null;exchange:Exchange|null;practice_step:PracticeStep|null}
type Walker={person_id:string;interest:Pursuit|null}
type Outing={pursuit:Pursuit;initiative:Role;exchange:Exchange;source:string|null;step?:PracticeStep}

// The resident's own pace affects the spread, while every outing has a fresh
// draw. The previous pair's clocks do not march in lockstep.
export function nextWalkHours(personId:string,met:boolean,draw:(max:number)=>number){
  const pace=parseInt(personId.slice(-2),16)%3
  return met?24+draw(25+pace*12):6+draw(9+pace*6)
}

// An invented public-life interest for an opted-in character. It is stable on
// later walks and does not read the owner's description, memories or messages.
function favorite(walker:Walker):Pursuit{
  return walker.interest??pursuits[parseInt(walker.person_id.slice(-8),16)%pursuits.length]
}

export function chooseOuting(pair:[Walker,Walker],history:PastOuting[],draw:(max:number)=>number):Outing{
  const previous=history[0]
  const giveTurn=previous?.exchange==='declined'
  const firstLeads=giveTurn?previous.lead_person!==pair[0].person_id:draw(2)===0
  const initiative=firstLeads?'first':'second'
  const lead=favorite(pair[firstLeads?0:1]),guest=favorite(pair[firstLeads?1:0])
  if(giveTurn){
    // The person who declined gets to suggest where to go. An invitation can
    // still be declined; a disagreement does not guarantee reconciliation.
    const exchange=lead!==guest&&draw(4)===0?'declined':'traded'
    return {initiative,pursuit:lead,exchange,source:previous.id}
  }
  if(previous?.pursuit&&previous.exchange&&(previous.pursuit===lead||previous.pursuit===guest)){
    const sharedPractice=history.filter(p=>p.pursuit===previous.pursuit&&p.exchange&&p.exchange!=='declined').length
    if(previous.practice_step!=='sharing'&&draw(4)<Math.min(3,sharedPractice)){
      const step=previous.exchange!=='collaborated'?undefined:previous.practice_step==='variation'?'sharing':'variation'
      return {initiative,pursuit:previous.pursuit,exchange:'collaborated',source:previous.id,step}
    }
  }
  const exchange=lead===guest||draw(3)!==0?'joined':'declined'
  return {initiative,pursuit:lead,exchange,source:null}
}
type Scene={activity:Activity;opening:Opening;outcome:Outcome;resumedFrom:string|null}

// The third opening in each public activity can host either a first attempt
// or a continuation. Its description remains valid after a source withdrawal.
const shelter:Record<Activity,Opening>={postcards:'sorting_table',lantern:'workbench',leaves:'sheltered_step'}
const outcomes:Record<Opening,readonly Outcome[]>={
  gust:['completed','adapted','deferred','abandoned'],
  wet_ink:['deferred','adapted','completed'],
  sorting_table:['completed','adapted','deferred'],
  tilted_frame:['completed','adapted','deferred'],
  torn_shade:['adapted','completed','deferred','abandoned'],
  workbench:['completed','adapted','deferred'],
  scattered_pattern:['completed','adapted','deferred'],
  brittle_leaves:['adapted','completed','deferred','abandoned'],
  sheltered_step:['completed','adapted','deferred'],
}
const activities=Object.keys(encounterOpenings) as Activity[]
export function chooseEncounterScene(history:PastScene[],draw:(max:number)=>number):Scene{
  const latest=history[0]
  const resume=latest?.outcome==='deferred'&&draw(3)!==0
  const options=activities.filter(activity=>activity!==latest?.activity)
  const activity=resume?latest.activity:options[draw(options.length)]
  const beginnings=encounterOpenings[activity]
  const opening=resume?shelter[activity]:beginnings[draw(beginnings.length)]
  const possible=outcomes[opening]
  // A dry table or a sheltered landing can change the result of a failed
  // attempt. Avoid replaying the same recent fact for this pair.
  const fresh=possible.filter(outcome=>!history.some(p=>p.opening===opening&&p.outcome===outcome))
  const choices=fresh.length?fresh:possible
  const outcome=choices.length===1?choices[0]:choices[draw(choices.length)]
  return {activity,opening,outcome,resumedFrom:resume?latest.id:null}
}
