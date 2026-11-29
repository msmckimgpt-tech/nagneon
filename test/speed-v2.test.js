import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { writeFileSync } from 'node:fs';
import { OpenAIProvider, resolveAdaptiveEffort } from '../server/provider.js';
import { ConfiguredApiProvider } from '../server/configured-api-provider.js';
import { CodexProvider } from '../server/codex-provider.js';
import { buildUltralightBriefing } from '../server/ultralight-prompt.js';
import { compactViewerContext } from '../server/prompt-context.js';
import { liveViewerContext } from '../server/viewer-context.js';
import { Studio } from '../server/studio.js';
import { Audience } from '../server/audience.js';
import { Settings } from '../server/schema.js';
import { defaults } from '../shared/defaults.js';
import { VoiceBoundary, voiceBoundaryOptions } from '../src/speech-flow.ts';
import { ContinuousSpeechSegmenter } from '../src/continuous-microphone.ts';

const clone = (value) => JSON.parse(JSON.stringify(value));

test('adaptive effort lowers routine live turns cleanly and preserves special/advice/unset cases', () => {
  const settings = Settings.parse(clone(defaults));
  assert.equal(
    resolveAdaptiveEffort({
      model: 'gpt-6-sol',
      configuredEffort: 'low',
      args: { settings, speech: '안녕' },
    }),
    'none',
  );
  assert.equal(
    resolveAdaptiveEffort({
      model: 'gpt-6-sol',
      configuredEffort: 'high',
      args: { settings, speech: '여긴 어떻게 지나가?', adviceRequested: true },
    }),
    'high',
  );
  assert.equal(
    resolveAdaptiveEffort({
      model: 'gpt-6-astra',
      configuredEffort: 'high',
      args: { settings, speech: '방금 뭐야' },
    }),
    'low',
  );
  assert.equal(
    resolveAdaptiveEffort({
      model: 'gpt-6-astra',
      configuredEffort: 'low',
      args: { settings, speech: '방금 뭐야' },
    }),
    'low',
  );
  assert.equal(
    resolveAdaptiveEffort({
      model: 'gpt-6-sol',
      configuredEffort: undefined,
      args: { settings, speech: '안녕' },
    }),
    undefined,
  );

  const configuredNoEffort = new ConfiguredApiProvider({
    kind: 'openai',
    base: 'https://example.com/v1',
    model: 'gpt-6-sol',
    protocol: 'responses',
  });
  assert.equal(configuredNoEffort.payload({ settings, speech: '안녕' }).reasoning, undefined);

  const configuredLow = new ConfiguredApiProvider({
    kind: 'openai',
    base: 'https://example.com/v1',
    model: 'gpt-6-sol',
    protocol: 'responses',
    effort: 'medium',
  });
  assert.deepEqual(configuredLow.payload({ settings, speech: '안녕' }).reasoning, { effort: 'none' });
  assert.deepEqual(
    configuredLow.payload({ settings, speech: '힌트 좀', adviceRequested: true }).reasoning,
    { effort: 'medium' },
  );
});

