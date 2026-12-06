import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { startServer } from '../server/index.js';
import { defaults } from '../shared/defaults.js';
import { chatAttention } from '../server/chat-attention.js';
import { liveViewerContext } from '../server/viewer-context.js';
import { selectUltralightContract } from '../server/ultralight-schema.js';
import { buildUltralightInstructions } from '../server/ultralight-prompt.js';
import { WorldData } from '../server/world.js';

function authHeaders(token) {
  return {
    Authorization: 'Bearer ' + token,
    'X-Backseat-Client': 'studio',
    'Content-Type': 'application/json',
  };
}

test('Bug#1 & AI autonomous amount: live-text (sceneObserved=false, confidence=0) rewards narrative donation and clamps bounds', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nagneon-v6-livetext-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let reactCalls = 0;
  const service = await startServer({
    port: 0,
    dataDir: dir,
    localSpeech: false,
    provider: {
      status: () => ({ configured: true }),
      react: async () => {
        reactCalls++;
        if (reactCalls === 1) {
          // live-text: sceneObserved=false -> normalizeObservation keeps confidence=0
          return {
            observation: selectUltralightContract({ speech: '고마워요', history: [] }).normalize({
              messages: [],
              positiveMoment: {
                positive: true,
                impact: 0.9,
                reason: '서로의 취향 서사가 깊어져 마음을 담아 응원함',
                signature: 'v6-livetext-narrative-1',
                supporters: ['momo'],
                donations: [{ personaId: 'momo', message: '이 순간은 진짜 못 참지', anonymous: false, amount: 95 }],
              },
              clipPicks: [],
              viewerChanges: [],
            }),
          };
        }
        return {
          observation: selectUltralightContract({ speech: '잡담', history: [] }).normalize({
            messages: [],
            positiveMoment: null,
            clipPicks: [],
            viewerChanges: [],
          }),
        };
      },
    },
  });
  t.after(() => service.close());
  const s = service.studio;
  clearInterval(s.timer);
  let now = Date.now();
  s.now = () => now;
  s.economy.now = () => now;
  s.world.change((d) => {
    d.settings.mode = 'live';
    d.settings.category = 'just-chatting';
    d.settings.lurkRatio = 0;
    d.settings.intervalSeconds = 5;
    d.settings.personas.push(defaults.personas.find((p) => p.id === 'momo'));
    d.audience.members.momo = {
      sessions: 2,
      seconds: 300,
      recognized: 1,
      affinity: 0.7,
      peers: {},
      memories: [],
      joinedAt: now,
    };
    d.economy.wallets.momo = { balance: 150, refillAt: now, lastDonationAt: 0, paidUntil: 0 };
  });
  s.start();
  s.audience.presence.momo = 'active';
  now += 5000;

  await s.react({ speech: '고마워요, 이 이야기 기억하고 있었어요' });
  const gift = s.messages.find((m) => m.kind === 'donation');
  assert.ok(gift, 'live-text should emit donation despite confidence=0');
  assert.equal(gift.donation.amount, 95);
  assert.equal(gift.donationTier, 3);
  assert.equal(gift.donationCombo, undefined);
  assert.equal(s.economy.data.balance, 295);
  assert.equal(s.economy.data.wallets.momo.balance, 55);

  now += 20000;
  const before = s.economy.data.balance;
  await s.react({ speech: '그냥 평범한 인사' });
  assert.equal(s.economy.data.balance, before);

  // Prompt remains narrative-first without numeric payout formulas and within 2500 chars.
  const livePrompt = buildUltralightInstructions({ settings: s.settings, speech: '안녕', history: [] });
  assert.ok(livePrompt.length <= 2500);
  assert.ok(!livePrompt.includes('12+m.impact'));
});

