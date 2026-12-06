import {randomUUID,createHash} from 'node:crypto';
import rules from '../shared/economy.json' with {type:'json'};
import {donationTier,publicDonation} from './chat-attention.js';

const digest=text=>createHash('sha256').update(text).digest('hex');
const safeKey=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(id)&&!['__proto__','constructor','prototype'].includes(id);
const normalize=text=>text.normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu,'');

export function defaultLounge(){
  return {
    ownedThemes:['default'],
    activeTheme:'default',
    ownedChimes:['classic'],
    activeChime:'classic',
    chimeMuted:true,
    sessionGoal:150,
    viewerBadges:{},
    stamps:{},
  };
}

function hydrateLounge(raw){
  const base=defaultLounge();
  if(!raw||typeof raw!=='object')return base;
  return {
    ownedThemes:[...new Set(['default',...(Array.isArray(raw.ownedThemes)?raw.ownedThemes:[])])],
    activeTheme:typeof raw.activeTheme==='string'&&raw.activeTheme?raw.activeTheme:'default',
    ownedChimes:[...new Set(['classic',...(Array.isArray(raw.ownedChimes)?raw.ownedChimes:[])])],
    activeChime:typeof raw.activeChime==='string'&&raw.activeChime?raw.activeChime:'classic',
    chimeMuted:typeof raw.chimeMuted==='boolean'?raw.chimeMuted:true,
    sessionGoal:Number.isInteger(raw.sessionGoal)&&raw.sessionGoal>=50&&raw.sessionGoal<=5000?raw.sessionGoal:150,
    viewerBadges:raw.viewerBadges&&typeof raw.viewerBadges==='object'?structuredClone(raw.viewerBadges):{},
    stamps:raw.stamps&&typeof raw.stamps==='object'?structuredClone(raw.stamps):{},
  };
}

export function walletMood(balance){
  if(balance>=140)return '여유 있음';
  if(balance>=60)return '보통';
  return '빠듯함';
}