test('2nd-pass slimming caps routine chatHistory to 15, omits empty rhythm/attention, deduplicates chatAttention/watchTiming, and isolates newcomers', () => {
  const settings = Settings.parse(clone(defaults));
  const people = settings.personas.slice(0, 4);
  const rows = Array.from({ length: 30 }, (_, i) => ({
    id: `msg-${i}`,
    time: 1000 + i * 1000,
    personaId: i % 3 === 0 ? 'streamer' : 'momo',
    name: i % 3 === 0 ? '플레이어' : '모모',
    color: '#a89bff',
    kind: i % 3 === 0 ? 'streamer' : 'chat',
    text: `대화 테스트 메시지 번호 ${i}`,
  }));
  const audienceState = {
    eligible: people.filter((p) => p.id !== 'pop').map((p) => p.id),
    members: people.map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      presence: p.id === 'pop' ? 'away' : 'active',
      relationship: p.id === 'new' ? '첫 방문' : '단골',
      affinity: 0.5,
      joinedAt: p.id === 'new' ? 50000 : 0,
      visits: 0,
      streak: 0,
      memories: [],
    })),
  };
  const packets = liveViewerContext(
    audienceState,
    people.filter((p) => p.id !== 'pop'),
    rows,
    { scene: '마을 광장', at: 20000 },
    {
      now: 120000,
      speech: '아 이거 어떡하지',
    },
  );
  const briefing = buildUltralightBriefing({
    settings,
    speech: '아 이거 어떡하지',
    ...packets,
  });

  // Newcomer 'new' never saw msgs before joinedAt=50000; others capped to 15 without UI color
  assert.equal(briefing.viewerContext.new.chatHistory.length, 0);
  assert.equal(briefing.viewerContext.momo.chatHistory.length, 15);
  assert.equal('color' in briefing.viewerContext.momo.chatHistory[0], false);
  assert.equal(briefing.viewerContext.momo.chatAttention, undefined);
  assert.equal(briefing.viewerContext.new.watchTiming.previousAnalysisAgeSeconds, undefined);
  assert.equal(briefing.viewerContext.momo.watchTiming.previousAnalysisAgeSeconds, 100);
  assert.equal(briefing.viewerContext.momo.conversationRhythm.questionThreads, undefined);
  // Away member pruned from audience during routine live turn
  assert.equal(briefing.audience.members.length, 3);
  assert.equal('color' in briefing.audience.members[0], false);

  const compacted = compactViewerContext(briefing);
  assert.ok(compacted.data.viewerContextShared?.some((g) => g.fields.watchTiming));
  assert.ok(compacted.instructions);
});

test('CodexProvider passes adaptive effort and dispatches streamed messages before child exit', async () => {
  let receivedCommand = null;
  const streamed = [];
  let closed = false;
  let releaseClose = null;
  const closeGate = new Promise((r) => {
    releaseClose = r;
  });

  const provider = new CodexProvider({}, (_bin, command) => {
    receivedCommand = command;
    const output = command[command.indexOf('--output-last-message') + 1];
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin.resume();
    child.stdin.on('finish', async () => {
      const fullJson = JSON.stringify({
        messages: [
          {
            personaId: 'momo',
            text: '야 이거 바로 터졌다',
            kind: 'chat',
            spoiler: false,
            replyTo: null,
            advice: false,
            meme: false,
            intent: 'reaction',
            donationFollowup: false,
          },
        ],
        positiveMoment: null,
        clipPicks: [],
        viewerChanges: [],
      });
      child.stdout.write(
        JSON.stringify({
          type: 'item.agent_message.delta',
          delta: fullJson.slice(0, fullJson.indexOf('positiveMoment')),
        }) + '\n',
      );
      await closeGate;
      writeFileSync(output, fullJson);
      child.stdout.write(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } }) + '\n');
      closed = true;
      child.emit('close', 0);
    });
    return child;
  });
  provider.model = 'gpt-6-sol';
  provider.effort = 'medium';
  provider.available = true;

  const settings = Settings.parse(clone(defaults));
  const pending = provider.react(
    {
      settings,
      history: [],
      speech: '방금 뭐임',
      onStreamMessage: (m) => streamed.push(m),
    },
    new AbortController().signal,
  );

  for (let i = 0; i < 40 && streamed.length === 0; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(closed, false, 'Streamed message must arrive before codex child exits');
  assert.equal(streamed.length, 1);
  assert.equal(streamed[0].text, '야 이거 바로 터졌다');
  assert.ok(receivedCommand.includes('model_reasoning_effort="none"'));

  releaseClose();
  const result = await pending;
  assert.equal(result.observation.messages[0].text, '야 이거 바로 터졌다');
});

