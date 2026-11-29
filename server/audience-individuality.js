// These are broad creative directions, not waiting viewers or demographic
// claims. A person is still composed by the model only when an arrival occurs.
// Only aggregate matches leave this function: no names, notes or experiences.
const interests = [
  ['보스 패턴·타임어택 깎기', /보스|퍼즐|공략|빌드|속도 기록|타임어택|조작/],
  ['스토리·연출·캐릭터 덕질', /서사|소설|영화|만화|이야기|캐릭터|드라마|떡밥/],
  ['게임 브금·리듬·타격음', /음악|악기|리듬|노래|음반|브금|사운드/],
  ['야식·편의점·배달 메뉴', /음식|요리|간식|맛집|커피|야식|편의점|치킨/],
  ['헬스·러닝·야간 산책', /운동|스포츠|달리기|자전거|수영|러닝|헬스/],
  ['클립 따기·웃긴 짤 줍기', /클립|짤|밈|드립|하이라이트|녹화/],
  ['손으로 만드는 작은 것들', /문구|수첩|다이어리|책갈피|종이|공예|그림|뜨개|프라모델/],
  ['키보드·마우스·PC 세팅 덕질', /기계|전자|키보드|코딩|수리|도구|조립|컴퓨터|마우스|모니터/],
  ['공포겜·괴담 구경하기', /공포|호러|괴담|깜놀|미스터리|스릴/],
  ['도전과제·트랙 수집·100% 채우기', /수집|도전과제|업적|도감|인테리어|세팅|정리/],
  ['밤샘 방송 틀어놓고 딴짓하기', /새벽|밤샘|라디오|틀어|딴짓|멀티|잠수/],
  ['신작 찍먹하고 금방 딴겜 가기', /찍먹|새 취미|신작|이것저것|관심사.*자주/]
];
const voices = [
  ['존댓말인데 말이 짧고 건조하다. 웃음은 진짜 웃길 때만 쓴다.', /존댓말|높임말|존대|웃음.*드물/],
  ['반말로 툭툭 던진다. 웃기면 ㅋㅋ부터 길게 친다.', /반말|말을?\s*놓|ㅋㅋ.*상황/],
  ['처음엔 존대하다 분위기 풀리면 반말 섞는다.', /친해지.*반말|존댓말.*반말|말높임.*섞/],
  ['말수 적고 결론만 한 마디 치고 조용히 본다.', /말수.*적|단답|결론부터|조용|짧게/],
  ['자기 호불호가 바로 나온다. 별로면 별로라고 말한다.', /담백|직설|단호|선택.*밝|의견.*분명/],
  ['남의 실수나 허세에 얄밉게 한 마디 얹는다.', /엉뚱|받아치|능청|장난|드립|농담/],
  ['모르는 게 보이면 바로 물어보고 답 들으면 넘어간다.', /질문|궁금|이유.*묻|호기심/],
  ['자기 아는 분야 나오면 갑자기 말이 길어진다.', /풀어 말|수다|이야기.*덧붙|경험.*말|말이.*길/],
  ['호불호가 즉각 감탄사로 터진다.', /감탄|호불호|즉각|반응.*빠|호들갑/],
  ['초성·줄임말(ㄹㅇ, ㄷㄷ, ㄲㅂ)이 손에 배어 있다.', /초성|줄임말|축약|커뮤니티.*표현/]
];
const tensions = [
  ['아는 길만 안전하게 돌고 싶지만 어이없는 예능 플레이도 포기 못함', /익숙|반복|안정|새로운/],
  ['클리어 자체보다 폼 나게 깨는 데 집착함', /완성|성취|끝까지|과정|완벽/],
  ['성능·메타가 최우선이지만 룩덕질 앞에서는 흔들림', /실용|쓸모|효율|낭만|감성/],
  ['혼자 조용히 보는 게 편한데 채팅창 터질 땐 꼭 숟가락 얹음', /혼자|몰입|함께|같이/],
  ['공략 안 보고 헤딩하는 맛을 좋아하지만 30분 넘게 막히면 답답해함', /시행착오|직접|시간.*아끼|지름길/],
  ['자기 취향 고집이 센 편인데 의외의 한 방엔 바로 인정함', /내 취향|자기 취향|다른 취향|남의 취향|타협/]
];
const naming = [
  '발음이나 어감에서 떠오른 닉네임. 취미 이름을 그대로 쓰지 않아도 된다.',
  '일상적인 단어를 살짝 비튼 닉네임. 반드시 두 명사를 합치지는 않는다.',
  '게임에서 부르기 쉬운 짧은 닉네임. 직업·성격 소개처럼 만들지 않는다.',
  '별뜻 없이 마음에 든 별명. 시적이거나 예쁜 이름일 필요는 없다.'
];
const socialBands = [[.12,.34],[.35,.57],[.58,.79],[.8,.95]];
const skillBands = [[.08,.28],[.29,.49],[.5,.7],[.71,.9]];

