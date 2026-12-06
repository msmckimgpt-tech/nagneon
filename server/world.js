import {SocialRuntimeData,migrateSocial} from './social-runtime-state.js';
import {z} from 'zod';
import {randomUUID,createHash} from 'node:crypto';
import {Settings} from './schema.js';
import {AudienceData,EconomyData} from './data-schema.js';
import rules from '../shared/economy.json' with {type:'json'};
const actor=z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/).refine(v=>!['__proto__','constructor','prototype'].includes(v));
const reqKey=z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);

// Roster, relationship state and point settlement share one JsonStore rename.
// Legacy files are inputs to the first migration only; they remain untouched.
const CurrentWorldData=z.object({
  version:z.literal(2),socialWorld:SocialRuntimeData,settings:Settings,audience:AudienceData,economy:EconomyData,
  autonomy:z.object({
    retired:z.record(z.string(),z.unknown()).default({}),
    unlocks:z.record(actor,z.object({profile:z.boolean().optional(),relations:z.boolean().optional()})).default({}),
    receipts:z.record(z.string().uuid(),z.object({firstTutorial:z.boolean().optional(),status:z.enum(['pending','completed','failed']),cost:z.number().int().nonnegative(),at:z.number(),source:z.object({path:z.enum(['points','broadcast','clip','community']),key:z.string(),label:z.string(),clipId:z.string().optional()}),personaId:z.string().optional(),error:z.string().optional()})).default({}),
    broadcastSeconds:z.number().nonnegative().default(0),lastArrivalAt:z.number().nonnegative().default(0)
  }).passthrough()
}).passthrough().superRefine((value,ctx)=>{
  for(const [id,member] of Object.entries(value.audience.members)){
    const reading=member.arrivalClip;if(!reading)continue;
    const receipt=value.autonomy.receipts[reading.receiptId];
    if(!receipt||receipt.status!=='completed'||receipt.personaId!==id||receipt.source.path!=='clip'||receipt.source.clipId!==reading.clipId||member.origin?.path!=='clip'||member.origin?.clipId!==reading.clipId||receipt.at>reading.receivedAt)
      ctx.addIssue({code:'custom',message:'클립 유입 기억과 관객 생성 기록이 일치하지 않습니다.',path:['audience','members',id,'arrivalClip']});
  }
});
export const WorldData=z.preprocess(value=>value?.version===1?{...value,version:2,socialWorld:migrateSocial(value.socialWorld)}:value,CurrentWorldData);
export function migrateWorld(settings,audience,economy,{fresh=false}={}){
  const next=structuredClone({version:1,settings,audience,economy,autonomy:{retired:{},receipts:{},broadcastSeconds:0,lastArrivalAt:0}});
  if(fresh){
    const manager=next.settings.personas.find(p=>p.id===next.settings.managerId);
    next.settings.personas=[{...manager,name:'방송 도우미',system:true,personality:'방송 규칙을 관리하는 기본 도우미. 시청자나 단골 행세를 하지 않는다.'}];
  }else{
    // Unmet legacy candidates are archived, never queued for future admission.
    next.settings.personas=next.settings.personas.filter(p=>{
      if(p.id===next.settings.managerId||next.audience.members[p.id]?.sessions>0)return true;
      next.autonomy.retired[p.id]={persona:p,reason:'legacy-unmet'};return false;
    });
    const manager=next.settings.personas.find(p=>p.id===next.settings.managerId);
    if(!next.audience.members[manager.id]?.sessions)manager.system=true;
  }
  return WorldData.parse(next);
}
export class World {
  constructor(data,save=()=>{}){this.data=WorldData.parse(data);this.save=save;this.studio=null;}
  bind(studio){this.studio=studio;studio.audience.autonomous=true;}
  snapshot(){const s=this.studio;return s?{...this.data,settings:s.settings,audience:s.audience.data,economy:s.economy.data}:this.data;}
  change(fn){const next=structuredClone(this.snapshot());
    const preserveGrants=()=>{next.autonomy.unlocks ||= {};for(const p of next.economy.purchases)if(p.status==='completed'&&['profile','relations'].includes(p.kind)&&p.key.startsWith(p.kind+':')){const id=actor.parse(p.key.slice(p.kind.length+1));(next.autonomy.unlocks[id] ||= {})[p.kind]=true;}};
    preserveGrants();const result=fn(next);preserveGrants();const validated=WorldData.parse(next);this.save(validated);this.data=validated;
    if(this.studio){this.studio.settings=validated.settings;this.studio.audience.data=validated.audience;this.studio.economy.data=validated.economy;}return result;
  }
  part(key,value){this.change(d=>{d[key]=value;});}
  recover(){
    if(!this.data.economy.purchases.some(p=>p.status==='pending'))return;
    this.change(d=>{for(const p of d.economy.purchases.filter(p=>p.status==='pending')){
      d.economy.balance+=p.cost;p.status='failed';p.error='앱 재시작으로 취소되어 포인트를 반환했습니다.';
      const receipt=d.autonomy.receipts[p.id];if(receipt){receipt.status='failed';receipt.error=p.error;}
      const quote=d.economy.quotes.find(q=>q.id===p.key);if(quote)quote.status='failed';
      d.economy.ledger.push({id:randomUUID(),at:Math.max(Date.now(),d.economy.timeFloor||0),kind:'refund',amount:p.cost,text:p.error});
    }});
  }
  revealed(id,kind){
    const snap=this.snapshot();
    const p=snap.settings.personas.find(x=>x.id===id);
    if(p?.system)return true;
    return !!snap.autonomy?.unlocks?.[id]?.[kind]||snap.economy.purchases.some(x=>x.kind===kind&&x.key===`${kind}:${id}`&&x.status==='completed');
  }
  unlockViewer(id,kind,requestId){
    if(!['profile','relations'].includes(kind))throw new Error('지원하지 않는 열람 항목입니다.');
    if(!reqKey.safeParse(requestId).success)throw new Error('요청 ID가 올바르지 않습니다.');
    const targetId=actor.parse(id);
    const cost=rules.prices?.[kind]??(kind==='profile'?30:25);
    const fingerprint=createHash('sha256').update(JSON.stringify({kind,key:`${kind}:${targetId}`})).digest('hex');
    return this.change(d=>{
      const p=d.settings.personas.find(x=>x.id===targetId&&!x.system);
      const m=d.audience.members[targetId];
      if(!p||!m?.sessions)throw new Error('이미 만난 일반 관객의 정보만 열람할 수 있습니다.');
      const existing=d.economy.purchases.find(x=>x.id===requestId);
      if(existing){
        if(existing.fingerprint!==fingerprint)throw new Error('같은 요청 ID를 다른 열람에 사용할 수 없습니다.');
        return {existing:true,unlocked:true,kind,personaId:targetId};
      }
      d.autonomy.unlocks ||= {};
      if(d.autonomy.unlocks[targetId]?.[kind]||d.economy.purchases.some(x=>x.kind===kind&&x.key===`${kind}:${targetId}`&&x.status==='completed')){
        (d.autonomy.unlocks[targetId] ||= {})[kind]=true;
        return {existing:true,unlocked:true,kind,personaId:targetId};
      }
      if(d.economy.balance<cost)throw new Error(`포인트가 부족합니다. (${cost}P 필요)`);
      const now=Math.max(Date.now(),d.economy.timeFloor||0);
      d.economy.balance-=cost;
      d.economy.timeFloor=now;
      (d.autonomy.unlocks[targetId] ||= {})[kind]=true;
      d.economy.purchases.push({id:requestId,kind,key:`${kind}:${targetId}`,cost,status:'completed',at:now,fingerprint,result:{personaId:targetId,kind}});
      d.economy.purchases=d.economy.purchases.slice(-500);
      d.economy.ledger.push({id:randomUUID(),at:now,kind:'purchase',amount:-cost,text:`${p.name} ${kind==='profile'?'성향·정보':'관객 관계'} 열람 · ${cost}P`});
      d.economy.ledger=d.economy.ledger.slice(-300);
      return {existing:false,unlocked:true,kind,personaId:targetId,cost};
    });
  }
  publicSettings(){const settings=this.snapshot().settings;return {...settings,personas:settings.personas.map(p=>{
    const {id,name,color,role,enabled,system}=p;
    const met=this.revealed(id,'profile');
    const relationsUnlocked=this.revealed(id,'relations');
    return {id,name,color,role,enabled,system,...(met?{personality:p.personality,values:p.values,sociability:p.sociability,expertise:p.expertise}:{}),profileUnlocked:met,relationsUnlocked};
  })};}
  publicAudience(){const s=this.studio;return {lore:[],posts:[],presence:s.audience.presence,
    members:Object.fromEntries(s.settings.personas.map(p=>{const m=s.audience.data.members[p.id];
      const profileUnlocked=this.revealed(p.id,'profile');
      const relationsUnlocked=this.revealed(p.id,'relations');
      return [p.id,m?{
      sessions:m.sessions,seconds:m.seconds,joinedAt:m.joinedAt,note:m.note||'',aliases:m.aliases||[],
      ...(profileUnlocked?{origin:m.origin,recognized:m.recognized,affinity:m.affinity,preferences:m.preferences||[]}:{}),
      ...(relationsUnlocked?{peers:m.peers||{}}:{})
    }:{sessions:0,seconds:0,note:'',aliases:[]}];}))};}
}
