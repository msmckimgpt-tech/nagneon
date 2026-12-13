import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { createPackage } from '@electron/asar';
import { writePackageCapabilities } from '../scripts/lib/package-capabilities.mjs';
import { ownProfileWriter } from '../server/profile-writer.js';
import { acceptLiveReaction } from '../server/studio-live-pipeline.js';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { SpeechRecoveryStore } from '../server/speech-recovery-store.js';
import { SubscriptionVoice } from '../server/subscription-voice.js';
import { SubscriptionTranscript } from '../shared/subscription-voice.js';
import { Studio } from '../server/studio.js';
import { Audience } from '../server/audience.js';
import { BroadcastChronicle } from '../server/broadcast-chronicle.js';
import { Knowledge } from '../server/knowledge.js';
import { JsonStore } from '../server/storage.js';
import { AiControl } from '../server/ai-control.js';
import { PRICING_CATALOG } from '../server/ai-pricing.js';
import { buildUltralightLivePrompt } from '../server/ultralight-prompt.js';
import { TemporalFrames } from '../src/temporal-frames.ts';
import { startTemporalCapture } from '../src/temporal-capture.ts';
import { VIDEO_SAMPLE_MS, VIDEO_WINDOW_MS } from '../shared/temporal-policy.js';
import { defaults } from '../shared/defaults.js';
import { Settings } from '../server/schema.js';
import { z } from 'zod';

const sha256Lower = (filePath) => createHash('sha256').update(readFileSync(filePath)).digest('hex');

test('P1/P6: SpeechRecoveryStore prioritizes evicting >2m system-output and keeps continuity intact', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'nagneon-p1-fifo-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let now = 1_000_000;
  const sessionId = randomUUID();
  const micEpoch = randomUUID();
  const sysEpoch = randomUUID();
  let active = true;
  const store = new SpeechRecoveryStore(root, {
    now: () => now,
    isActive: (id) => active && id === sessionId,
    policy: () => ({ retentionHours: 1, maxBytes: 9600 }),
  });

  await store.append({
    sessionId,
    inputEpoch: micEpoch,
    sequence: 1,
    startFrame: 0,
    frameCount: 1600,
    data: Buffer.alloc(3200, 1),
    source: 'microphone',
  });
  await store.append({
    sessionId,
    inputEpoch: sysEpoch,
    sequence: 1,
    startFrame: 0,
    frameCount: 1600,
    data: Buffer.alloc(3200, 2),
    source: 'system-output',
  });

  // Advance 3 minutes (> SYSTEM_RETENTION_MS = 2m, < MIC_ACTIVE_SAFETY_MS = 15m)
  now += 3 * 60 * 1000;
  await store.append({
    sessionId,
    inputEpoch: micEpoch,
    sequence: 2,
    startFrame: 1600,
    frameCount: 1600,
    data: Buffer.alloc(3200, 3),
    source: 'microphone',
  });
  assert.equal((await store.readRange(sessionId, micEpoch, 0, 3200)).length, 6444);

  // Also verify storageNearlyFull is false when total cap leaves >=128KB protected margin
  const bigStore = new SpeechRecoveryStore(mkdtempSync(join(tmpdir(), 'nagneon-p1-big-')), {
    now: () => now,
    isActive: () => true,
    policy: () => ({ retentionHours: 1, maxBytes: 256 * 1024 }),
  });
  t.after(() => rmSync(bigStore.root, { recursive: true, force: true }));
  const bigRes = await bigStore.append({
    sessionId,
    inputEpoch: micEpoch,
    sequence: 1,
    startFrame: 0,
    frameCount: 1600,
    data: Buffer.alloc(3200, 1),
    source: 'microphone',
  });
  assert.equal(bigRes.storageNearlyFull, false);

  // One more mic append triggers eviction of expired system-output chunk first
  now += 1000;
  await store.append({
    sessionId,
    inputEpoch: micEpoch,
    sequence: 3,
    startFrame: 3200,
    frameCount: 1600,
    data: Buffer.alloc(3200, 4),
    source: 'microphone',
  });
  const list = await store.list();
  assert.equal(list.some((r) => r.inputEpoch === sysEpoch), false);
  assert.equal((await store.readRange(sessionId, micEpoch, 3200, 4800)).length, 3244);
});