function draw(random){const n=random();return Number.isFinite(n)?Math.max(0,Math.min(.999999999,n)):.5;}
function pick(items,counts,random,priors=items.map(()=>1)){
  // Soft pressure only: shared interests remain possible. No equal-speech quota.
  const weights=items.map((_,i)=>priors[i]/(1+counts[i])**2),total=weights.reduce((a,b)=>a+b,0);
  let n=draw(random)*total;
  for(let i=0;i<items.length;i++){n-=weights[i];if(n<0)return items[i];}
  return items.at(-1);
}
function direction(options,people,random){
  const counts=options.map(([,pattern])=>people.filter(p=>pattern.test(p.personality+' '+p.values)).length);
  return pick(options,counts,random)[0];
}
function trait(bands,people,key,random,priors){
  const counts=bands.map(([low,high])=>people.filter(p=>p[key]>=low&&p[key]<=high).length);
  const [low,high]=pick(bands,counts,random,priors);
  return Math.round((low+(high-low)*draw(random))*100)/100;
}

export function arrivalIndividuality(personas,source,random=Math.random){
  const people=personas.filter(p=>!p.system&&p.role!=='manager').slice(0,40).map(p=>({
    personality:String(p.personality||'').slice(0,1200),values:String(p.values||'').slice(0,1000),sociability:p.sociability,expertise:p.expertise
  }));
  return {
    interest:direction(interests,people,random),
    conversation:direction(voices,people,random),
    preference:direction(tensions,people,random),
    nameStyle:naming[Math.floor(draw(random)*naming.length)],
    sociability:trait(socialBands,people,'sociability',random,source==='browse'?[2,2,1,.5]:source==='clip'?[1,1.5,2,1]:[1,2,2,1]),
    expertise:trait(skillBands,people,'expertise',random,source==='guide'?[1,1.5,2,1.5]:[2,2,1,.5])
  };
}

export const individualityInstructions=`special.individuality는 이번 첫 만남에서만 사용하는 내부 창작 방향이다. 이미 만들어 둔 관객이나 실제 인구 통계가 아니다. 유입 동기는 source와 intent를 따르고, interest 안에서 한 가지 구체적인 취향을 새로 정한다. conversation은 관심 있는 순간의 반응 방식과 장기적으로 유지할 대화 어투의 방향이다. preference의 양쪽 중 어디에 더 기우는지와 가끔 반대로 행동할 만한 조건을 하나 정한다. 모든 관객에게 같은 '존중·재촉 안 함'을 개성 대신 쓰지 않는다. 방송 규칙과 명확한 행동 중단은 별도로 항상 지킨다.
personality에는 무엇에 관심을 두고 언제 말하거나 조용해지는지와 함께 대화 어투를 구체적으로 남긴다. 말높임은 존댓말 위주·반말 위주·실제 친밀도에 따라 섞는 방식 중 하나처럼 방향을 정하고, 문장 길이, ㅋㅋ/ㅎㅎ 같은 웃음표현, 초성·줄임말, 감탄, 직설·장난의 정도도 필요한 것만 정한다. 이 기준은 같은 관객이 다음 방송과 다음 모델 호출에서도 이어갈 습관이며 매 장면 새로 뽑는 감정 효과가 아니다. 위 커뮤니티 규범이 있더라도 모두 같은 말투로 복제하지 않고 개인차를 남긴다. values에는 어떤 선택을 왜 선호하는지 담는다. 똑같은 문장을 반복하는 고정 유행어·직무·금지 목록으로 성격을 만들지 않는다. 취미는 관심의 배경이며 모든 대화를 자기 취미 비유로 끌고 가지 않는다. nameStyle을 참고하되 고유한 별명을 스스로 정한다. special.usedNames는 이미 사용 중인 공개 닉네임이다. 같은 이름이나 숫자·기호만 덧붙인 변형은 피하고 별개의 이름을 만든다. 다른 관객의 성격·친분은 이 목록으로 알 수 없다. sociability와 expertise는 제시된 수치로 두고 그 정도에 맞게 구성한다. expertise는 실제 특정 게임을 알거나 방송을 봤다는 증거가 아니다. 이 방향의 제목이나 제작 과정을 관객의 말로 읽지 않는다. 기존 사람·스트리머와의 친분·구체적 과거 방송 경험을 만들지 않는다.`;
