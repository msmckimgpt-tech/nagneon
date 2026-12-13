import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { startServer } from '../server/index.js';
import { WorldData } from '../server/world.js';
import { ARRIVAL_PRICE } from '../server/audience-autonomy.js';
import { BackgroundActivityScheduler } from '../server/background-scheduler.js';
import { defaults } from '../shared/defaults.js';
import { createClipSource } from '../src/clip-source.ts';

test('v2 world.json with legacy posts, lore, economy, cultureDomains and trendFact loads losslessly without data loss', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nagneon-v2-compat-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let activeService = null;
  t.after(() => activeService?.close());
  const first = await startServer({
    port: 0,
    dataDir: dir,
    localSpeech: false,
    provider: { status: () => ({ configured: true }) },
  });
  activeService = first;
  const s = first.studio;
  clearInterval(s.timer);
  const viewerId = randomUUID();
  const threadId = randomUUID();
  const residentId = randomUUID();
  const residentPersonaId = randomUUID();
  s.world.change((d) => {
    d.settings.personas.push({
      ...defaults.personas.find((p) => p.id === 'momo'),
      id: viewerId,
      name: '기존단골',
    });
    d.settings.cultureDomains = ['https://legacy.example.org'];
    d.audience.members[viewerId] = {
      sessions: 3,
      seconds: 600,
      recognized: 2,
      affinity: 0.7,
      peers: {},
      memories: [],
      note: '기존 메모 보존',
      aliases: [],
    };
    d.audience.posts = [{ id: randomUUID(), title: '기존 갤러리 글', text: '보존 대상' }];
    d.audience.lore = [{ id: randomUUID(), text: '기존 방송 로어' }];
    d.economy.balance = 777;
    d.socialWorld.residents.push({
      id: residentId,
      communityId: 'guide',
      admitted: false,
      joinedAt: 1000,
      persona: {
        id: residentPersonaId,
        name: '바깥글쓴이',
        color: '#a89bff',
        role: 'viewer',
        enabled: true,
        system: false,
        personality: '차분함',
        values: '공유',
        sociability: 0.5,
        expertise: 0.5,
      },
    });
    d.socialWorld.threads.push({
      id: threadId,
      residentId,
      communityId: 'guide',
      topicId: 'practice',
      kind: 'daily',
      title: '보존될 에고서치 글',
      text: '기존 바깥 반응 스레드',
      at: 2000,
      source: null,
      trendFact: { sourceUrl: 'https://legacy.example.org/fact', observedAt: 1500 },
    });
  });
  await first.close();
  activeService = null;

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

  assert.equal(reloaded.studio.economy.data.balance, 777);
  assert.equal(reloaded.studio.audience.data.members[viewerId].note, '기존 메모 보존');
  assert.equal(reloaded.studio.social.data().threads.length, 1);
  assert.equal(reloaded.studio.social.data().threads[0].title, '보존될 에고서치 글');
});

test('BackgroundActivityScheduler runs 2 tracks (social-* and 0-CPU clip with thumbnail) and never gallery/review', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nagneon-bg-2track-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let calls = 0;
  let lastRequest = null;
  const service = await startServer({
    port: 0,
    dataDir: dir,
    localSpeech: false,
    provider: {
      status: () => ({ configured: true }),
      react: async (args) => {
        calls++;
        lastRequest = args;
        return {
          observation: {
            messages: [{ personaId: args.settings.personas[0].id, text: '클립 장면 좋네', kind: 'chat', spoiler: false }],
            communityVotes: [{ personaId: args.settings.personas[0].id, recommended: true }],
          },
          usage: { total_tokens: 5 },
        };
      },
    },
  });
  t.after(() => service.close());
  const s = service.studio;
  clearInterval(s.timer);
  let now = Date.now();
  s.now = () => now;
  s.clips.now = () => now;
  assert.ok(s.backgroundScheduler instanceof BackgroundActivityScheduler);

  s.world.change((d) => {
    d.settings.mode = 'live';
    d.settings.communityActivityEnabled = true;
    d.settings.personas.push(defaults.personas.find((p) => p.id === 'momo'));
    d.audience.members.momo = {
      sessions: 1,
      seconds: 120,
      recognized: 0,
      affinity: 0.4,
      peers: {},
      memories: [],
    };
  });
  s.social.preferences({ enabled: false });
  s.ai.update({ background: true });

  // Legacy gallery posts must never become scheduler candidates.
  s.world.change((d) => {
    d.audience.posts = [{ id: randomUUID(), title: '무시될 갤러리 글', text: '레거시', time: now - 1000, kind: 'ai', comments: [], votes: [] }];
  });
  assert.equal(s.backgroundScheduler.candidates(now).length, 0);

  const clip = s.clips.create({
    title: '보스 클리어',
    game: 'Action',
    scene: '보스를 쓰러뜨렸다',
    participants: [],
    messages: [],
    sessionId: randomUUID(),
    source: 'spectator',
    image: 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64'),
  });
  const candidates = s.backgroundScheduler.candidates(now);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].kind, 'clip');

  now += 65000;
  s.pump();
  await s.backgroundScheduler.active?.promise;
  assert.equal(calls, 1);
  assert.equal(lastRequest.special.kind, 'clip-comment');
  assert.equal(lastRequest.frames.length, 1);
  assert.match(lastRequest.frames[0].image, /^data:image\/png;base64,/);
  assert.equal(s.clips.get(clip.id).comments.length, 1);
});

