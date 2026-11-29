import { OpenAIProvider } from '../server/provider.js';
import { Settings } from '../server/schema.js';
import { defaults } from '../shared/defaults.js';
import { BroadcastChronicle } from '../server/broadcast-chronicle.js';
import { liveViewerContext } from '../server/viewer-context.js';
import { buildUltralightInstructions } from '../server/ultralight-prompt.js';

const NEGATION_RE = /않는다|마라|말고|금지|아니/gu;
const REFLECTIVE_RE = /군요|겠네요|겠어요/u;

function grams3(text) {
  const clean = String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
  const set = new Set();
  for (let i = 0; i <= clean.length - 3; i++) set.add(clean.slice(i, i + 3));
  return set;
}

export function sceneMessageDice(scene, messages = []) {
  const a = grams3(scene);
  if (!a.size || !messages.length) return 0;
  let maxScore = 0;
  for (const m of messages) {
    const b = grams3(m.text);
    if (!b.size) continue;
    let overlap = 0;
    for (const token of a) if (b.has(token)) overlap++;
    const score = (2 * overlap) / (a.size + b.size);
    if (score > maxScore) maxScore = score;
  }
  return Math.round(maxScore * 1000) / 1000;
}

export function measureSlopMetrics(messages = [], scene = '', latenciesMs = []) {
  const viewerMsgs = messages.filter((m) => m && m.kind !== 'streamer');
  const total = viewerMsgs.length;
  const reflectiveCount = viewerMsgs.filter((m) => REFLECTIVE_RE.test(m.text)).length;
  const shortCount = viewerMsgs.filter((m) => String(m.text || '').trim().length <= 12).length;
  const sortedLat = [...latenciesMs].sort((a, b) => a - b);
  const pickPct = (p) =>
    sortedLat.length ? sortedLat[Math.min(sortedLat.length - 1, Math.floor(sortedLat.length * p))] : null;
  return {
    count: total,
    reflectiveRatio: total ? Math.round((reflectiveCount / total) * 1000) / 1000 : 0,
    shortRatio: total ? Math.round((shortCount / total) * 1000) / 1000 : 0,
    sceneDiceMax: sceneMessageDice(scene, viewerMsgs),
    p50Ms: pickPct(0.5),
    p95Ms: pickPct(0.95),
  };
}

