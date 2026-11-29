import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolvePipelineMode, buildUltralightInstructions } from '../server/ultralight-prompt.js';
import { selectUltralightContract, normalizeObservation } from '../server/ultralight-schema.js';
import { OpenAIProvider } from '../server/provider.js';
import { CodexProvider } from '../server/codex-provider.js';
import { ConfiguredApiProvider } from '../server/configured-api-provider.js';
import { OllamaProvider } from '../server/ollama-provider.js';
import { Studio } from '../server/studio.js';
import { Audience } from '../server/audience.js';
import { Settings } from '../server/schema.js';
import { defaults } from '../shared/defaults.js';

const communities = JSON.parse(
  readFileSync(new URL('../shared/external-communities.json', import.meta.url), 'utf8'),
);

const clone = (v) => structuredClone(v);

test('pipeline mode defaults to ultralight and switches to legacy only on BACKSEAT_PIPELINE=legacy', () => {
  assert.equal(resolvePipelineMode({}), 'ultralight');
  assert.equal(resolvePipelineMode({ BACKSEAT_PIPELINE: 'ultralight' }), 'ultralight');
  assert.equal(resolvePipelineMode({ BACKSEAT_PIPELINE: 'legacy' }), 'legacy');
});

test('4-mode ultralight prompts stay compact (<=2500 chars) and keep modes isolated', () => {
  const settings = Settings.parse(clone(defaults));
  const modes = [
    { kind: 'live', args: { settings, speech: '오늘 보스전 가보자' } },
    { kind: 'arrival', args: { settings, special: { kind: 'audience-arrival', source: { label: '클립' } } } },
    {
      kind: 'community',
      args: {
        settings,
        offStream: true,
        special: {
          kind: 'social-daily',
          automatic: true,
          community: { name: '자유 게시판', norms: '잡담' },
        },
      },
    },
    { kind: 'special', args: { settings, special: { kind: 'interview', instruction: '좋아하는 장르는?' } } },
  ];

  for (const { kind, args } of modes) {
    const prompt = buildUltralightInstructions(args);
    assert.ok(prompt.length <= 2500, `${kind} prompt exceeded 2500 chars: ${prompt.length}`);
  }

  const arrivalPrompt = buildUltralightInstructions(modes[1].args);
  assert.ok(!arrivalPrompt.includes('transcriptCandidates'));
  assert.ok(!arrivalPrompt.includes('advicePolicy'));

  const communityPrompt = buildUltralightInstructions(modes[2].args);
  assert.match(communityPrompt, /음슴체/);
  assert.ok(!communityPrompt.includes('screenTimeline'));

  const specialPrompt = buildUltralightInstructions(modes[3].args);
  assert.ok(!specialPrompt.includes('social-daily'));
});