test('fast voice latency mode detects speech-end at 300ms silence and voice-priority trims 6 frames to <=2 with matching timeline', () => {
  const b = new VoiceBoundary(0, voiceBoundaryOptions('fast'));
  for (let at = 50; at <= 500; at += 50) assert.equal(b.sample(0.08, at), null);
  for (let at = 550; at < 800; at += 50) assert.equal(b.sample(0, at), null);
  assert.equal(b.sample(0, 800), 'speech-end');

  let voiceStarts = 0;
  const segments = [];
  const seg = new ContinuousSpeechSegmenter(10000, (s) => segments.push(s), {
    ...voiceBoundaryOptions('fast'),
    onVoiceStart: () => voiceStarts++,
  });
  const voiced = new Int16Array(1600).fill(5000);
  const silent = new Int16Array(1600).fill(0);
  for (let i = 0; i < 5; i++) seg.add({ startFrame: i * 1600, samples: voiced });
  for (let i = 5; i < 9; i++) seg.add({ startFrame: i * 1600, samples: silent });
  assert.equal(voiceStarts, 1);
  assert.equal(segments.length, 1);

  const settings = Settings.parse(clone(defaults));
  const frames = Array.from({ length: 6 }, (_, i) => ({
    image: `data:image/jpeg;base64,${Buffer.from(`frame-${i < 3 ? 0 : i}`).toString('base64')}`,
    at: 1000 + i * 500,
  }));
  const screenTimeline = {
    sourceId: 'src-1',
    from: 1000,
    through: 3500,
    sampled: true,
    sourceChanged: false,
    gapBeforeMs: 0,
    frames: frames.map((f, i) => ({
      index: i + 1,
      capturedAt: f.at,
      ageMs: 3500 - f.at,
      gapMs: i ? 500 : 0,
      alreadyObserved: false,
    })),
  };

  const openai = new OpenAIProvider({});
  const fastPayload = openai.payload({ settings, speech: '이거 보스 패턴 봐', frames, screenTimeline });
  const fastImages = fastPayload.input[0].content.filter((c) => c.type === 'input_image');
  const fastData = JSON.parse(fastPayload.input[0].content[0].text);
  assert.equal(fastImages.length, 2);
  assert.deepEqual(
    fastData.screenTimeline.frames.map((f) => f.index),
    [1, 2],
  );

  const noSpeechPayload = openai.payload({ settings, speech: '', frames, screenTimeline });
  const noSpeechImages = noSpeechPayload.input[0].content.filter((c) => c.type === 'input_image');
  assert.equal(noSpeechImages.length, 6);
});

test('Studio immediate pump flushes streamed due<=now messages immediately without 100ms interval wait', async (t) => {
  let offset = 0;
  let admittedAt = 0;
  const s = new Studio({
    settings: {
      ...clone(defaults),
      mode: 'live',
      category: 'just-chatting',
      lurkRatio: 0,
      slowModeSeconds: 0,
      chatPace: 3,
      autoHighlights: false,
    },
    audience: new Audience(undefined, () => {}, () => 0.5),
    random: () => 0.5,
    now: () => Date.now() + offset,
    provider: {
      status: () => ({ configured: true }),
      react: async (args) => {
        offset += 2000;
        admittedAt = Date.now();
        args.onStreamMessage?.({
          personaId: 'momo',
          text: '바로 뜨나?',
          kind: 'chat',
          spoiler: false,
        });
        await new Promise((r) => setTimeout(r, 80));
        return {
          observation: {
            game: 'Synthetic',
            scene: 'Synthetic',
            confidence: 0.8,
            excitement: 0.1,
            messages: [
              {
                personaId: 'momo',
                text: '바로 뜨나?',
                kind: 'chat',
                spoiler: false,
              },
            ],
          },
        };
      },
    },
  });
  s.start();
  t.after(() => s.close());

  let deliveredAt = 0;
  const delivered = new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('immediate pump timed out')), 300);
    const onState = () => {
      if (!deliveredAt && s.messages.some((m) => m.kind === 'chat' && m.text === '바로 뜨나?')) {
        deliveredAt = Date.now();
        s.off('state', onState);
        clearTimeout(deadline);
        resolve(deliveredAt);
      }
    };
    s.on('state', onState);
  });

  const reactPromise = s.react({ speech: '지금 들려?' });
  await delivered;
  const pumpDelayMs = deliveredAt - admittedAt;
  assert.ok(pumpDelayMs < 25, `Expected <25ms immediate pump, got ${pumpDelayMs}ms`);
  await reactPromise;
});
