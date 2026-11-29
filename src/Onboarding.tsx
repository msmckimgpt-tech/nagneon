import {Brand} from './Brand';
import {useEffect,useRef,useState} from 'react';
import {ArrowLeft,ArrowRight,Check,Gamepad2,Heart,MessageCircle,Radio,Zap} from 'lucide-react';
import {api} from './api';
import {ConnectionPanel} from './ConnectionPanel';
import type {Settings,State} from './types';
import './onboarding.css';

const vibes=[
  {id:'cozy',title:'소규모 단골 방송',text:'적당히 묻고 답하며 같이 보는 분위기.',icon:Heart},
  {id:'lively',title:'티키타카 채팅',text:'드립과 관객끼리의 짧은 대화가 오가는 분위기.',icon:MessageCircle},
  {id:'stadium',title:'리액션 위주',text:'큰 장면에 짧고 빠르게 터지는 호응.',icon:Zap}
] as const;

export function Onboarding({state,onDone}:{state:State;onDone:()=>void}){
  const [step,setStep]=useState(0),[name,setName]=useState(state.settings.streamer),[title,setTitle]=useState(state.settings.title),[category,setCategory]=useState(state.settings.category),[vibe,setVibe]=useState(state.settings.crowdStyle),[style,setStyle]=useState(state.settings.streamerStyle),[advice,setAdvice]=useState(state.settings.adviceMode),[error,setError]=useState(''),[saving,setSaving]=useState(false);
  const heading=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{heading.current?.focus();},[step]);
  async function finish(mode?:Settings['mode']){
    setSaving(true);setError('');
    try{await api('onboarding',mode?{streamer:name,title,category,crowdStyle:vibe,streamerStyle:style,adviceMode:advice,mode}:{skip:true});await api('tutorial',{action:mode?'begin':'skip'});onDone();}
    catch(e){setError(e instanceof Error?e.message:'시작 안내를 저장하지 못했습니다.');}finally{setSaving(false);}
  }
  const ready=!!name.trim()&&!!title.trim();
  const busy=saving||state.busy||state.running;
  return <div className="welcome-shell">
    <header className="welcome-header"><span className="brand"><Brand/></span><button className="text-button" disabled={busy} onClick={()=>void finish()}>튜토리얼 건너뛰기</button></header>
    <main className="welcome-main"><div className="welcome-intro"><span className="eyebrow">NAGNEON SETUP</span><h1 tabIndex={-1} ref={heading}>{['첫 방송 설정','어떤 채팅창을 만들까요?','관객이 인사할 준비가 됐어요'][step]}</h1><p>{['방송 이름과 주제를 정하면 준비가 끝납니다.','관객 규모와 기본 말결, 훈수 기준을 정합니다.','AI 계정을 연결하거나 리허설로 먼저 둘러보세요.'][step]}</p></div>
    <ol className="welcome-steps" aria-label="첫 방송 준비 단계">{['내 방송','채팅 분위기','연결과 시작'].map((label,i)=><li key={label} className={i===step?'current':i<step?'done':''} aria-current={i===step?'step':undefined}><span>{i<step?<Check size={15}/>:i+1}</span>{label}</li>)}</ol>
    <div className="welcome-columns"><section className="welcome-card">
      {step===0&&<><div className="welcome-form"><label htmlFor="welcome-name">관객이 부를 이름</label><input id="welcome-name" autoComplete="nickname" maxLength={40} value={name} onChange={e=>setName(e.target.value)} placeholder="스트리머 이름"/><label htmlFor="welcome-title">첫 방송 제목</label><input id="welcome-title" maxLength={100} value={title} onChange={e=>setTitle(e.target.value)} placeholder="오늘, 어떤 이야기를 해볼까요?"/></div><fieldset className="welcome-fieldset"><legend>첫 방송은</legend><div className="category-options"><button aria-pressed={category==='gaming'} onClick={()=>setCategory('gaming')}><Gamepad2 size={24}/><b>게임하며 함께</b><span>선택한 화면을 관객과 같이 봐요.</span></button><button aria-pressed={category==='just-chatting'} onClick={()=>setCategory('just-chatting')}><MessageCircle size={24}/><b>Just Chatting</b><span>목소리나 키보드로 편하게 수다.</span></button></div></fieldset></>}
      {step===1&&<><fieldset className="welcome-fieldset"><legend>함께할 분위기</legend><div className="vibe-options">{vibes.map(v=><button key={v.id} aria-pressed={vibe===v.id} onClick={()=>setVibe(v.id)}><v.icon size={22}/><span><b>{v.title}</b><small>{v.text}</small></span>{vibe===v.id&&<Check size={17}/>}</button>)}</div></fieldset><div className="welcome-form"><label htmlFor="welcome-style">꼭 있었으면 하는 방송 느낌</label><textarea id="welcome-style" value={style} maxLength={2000} onChange={e=>setStyle(e.target.value)} placeholder="예: 실패해도 같이 웃고, 잘했을 때는 다 같이 신나게"/><label htmlFor="welcome-advice">게임 훈수는 언제 받을까요?</label><select id="welcome-advice" value={advice} onChange={e=>setAdvice(e.target.value as Settings['adviceMode'])}><option value="on-request">내가 요청할 때만</option><option value="always">자유롭게 이야기해도 좋아요</option><option value="never">훈수 없이 함께 즐기기</option></select></div></>}
      {step===2&&<><ConnectionPanel state={state}/><div className="first-stream-note"><b>입장한 뒤, 직접 방송을 시작하세요.</b><p>튜토리얼은 리허설로 진행하며 마이크와 화면을 켜지 않습니다. 실제 AI 방송을 시작하면 마이크가 자동 연결되고, 화면은 직접 선택할 때 공유됩니다. 마이크 소리는 이 PC에서 글로 바뀌며, 켠 화면의 이미지와 대화가 AI에 전달됩니다.</p><p>리허설에서 채팅과 화면 배치를 살펴보고 첫 방송을 준비하세요.</p></div></>}
      {error&&<p role="alert" className="connection-problem">{error}</p>}
      <div className="welcome-actions">{step>0&&<button className="secondary" disabled={busy} onClick={()=>setStep(step-1)}><ArrowLeft size={15}/> 이전</button>}{step<2?<button className="primary" disabled={!ready||busy} onClick={()=>setStep(step+1)}>다음 <ArrowRight size={15}/></button>:<><button className="primary" disabled={busy||!ready} onClick={()=>void finish('live')}>직접 조작하며 배우기 <ArrowRight size={15}/></button></>}</div>
    </section><aside className="welcome-preview"><div className="welcome-preview-title"><span className="dot green"/><b>{title||'나의 첫 방송'}</b><small>방송실 미리보기</small></div><div className="welcome-sample"><span>방송 도우미</span><p>{name||'방장'}님, 방송실 준비됐습니다. 리허설로 화면과 입력을 먼저 확인할 수 있습니다.</p></div><div className="welcome-sample"><span>첫 관객과의 만남</span><p>AI 계정을 연결하고 관객을 초대하면 새 관객이 생성됩니다.</p></div><div className="welcome-sample"><span>함께할 방송</span><p>{advice==='on-request'?'훈수는 요청할 때만 답합니다.':'함께 볼 화면과 주제를 고르면 시작합니다.'}</p></div><div className="welcome-promise"><Radio size={24}/><h2>나그네온 방송실</h2><p>AI 관객 채팅 · 핫클립 · 방송 밖 게시판이<br/>로컬 프로필에 함께 저장됩니다.</p><small>NAGNEON STUDIO</small></div></aside></div>
    </main><footer className="welcome-footer">설정은 언제든 바꿀 수 있어요. 기존 관객과 기억은 유지됩니다.</footer>
  </div>;
}