test('ultralight puts messages first and selects per-request lightweight schemas across all 4 providers', async () => {
  const settings = Settings.parse(clone(defaults));
  const baseArgs = { settings, speech: '안녕', history: [] };

  // OpenAIProvider
  const openai = new OpenAIProvider({});
  const liveTextPayload = openai.payload(baseArgs);
  assert.equal(liveTextPayload.text.format.name, 'live_text');
  assert.equal(Object.keys(liveTextPayload.text.format.schema.properties)[0], 'messages');
  assert.equal(liveTextPayload.text.format.schema.properties.scene, undefined);

  const liveVisionPayload = openai.payload({ ...baseArgs, image: 'data:image/png;base64,YQ==' });
  assert.equal(liveVisionPayload.text.format.name, 'live_vision');
  assert.equal(Object.keys(liveVisionPayload.text.format.schema.properties)[0], 'messages');
  assert.ok(liveVisionPayload.text.format.schema.properties.scene);

  const postPayload = openai.payload({
    settings,
    offStream: true,
    special: { kind: 'community-review' },
  });
  assert.equal(postPayload.text.format.name, 'community_post');
  assert.equal(Object.keys(postPayload.text.format.schema.properties)[0], 'messages');
  assert.ok(postPayload.text.format.schema.properties.post);

  // ConfiguredApiProvider
  const configured = new ConfiguredApiProvider({
    kind: 'openai',
    protocol: 'chat-completions',
    base: 'https://example.com/v1',
    model: 'test-model',
    vision: true,
    webSearch: false,
  });
  assert.equal(configured.payload(baseArgs).text.format.name, 'live_text');

  // CodexProvider
  let codexSchema = null;
  const codex = new CodexProvider({}, (_bin, command) => {
    codexSchema = JSON.parse(readFileSync(command[command.indexOf('--output-schema') + 1], 'utf8'));
    const output = command[command.indexOf('--output-last-message') + 1];
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin.resume();
    child.stdin.on('finish', () => {
      writeFileSync(
        output,
        JSON.stringify({
          messages: [{ personaId: 'momo', text: '오', kind: 'chat', spoiler: false, replyTo: null, advice: false, meme: false, intent: 'reaction', donationFollowup: false }],
          positiveMoment: { positive: false, impact: 0, reason: '', signature: '', supporters: [], donations: [] },
          clipPicks: [],
          viewerChanges: [],
        }),
      );
      child.stdout.write(JSON.stringify({ type: 'turn.completed', usage: {} }) + '\n');
      child.emit('close', 0);
    });
    return child;
  });
  codex.available = true;
  const codexRes = await codex.react(baseArgs, new AbortController().signal);
  assert.equal(Object.keys(codexSchema.properties)[0], 'messages');
  assert.equal(codexRes.observation.sceneObserved, false);
  assert.equal(codexRes.observation.confidence, 0);

  // OllamaProvider (local contract)
  let ollamaSchema = null;
  const ollama = new OllamaProvider({ OLLAMA_MODEL: 'fixture-gguf' });
  ollama.check = async () => {
    ollama.available = true;
  };
  ollama.localRequest = async (_path, body) => {
    ollamaSchema = body.format;
    return {
      done: true,
      message: {
        content: JSON.stringify({
          messages: [
            {
              personaId: 'momo',
              text: 'ㅋㅋㅋ',
              kind: 'chat',
              spoiler: false,
              replyTo: null,
              advice: false,
              meme: false,
              intent: 'reaction',
              donationFollowup: false,
            },
          ],
          positiveMoment: {
            positive: false,
            impact: 0,
            reason: '',
            signature: '',
            supporters: [],
            donations: [],
          },
          clipPicks: [],
          viewerChanges: [],
        }),
      },
    };
  };
  const ollamaRes = await ollama.react(baseArgs);
  assert.equal(Object.keys(ollamaSchema.properties)[0], 'messages');
  assert.equal(ollamaSchema.properties.messages.items.properties.replyTo.anyOf[0].format, 'uuid');
  assert.equal(ollamaRes.observation.messages[0].text, 'ㅋㅋㅋ');
  assert.equal(ollamaRes.observation.sceneObserved, false);
});

test('sceneObserved=false preserves prior studio.observation and blocks fake scene contamination', async (t) => {
  let now = 100000;
  let step = 0;
  const s = new Studio({
    settings: { ...clone(defaults), mode: 'live', intervalSeconds: 5, lurkRatio: 0, slowModeSeconds: 0, autoHighlights: false },
    audience: new Audience(undefined, () => {}, () => 0.5),
    now: () => now,
    random: () => 0.5,
    provider: {
      status: () => ({ configured: true }),
      react: async () => {
        step++;
        if (step === 1) {
          return {
            observation: normalizeObservation(
              {
                game: '보스 러시',
                scene: '1페 입구',
                confidence: 0.9,
                excitement: 0.6,
                messages: [{ personaId: 'momo', text: '시작한다', kind: 'chat', spoiler: false }],
              },
              true,
            ),
          };
        }
        return {
          observation: normalizeObservation(
            {
              messages: [{ personaId: 'pop', text: '화이팅 ㅋㅋ', kind: 'chat', spoiler: false }],
            },
            false,
          ),
        };
      },
    },
  });
  clearInterval(s.timer);
  s.start();
  t.after(() => s.close());

  await s.react({ image: 'frame-1' });
  assert.equal(s.observation.scene, '1페 입구');
  now += 6000;
  await s.react({ speech: '잡담 좀 하자' });
  assert.equal(s.observation.scene, '1페 입구');
  assert.equal(s.observation.game, '보스 러시');
  assert.equal(s.economy.data.balance, 200);
});