test('P1/P6: SubscriptionVoice markStorageDegraded allows live makePlan, prepareRecovery picks latest tail first, and stopUnconfirmed blocks restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nagneon-p6-voice-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let now = 500_000;
  const received = [];
  const studio = {
    running: true,
    sessionId: randomUUID(),
    settings: { mode: 'live' },
    now: () => now,
    controller: new AbortController(),
    provider: { status: () => ({ kind: 'codex' }) },
    ai: { assertAllowed() {} },
    presentWitnesses: () => ['momo'],
    audience: { data: { members: { momo: { joinedAt: 0 } } } },
    publish() {},
    receiveSpeech(v) {
      received.push(v);
    },
  };
  const voice = new SubscriptionVoice({
    studio,
    dir,
    bin: 'synthetic',
    config: () => ({ mode: 'remote', transport: 'subscription', consent: true, consentVersion: 2 }),
    now: () => now,
    hostFactory: () => ({
      start: async () => ({ sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111' }),
      close: async () => ({ exited: true }),
    }),
  });
  t.after(() => voice.close());
  await voice.ready;

  const epoch1 = randomUUID();
  await voice.start({ sessionId: studio.sessionId, inputEpoch: epoch1, startedAt: now });
  const c1 = await voice.connect({
    inputEpoch: epoch1,
    sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111',
  });
  await voice.clock({ inputEpoch: epoch1, runId: c1.runId, startedAt: now, monotonicMs: 100 });
  for (let i = 0; i < 30; i++) {
    voice.capture({
      sessionId: studio.sessionId,
      inputEpoch: epoch1,
      sequence: i + 1,
      startFrame: i * 16000,
      frameCount: 16000,
      data: Buffer.alloc(32000, 1),
    });
  }
  // Storage degraded: durable stays 0, frame is 30*16000, live makePlan advances against s.frame
  voice.markStorageDegraded(epoch1, new Error('disk full'));
  const liveRun = voice.runs.get(c1.runId);
  const plan = await voice.makePlan(liveRun, {
    ids: ['f1'],
    text: '안녕하세요',
    startMs: 1100,
    endMs: 1600,
    observedAt: now,
    observedThroughAt: now,
  });
  assert.ok(plan);
  assert.equal(plan.text, '안녕하세요');

  // Stop epoch1 and start epoch2, verify prepareRecovery slices latest 12s tail [18s..30s] first
  now += 30000;
  await voice.stop('capture-failed');
  const epoch2 = randomUUID();
  await voice.start({ sessionId: studio.sessionId, inputEpoch: epoch2, startedAt: now });
  const c2 = await voice.connect({
    inputEpoch: epoch2,
    sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111',
  });
  await voice.clock({ inputEpoch: epoch2, runId: c2.runId, startedAt: now, monotonicMs: 200 });
  const { recovery } = await voice.prepareRecovery({ inputEpoch: epoch2 });
  assert.ok(recovery);
  assert.equal(recovery.inputEpoch, epoch1);
  assert.equal(recovery.frameStart, 18 * 16000);
  assert.equal(recovery.frameEnd, 30 * 16000);

  // stopUnconfirmed blocks new start()
  voice.stopUnconfirmed = true;
  await assert.rejects(
    voice.start({ sessionId: studio.sessionId, inputEpoch: randomUUID(), startedAt: now }),
    /호스트 종료/,
  );
  voice.stopUnconfirmed = false;
});

test('P6: SubscriptionTranscript strips leading standalone punctuation without mutating raw fragment and waits 1200ms', () => {
  const tx = new SubscriptionTranscript({ now: () => 2000 });
  tx.accept({
    type: 'input_transcript.added',
    start_ms: 0,
    end_ms: 400,
    item: { id: 'seg1', type: 'input_transcript', text: ',.있으니까 뭐 괜찮아요' },
  }, 500);
  assert.equal(tx.ready(1600), null); // 1100ms < 1200ms unfinished window
  const ready = tx.ready(1700); // 1200ms >= 1200ms
  assert.ok(ready);
  assert.equal(ready.text, '있으니까 뭐 괜찮아요');
  assert.equal(tx.fragments.get('seg1').text, ',.있으니까 뭐 괜찮아요');
});

test('P3: ultralight live prompt keeps length<=2500, adds clipPicks guide, and gates donation copy', () => {
  const baseSettings = Settings.parse({
    ...defaults,
    mode: 'live',
    autoHighlights: true,
    pointsEnabled: true,
  });
  const audience = new Audience();
  audience.start(baseSettings, 1000);
  const viewerContext = Object.fromEntries(
    baseSettings.personas.map((p) => [p.id, { chatHistory: [], lore: [], recent: [], memories: [] }]),
  );
  const withPoints = buildUltralightLivePrompt({
    settings: baseSettings,
    audience,
    viewerContext,
    hasTemporal: true,
    hasSpeechScreen: true,
    hasAudio: true,
    hasTranscript: true,
  });
  assert.ok(withPoints.length <= 2500, `length=${withPoints.length}`);
  assert.ok(withPoints.includes('clipPicks'));
  assert.ok(withPoints.includes('walletSense'));
  assert.match(withPoints, /말문이 막히거나 조용할 땐/);
  assert.doesNotMatch(withPoints, /문 틈/);

  const noPoints = buildUltralightLivePrompt({
    settings: { ...baseSettings, autoHighlights: false, pointsEnabled: false },
    audience,
    viewerContext,
  });
  assert.ok(!noPoints.includes('clipPicks:'));
  assert.ok(noPoints.includes('포인트 후원 OFF'));
});

test('P7: chronicle uses KST date, preserves longest observed game across endVideo, filters noise memories and normalizes Knowledge aliases', async () => {
  const chronicle = new BroadcastChronicle({ version: 1, entries: [] });
  // 2026-12-06T17:36:57Z is 2026-12-07 02:36:57 KST -> date must be 12/07
  const entry = chronicle.recordSession({
    sessionId: randomUUID(),
    endedAt: Date.UTC(2026, 11, 6, 17, 36, 57),
    game: 'Shroom and Gloom',
    title: '버섯 던전',
    messages: [
      { id: '1', kind: 'streamer', personaId: 'streamer', text: '보스 체력 다 깎았다 나이스!', time: 1000 },
      { id: '2', kind: 'streamer', personaId: 'streamer', text: 'ㅋㅋ', time: 2000 },
    ],
    witnesses: ['momo'],
  });
  assert.equal(entry.date, '12/07');
  assert.equal(entry.endingBeat, '보스 체력 다 깎았다 나이스!');
  assert.equal(entry.game, 'Shroom and Gloom');

  // Studio longest observed game survives endVideo()
  let now = 100_000;
  const studio = new Studio({
    settings: { ...defaults, mode: 'live', intervalSeconds: 5 },
    now: () => now,
    audience: new Audience(),
    chronicle,
    provider: {
      status: () => ({ configured: true }),
      react: async () => ({
        observation: {
          game: 'Shroom and Gloom',
          scene: '보스방 진입',
          confidence: 0.9,
          excitement: 0.5,
          messages: [],
        },
      }),
    },
  });
  clearInterval(studio.timer);
  studio.start();
  const vidSrc = randomUUID();
  await studio.react({
    video: {
      sessionId: studio.sessionId,
      sourceId: vidSrc,
      frames: [{ at: now, image: 'data:image/png;base64,abc' }],
    },
  });
  now += 5000;
  studio.addMessage('streamer', '게임 클리어 완료했습니다', 'streamer');
  studio.endVideo({ sessionId: studio.sessionId, sourceId: vidSrc });
  assert.equal(studio.observation, null);
  studio.stop();
  assert.equal(chronicle.data.entries[0].game, 'Shroom and Gloom');
  studio.close();

  // Audience noise filter
  const aud = new Audience();
  aud.start(Settings.parse({ ...defaults, mode: 'live' }), 1000);
  aud.message('momo', 'ㅋㅋㅋㅋ', defaults);
  aud.message('momo', '??', defaults);
  aud.message('momo', '카드 시너지 좋네요 루나님', defaults);
  assert.deepEqual(aud.data.members.momo.memories, ['카드 시너지 좋네요 루나님']);

  // Knowledge Ko/En alias + non-game blocking + __proto__ preserved
  const kn = new Knowledge({});
  assert.equal(kn.key('세피리아'), 'sephiria');
  assert.equal(kn.key('던전 세틀러스 · 실행 전'), 'dungeon settlers');
  assert.equal(kn.observe('알 수 없음', '대기', 1000, 0.5, ['momo']), 0);
  assert.equal(kn.observe('게임 미실행 · 유튜브', '영상', 2000, 0.5, ['momo']), 0);
  assert.equal(Object.hasOwn(kn.entries, '알 수 없음'), false);
  kn.observe('__proto__', 'proto test', 3000, 0.5, ['momo']);
  assert.equal(Object.hasOwn(kn.entries, '__proto__'), true);
});

test('P4/P5: JsonStore coalescing + stat cache, AiControl storageError recovery, gpt-6.1-sol pricing & Studio idle backoff', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nagneon-p4-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const schema = z.object({ n: z.number() });
  const file = join(dir, 'state.json');
  const store = new JsonStore(file, { validate: (v) => schema.parse(v), initial: () => ({ n: 0 }) });
  store.save({ n: 1 });
  store.scheduleSave({ n: 2 }, 5000);
  store.scheduleSave({ n: 3 }, 5000);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).n, 1);
  store.flush();
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).n, 3);
  // External corruption bypasses stat cache
  writeFileSync(file, '{corrupt', 'utf8');
  store.save({ n: 4 });
  assert.ok(store.warnings.some((w) => w.includes('보존')));

  // AiControl clears storageError once save succeeds
  let failSave = true;
  const ai = new AiControl({
    save: () => {
      if (failSave) throw new Error('disk busy');
    },
  });
  ai.startSession(randomUUID());
  assert.ok(ai.storageError);
  failSave = false;
  ai.update({ paused: false });
  assert.equal(ai.storageError, '');

  // gpt-6.1-sol pricing exists
  assert.ok(PRICING_CATALOG.models.some((m) => m.model === 'gpt-6.1-sol'));

  // Adaptive frames + hidden capture throttling
  const ring = new TemporalFrames();
  ring.reset(randomUUID(), randomUUID());
  for (let i = 0; i <= Math.floor(VIDEO_WINDOW_MS / VIDEO_SAMPLE_MS); i++) {
    ring.add('data:image/png;base64,' + Buffer.from(`f${i}`).toString('base64'), 100_000 + i * VIDEO_SAMPLE_MS, i === 8 ? 0.02 : 0.001);
  }
  const modFrames = ring.window(100_000 + VIDEO_WINDOW_MS).frames;
  assert.equal(modFrames.length, 4);

  let hidden = true;
  let scheduledFn;
  const vid = { readyState: 4, videoWidth: 1280, videoHeight: 720, paused: false, ended: false, currentTime: 0 };
  const fakeCanvas = () => ({
    width: 0,
    height: 0,
    getContext: () => ({ drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(32 * 18 * 4) }) }),
  });
  const capBuf = new TemporalFrames();
  capBuf.reset(randomUUID(), randomUUID());
  const stopCap = startTemporalCapture(vid, capBuf, () => {}, {
    canvas: fakeCanvas,
    schedule: (fn) => {
      scheduledFn = fn;
      return 1;
    },
    cancel: () => {},
    encode: async () => 'data:image/jpeg;base64,abc',
    isHidden: () => hidden,
  });
  await new Promise((r) => setTimeout(r, 10));
  vid.currentTime = 1;
  scheduledFn(); // hidden tick 1 -> skipped
  vid.currentTime = 2;
  scheduledFn(); // hidden tick 2 -> runs
  await new Promise((r) => setTimeout(r, 10));
  stopCap();
  assert.equal(capBuf.samples.length, 2);

  // Studio completion-based interval & 5s->10s->15s idle backoff
  let now = 200_000;
  let reactCalls = 0;
  const s = new Studio({
    settings: { ...defaults, mode: 'live', intervalSeconds: 5 },
    now: () => now,
    audience: new Audience(),
    provider: {
      status: () => ({ configured: true }),
      react: async () => {
        reactCalls++;
        return { observation: { game: 'G', scene: '정적', confidence: 0.8, excitement: 0, messages: [] } };
      },
    },
  });
  clearInterval(s.timer);
  s.start();
  await s.react({ image: 'i1' }); // silent streak=1
  now += 5000;
  await s.react({ image: 'i2' }); // silent streak=2
  now += 5000;
  const backedOff = await s.react({ image: 'i3' });
  assert.equal(backedOff.skipped, 'backoff');
  assert.equal(reactCalls, 2);
  now += 5000; // total 10000ms -> 2x backoff clears
  await s.react({ image: 'i4' });
  assert.equal(reactCalls, 3);
  s.close();
});

