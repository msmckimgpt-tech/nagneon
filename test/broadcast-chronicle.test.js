import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BroadcastChronicle,
  DEFAULT_CHRONICLE_MAX_ENTRIES,
  DEFAULT_MEME_COOLDOWN_MS,
  detectInternalMemes,
  emptyChronicle,
} from '../server/broadcast-chronicle.js';

test('BroadcastChronicle extracts 0-LLM summaries and caps entries at 30', () => {
  let saved = null;
  const chronicle = new BroadcastChronicle(emptyChronicle(), (next) => {
    saved = next;
  });

  for (let i = 1; i <= 35; i++) {
    chronicle.recordSession({
      sessionId: `sess-${i}`,
      endedAt: 1_000_000 + i * 60_000,
      game: `보스겜 ${i}`,
      title: `${i}회차 방송`,
      messages: [
        { id: `s-${i}`, kind: 'streamer', time: 1_000_000 + i * 1000, text: `자 ${i}회차 끝!`, witnesses: ['momo'] },
        { id: `c-${i}`, kind: 'chat', personaId: 'momo', time: 1_000_000 + i * 1000 + 500, text: '고생했음' },
      ],
      clips: [{ id: `clip-${i}`, title: `레전드 폭사 ${i}`, participants: [{ id: 'momo' }] }],
      witnesses: ['momo'],
    });
  }

  assert.equal(chronicle.data.entries.length, DEFAULT_CHRONICLE_MAX_ENTRIES);
  assert.equal(chronicle.data.entries[0].sessionId, 'sess-35');
  assert.equal(saved.entries.length, DEFAULT_CHRONICLE_MAX_ENTRIES);
});

test('detectInternalMemes captures 3-viewer bursts within 15s and applies 10-minute cooldown', () => {
  const memes = detectInternalMemes({
    messages: [
      { id: 'm1', kind: 'chat', personaId: 'momo', time: 10_000, text: '폭탄은왜던짐' },
      { id: 'm2', kind: 'chat', personaId: 'gg', time: 14_000, text: '폭탄은왜던짐ㅋㅋ' },
      { id: 'm3', kind: 'chat', personaId: 'pop', time: 19_000, text: '폭탄은왜던짐' },
    ],
    witnesses: ['momo', 'gg', 'pop'],
  });
  assert.ok(memes.some((m) => m.handle === '폭탄은왜던짐'));

  const chronicle = new BroadcastChronicle(emptyChronicle());
  chronicle.recordSession({
    sessionId: 'burst-sess',
    endedAt: 50_000,
    game: '폭탄겜',
    title: '폭사특집',
    messages: [
      { id: 's1', kind: 'streamer', time: 5_000, text: '폭탄 던져볼게' },
      { id: 'm1', kind: 'chat', personaId: 'momo', time: 10_000, text: '폭탄자폭각' },
      { id: 'm2', kind: 'chat', personaId: 'gg', time: 14_000, text: '폭탄자폭각' },
      { id: 'm3', kind: 'chat', personaId: 'pop', time: 19_000, text: '폭탄자폭각' },
    ],
    witnesses: ['momo', 'gg', 'pop'],
  });

  const beforeUse = chronicle.selectForViewer('momo', {
    game: '폭탄겜',
    now: 100_000,
    cooldownMs: DEFAULT_MEME_COOLDOWN_MS,
  });
  assert.deepEqual(beforeUse.memes, ['폭탄자폭각']);

  chronicle.markMemeUsed('오늘도 폭탄자폭각 나오나', 'momo', 100_000);

  const duringCooldown = chronicle.selectForViewer('momo', {
    game: '폭탄겜',
    now: 100_000 + 60_000,
    cooldownMs: DEFAULT_MEME_COOLDOWN_MS,
  });
  assert.deepEqual(duringCooldown.memes, []);

  const afterCooldown = chronicle.selectForViewer('momo', {
    game: '폭탄겜',
    now: 100_000 + DEFAULT_MEME_COOLDOWN_MS,
    cooldownMs: DEFAULT_MEME_COOLDOWN_MS,
  });
  assert.deepEqual(afterCooldown.memes, ['폭탄자폭각']);
});

