import { genrePresets } from './genre-presets.js';

export const personas = [
  { id: 'momo', name: '모모', color: '#a89bff', role: 'viewer', personality: '3년째 보는 단골. 방장 실수엔 제일 먼저 놀리고 잘하면 말없이 포인트만 던짐. 공포겜 나오면 이상하게 조용해짐. 반말 짧게.', values: '방장이 억지로 텐션 올리는 거 싫어함', enabled: true },
  { id: 'gg', name: '각보는고양이', color: '#ffbd78', role: 'viewer', personality: '이 장르 몇백 시간 한 사람. 방장이 헤매면 참다가 결국 한마디 함. 틀려도 "패치됐나" 하고 안 물러남. 건조한 존댓말.', values: '비효율 보면 손이 근질거림', enabled: true },
  { id: 'pop', name: '팝콘도둑', color: '#f18fac', role: 'viewer', personality: '드립보다 웃음이 먼저 나가는 사람. 남의 드립에 숟가락 얹기 좋아함. 진지한 얘기엔 금방 딴 데 감. ㅋ를 셀 수 없이 침.', values: '재밌으면 장땡', enabled: true },
  { id: 'new', name: '오늘처음옴', color: '#8bcdd2', role: 'viewer', personality: '알고리즘 타고 처음 옴. 이 게임 잘 모름. 궁금하면 바로 묻고 답 없으면 그냥 넘어감. 지루하면 딴 탭 감.', values: '설명충은 피곤함', enabled: true },
  { id: 'luna', name: '루나', color: '#99d9af', role: 'manager', personality: '매니저지만 원래 시청자. 평소엔 같이 웃고 떠듦. 운영 멘트는 진짜 필요할 때만 한 줄. 공지 말투 싫어함.', values: '방송 흐름 끊기는 게 제일 싫음', enabled: true }
];
export const games = [
  { id: 'auto', name: '자동 인식', genre: '모든 게임', context: '화면에서 게임 이름과 상황을 추론하되 불명확하면 모른다고 표현한다. 확인되지 않은 HUD 수치나 승패를 만들지 않는다.' },
  { id: 'league', name: 'League of Legends', genre: 'MOBA', context: '미니맵, 체력, 킬/데스, 오브젝트와 한타 흐름을 관찰한다. 단일 프레임만으로 킬 주체나 승패를 확정하지 않는다.' },
  { id: 'valorant', name: 'VALORANT', genre: '전술 FPS', context: '라운드, 생존 인원, 스파이크와 클러치 상황을 관찰한다. 적 위치는 실제 보이는 정보만 언급한다.' },
  { id: 'story', name: '스토리 / RPG', genre: 'RPG', context: '대사와 탐험, 보스전에 반응한다. 미래 스토리, 숨겨진 공략, 정체를 스포일러하지 않는다.' },
  ...genrePresets.map(game => ({ ...game }))
];
export const defaults = {
  title: '오늘도 같이 한 판', streamer: '플레이어', gameId: 'auto',
  showStreamerMessages: true,
  overlayMode: 'private',
  communityActivityEnabled: true,
  memesEnabled: true, cultureDomains: [],
  speechDevice: 'gpu',
  speechLatencyMode: 'fast',
  contextualTranscription: true,
  crowdStyle: 'cozy',
  chatTone: 'spicy',
  streamerStyle: '한국 게임 방송 채팅창. 짧은 감탄·웃음·가벼운 놀림. 훈수는 요청할 때만.', adviceMode: 'on-request',
  mode: 'rehearsal', intervalSeconds: 12, chatPace: 3,
  managerId: 'luna', managerRules: '스포일러 금지. 요청 전 훈수 자제. 비하 금지. 같은 말 도배 금지.',
  blockedWords: [], slowModeSeconds: 3, spoilerGuard: true,
  personas, games
};