test('P4/P1: UI source contracts clean duplicates, blockedWords, dismissible lastError, and ghost copy', () => {
  const settingsSrc = readFileSync(resolve('src/SettingsDialog.tsx'), 'utf8');
  const connSrc = readFileSync(resolve('src/ConnectionPanel.tsx'), 'utf8');
  const nativeSrc = readFileSync(resolve('src/NativeAudioSettings.tsx'), 'utf8');
  const appSrc = readFileSync(resolve('src/App.tsx'), 'utf8');
  const commSrc = readFileSync(resolve('src/CommunitySpace.tsx'), 'utf8');

  assert.ok(settingsSrc.includes('<ConnectionPanel state={state} showNativeAudio={false} />'));
  assert.ok(settingsSrc.includes('blockedWordsText'));
  assert.ok(connSrc.includes('showNativeAudio=true'));
  assert.ok(appSrc.includes('dismissedServerError'));
  assert.ok(appSrc.includes('media.reconnectMic()'));
  assert.ok(!connSrc.includes('AI 대시보드'));
  assert.ok(!nativeSrc.includes('AI 대시보드'));
  assert.ok(!commSrc.includes('방송 설정의 AI 실행·사용량'));
});

test('P3: studio-live-pipeline triggers automatic-moment fallback inside autonomy mode when spectatorPicks is empty', async (t) => {
  let now = 200_000;
  const studio = new Studio({
    settings: {
      ...defaults,
      mode: 'live',
      autoHighlights: true,
      // The model names momo as the only supporter. Include every active viewer
      // so the eligibility filter cannot discard the fixture at random.
      lurkRatio: 0,
      chatPace: 5,
      pointsEnabled: false,
      category: 'gaming',
      gameId: 'auto',
      intervalSeconds: 5,
    },
    now: () => now,
    audience: new Audience(),
    provider: {
      status: () => ({ configured: true }),
      react: async () => ({
        observation: {
          game: 'Shroom and Gloom',
          scene: '보스 일격',
          confidence: 0.9,
          excitement: 0.9,
          positiveMoment: {
            positive: true,
            impact: 0.9,
            reason: '최대 피해 3753 보스 클리어',
            signature: 'boss-3753',
            supporters: ['momo'],
            donations: [],
          },
          clipPicks: [],
          messages: [],
          viewerChanges: [],
        },
      }),
    },
  });
  studio.autonomy = { start() {}, stop() {}, reset() {}, observeStyleScene() {}, evolve() {}, waiting: false, snapshot: () => ({}), tick() {}, configure: (v) => v };
  clearInterval(studio.timer);
  t.after(() => studio.close());
  studio.start();
  const reaction = t.mock.method(studio.provider, 'react');
  const result = await studio.react({ image: 'data:image/jpeg;base64,abc' });
  assert.equal(result.ok, true);
  assert.equal(reaction.mock.callCount(), 1);
  assert.ok(reaction.mock.calls[0].arguments[0].settings.personas.some((p) => p.id === 'momo'));
  const list = studio.clips.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].source, 'automatic-moment');
  assert.equal(list[0].game, 'Shroom and Gloom');
  assert.ok(list[0].participants.some((p) => p.id === 'momo'));
});