export class Economy {
  constructor(data,save=()=>{},now=Date.now){
    this.save=save;this.lastNow=Math.max(now(),data?.timeFloor||0);this.now=()=>this.lastNow=Math.max(this.lastNow,now());
    this.data=data || {version:1,balance:rules.welcomePoints,wallets:{},ledger:[{id:randomUUID(),at:now(),kind:'welcome',amount:rules.welcomePoints,text:'첫 방송 응원 포인트'}],purchases:[],quotes:[],moments:[],rewardBlockedUntil:0,lastRewardAt:0,lounge:defaultLounge()};
    // A crash cannot strand a purchase hold. The model result had not committed.
    if(this.data.purchases.some(p=>p.status==='pending'))this.change(d=>{for(const p of d.purchases.filter(p=>p.status==='pending')){d.balance+=p.cost;p.status='failed';p.error='앱 재시작으로 취소되어 포인트를 반환했습니다.';if(p.kind==='contract'){const q=d.quotes.find(q=>q.id===p.key);if(q)q.status='failed';}this.entry(d,'refund',p.cost,p.error);} });
    else if(!data)this.save(this.data);
  }
  change(fn){const next=structuredClone(this.data);const result=fn(next);next.timeFloor=this.now();this.save(next);this.data=next;return result;}
  ensureWallets(personas){if(personas.some(p=>!this.data.wallets[p.id]))this.change(d=>{for(const p of personas)this.wallet(d,p.id);});}
  entry(d,kind,amount,text,extra={}){const entry={id:randomUUID(),at:this.now(),kind,amount,text,...extra};d.ledger.push(entry);d.ledger=d.ledger.slice(-300);return entry;}
  incoming(d,id){return d.purchases.filter(p=>p.status==='pending'&&p.kind==='contract').reduce((sum,p)=>sum+(p.shares?.[id]||0),0);}
  wallet(d,id,at=this.now()){
    if(!safeKey(id))throw new Error('올바른 관객이 아닙니다.');
    const w=d.wallets[id] ||= {balance:rules.initialWallet,refillAt:at,lastDonationAt:0,paidUntil:0};
    const ceiling=rules.walletCap-this.incoming(d,id);
    const effective=Math.max(at,w.refillAt);const steps=Math.floor((effective-w.refillAt)/(rules.refillSeconds*1000));
    if(w.balance>=ceiling){w.balance=ceiling;w.refillAt=effective;}
    else if(steps){w.balance=Math.min(ceiling,w.balance+steps);w.refillAt=w.balance===ceiling?effective:w.refillAt+steps*rules.refillSeconds*1000;}
    return w;
  }
  // Explicit public-only patronage aggregate: anonymous donations are NEVER counted.
  publicPatronage(id,d=this.data){
    const rows=(d.ledger||[]).filter(e=>e.kind==='donation'&&e.anonymous!==true&&e.personaId===id);
    if(!rows.length)return null;
    const total=rows.reduce((sum,e)=>sum+(Number(e.amount)||0),0);
    const maxAmount=rows.reduce((m,e)=>Math.max(m,Number(e.amount)||0),0);
    let styleLabel='응원 시작';
    if(maxAmount>=70&&rows.length<=2)styleLabel='아끼다 한 방';
    else if(total>=120||maxAmount>=70)styleLabel='큰손 단골';
    else if(rows.length>=3)styleLabel='든든한 단골';
    return {count:rows.length,total,maxAmount,styleLabel};
  }
  snapshot(personas,session={},{unlockedProfiles}={}){
    // Recharge is projected without mutating persisted wallets. Private moments and
    // purchase fingerprints/shares are not part of the public snapshot to clone.
    const copy={wallets:structuredClone(this.data.wallets),purchases:this.data.purchases};const wallets={};
    for(const p of personas){
      if(unlockedProfiles instanceof Set&&!unlockedProfiles.has(p.id)){
        wallets[p.id]={locked:true,cap:rules.walletCap};
        continue;
      }
      const w=this.wallet(copy,p.id);
      const patronage=this.publicPatronage(p.id);
      wallets[p.id]={
        balance:w.balance,
        cap:rules.walletCap,
        nextRefillAt:w.balance<rules.walletCap-this.incoming(copy,p.id)?w.refillAt+rules.refillSeconds*1000:null,
        mood:walletMood(w.balance),
        ...(patronage?{patronage}:{}),
      };
    }
    const quotes=this.data.quotes.map(({floor,...q})=>{
      let status=q.status;
      if(['open','agreed'].includes(status)){
        if(q.expiresAt<=this.now())status='expired';
        else if(Object.hasOwn(session,'sessionId')&&q.sessionId!==session.sessionId)status='cancelled';
      }
      return {...q,status};
    });
    const lounge=hydrateLounge(this.data.lounge);
    // Public nested records remain detached so callers cannot alter saved history.
    return {...structuredClone({balance:this.data.balance,wallets,ledger:this.data.ledger.map(e=>e.kind==='donation'?publicDonation(e):e),quotes,purchases:this.data.purchases.map(({fingerprint,shares,...p})=>p),lounge}),rules};
  }
  // Read-only, free streamer lookup. No personality/profile unlock is implied.
  donationHistory(personas=[]){return this.data.ledger.filter(e=>e.kind==='donation').slice().reverse().map(e=>({
    ...publicDonation(e),donorId:e.personaId,donorName:e.name||'관객',currentName:personas.find(p=>p.id===e.personaId)?.name||null
  }));}
  reward({observation,settings,audience,hasInput,paid=false}){
    const m=observation.positiveMoment;
    // Non-visual live-text turns carry sceneObserved=false and confidence=0.
    // Enforce confidence>=0.75 when sceneObserved!==false; audio/text-only moments
    // rely on positiveMoment impact and signature provenance.
    if(!settings.pointsEnabled||!hasInput||paid||!m?.positive||m.impact<.5||(observation.sceneObserved!==false&&observation.confidence<.75)||!m.signature?.trim()||!m.reason?.trim())return [];
    const now=this.now(),d=this.data;
    if(now<d.rewardBlockedUntil||now-d.lastRewardAt<rules.momentCooldownSeconds*1000)return [];
    const fingerprint=digest(normalize(m.signature));
    if(d.moments.some(e=>e.fingerprint===fingerprint&&now-e.at<86400000))return [];
    const rewarded=d.moments.filter(e=>now-e.at<3600000).reduce((sum,e)=>sum+e.amount,0);
    if(rewarded>=rules.hourlyRewardCap)return [];
    return this.change(next=>{
      const donations=[];let remaining=rules.hourlyRewardCap-rewarded;
      const willing=Array.isArray(m.donations)?m.donations.filter(d=>m.supporters.includes(d.personaId)).map(d=>d.personaId):m.supporters;
      const maxSingle=rules.maxSingleDonation||120;
      const comboWindowMs=(rules.comboWindowSeconds||180)*1000;
      for(const id of [...new Set(willing)].slice(0,8)){
        const p=settings.personas.find(p=>p.id===id&&p.enabled&&p.id!==settings.managerId);const member=audience.data.members[id];
        if(!p||!['active','lurking'].includes(audience.presence[id])||!member||member.seconds<rules.minimumWatchSeconds)continue;
        const w=this.wallet(next,id,now);
        if(now<w.paidUntil||now-w.lastDonationAt<rules.donationCooldownSeconds*1000||w.balance<10||remaining<10)continue;
        const intent=m.donations?.find(d=>d.personaId===id);
        const aiAmount=Number.isInteger(intent?.amount)?intent.amount:null;
        const rawAmount=aiAmount!==null?aiAmount:Math.round(12+m.impact*12+member.affinity*8);
        const amount=Math.min(w.balance,remaining,maxSingle,Math.max(10,rawAmount));
        const tier=donationTier(amount);
        const prevDonation=next.ledger.findLast(e=>e.kind==='donation');
        const combo=prevDonation&&now-prevDonation.at<=comboWindowMs?(prevDonation.combo||1)+1:1;
        w.balance-=amount;w.lastDonationAt=now;next.balance+=amount;remaining-=amount;
        const message=typeof intent?.message==='string'?intent.message.trim().slice(0,200):'';
        const names=[p.name,p.id,...(member.aliases||[]).map(a=>a.name)];
        const blocked=settings.blockedWords.some(w=>normalize(message).includes(normalize(w)))||intent?.anonymous===true&&names.some(name=>name&&normalize(message).includes(normalize(name)));
        // Filtering a message does not expose the private event analysis instead.
        const entry=this.entry(next,'donation',amount,blocked?'':message,{personaId:id,name:p.name,anonymous:intent?.anonymous===true,tier,combo});
        donations.push(publicDonation(entry));
        if(donations.length>=2)break;
      }
      if(donations.length){next.lastRewardAt=now;next.moments.push({fingerprint,at:now,amount:donations.reduce((sum,v)=>sum+v.amount,0)});next.moments=next.moments.filter(e=>now-e.at<86400000).slice(-1000);}
      return donations;
    });
  }
  purchase(id,kind,key,cost,extra={}){
    if(!safeKey(id))throw new Error('구매 요청 ID가 올바르지 않습니다.');
    const fingerprint=digest(JSON.stringify({kind,key}));const existing=this.data.purchases.find(p=>p.id===id);
    if(existing){if(existing.fingerprint!==fingerprint)throw new Error('같은 요청 ID를 다른 구매에 사용할 수 없습니다.');return {existing:true,receipt:existing};}
    if(!Number.isSafeInteger(cost)||cost<0||this.data.balance<cost)throw new Error('포인트가 부족합니다.');
    return this.change(d=>{d.balance-=cost;const receipt={id,kind,key,cost,status:'pending',at:this.now(),fingerprint,...extra};d.purchases.push(receipt);d.purchases=d.purchases.slice(-500);this.entry(d,'hold',-cost,'기능 실행을 위해 포인트를 보관합니다.');return {existing:false,receipt};});
  }
  finish(id,result){return this.change(d=>{const p=d.purchases.find(p=>p.id===id);if(!p||p.status!=='pending')throw new Error('진행 중인 구매가 아닙니다.');
    if(p.kind==='contract'){
      // The reserved incoming capacity also limits recharge until settlement.
      for(const [viewer,amount] of Object.entries(p.shares)){const w=this.wallet(d,viewer);w.balance+=amount;w.paidUntil=this.now()+rules.donationCooldownSeconds*1000;}
      const q=d.quotes.find(q=>q.id===p.key);if(q)q.status='completed';d.rewardBlockedUntil=this.now()+rules.momentCooldownSeconds*1000;
    }
    p.status='completed';p.result=result;this.entry(d,'purchase',0,`${p.kind==='contract'?'합의한 행동':'특수 기능'} 완료 · ${p.cost}P 사용`);return p;
  });}
  refund(id,error){return this.change(d=>{const p=d.purchases.find(p=>p.id===id);if(!p||p.status!=='pending')return;d.balance+=p.cost;p.status='failed';p.error=error;const q=d.quotes.find(q=>q.id===p.key);if(q)q.status='failed';this.entry(d,'refund',p.cost,error);});}
  applyLoungeBuy(d,requestId,itemKind,itemId){
    if(!safeKey(requestId))throw new Error('구매 요청 ID가 올바르지 않습니다.');
    if(!['theme','chime'].includes(itemKind))throw new Error('지원하지 않는 라운지 항목입니다.');
    const list=itemKind==='theme'?rules.lounge?.themes:rules.lounge?.chimes;
    const item=list?.find(x=>x.id===itemId);
    if(!item)throw new Error('라운지 항목을 찾을 수 없습니다.');
    const key=`${itemKind}:${itemId}`;
    const fingerprint=digest(JSON.stringify({kind:itemKind,key}));
    const existing=d.purchases.find(p=>p.id===requestId);
    if(existing){
      if(existing.fingerprint!==fingerprint)throw new Error('같은 요청 ID를 다른 구매에 사용할 수 없습니다.');
      return {existing:true,lounge:hydrateLounge(d.lounge)};
    }
    d.lounge=hydrateLounge(d.lounge);
    const owned=itemKind==='theme'?d.lounge.ownedThemes:d.lounge.ownedChimes;
    if(owned.includes(itemId)){
      if(itemKind==='theme')d.lounge.activeTheme=itemId;
      else d.lounge.activeChime=itemId;
      return {existing:true,lounge:d.lounge};
    }
    if(d.balance<item.cost)throw new Error('포인트가 부족합니다.');
    d.balance-=item.cost;
    owned.push(itemId);
    if(itemKind==='theme')d.lounge.activeTheme=itemId;
    else d.lounge.activeChime=itemId;
    d.purchases.push({id:requestId,kind:itemKind,key,cost:item.cost,status:'completed',at:this.now(),fingerprint,result:{itemId}});
    d.purchases=d.purchases.slice(-500);
    this.entry(d,'purchase',-item.cost,`${item.label} 해금 · ${item.cost}P`);
    return {existing:false,lounge:d.lounge};
  }
  buyLoungeItem(requestId,itemKind,itemId){
    return this.change(d=>this.applyLoungeBuy(d,requestId,itemKind,itemId));
  }
  applyLoungeEquip(d,{activeTheme,activeChime,chimeMuted,sessionGoal}={}){
    d.lounge=hydrateLounge(d.lounge);
    if(activeTheme!==undefined){
      if(!d.lounge.ownedThemes.includes(activeTheme))throw new Error('먼저 포인트 라운지에서 테마를 해금하세요.');
      d.lounge.activeTheme=activeTheme;
    }
    if(activeChime!==undefined){
      if(!d.lounge.ownedChimes.includes(activeChime))throw new Error('먼저 포인트 라운지에서 효과음을 해금하세요.');
      d.lounge.activeChime=activeChime;
    }
    if(chimeMuted!==undefined)d.lounge.chimeMuted=Boolean(chimeMuted);
    if(sessionGoal!==undefined){
      if(!Number.isInteger(sessionGoal)||sessionGoal<50||sessionGoal>5000)throw new Error('목표 포인트는 50~5000P 사이여야 합니다.');
      d.lounge.sessionGoal=sessionGoal;
    }
    return d.lounge;
  }
  equipLounge(patch){return this.change(d=>this.applyLoungeEquip(d,patch));}
  applyViewerBadge(d,requestId,personaId,label,{settings,audience}){
    if(!safeKey(requestId))throw new Error('구매 요청 ID가 올바르지 않습니다.');
    if(!safeKey(personaId))throw new Error('올바른 관객이 아닙니다.');
    const clean=String(label||'').trim().slice(0,24);
    if(!clean)throw new Error('배지 문구를 입력하세요.');
    if(settings.blockedWords.some(w=>normalize(clean).includes(normalize(w))))throw new Error('금칙어가 포함된 배지는 사용할 수 없습니다.');
    const p=settings.personas.find(x=>x.id===personaId&&x.enabled&&!x.system&&x.id!==settings.managerId);
    if(!p||!audience.data.members[personaId]?.sessions)throw new Error('이미 만난 일반 관객에게만 감사 배지를 수여할 수 있습니다.');
    const key=`badge:${personaId}:${clean}`;
    const fingerprint=digest(JSON.stringify({kind:'badge',key}));
    const existing=d.purchases.find(x=>x.id===requestId);
    if(existing){
      if(existing.fingerprint!==fingerprint)throw new Error('같은 요청 ID를 다른 구매에 사용할 수 없습니다.');
      return {existing:true,lounge:hydrateLounge(d.lounge)};
    }
    const cost=rules.lounge?.viewerBadgeCost||60;
    if(d.balance<cost)throw new Error('포인트가 부족합니다.');
    d.lounge=hydrateLounge(d.lounge);
    d.balance-=cost;
    d.lounge.viewerBadges[personaId]={label:clean,awardedAt:this.now()};
    d.purchases.push({id:requestId,kind:'badge',key,cost,status:'completed',at:this.now(),fingerprint,result:{personaId,label:clean}});
    d.purchases=d.purchases.slice(-500);
    this.entry(d,'purchase',-cost,`${p.name} 감사 배지(${clean}) 수여 · ${cost}P`);
    return {existing:false,lounge:d.lounge};
  }
  awardViewerBadge(requestId,personaId,label,ctx){
    return this.change(d=>this.applyViewerBadge(d,requestId,personaId,label,ctx));
  }
  applyStamp(d,requestId,targetKind,targetId,label,{exists,blockedWords=[]}){
    if(!safeKey(requestId))throw new Error('구매 요청 ID가 올바르지 않습니다.');
    if(!['clip','thread'].includes(targetKind))throw new Error('올바른 인증 대상이 아닙니다.');
    if(!safeKey(targetId)||!exists)throw new Error('인증할 핫클립 또는 게시글을 찾을 수 없습니다.');
    const clean=String(label||'').trim().slice(0,24);
    if(!clean)throw new Error('스탬프 문구를 입력하세요.');
    if(blockedWords.some(w=>normalize(clean).includes(normalize(w))))throw new Error('금칙어가 포함된 스탬프는 사용할 수 없습니다.');
    const stampKey=`${targetKind}:${targetId}`;
    const key=`stamp:${stampKey}:${clean}`;
    const fingerprint=digest(JSON.stringify({kind:'stamp',key}));
    const existing=d.purchases.find(x=>x.id===requestId);
    if(existing){
      if(existing.fingerprint!==fingerprint)throw new Error('같은 요청 ID를 다른 구매에 사용할 수 없습니다.');
      return {existing:true,lounge:hydrateLounge(d.lounge)};
    }
    const cost=rules.lounge?.stampCost||45;
    if(d.balance<cost)throw new Error('포인트가 부족합니다.');
    d.lounge=hydrateLounge(d.lounge);
    d.balance-=cost;
    d.lounge.stamps[stampKey]={label:clean,at:this.now()};
    d.purchases.push({id:requestId,kind:'stamp',key,cost,status:'completed',at:this.now(),fingerprint,result:{targetKind,targetId,label:clean}});
    d.purchases=d.purchases.slice(-500);
    this.entry(d,'purchase',-cost,`방장 인증 스탬프(${clean}) · ${cost}P`);
    return {existing:false,lounge:d.lounge};
  }
  stampContent(requestId,targetKind,targetId,label,ctx){
    return this.change(d=>this.applyStamp(d,requestId,targetKind,targetId,label,ctx));
  }
  quote({targets,kind,text,settings,audience,sessionId}){
    if(!rules.actions[kind]||!targets.length||targets.length>8||new Set(targets).size!==targets.length)throw new Error('행동과 관객 1~8명을 선택하세요.');
    if(this.data.quotes.some(q=>(q.status==='executing'||(['open','agreed'].includes(q.status)&&q.sessionId===sessionId&&q.expiresAt>this.now()))&&q.targets.some(id=>targets.includes(id))))throw new Error('이 관객과 진행 중인 협상이 있습니다. 기존 협상을 끝내거나 취소하세요.');
    const people=targets.map(id=>{const p=settings.personas.find(p=>p.id===id&&p.enabled&&p.id!==settings.managerId);if(!p||!['active','lurking'].includes(audience.presence[id]))throw new Error('현재 시청 중인 일반 관객만 협상할 수 있습니다.');return p;});
    const forbidden=settings.blockedWords.some(w=>normalize(text).includes(normalize(w)))||(settings.spoilerGuard&&/스포일러|결말.*알려|범인.*알려/.test(text));
    const costs=people.map(p=>{const affinity=audience.data.members[p.id]?.affinity||0;const fit=kind==='debate'?p.expertise:p.sociability;return Math.max(8,Math.round(rules.actions[kind].base*(1.25-fit*.4-affinity*.25)));});
    const floor=costs.reduce((s,n)=>s+n,0),ask=Math.ceil(floor*1.35);
    const q={id:randomUUID(),sessionId,targets,kind,text:text.trim(),ask,floor,round:0,status:forbidden?'declined':'open',expiresAt:this.now()+600000,history:[{speaker:'관객',text:forbidden?'우리 방송 규칙에 맞지 않아 이 부탁은 어려워요.':`${rules.actions[kind].label}, ${people.map(p=>p.name).join('·')}가 함께 하면 ${ask}P 어때요? 성향과 친밀도를 고려한 가격이에요.`,amount:ask}]};
    return this.change(d=>{d.quotes.push(q);d.quotes=d.quotes.slice(-60);return q.id;});
  }
  bid(id,amount){return this.change(d=>{
    const q=d.quotes.find(q=>q.id===id);if(!q||q.status!=='open'||q.expiresAt<=this.now())throw new Error('만료되었거나 끝난 협상입니다.');
    if(!Number.isSafeInteger(amount)||amount<1||amount>10000)throw new Error('1~10,000P를 제안하세요.');
    q.round++;q.history.push({speaker:'스트리머',text:`${amount}P를 제안합니다.`,amount});
    if(amount>=q.floor){q.status='agreed';q.agreed=Math.min(amount,q.ask);q.history.push({speaker:'관객',text:`좋아요. ${q.agreed}P로 합의해요. 실행하면 받을게요.`,amount:q.agreed});}
    else if(q.round>=3){q.status='declined';q.history.push({speaker:'관객',text:'이번에는 가격이 맞지 않네요. 다음에 부탁해주세요.'});}
    else{q.ask=Math.max(q.floor,Math.ceil((q.ask+q.floor)/2));q.history.push({speaker:'관객',text:`그 가격은 조금 어려워요. ${q.ask}P까지는 낮출게요.`,amount:q.ask});}
    return q;
  });}
  cancel(id){this.change(d=>{const q=d.quotes.find(q=>q.id===id);if(q&&['open','agreed'].includes(q.status))q.status='cancelled';});}
  reserveContract(id,requestId,sessionId){
    const existing=this.data.purchases.find(p=>p.id===requestId);if(existing)return this.purchase(requestId,'contract',id,existing.cost);
    const q=this.data.quotes.find(q=>q.id===id);if(!q||q.status!=='agreed'||q.expiresAt<=this.now()||q.sessionId!==sessionId)throw new Error('현재 방송에서 합의한 유효한 협상이 아닙니다.');
    const shares={};q.targets.forEach((id,i)=>shares[id]=Math.floor(q.agreed/q.targets.length)+(i<q.agreed%q.targets.length?1:0));
    const copy=structuredClone(this.data);for(const id of q.targets)if(this.wallet(copy,id).balance+shares[id]>rules.walletCap-this.incoming(copy,id))throw new Error('관객 지갑의 여유가 부족합니다. 더 낮은 가격으로 다시 협상해주세요.');
    // Persist recharge and escrow together so restart cannot mint or lose transfers.
    return this.change(d=>{
      if(d.balance<q.agreed)throw new Error('포인트가 부족합니다.');
      for(const id of q.targets)this.wallet(d,id);
      d.balance-=q.agreed;const receipt={id:requestId,kind:'contract',key:id,cost:q.agreed,status:'pending',at:this.now(),fingerprint:digest(JSON.stringify({kind:'contract',key:id})),shares};
      if(!safeKey(requestId))throw new Error('구매 요청 ID가 올바르지 않습니다.');
      d.purchases.push(receipt);d.purchases=d.purchases.slice(-500);d.quotes.find(x=>x.id===id).status='executing';this.entry(d,'hold',-q.agreed,'협상한 행동의 포인트를 보관합니다.');return {existing:false,receipt};
    });
  }
}
