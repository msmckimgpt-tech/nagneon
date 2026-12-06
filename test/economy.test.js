import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Economy} from '../server/economy.js';
import {Studio} from '../server/studio.js';
import {Audience} from '../server/audience.js';
import {Settings} from '../server/schema.js';
import {defaults} from '../shared/defaults.js';
const settings=Settings.parse({...defaults,mode:'live',lurkRatio:0});
function setup(){let now=100000000;const e=new Economy(undefined,()=>{},()=>now);e.ensureWallets(settings.personas);const a=new Audience(undefined,()=>{},()=>.1);a.start(settings,now);a.data.members.momo.seconds=120;a.data.members.gg.seconds=120;return {e,a,now:()=>now,advance:ms=>now+=ms};}
const moment=(extra={})=>({game:'Test',scene:'victory',confidence:.95,excitement:.95,messages:[],positiveMoment:{positive:true,impact:.95,reason:'어려운 도전을 끝내고 함께 기뻐함',signature:'first boss victory',supporters:['momo','gg']},...extra});
test('viewer recharge uses elapsed real time, caps, survives restart and handles backwards clock',()=>{
  const s=setup();s.advance(125000);assert.equal(s.e.snapshot(settings.personas).wallets.momo.balance,82);
  const reloaded=new Economy(structuredClone(s.e.data),()=>{},s.now);assert.equal(reloaded.snapshot(settings.personas).wallets.momo.balance,82);
  s.advance(-120000);assert.equal(reloaded.snapshot(settings.personas).wallets.momo.balance,82);
  s.advance(86400000);assert.equal(reloaded.snapshot(settings.personas).wallets.momo.balance,200);
  reloaded.change(d=>{reloaded.wallet(d,'momo');});s.advance(-86400000);assert.equal(reloaded.snapshot(settings.personas).wallets.momo.balance,200);
});
test('only meaningful positive moments reward eligible viewers and duplicate events cannot pay twice',()=>{
  const {e,a,advance}=setup();const args={settings,audience:a,hasInput:true};const before=e.data.balance;
  assert.deepEqual(e.reward({...args,observation:moment({positiveMoment:{...moment().positiveMoment,positive:false}})}),[]);
  assert.deepEqual(e.reward({...args,observation:moment(),paid:true}),[]);
  const gifts=e.reward({...args,observation:moment()});assert.equal(gifts.length,2);assert.equal(e.data.balance,before+gifts.reduce((s,g)=>s+g.amount,0));
  const total=e.data.balance;e.reward({...args,observation:moment()});advance(700000);e.reward({...args,observation:moment()});assert.equal(e.data.balance,total);
  const restarted=new Economy(structuredClone(e.data),()=>{},e.now);assert.deepEqual(restarted.reward({...args,observation:moment()}),[]);
});

test('quiet meaningful exchange can reward without inflating excitement',()=>{
  const {e,a,advance}=setup();
  const observation=moment({excitement:.08,positiveMoment:{...moment().positiveMoment,impact:.65,signature:'shared quiet preference',reason:'서로의 취향을 이해하고 고마움을 나눴다',donations:[{personaId:'momo',message:'기억해 줘서 고마워요',anonymous:false}]}});
  const args={settings,audience:a,hasInput:true,observation};
  const before=e.data.balance,gifts=e.reward(args);
  assert.equal(gifts.length,1);assert.equal(gifts[0].personaId,'momo');assert.ok(e.data.balance>before);
  assert.equal(observation.excitement,.08);
  advance(700000);assert.deepEqual(e.reward(args),[],'same conversation cannot pay again');
});

test('quiet exchange retains evidence, paid-action and viewer eligibility guards',()=>{
  for(const change of [
    args=>{args.hasInput=false;},args=>{args.paid=true;},
    args=>{args.observation.positiveMoment.impact=.49;},args=>{args.observation.confidence=.74;},args=>{args.observation.positiveMoment.signature='';},
    args=>{args.observation.positiveMoment.positive=false;},args=>{args.observation.positiveMoment.reason='';},
    args=>{args.observation.positiveMoment.donations=[];},
    args=>{args.audience.presence.momo='away';},args=>{args.audience.data.members.momo.seconds=59;}
  ]){
    const {e,a}=setup(),before=e.data.balance;
    const args={settings,audience:a,hasInput:true,observation:moment({excitement:0,positiveMoment:{...moment().positiveMoment,donations:[{personaId:'momo',message:'고마워요',anonymous:false}]}})};
    change(args);assert.deepEqual(e.reward(args),[]);assert.equal(e.data.balance,before);
  }
});
test('purchases are idempotent, atomic, and crash-held points are refunded once',()=>{
  const {e}=setup(),id=randomUUID();e.purchase(id,'thought','message',15);assert.equal(e.data.balance,185);assert.equal(e.purchase(id,'thought','message',15).existing,true);assert.equal(e.data.balance,185);
  assert.throws(()=>e.purchase(id,'profile','momo',30));
  const reload=new Economy(structuredClone(e.data));assert.equal(reload.data.balance,200);assert.equal(reload.data.purchases[0].status,'failed');reload.refund(id,'again');assert.equal(reload.data.balance,200);
});
test('failed persistence cannot partially deduct a purchase',()=>{
  const {e}=setup();let fail=false;const atomic=new Economy(structuredClone(e.data),()=>{if(fail)throw new Error('disk full');});fail=true;
  assert.throws(()=>atomic.purchase(randomUUID(),'thought','x',15),/disk full/);assert.equal(atomic.data.balance,200);assert.equal(atomic.data.purchases.length,0);
});
test('negotiation counteroffers, refusal, agreed execution and wallet capacity are enforced',()=>{
  const {e,a,advance}=setup();e.data.balance=500;
  const id=e.quote({targets:['gg'],kind:'cheer',text:'짧게 응원해주세요',settings,audience:a,sessionId:'session'});
  e.bid(id,1);assert.equal(e.data.quotes[0].status,'open');e.bid(id,e.data.quotes[0].ask);assert.equal(e.data.quotes[0].status,'agreed');
  const requestId=randomUUID(),held=e.reserveContract(id,requestId,'session');const before=e.data.wallets.gg.balance;
  advance(60000);e.finish(requestId,{messages:[]});assert.equal(e.data.wallets.gg.balance,before+1+held.receipt.cost);assert.equal(e.data.quotes[0].status,'completed');
  assert.throws(()=>e.reserveContract(id,randomUUID(),'session'));assert.equal(e.reserveContract(id,requestId,'session').existing,true);
  const refusal=e.quote({targets:['momo'],kind:'custom',text:'부탁',settings,audience:a,sessionId:'session'});for(let n=0;n<3;n++)e.bid(refusal,1);assert.equal(e.data.quotes.find(q=>q.id===refusal).status,'declined');
  advance(86400000);const full=e.quote({targets:['gg'],kind:'cheer',text:'응원',settings,audience:a,sessionId:'session'});e.bid(full,100);assert.throws(()=>e.reserveContract(full,randomUUID(),'session'),/지갑/);
});