test('P8: ownProfileWriter prunes clean exited locks fail-closed and preserves unexpected files', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nagneon-p8-writer-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cleanExited = join(dir, `.nagneon-writer-exited-${randomUUID()}`);
  mkdirSync(cleanExited, { recursive: true });
  writeFileSync(join(cleanExited, 'owner.json'), JSON.stringify({ pid: 999999 }), 'utf8');
  const dirtyExited = join(dir, `.nagneon-writer-exited-${randomUUID()}`);
  mkdirSync(dirtyExited, { recursive: true });
  writeFileSync(join(dirtyExited, 'owner.json'), '{}', 'utf8');
  writeFileSync(join(dirtyExited, 'keep-me.txt'), 'unexpected', 'utf8');

  const release = ownProfileWriter(dir);
  try {
    assert.equal(existsSync(cleanExited), false);
    assert.equal(existsSync(dirtyExited), true);
  } finally {
    release();
  }
});

test('P8: Install-NagneonRelease retention GC, volatile exclusions, .previous cleanup & Launcher custom profile + tamper checks', {
  skip: process.platform !== 'win32',
}, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'nagneon-p8-inst-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pkg = join(root, 'pkg');
  const appDir = join(root, 'app-src');
  const install = join(root, 'install');
  const profile = join(root, 'custom-profile');
  const appData = join(root, 'roaming');
  const localAppData = join(root, 'local');

  mkdirSync(join(pkg, 'resources'), { recursive: true });
  mkdirSync(appDir, { recursive: true });
  mkdirSync(join(profile, 'data', 'clip-media'), { recursive: true });
  mkdirSync(join(profile, 'data', 'speech-recovery'), { recursive: true });
  mkdirSync(join(profile, 'data', 'native-audio'), { recursive: true });
  mkdirSync(join(profile, 'data', 'broadcast-trace'), { recursive: true });
  mkdirSync(join(install, 'versions', '0.1.9-20260927-100000-aaaaaaaa'), { recursive: true });
  mkdirSync(join(install, 'versions', '0.1.18-20261205-100000-bbbbbbbb'), { recursive: true });
  mkdirSync(join(install, 'versions', '0.1.18-20261206-100000-cccccccc'), { recursive: true });
  mkdirSync(join(install, 'versions', 'manual-keep'), { recursive: true });
  mkdirSync(join(install, 'backups', 'update-20260927-100000-aaaaaaaa'), { recursive: true });
  mkdirSync(join(install, 'backups', 'update-20261205-100000-bbbbbbbb'), { recursive: true });
  mkdirSync(join(install, 'backups', 'update-20261206-100000-cccccccc'), { recursive: true });
  mkdirSync(join(install, 'backups', 'manual-keep'), { recursive: true });
  writeFileSync(join(install, 'current.json.previous-' + 'a'.repeat(32)), 'stale', 'utf8');

  writeFileSync(join(profile, 'data', 'native-audio.json'), JSON.stringify({ mode: 'remote' }), 'utf8');
  writeFileSync(join(profile, 'data', 'world.json'), JSON.stringify({ version: 2 }), 'utf8');
  writeFileSync(join(profile, 'data', 'clip-media', 'big.webm'), 'video', 'utf8');
  writeFileSync(join(profile, 'data', 'speech-recovery', 'a.pcm'), 'pcm', 'utf8');
  writeFileSync(join(profile, 'data', 'native-audio', 'v.jsonl'), 'log', 'utf8');
  writeFileSync(join(profile, 'data', 'broadcast-trace', 't.jsonl'), 'trace', 'utf8');

  const stubCs = join(root, 'Stub.cs');
  writeFileSync(
    stubCs,
    `using System.Reflection;
[assembly: AssemblyVersion("0.1.18.0")]
[assembly: AssemblyFileVersion("0.1.18.0")]
[assembly: AssemblyInformationalVersion("0.1.18")]
class Stub { static int Main() { return 0; } }`,
    'utf8',
  );
  const csc = join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  const cscRes = spawnSync(csc, ['/nologo', '/target:exe', '/platform:x64', `/out:${join(pkg, 'Nagneon.exe')}`, stubCs], {
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(cscRes.status, 0, cscRes.stdout + cscRes.stderr);

  mkdirSync(join(appDir, 'shared'), { recursive: true });
  writeFileSync(join(appDir, 'package.json'), JSON.stringify({ name: 'nagneon', version: '0.1.18' }), 'utf8');
  writeFileSync(
    join(appDir, 'shared', 'profile-reader.json'),
    JSON.stringify({ schema: 'nagneon.profile-reader/1', reader: 5 }),
    'utf8',
  );
  await createPackage(appDir, join(pkg, 'resources', 'app.asar'));
  await writePackageCapabilities(pkg);

  const installerPath = resolve('scripts/Install-NagneonRelease.ps1');
  const runInstall = `
$env:APPDATA = '${appData.replace(/'/g, "''")}'
$env:LOCALAPPDATA = '${localAppData.replace(/'/g, "''")}'
& '${installerPath.replace(/'/g, "''")}' -PackageFolder '${pkg.replace(/'/g, "''")}' -Version '0.1.18' -InstallRoot '${install.replace(/'/g, "''")}' -Profile '${profile.replace(/'/g, "''")}' | Out-Null
`;
  execFileSync('powershell', ['-NoProfile', '-Command', runInstall], { windowsHide: true });

  const versions = readdirSync(join(install, 'versions')).sort();
  assert.equal(versions.includes('manual-keep'), true);
  assert.equal(versions.includes('0.1.9-20260927-100000-aaaaaaaa'), false);
  const managedVersions = versions.filter((v) => v !== 'manual-keep');
  assert.equal(managedVersions.length, 3);
  assert.equal(managedVersions.includes('0.1.18-20261205-100000-bbbbbbbb'), true);

  const backups = readdirSync(join(install, 'backups')).sort();
  assert.equal(backups.includes('manual-keep'), true);
  assert.equal(backups.includes('update-20260927-100000-aaaaaaaa'), false);
  const managedBackups = backups.filter((b) => b !== 'manual-keep');
  assert.equal(managedBackups.length, 3);

  const stalePrev = readdirSync(install).filter((f) => f.includes('.previous-'));
  assert.equal(stalePrev.length, 0);

  const cur = JSON.parse(readFileSync(join(install, 'current.json'), 'utf8'));
  const bakData = join(cur.backup, 'data');
  assert.equal(existsSync(join(bakData, 'native-audio.json')), true);
  assert.equal(existsSync(join(bakData, 'world.json')), true);
  assert.equal(existsSync(join(bakData, 'clip-media')), false);
  assert.equal(existsSync(join(bakData, 'speech-recovery')), false);
  assert.equal(existsSync(join(bakData, 'native-audio')), false);
  assert.equal(existsSync(join(bakData, 'broadcast-trace')), false);

  // Launcher honors rooted current.json.profile when storage.json is absent
  const launcherExe = join(install, 'Nagneon.exe');
  const inspectFile = join(root, 'inspect.json');
  const insp = spawnSync(launcherExe, ['--inspect', '--inspect-out=' + inspectFile], {
    env: { ...process.env, APPDATA: appData, LOCALAPPDATA: localAppData },
    windowsHide: true,
    encoding: 'utf8',
  });
  assert.equal(insp.status, 0, insp.stderr);
  assert.equal(JSON.parse(readFileSync(inspectFile, 'utf8')).profile, profile);

  // Missing installation.json error must not expose hardcoded developer drive path
  const emptyDir = join(root, 'isolated-launcher');
  mkdirSync(emptyDir, { recursive: true });
  const copiedLauncher = join(emptyDir, 'Nagneon.exe');
  writeFileSync(copiedLauncher, readFileSync(launcherExe));
  const errOutFile = join(root, 'err.txt');
  const failRun = spawnSync(copiedLauncher, ['--no-dialog', '--error-out=' + errOutFile], {
    env: { ...process.env, APPDATA: appData, LOCALAPPDATA: localAppData },
    windowsHide: true,
    encoding: 'utf8',
  });
  assert.equal(failRun.status, 1);
  assert.ok(!readFileSync(errOutFile, 'utf8').includes('G:\\dev\\ai\\Nagneon'));

  // Tampered version EXE must still be caught even with capability verification deduplication
  const versionExe = join(install, cur.executable);
  writeFileSync(versionExe, Buffer.from('tampered-exe'));
  const tamperErr = join(root, 'tamper.txt');
  const tamperRun = spawnSync(launcherExe, ['--no-dialog', '--error-out=' + tamperErr], {
    env: { ...process.env, APPDATA: appData, LOCALAPPDATA: localAppData },
    windowsHide: true,
    encoding: 'utf8',
  });
  assert.equal(tamperRun.status, 1);
  assert.match(readFileSync(tamperErr, 'utf8'), /해시|변조/);
});
