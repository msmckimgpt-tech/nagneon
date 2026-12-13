import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import { Studio } from '../server/studio.js';
import { defaults } from '../shared/defaults.js';
import { Settings } from '../server/schema.js';
import { buildUltralightInstructions } from '../server/ultralight-prompt.js';
import { viewerSpeechStyle } from '../server/viewer-speech-style.js';

const require = createRequire(import.meta.url);

function loadChatUx() {
  const code = ts.transpileModule(
    readFileSync(new URL('../src/chat-ux.ts', import.meta.url), 'utf8'),
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
      },
    },
  ).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(code, { module: mod, exports: mod.exports, require });
  return mod.exports;
}

const clone = (v) => structuredClone(v);

function makeProvider() {
  return {
    localSpeech: { ready: true },
    status: () => ({ configured: true, label: 'test' }),
    warmup: async () => {},
    resetSession: async () => {},
    react: async () => ({
      messages: [],
      positiveMoment: { positive: false, impact: 0, reason: '', signature: '', supporters: [], donations: [] },
      clipPicks: [],
      viewerChanges: [],
    }),
  };
}

test('compressChatMessages collapses >=3 consecutive matching short chants within 5s and preserves special messages', () => {
  const { compressChatMessages, normalizeChantKey } = loadChatUx();
  assert.equal(normalizeChantKey('ㅋㅋㅋㅋ'), 'ㅋㅋ');
  assert.equal(normalizeChantKey('???'), '??');
  assert.equal(normalizeChantKey('오늘 방송 재밌다'), null);

  const base = 1_700_000_000_000;
  const msgs = [
    { id: '1', personaId: 'p1', name: '모모', color: '#fff', text: 'ㅋㅋㅋ', kind: 'chat', time: base },
    { id: '2', personaId: 'p2', name: '하루', color: '#fff', text: 'ㅋㅋㅋㅋ', kind: 'chat', time: base + 1200 },
    { id: '3', personaId: 'p3', name: '레오', color: '#fff', text: 'ㅋㅋ', kind: 'chat', time: base + 2500 },
    // Donation never compresses
    {
      id: '4',
      personaId: 'p1',
      name: '모모',
      color: '#fff',
      text: 'ㅋㅋ',
      kind: 'donation',
      donation: { amount: 15, anonymous: false },
      time: base + 3000,
    },
    // Same short text > 5s apart does not merge with earlier batch and < 3 stays separate
    { id: '5', personaId: 'p2', name: '하루', color: '#fff', text: 'ㅋㅋ', kind: 'chat', time: base + 4000 },
    { id: '6', personaId: 'p3', name: '레오', color: '#fff', text: 'ㅋㅋ', kind: 'chat', time: base + 10000 },
    // Streamer message never compresses even if short
    { id: '7', personaId: 'streamer', name: '방장', color: '#fff', text: 'ㅋㅋ', kind: 'streamer', time: base + 10200 },
    // Long prose never compresses
    { id: '8', personaId: 'p1', name: '모모', color: '#fff', text: '방금 장면은 진짜 레전드였다', kind: 'chat', time: base + 10500 },
  ];

  const items = compressChatMessages(msgs, 5000);
  assert.equal(items[0].kind, 'chant');
  assert.equal(items[0].count, 3);
  assert.deepStrictEqual(structuredClone(items[0].names), ['모모', '하루', '레오']);
  assert.equal(items[1].kind, 'message');
  assert.equal(items[1].message.id, '4');
  assert.equal(items[2].kind, 'message');
  assert.equal(items[2].message.id, '5');
  assert.equal(items[3].kind, 'message');
  assert.equal(items[3].message.id, '6');
  assert.equal(items[4].kind, 'message');
  assert.equal(items[4].message.id, '7');
  assert.equal(items[5].kind, 'message');
  assert.equal(items[5].message.id, '8');
});

test('viewerMicroCues shows NEW/priorAlias/noteWhisper once per viewer in studio and hides noteWhisper in public mode', () => {
  const { viewerMicroCues } = loadChatUx();
  const settings = Settings.parse(clone(defaults));
  const target = settings.personas.find((p) => !p.system && p.id !== settings.managerId);
  assert.ok(target);

  const state = {
    settings,
    audience: {
      presence: { [target.id]: 'active' },
      members: {
        [target.id]: {
          sessions: 1,
          seconds: 30,
          note: '은근히 보스 패턴 잘 외움',
          aliases: [{ name: '예전닉', at: 100 }],
        },
      },
      lore: [],
      posts: [],
    },
  };

  const firstMsg = {
    id: 'm1',
    personaId: target.id,
    name: target.name,
    color: target.color,
    text: '안녕하세요',
    kind: 'chat',
    time: 1000,
  };
  const secondMsg = { ...firstMsg, id: 'm2', text: '오늘 뭐해요?', time: 2000 };

  const privateSeen = new Set();
  const privateFirst = viewerMicroCues(firstMsg, state, {
    publicMode: false,
    seenViewerIds: privateSeen,
  });
  assert.equal(privateFirst.isFirstVisit, true);
  assert.equal(privateFirst.priorAlias, '예전닉');
  assert.equal(privateFirst.noteWhisper, '은근히 보스 패턴 잘 외움');

  const privateSecond = viewerMicroCues(secondMsg, state, {
    publicMode: false,
    seenViewerIds: privateSeen,
  });
  assert.equal(privateSecond.isFirstVisit, false);
  assert.equal(privateSecond.priorAlias, undefined);
  assert.equal(privateSecond.noteWhisper, undefined);

  const publicSeen = new Set();
  const publicFirst = viewerMicroCues(firstMsg, state, {
    publicMode: true,
    seenViewerIds: publicSeen,
  });
  assert.equal(publicFirst.isFirstVisit, true);
  assert.equal(publicFirst.priorAlias, '예전닉');
  assert.equal(publicFirst.noteWhisper, undefined);

  // Anonymous or manager messages never expose member micro-cues
  const anonCue = viewerMicroCues(
    { ...firstMsg, id: 'm3', personaId: 'anonymous', name: '익명의 관객' },
    state,
    { publicMode: false, seenViewerIds: publicSeen },
  );
  assert.deepStrictEqual(structuredClone(anonCue), { isFirstVisit: false });
});