export function buildScenarios() {
  const settings = Settings.parse({ ...defaults, mode: 'live', chatPace: 4 });
  const now = 1_700_000_000_000;
  const audience = {
    members: settings.personas.map((p) => ({
      id: p.id,
      sessions: 2,
      seconds: 600,
      recognized: 1,
      affinity: 0.4,
      peers: {},
      memories: [],
      joinedAt: now - 60_000,
    })),
    lore: [],
    posts: [],
  };
  const history = [
    {
      id: '11111111-1111-4111-8111-111111111111',
      personaId: 'streamer',
      kind: 'streamer',
      text: '자 이번엔 진짜 깰 수 있을 듯',
      time: now - 12_000,
    },
  ];
  const chronicle = new BroadcastChronicle();
  chronicle.recordSession({
    sessionId: 'prev-session-1',
    endedAt: now - 86_400_000,
    game: '엘든 링',
    title: '보스 트라이',
    messages: [
      { id: 'm1', personaId: 'streamer', kind: 'streamer', text: '내일 3번 슬롯부터 정리함', time: now - 86_400_000 },
      { id: 'm2', personaId: 'momo', kind: 'chat', text: '회복(폭발)', time: now - 86_410_000 },
      { id: 'm3', personaId: 'pop', kind: 'chat', text: '회복(폭발)', time: now - 86_408_000 },
      { id: 'm4', personaId: 'gg', kind: 'chat', text: '3번 슬롯 폭탄', time: now - 86_406_000 },
    ],
    witnesses: ['momo', 'pop', 'gg'],
  });

  const ctxBoss = liveViewerContext(audience, settings.personas, history, null, { now, speech: '어? 이거 폭탄이네?' });
  const ctxChronicle = liveViewerContext(
    { ...audience, members: [...audience.members, { id: 'newcomer', joinedAt: now - 5000 }] },
    [...settings.personas, { id: 'newcomer', name: '새벽고등어', role: 'viewer', enabled: true, personality: '첫 방문' }],
    history,
    { game: '엘든 링', scene: '보스방 입구', at: now - 10_000 },
    { now, speech: '자, 오늘 그 보스 다시 갑니다', chronicle, currentGame: '엘든 링' },
  );

  return [
    {
      id: 'boss-bomb',
      label: '① 보스전 폭탄 자폭 (라이브)',
      args: {
        settings,
        speech: '회복 회복... 어? 이거 폭탄이네?',
        image: 'data:image/png;base64,AAAA',
        ...ctxBoss,
      },
    },
    {
      id: 'just-chatting',
      label: '② 삼각김밥 잡담 (Just Chatting)',
      args: {
        settings: Settings.parse({ ...settings, category: 'just-chatting' }),
        speech: '오늘 편의점 삼각김밥 뜯다가 김 다 찢어졌어요.',
        ...liveViewerContext(audience, settings.personas, history, null, { now, speech: '삼각김밥 뜯다가 김 다 찢어졌어요' }),
      },
    },
    {
      id: 'community-post',
      label: '③ 방송 후 게시판 글 (social-mention)',
      args: {
        settings: { ...settings, personas: [settings.personas[2]] },
        offStream: true,
        special: {
          kind: 'social-mention',
          community: { name: '클립정류장', norms: '짧은 한 줄, ㅋㅋ, 원본?' },
          topic: { id: 'moments', label: '방금 그 장면', prompt: '돌려보고 싶은 웃긴 실수' },
          recentPosts: [],
        },
      },
    },
    {
      id: 'chronicle-callback',
      label: '④ 다음날 보스전 연대기 콜백',
      args: {
        settings,
        speech: '자, 오늘 그 보스 다시 갑니다.',
        ...ctxChronicle,
      },
    },
  ];
}

function summarizePayload(provider, args) {
  const payload = provider.payload(args);
  const schema = payload.text.format.schema;
  const topKeys = Object.keys(schema.properties);
  const inputText = payload.input[0].content[0].text;
  return {
    chars: payload.instructions.length,
    bytes: Buffer.byteLength(payload.instructions, 'utf8'),
    negations: (payload.instructions.match(NEGATION_RE) || []).length,
    schemaFields: topKeys.length,
    firstField: topKeys[0],
    inputBytes: Buffer.byteLength(inputText, 'utf8'),
  };
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('verify-ultralight-ab.mjs')) {
  const legacy = new OpenAIProvider({ BACKSEAT_PIPELINE: 'legacy', BACKSEAT_SHARED_VIEWER_CONTEXT: '1' });
  const ultralight = new OpenAIProvider({ BACKSEAT_PIPELINE: 'ultralight', BACKSEAT_SHARED_VIEWER_CONTEXT: '1' });
  const scenarios = buildScenarios();
  const rows = scenarios.map((sc) => {
    const before = summarizePayload(legacy, sc.args);
    const after = summarizePayload(ultralight, sc.args);
    const charDeltaPct = Math.round(((after.chars - before.chars) / before.chars) * 1000) / 10;
    return {
      scenario: sc.label,
      beforeChars: before.chars,
      afterChars: after.chars,
      deltaPct: `${charDeltaPct}%`,
      beforeNegations: before.negations,
      afterNegations: after.negations,
      beforeFields: `${before.schemaFields} (${before.firstField}..)`,
      afterFields: `${after.schemaFields} (${after.firstField}..)`,
      beforeInputB: before.inputBytes,
      afterInputB: after.inputBytes,
    };
  });
  console.table(rows);
  console.log('\n[debug-mode replace용 Ultralight 라이브 기준 프롬프트 샘플]\n');
  console.log(buildUltralightInstructions(scenarios[0].args));
}