test('SubscriptionSound + SoundScene + spectatorPicks wire system sound context and pick metadata cleanly', async (t) => {
  const service = await startServer({
    port: 0,
    persist: false,
    localSpeech: false,
    provider: { status: () => ({ configured: true }) },
  });
  t.after(() => service.close());
  const s = service.studio;
  clearInterval(s.timer);
  let at = 100000;
  s.now = () => at;
  s.world.change((d) => {
    d.settings.personas.push(defaults.personas.find((p) => p.id === 'momo'));
    d.audience.members.momo = {
      sessions: 1,
      seconds: 60,
      recognized: 0,
      affinity: 0.5,
      peers: {},
      memories: [],
      joinedAt: at,
    };
  });
  s.configure({ ...s.settings, mode: 'live', autoHighlights: true, communityActivityEnabled: false });
  s.audience.random = () => 0;
  s.start();
  s.audience.presence.momo = 'active';
  s.audience.data.members.momo.joinedAt = at - 1000;

  const epoch = randomUUID();
  const soundId = randomUUID();
  s.sound.start(epoch);
  s.sound.receiveSubscription({
    id: soundId,
    sessionId: s.sessionId,
    inputEpoch: epoch,
    text: '보스 2페이즈 시작!',
    capture: { startedAt: at, endedAt: at + 1500, voice: { inputSource: 'system-output', sourceInputEpoch: epoch, revises: [] } },
    witnesses: ['momo'],
  });
  at += 2000;
  const picks = s.clipFeatures.spectatorPicks(
    {
      game: 'Action',
      scene: '2페이즈 진입',
      confidence: 0.9,
      excitement: 0.7,
      messages: [],
      clipPicks: [
        {
          personaId: 'momo',
          title: '2페이즈 대사 순간',
          reason: '시스템 대사가 긴장감 있음',
          signature: 'phase2-sound-pick',
          soundId,
          speechId: '',
        },
      ],
    },
    { speech: '', witnesses: ['momo'], capturedAt: at, heardByViewer: { momo: s.sound.context('momo') } },
  );
  assert.equal(picks.length, 1);
  assert.equal(s.sound.context('momo')[0].id, soundId);
  assert.equal(s.sound.context('momo')[0].systemSpeech, '보스 2페이즈 시작!');
});

test('0P viewer arrival is free while profile and relations stay hidden until unlocked with points', async (t) => {
  assert.equal(ARRIVAL_PRICE, 0);
  const service = await startServer({
    port: 0,
    persist: false,
    localSpeech: false,
    provider: {
      status: () => ({ configured: true }),
      react: async () => ({
        observation: {
          messages: [],
          arrival: {
            name: '신규단골',
            personality: '즉시 공개되지 않는 숨은 성격',
            values: '숨은 가치관',
            sociability: 0.6,
            expertise: 0.4,
          },
        },
      }),
    },
  });
  t.after(() => service.close());
  const s = service.studio;
  clearInterval(s.timer);
  s.configure({ ...s.settings, mode: 'live', lurkRatio: 0 });
  s.start();

  const beforeBalance = s.economy.data.balance;
  const receipt = await s.autonomy.arrive(randomUUID());
  assert.equal(receipt.status, 'completed');
  assert.equal(receipt.cost, 0);
  assert.equal(s.economy.data.balance, beforeBalance);

  const lockedPersona = s.world.publicSettings().personas.find((p) => p.id === receipt.personaId);
  assert.equal(lockedPersona.profileUnlocked, false);
  assert.equal(lockedPersona.relationsUnlocked, false);
  assert.equal(lockedPersona.personality, undefined);
  assert.equal(s.world.publicAudience().members[receipt.personaId].peers, undefined);

  s.world.unlockViewer(receipt.personaId, 'profile', randomUUID());
  s.world.unlockViewer(receipt.personaId, 'relations', randomUUID());
  const unlockedPersona = s.world.publicSettings().personas.find((p) => p.id === receipt.personaId);
  assert.equal(unlockedPersona.profileUnlocked, true);
  assert.equal(unlockedPersona.relationsUnlocked, true);
  assert.equal(unlockedPersona.personality, '즉시 공개되지 않는 숨은 성격');
  assert.deepEqual(s.world.publicAudience().members[receipt.personaId].peers, {});
});

test('createClipSource prefers HW H.264, falls back to VP8, and constrains tracks to 720p/24fps', () => {
  const applied = [];
  const makeTrack = (kind) => ({
    kind,
    readyState: 'live',
    stopped: false,
    stop() {
      this.stopped = true;
    },
    clone() {
      return makeTrack(kind);
    },
    applyConstraints(constraints) {
      applied.push(constraints);
      return Promise.resolve();
    },
  });
  const fakeScreen = {
    getVideoTracks: () => [makeTrack('video')],
    getAudioTracks: () => [],
  };
  const mix = () => ({ tracks: [], close() {} });
  const makeStream = (tracks) => ({ tracks });

  const h264 = createClipSource(fakeScreen, null, null, {
    supported: (m) => m === 'video/webm;codecs=h264,opus' || m === 'video/webm;codecs=vp8,opus',
    mix,
    makeStream,
  });
  assert.equal(h264.mimeType, 'video/webm;codecs=h264,opus');
  assert.deepEqual(applied[0], { width: { max: 1280 }, height: { max: 720 }, frameRate: { max: 24 } });
  h264.close();

  const vp8 = createClipSource(fakeScreen, null, null, {
    supported: (m) => m === 'video/webm;codecs=vp8,opus',
    mix,
    makeStream,
  });
  assert.equal(vp8.mimeType, 'video/webm;codecs=vp8,opus');
  vp8.close();
});