test('STT rejection preserves independent visual reaction when image exists, but holds speech-only reaction', async (t) => {
  const mkStudio = (reactFn) => {
    let now = 100000;
    const s = new Studio({
      settings: { ...clone(defaults), mode: 'live', intervalSeconds: 5, lurkRatio: 0, slowModeSeconds: 0, autoHighlights: false },
      audience: new Audience(undefined, () => {}, () => 0.5),
      now: () => now,
      random: () => 0.5,
      provider: { status: () => ({ configured: true }), react: reactFn },
    });
    clearInterval(s.timer);
    s.start();
    t.after(() => s.close());
    return { s, advance: (ms) => (now += ms) };
  };

  // Speech + Image: STT correction flips meaning ("아니" -> "맞아"), so reply is dropped but independent scene reaction survives
  const withImg = mkStudio(async (args) => {
    const cand = args.transcriptCandidates[0];
    return {
      observation: {
        game: '테스트겜',
        scene: '캐릭터가 용암에 빠졌다',
        confidence: 0.9,
        excitement: 0.8,
        transcriptCorrections: [
          { messageId: cand.messageId, text: '폭탄 안 던져도 돼', confidence: 0.95, reason: '의도 반전' },
        ],
        messages: [
          { personaId: 'momo', text: '응 안 던져도 됨', kind: 'chat', spoiler: false, intent: 'reply', replyTo: cand.messageId },
          { personaId: 'pop', text: '용암 직행 ㅋㅋㅋㅋ', kind: 'chat', spoiler: false, intent: 'reaction', replyTo: null },
        ],
      },
    };
  });
  withImg.s.receiveSpeech({
    id: '11111111-1111-4111-8111-111111111111',
    sessionId: withImg.s.sessionId,
    text: '폭탄 3개 던져야 돼',
    source: 'microphone',
  });
  const imgResult = await withImg.s.react({ image: 'lava-frame' });
  assert.equal(imgResult.ok, true);
  assert.equal(imgResult.transcriptionNeedsReview, undefined);
  withImg.advance(5000);
  withImg.s.pump();
  const texts = withImg.s.messages.filter((m) => m.kind === 'chat').map((m) => m.text);
  assert.deepEqual(texts, ['용암 직행 ㅋㅋㅋㅋ']);

  // Speech-only: same bad STT correction holds the whole turn as transcription-review
  const speechOnly = mkStudio(async (args) => {
    const cand = args.transcriptCandidates[0];
    return {
      observation: {
        game: 'Just Chatting',
        scene: '',
        confidence: 0,
        excitement: 0.2,
        transcriptCorrections: [
          { messageId: cand.messageId, text: '폭탄 안 던져도 돼', confidence: 0.95, reason: '의도 반전' },
        ],
        messages: [{ personaId: 'pop', text: 'ㅇㅎ', kind: 'chat', spoiler: false, intent: 'reaction' }],
      },
    };
  });
  speechOnly.s.receiveSpeech({
    id: '22222222-2222-4222-8222-222222222222',
    sessionId: speechOnly.s.sessionId,
    text: '폭탄 3개 던져야 돼',
    source: 'microphone',
  });
  const noImgResult = await speechOnly.s.react({});
  assert.equal(noImgResult.ok, true);
  assert.equal(noImgResult.transcriptionNeedsReview, true);
});