test('strictly isolates session witnesses and endingBeatWitnesses from newcomers and absent viewers', () => {
  const chronicle = new BroadcastChronicle(emptyChronicle());
  chronicle.recordSession({
    sessionId: 'secret-sess',
    endedAt: 200_000,
    game: '암호 퍼즐',
    title: '비밀 방송',
    messages: [
      { id: 's-end', kind: 'streamer', time: 190_000, text: '합성 암호는 보라다람쥐' },
      { id: 'c-1', kind: 'chat', personaId: 'momo', time: 191_000, text: '메모함' },
    ],
    clips: [{ id: 'clip-secret', title: '상자 열기', participants: [{ id: 'momo' }] }],
    witnesses: ['momo', 'new'],
    endingBeatWitnesses: ['momo'],
  });

  assert.equal(chronicle.selectForViewer('absent-guest', { game: '암호 퍼즐', now: 300_000 }), null);

  const lateJoinerView = chronicle.selectForViewer('new', { game: '암호 퍼즐', now: 300_000 });
  assert.ok(lateJoinerView);
  assert.ok(!lateJoinerView.entries[0].includes('보라다람쥐'));
  assert.equal(lateJoinerView.memes.length, 0);

  const witnessView = chronicle.selectForViewer('momo', { game: '암호 퍼즐', now: 300_000 });
  assert.ok(witnessView.entries[0].includes('보라다람쥐'));
  assert.deepEqual(witnessView.memes, ['상자 열기']);
});

test('selectForViewer returns at most 2 entries: latest witnessed + 1 keyword-matched session', () => {
  const chronicle = new BroadcastChronicle(emptyChronicle());
  const add = (sessionId, endedAt, game, moment) =>
    chronicle.recordSession({
      sessionId,
      endedAt,
      game,
      title: game,
      messages: [{ id: `st-${sessionId}`, kind: 'streamer', time: endedAt - 1000, text: moment }],
      clips: [{ id: `cl-${sessionId}`, title: moment, participants: [{ id: 'momo' }] }],
      witnesses: ['momo'],
    });

  add('s1', 100_000, '엘든링', '말레니아 전멸 사건');
  add('s2', 200_000, '마인크래프트', '용암 낙하 사건');
  add('s3', 300_000, '엘든링', '라단 낙마 대참사');
  add('s4', 400_000, '발로란트', '에이스 클러치');

  const selected = chronicle.selectForViewer('momo', {
    game: '엘든링',
    speech: '오늘 말레니아 다시 간다',
    now: 500_000,
  });

  assert.equal(selected.entries.length, 2);
  assert.match(selected.entries[0], /발로란트/);
  assert.match(selected.entries[1], /말레니아 전멸 사건/);
});

test('BroadcastChronicle normalizes placeholder game "자동 인식" to title without polluting keywords', () => {
  const chronicle = new BroadcastChronicle(emptyChronicle());
  const entry = chronicle.recordSession({
    sessionId: 'auto-game-sess',
    endedAt: 500_000,
    game: '자동 인식',
    title: '오늘도 같이 한 판',
    messages: [{ id: 's1', kind: 'streamer', time: 499_000, text: '폭탄 또 터졌네' }],
    witnesses: ['momo'],
  });
  assert.equal(entry.game, '');
  assert.equal(entry.title, '오늘도 같이 한 판');
  assert.ok(!entry.keywords.includes('자동'));
  assert.ok(!entry.keywords.includes('인식'));
  const view = chronicle.selectForViewer('momo', { now: 600_000 });
  assert.match(view.entries[0], /오늘도 같이 한 판/);
  assert.ok(!view.entries[0].includes('자동 인식'));
});
