import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Studio } from '../server/studio.js';
import { SubscriptionVoice } from '../server/subscription-voice.js';
import { NativeAudio } from '../server/native-audio.js';

test('Studio allows live settings updates during active broadcast while locking mode switch', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'nagneon-live-cfg-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const studio = new Studio({
    dataDir,
    provider: {
      status: () => ({ kind: 'codex', configured: true, model: 'gpt-6.1-sol', effort: 'low' }),
      react: async () => ({}),
    },
  });
  studio.running = true;
  studio.configure({ ...studio.settings, title: '실시간 수정 제목', chatTone: 'cozy', blockedWords: ['스포'] });
  assert.equal(studio.settings.title, '실시간 수정 제목');
  assert.equal(studio.settings.chatTone, 'cozy');
  assert.deepEqual(studio.settings.blockedWords, ['스포']);
  assert.throws(
    () => studio.configure({ ...studio.settings, mode: 'live' }),
    /방송 모드/,
  );
  studio.close();
});

test('NativeAudio auto-upgrades legacy consent:true subscription profiles to consentVersion 2', () => {
  const studio = { running: false, busy: false };
  const audio = new NativeAudio({
    studio,
    config: { mode: 'remote', transport: 'subscription', consent: true },
  });
  assert.equal(audio.config.consentVersion, 2);
  assert.equal(audio.config.transport, 'subscription');
  void audio.close();
});

test('SubscriptionVoice permits manual retries after >3 failures and ignores transient heartbeat/ledger glitches', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'nagneon-voice-resilient-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessionId = randomUUID();
  let at = 1_000_000;
  const studio = {
    running: true,
    sessionId,
    controller: new AbortController(),
    settings: { mode: 'live' },
    provider: { status: () => ({ kind: 'codex', configured: true }) },
    ai: { assertAllowed: () => {} },
    publish() {},
  };
  const voice = new SubscriptionVoice({
    studio,
    dir,
    bin: 'synthetic',
    now: () => at,
    config: () => ({ mode: 'remote', transport: 'subscription', consent: true }),
    hostFactory: () => ({
      start: async () => ({ sdp: 'v=0\r\nm=audio' }),
      close: async () => ({ exited: true }),
    }),
  });
  t.after(() => voice.close());
  voice.failures = [at - 1000, at - 2000, at - 3000, at - 4000];
  voice.ledgerFailed = true;
  const inputEpoch = randomUUID();
  await voice.start({ sessionId, inputEpoch, startedAt: at });
  const { runId } = await voice.connect({ inputEpoch, sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' });
  await voice.clock({ inputEpoch, runId, startedAt: at, monotonicMs: 10 });
  at += 30000; // simulate 30s without heartbeat
  await voice.pump();
  assert.equal(voice.session.active, true);
});