test('Bug#2: non-silent system sound alone triggers donation without screen image or speech', async (t) => {
  const service = await startServer({
    port: 0,
    persist: false,
    localSpeech: false,
    provider: {
      status: () => ({ configured: true }),
      react: async () => ({
        observation: {
          game: 'Action',
          scene: '보스 클리어 효과음',
          confidence: 0.9,
          excitement: 0.85,
          messages: [],
          positiveMoment: {
            positive: true,
            impact: 0.85,
            reason: '보스 처치 사운드와 함께 환호함',
            signature: 'sound-only-boss-clear',
            supporters: ['momo'],
            donations: [{ personaId: 'momo', message: '방금 소리 미쳤다!!', anonymous: false, amount: 45 }],
          },
        },
      }),
    },
  });
  t.after(() => service.close());
  const s = service.studio;
  clearInterval(s.timer);
  let now = Date.now();
  s.now = () => now;
  s.economy.now = () => now;
  s.world.change((d) => {
    d.settings.mode = 'live';
    d.settings.lurkRatio = 0;
    d.settings.intervalSeconds = 5;
    d.settings.personas.push(defaults.personas.find((p) => p.id === 'momo'));
    d.audience.members.momo = {
      sessions: 1,
      seconds: 120,
      recognized: 0,
      affinity: 0.6,
      peers: {},
      memories: [],
      joinedAt: now,
    };
    d.economy.wallets.momo = { balance: 120, refillAt: now, lastDonationAt: 0, paidUntil: 0 };
  });
  s.start();
  s.audience.presence.momo = 'active';
  now += 5000;

  const epoch = randomUUID();
  s.sound.start(epoch);
  s.sound.receiveSubscription({
    id: randomUUID(),
    sessionId: s.sessionId,
    inputEpoch: epoch,
    text: 'VICTORY!',
    capture: { startedAt: now - 2000, endedAt: now - 500, voice: { inputSource: 'system-output', sourceInputEpoch: epoch, revises: [] } },
    witnesses: ['momo'],
  });
  now += 6000;
  await s.react({ speech: '' });
  const gift = s.messages.find((m) => m.kind === 'donation');
  assert.ok(gift, 'system sound should satisfy hasInput for donation');
  assert.equal(gift.donation.amount, 45);
  assert.equal(gift.donationTier, 2);
});

test('Combo increments within 180s, anonymous donor identity stays strictly isolated, and recap separates public vs private MVP', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nagneon-v6-privacy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let step = 0;
  const service = await startServer({
    port: 0,
    dataDir: dir,
    localSpeech: false,
    provider: {
      status: () => ({ configured: true }),
      react: async () => {
        step++;
        if (step === 1) {
          return {
            observation: {
              game: 'Game',
              scene: '1차 명장면',
              confidence: 0.9,
              excitement: 0.8,
              messages: [],
              positiveMoment: {
                positive: true,
                impact: 0.8,
                reason: '함께 웃음',
                signature: 'combo-1',
                supporters: ['momo'],
                donations: [{ personaId: 'momo', message: '모모 공개 응원', anonymous: false, amount: 25 }],
              },
            },
          };
        }
        return {
          observation: {
            game: 'Game',
            scene: '2차 비밀 대박',
            confidence: 0.95,
            excitement: 0.95,
            messages: [],
            positiveMoment: {
              positive: true,
              impact: 0.95,
              reason: '익명으로 큰 응원',
              signature: 'combo-2',
              supporters: ['gg'],
              donations: [{ personaId: 'gg', message: '조용히 응원합니다', anonymous: true, amount: 110 }],
            },
          },
        };
      },
    },
  });
  t.after(() => service.close());
  const s = service.studio;
  clearInterval(s.timer);
  let now = Date.now();
  s.now = () => now;
  s.economy.now = () => now;
  s.world.change((d) => {
    d.settings.mode = 'live';
    d.settings.lurkRatio = 0;
    d.settings.intervalSeconds = 5;
    const momo = defaults.personas.find((p) => p.id === 'momo');
    const gg = { ...defaults.personas.find((p) => p.id === 'gg'), id: 'gg', name: '비밀큰손단골' };
    d.settings.personas.push(momo, gg);
    for (const id of ['momo', 'gg']) {
      d.audience.members[id] = {
        sessions: 2,
        seconds: 300,
        recognized: 1,
        affinity: 0.8,
        peers: {},
        memories: [],
        joinedAt: now,
      };
      d.economy.wallets[id] = { balance: 150, refillAt: now, lastDonationAt: 0, paidUntil: 0 };
    }
  });
  s.start();
  s.audience.presence.momo = 'active';
  s.audience.presence.gg = 'active';
  now += 5000;

  await s.react({ image: 'data:image/png;base64,iVBORw0KGgo=', speech: '첫 번째 순간!' });
  now += 155000; // > 150s momentCooldownSeconds, <= 180s comboWindowSeconds
  await s.react({ image: 'data:image/png;base64,iVBORw0KGgo=', speech: '두 번째 순간!' });

  const gifts = s.messages.filter((m) => m.kind === 'donation');
  assert.equal(gifts.length, 2);
  assert.equal(gifts[0].donationCombo, undefined);
  assert.equal(gifts[1].donationCombo, 2);
  assert.equal(gifts[1].donationTier, 3);
  assert.equal(gifts[1].name, '익명의 관객');
  assert.equal(gifts[1].personaId, 'anonymous');

  // Anonymous donation must NEVER count toward publicPatronage or liveViewerContext.
  assert.equal(s.economy.publicPatronage('gg'), null);
  assert.equal(s.economy.publicPatronage('momo')?.count, 1);
  const ctx = liveViewerContext(
    { members: [{ id: 'momo', joinedAt: now - 200000 }, { id: 'gg', joinedAt: now - 200000 }], eligible: ['momo', 'gg'] },
    s.settings.personas.filter((p) => !p.system),
    s.messages,
    null,
    { economy: s.economy, now },
  );
  assert.equal(ctx.viewerContext.gg.publicPatronage, undefined);
  assert.equal(ctx.viewerContext.momo.publicPatronage.total, 25);
  const attn = chatAttention(s.messages, s.settings.personas.find((p) => p.id === 'momo'), { now });
  assert.ok(!JSON.stringify(attn).includes('비밀큰손단골'));

  // Stop broadcast -> public recap shows only publicMvp (모모), while /api/donations exposes allMvp (비밀큰손단골).
  now += 65000;
  s.stop();
  const stateRes = await (await fetch(service.url + '/api/state', { headers: authHeaders(service.accessToken) })).json();
  assert.equal(stateRes.lastRecap.totalPoints, 135);
  assert.equal(stateRes.lastRecap.maxCombo, 2);
  assert.equal(stateRes.lastRecap.publicMvp.name, '모모');
  assert.equal(stateRes.lastRecap.allMvp, undefined);
  assert.ok(!JSON.stringify(stateRes).includes('비밀큰손단골') || stateRes.settings.personas.some((p) => p.name === '비밀큰손단골'));
  assert.ok(!JSON.stringify(stateRes.lastRecap).includes('비밀큰손단골'));
  assert.ok(!JSON.stringify(stateRes.economy.ledger).includes('비밀큰손단골'));

  const donationsRes = await (await fetch(service.url + '/api/donations', { headers: authHeaders(service.accessToken) })).json();
  assert.equal(donationsRes.entries[0].donorName, '비밀큰손단골');
  assert.equal(donationsRes.recap.allMvp.name, '비밀큰손단골');
  assert.equal(donationsRes.recap.allMvp.total, 110);
});