test('Studio exposes 0-LLM previousEnding, endingWitnessNames in lastRecap, and natural register-matched farewells after immediate capture stop', async (t) => {
  const settings = Settings.parse({ ...clone(defaults), mode: 'live' });
  let now = Date.now();
  const calls = { runtimeStopped: 0 };
  const s = new Studio({
    provider: makeProvider(),
    settings,
    now: () => now,
    random: () => 0.4,
  });
  t.after(() => s.close());

  s.attachRuntime({
    snapshot: () => ({}),
    beforeStop: [['media', () => { calls.runtimeStopped++; }]],
  });

  const scheduled = [];
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = (fn, ms, ...args) => {
    const token = {
      fn,
      ms,
      args,
      cleared: false,
      unrefCalled: false,
      unref() {
        this.unrefCalled = true;
        return this;
      },
    };
    scheduled.push(token);
    return token;
  };
  globalThis.clearTimeout = (token) => {
    if (token && typeof token === 'object' && 'cleared' in token) token.cleared = true;
    else origClearTimeout(token);
  };

  try {
    s.start();
    const firstSessionId = s.sessionId;
    now += 3000;
    for (const p of settings.personas) {
      if (!p.system && p.enabled) {
        s.audience.presence[p.id] = 'active';
        s.audience.data.members[p.id] = {
          ...(s.audience.data.members[p.id] || { sessions: 1, seconds: 0, aliases: [], peers: {}, memories: [] }),
          joinedAt: s.startedAt + 1000,
        };
      }
    }
    now += 2000;
    s.receiveSpeech({
      id: 'speech-end',
      sessionId: firstSessionId,
      text: '오늘은 보스 깨고 이만 방종할게요',
    });

    const journalCountBeforeStop = s.journal.data.entries.length;
    s.stop();

    // Capture released immediately on stop()
    assert.equal(s.running, false);
    assert.equal(calls.runtimeStopped, 1);

    // 0-LLM recap & chronicle previousEnding
    assert.equal(s.lastRecap.endingBeat, '오늘은 보스 깨고 이만 방종할게요');
    assert.ok(Array.isArray(s.lastRecap.endingWitnessNames) && s.lastRecap.endingWitnessNames.length > 0);
    assert.ok(!s.lastRecap.endingWitnessNames.includes('anonymous'));

    const nextState = s.state();
    assert.equal(nextState.previousEnding.sessionId, firstSessionId);
    assert.equal(nextState.previousEnding.endingBeat, '오늘은 보스 깨고 이만 방종할게요');

    // Scheduled 1~3 natural farewells with unref() and delayed execution
    assert.ok(scheduled.length >= 1 && scheduled.length <= 3);
    const msgsBeforeFarewell = s.messages.length;
    for (const timer of scheduled) {
      assert.equal(timer.unrefCalled, true);
      assert.ok(timer.ms >= 1200 && timer.ms <= 4800);
      timer.fn(...timer.args);
    }
    assert.equal(s.messages.length, msgsBeforeFarewell + scheduled.length);
    // Journal is NOT mutated after stream stopped
    assert.equal(s.journal.data.entries.length, journalCountBeforeStop);

    // Verify register matches viewerSpeechStyle
    for (const msg of s.messages.slice(msgsBeforeFarewell)) {
      const persona = settings.personas.find((p) => p.id === msg.personaId);
      assert.ok(persona);
      const style = viewerSpeechStyle(persona, s.audience.data.members[persona.id]);
      if (style.register === 'polite') {
        assert.match(msg.text, /수고하셨습니다|오늘 재밌었어요|잘 자요|들어가세요/);
      } else {
        assert.match(msg.text, /수고함|잘자|ㅇㅋ ㅂㅂ|오늘 잼썼다|ㅂㅂ/);
      }
      assert.doesNotMatch(msg.text, /문 틈/);
    }

    // Starting a new broadcast cancels any remaining pending closing timers
    scheduled.length = 0;
    s.start();
    for (const p of settings.personas) {
      if (!p.system && p.enabled) s.audience.presence[p.id] = 'active';
    }
    s.stop();
    assert.ok(scheduled.length >= 1);
    s.start();
    assert.ok(scheduled.every((timer) => timer.cleared === true));
  } finally {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  }
});

test('ultralight live prompt stays within 2500 chars with concise natural restraint cues', () => {
  const settings = Settings.parse(clone(defaults));
  const prompt = buildUltralightInstructions({
    settings,
    speech: '아 여기가 어디지',
    adviceRequested: false,
  });
  assert.ok(prompt.length <= 2500, `live prompt length ${prompt.length} exceeded 2500`);
  assert.match(prompt, /말문이 막히거나 조용할 땐/);
  assert.doesNotMatch(prompt, /문 틈/);
});