test('chatTone gates playfulPushback in cozy only while keeping style boundary, blocked words and spoilers strict in spicy', async (t) => {
  const runTone = async (chatTone, messageText, extra = {}, { withBoundary = false } = {}) => {
    let now = 100000;
    const s = new Studio({
      settings: {
        ...clone(defaults),
        mode: 'live',
        chatTone,
        lurkRatio: 0,
        slowModeSeconds: 0,
        spoilerGuard: true,
        blockedWords: ['금칙단어'],
        autoHighlights: false,
      },
      audience: new Audience(undefined, () => {}, () => 0.5),
      now: () => now,
      random: () => 0.5,
      provider: {
        status: () => ({ configured: true }),
        react: async () => ({
          observation: {
            game: '테스트',
            scene: '장면',
            confidence: 0.8,
            excitement: 0.5,
            messages: [{ personaId: 'pop', text: messageText, kind: 'chat', spoiler: false, ...extra }],
          },
        }),
      },
    });
    if (withBoundary) {
      s.autonomy = {
        start() {},
        stop() {},
        observeStyleScene() {},
        evolve() {},
        recordStyleTrial() {},
        violatesStyleBoundary: (_id, text) => /반말이라뇨/.test(text),
        snapshot: () => null,
      };
    }
    clearInterval(s.timer);
    s.start();
    t.after(() => s.close());
    await s.react({ speech: '반말 금지해줘' });
    now += 3000;
    s.pump();
    return s.messages.filter((m) => m.kind === 'chat').map((m) => m.text);
  };

  assert.deepEqual(await runTone('cozy', '왜 놀리는 건데 ㅋㅋ'), []);
  assert.deepEqual(await runTone('chzzk', '왜 놀리는 건데 ㅋㅋ'), ['왜 놀리는 건데 ㅋㅋ']);
  assert.deepEqual(await runTone('spicy', '왜 놀리는 건데 ㅋㅋ'), ['왜 놀리는 건데 ㅋㅋ']);
  assert.deepEqual(await runTone('spicy', '금칙단어 포함됨'), []);
  assert.deepEqual(await runTone('spicy', '마지막 보스 정체는...', { spoiler: true }), []);
  assert.deepEqual(
    await runTone('spicy', '형님 개웃기네, 반말이라뇨', {}, { withBoundary: true }),
    [],
  );
});

test('rehearsal overhaul, 5 reworked personas, default spicy chatTone and community norms/limits', async (t) => {
  const parsed = Settings.parse(clone(defaults));
  assert.equal(parsed.chatTone, 'spicy');
  assert.equal(parsed.personas.length, 5);
  assert.equal(parsed.personas.find((p) => p.id === 'momo').name, '모모');
  assert.ok(!/문구점|만년필/.test(parsed.personas.map((p) => p.personality + p.values).join(' ')));

  // Rehearsal produces grounded natural Korean without emoji spam
  let now = 100000;
  const s = new Studio({
    settings: { ...clone(defaults), mode: 'rehearsal', intervalSeconds: 5, autoHighlights: false },
    audience: new Audience(undefined, () => {}, () => 0.5),
    now: () => now,
    random: () => 0.5,
    provider: { status: () => ({ configured: false }) },
  });
  clearInterval(s.timer);
  s.start();
  t.after(() => s.close());
  await s.react({ speech: '오늘 뭐부터 하지?' });
  now += 5000;
  s.pump();
  const rehearsalTexts = s.messages.filter((m) => m.kind === 'chat').map((m) => m.text);
  assert.ok(rehearsalTexts.length >= 1);
  for (const text of rehearsalTexts) {
    assert.ok(!/[✨💡🎉]/.test(text));
    assert.ok(!/어서 오세요/.test(text));
  }

  // Community norms no longer rely on copy-pasted "존중" essays and preserve 음슴체
  const allNormsAndTopics = communities
    .map((c) => c.norms + ' ' + c.topics.map((tp) => tp.instruction).join(' '))
    .join('\n');
  assert.equal((allNormsAndTopics.match(/존중/g) || []).length, 0);
  assert.ok(communities.some((c) => c.id === 'banter' && /반말/.test(c.norms)));

  // Ultralight community-post schema permits 600~1000 char post bodies
  const reviewContract = selectUltralightContract({
    special: { kind: 'community-review' },
    offStream: true,
  });
  const longBody = '오늘 보스전 보는데 패턴 실수해서 터진 게 개웃겼음 ㅋㅋ '.repeat(14).trim();
  assert.ok(longBody.length > 400 && longBody.length <= 600);
  const obs = reviewContract.normalize({
    messages: [],
    post: { title: '오늘 보스전 후기', body: longBody },
  });
  assert.equal(obs.post.body, longBody);
});