test('Hidden profile unlock, Point Lounge purchases/badges/stamps, idempotency, and world.json v2 persistence', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nagneon-v6-lounge-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const service = await startServer({
    port: 0,
    dataDir: dir,
    localSpeech: false,
    provider: { status: () => ({ configured: true }) },
  });
  let closed = false;
  t.after(async () => {
    if (!closed) await service.close();
  });
  const s = service.studio;
  clearInterval(s.timer);
  const viewerId = 'momo';
  let clipId;
  s.world.change((d) => {
    d.settings.mode = 'live';
    d.settings.blockedWords = ['금지어'];
    d.settings.personas.push(defaults.personas.find((p) => p.id === viewerId));
    d.audience.members[viewerId] = {
      sessions: 3,
      seconds: 600,
      recognized: 2,
      affinity: 0.75,
      peers: { luna: 0.4 },
      memories: [],
      note: '메모 유지',
      aliases: [],
    };
    d.economy.balance = 400;
  });
  clipId = s.clips.create({
    title: '레전드 회피',
    game: 'Action',
    scene: '1프레임 회피',
    participants: [{ id: viewerId, name: '모모' }],
    messages: [],
    sessionId: randomUUID(),
    source: 'spectator',
  }).id;

  const h = authHeaders(service.accessToken);
  const initialState = await (await fetch(service.url + '/api/state', { headers: h })).json();
  const lockedMomo = initialState.settings.personas.find((p) => p.id === viewerId);
  assert.equal(lockedMomo.profileUnlocked, false);
  assert.equal(lockedMomo.personality, undefined);
  assert.equal(initialState.economy.wallets[viewerId].locked, true);
  assert.equal(initialState.economy.wallets[viewerId].balance, undefined);

  // Unlock profile (30P) + idempotency
  const unlockReqId = randomUUID();
  const u1 = await (await fetch(service.url + `/api/audience/${viewerId}/unlock`, {
    method: 'POST',
    headers: h,
    body: JSON.stringify({ kind: 'profile', requestId: unlockReqId }),
  })).json();
  assert.equal(u1.unlocked, true);
  assert.equal(u1.state.economy.balance, 370);
  assert.equal(u1.state.settings.personas.find((p) => p.id === viewerId).profileUnlocked, true);
  assert.ok(u1.state.settings.personas.find((p) => p.id === viewerId).personality);
  assert.equal(u1.state.economy.wallets[viewerId].locked, undefined);

  const uDup = await (await fetch(service.url + `/api/audience/${viewerId}/unlock`, {
    method: 'POST',
    headers: h,
    body: JSON.stringify({ kind: 'profile', requestId: unlockReqId }),
  })).json();
  assert.equal(uDup.existing, true);
  assert.equal(uDup.state.economy.balance, 370);

  // Buy theme (80P) + chime (60P) + badge (60P) + stamp (45P)
  const themeRes = await (await fetch(service.url + '/api/economy/lounge/buy', {
    method: 'POST',
    headers: h,
    body: JSON.stringify({ requestId: randomUUID(), itemKind: 'theme', itemId: 'amber-arcade' }),
  })).json();
  assert.equal(themeRes.state.economy.balance, 290);
  assert.equal(themeRes.state.economy.lounge.activeTheme, 'amber-arcade');

  const chimeRes = await (await fetch(service.url + '/api/economy/lounge/buy', {
    method: 'POST',
    headers: h,
    body: JSON.stringify({ requestId: randomUUID(), itemKind: 'chime', itemId: 'coin-8bit' }),
  })).json();
  assert.equal(chimeRes.state.economy.balance, 230);
  assert.equal(chimeRes.state.economy.lounge.activeChime, 'coin-8bit');

  const equipRes = await (await fetch(service.url + '/api/economy/lounge/equip', {
    method: 'POST',
    headers: h,
    body: JSON.stringify({ chimeMuted: false, sessionGoal: 250 }),
  })).json();
  assert.equal(equipRes.lounge.chimeMuted, false);
  assert.equal(equipRes.lounge.sessionGoal, 250);

  // Blocked word rejected in badge
  const badBadge = await fetch(service.url + '/api/economy/lounge/badge', {
    method: 'POST',
    headers: h,
    body: JSON.stringify({ requestId: randomUUID(), personaId: viewerId, label: '금지어배지' }),
  });
  assert.equal(badBadge.status, 409);

  const badgeRes = await (await fetch(service.url + '/api/economy/lounge/badge', {
    method: 'POST',
    headers: h,
    body: JSON.stringify({ requestId: randomUUID(), personaId: viewerId, label: '분위기 메이커' }),
  })).json();
  assert.equal(badgeRes.state.economy.balance, 170);
  assert.equal(badgeRes.state.economy.lounge.viewerBadges[viewerId].label, '분위기 메이커');

  const stampRes = await (await fetch(service.url + '/api/economy/lounge/stamp', {
    method: 'POST',
    headers: h,
    body: JSON.stringify({ requestId: randomUUID(), targetKind: 'clip', targetId: clipId, label: '방장 인증' }),
  })).json();
  assert.equal(stampRes.state.economy.balance, 125);
  assert.equal(stampRes.state.economy.lounge.stamps[`clip:${clipId}`].label, '방장 인증');

  // Verify world.json v2 schema validity and persistence across restart
  await service.close();
  closed = true;
  const rawWorld = JSON.parse(readFileSync(join(dir, 'world.json'), 'utf8'));
  assert.equal(WorldData.safeParse(rawWorld).success, true);

  const reloaded = await startServer({
    port: 0,
    dataDir: dir,
    localSpeech: false,
    provider: { status: () => ({ configured: true }) },
  });
  t.after(() => reloaded.close());
  clearInterval(reloaded.studio.timer);
  assert.equal(reloaded.studio.economy.data.balance, 125);
  assert.equal(reloaded.studio.world.revealed(viewerId, 'profile'), true);
  assert.equal(reloaded.studio.world.revealed(viewerId, 'relations'), false);
  const reloadedState = reloaded.studio.state();
  assert.equal(reloadedState.economy.lounge.activeTheme, 'amber-arcade');
  assert.equal(reloadedState.economy.lounge.viewerBadges[viewerId].label, '분위기 메이커');
  assert.equal(reloadedState.economy.lounge.stamps[`clip:${clipId}`].label, '방장 인증');
});
