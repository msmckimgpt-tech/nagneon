import { z } from 'zod';
import { ProviderSelection } from '../provider-choice.js';
import { finishOnboarding } from '../onboarding.js';
import { StateFeed } from '../state-stream.js';
import { ownProviderRequests } from '../request-lifetime.js';

export function registerSettingsRoutes(
  app,
  {
    studio,
    onboardingStore,
    provider,
    providerChoice,
    providerSwitchAllowed,
    requests,
    probe,
    nativeAudio,
    runtimeComponents,
  },
) {
  app.get('/api/state', (_req, res) => res.json(studio.state()));
  app.get('/api/ai', (_req, res) => res.json(studio.ai.snapshot()));
  app.patch('/api/ai/policy', (req, res) => res.json(studio.ai.update(req.body)));
  const feeds = new Set();
  const publishState = (state) => StateFeed.broadcast(feeds, state);
  app.get('/api/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    const feed = new StateFeed(res, {
      patches: req.query.transport === 'patches',
      currentState: () => studio.state(),
    });
    feed.send(studio.state());
    if (!feeds.size) studio.on('state', publishState);
    feeds.add(feed);
    const display = (value) => feed.display(value);
    studio.on('chat-display', display);
    const timer = setInterval(() => feed.heartbeat(), 15000);
    req.on('close', () => {
      clearInterval(timer);
      feed.close();
      feeds.delete(feed);
      if (!feeds.size) studio.off('state', publishState);
      studio.off('chat-display', display);
    });
  });
  app.put('/api/settings', (req, res) => {
    studio.configure(req.body);
    res.json(studio.state());
  });
  app.post('/api/onboarding', (req, res) =>
    res.json(finishOnboarding(studio, onboardingStore, req.body)),
  );
  app.post('/api/runtime/prepare', async (req, res) => {
    const { feature } = z
      .object({ feature: z.enum(['microphone', 'sound', 'clips']) })
      .strict()
      .parse(req.body);
    if (['microphone', 'sound'].includes(feature) && nativeAudio.config.mode === 'remote')
      return res.json({ ok: true, local: false, nativeAudio: true });
    if (feature === 'sound')
      throw new Error('시스템 소리 인지는 원격 구독 음성 연결에서만 사용할 수 있습니다.');
    const controller = new AbortController();
    const disconnect = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', disconnect);
    try {
      await runtimeComponents?.prepare(feature, controller.signal, studio.settings.speechDevice);
      if (!controller.signal.aborted) res.json({ ok: true });
    } finally {
      res.off('close', disconnect);
    }
  });
  app.post('/api/runtime/cancel', (_req, res) => {
    runtimeComponents?.cancel();
    res.json({ ok: true });
  });
  app.post('/api/connection/provider', async (req, res) => {
    if (!providerChoice) throw Error('이 실행 환경에서는 제공처를 변경할 수 없습니다.');
    const config = ProviderSelection.parse(req.body);
    const idle = () => !studio.running && !requests.pending.size && providerSwitchAllowed();
    if (studio.busy || !idle()) throw Error('방송·계정 연결과 모델 요청을 마친 뒤 변경해주세요.');
    const epoch = studio.epoch;
    const controller = new AbortController();
    const cancel = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', cancel);
    studio.busy = true;
    try {
      const pending = providerChoice.select(config, {
        signal: AbortSignal.any([controller.signal, requests.controller.signal]),
        canApply: () => idle() && studio.epoch === epoch,
      });
      studio.publish();
      await pending;
      probe.value = { status: 'untested' };
      if (!res.destroyed) res.json(providerChoice.snapshot());
    } finally {
      res.off('close', cancel);
      if (studio.epoch === epoch) studio.busy = false;
      studio.publish();
    }
  });
  app.post('/api/connection', (req, res) => {
    if (studio.running || studio.busy || requests.pending.size || !providerSwitchAllowed())
      throw new Error('방송과 요청을 마친 뒤 연결 설정을 변경하세요.');
    if (provider.status().kind === 'ollama') throw Error('Ollama는 API 키를 사용하지 않습니다.');
    const config = z.object({ apiKey: z.string().trim().min(1).max(500) }).parse(req.body);
    if (providerChoice?.config.kind === 'routing')
      providerChoice.setConnectionKey(providerChoice.active.primary.id, config.apiKey);
    else provider.key = config.apiKey;
    studio.publish();
    res.json(provider.status());
  });
  app.post('/api/connection/routing/key', (req, res) => {
    if (
      studio.running ||
      studio.busy ||
      requests.pending.size ||
      providerChoice?.changing ||
      !providerSwitchAllowed()
    )
      throw Error('방송과 요청을 마친 뒤 연결 설정을 변경하세요.');
    const { id, apiKey } = z
      .object({ id: z.string().max(64), apiKey: z.string().trim().max(500) })
      .strict()
      .parse(req.body);
    if (!providerChoice) throw Error('제공처 설정을 사용할 수 없습니다.');
    providerChoice.setConnectionKey(id, apiKey);
    studio.publish();
    res.json(providerChoice.snapshot());
  });
  app.post('/api/connection/routing/probe', async (req, res) => {
    if (
      studio.running ||
      studio.busy ||
      requests.pending.size ||
      providerChoice?.changing ||
      !providerSwitchAllowed()
    )
      throw Error('방송과 요청을 마친 뒤 연결을 확인하세요.');
    const { id } = z
      .object({ id: z.string().max(64) })
      .strict()
      .parse(req.body);
    if (providerChoice?.config.kind !== 'routing') throw Error('역할별 연결을 먼저 저장하세요.');
    const entry = providerChoice.active.entries.get(id);
    if (!entry) throw Error('연결을 찾지 못했습니다.');
    studio.busy = true;
    studio.publish();
    try {
      const target = studio.ai.wrap(ownProviderRequests(entry.backend, requests), id);
      res.json(await probe.run(target));
    } finally {
      studio.busy = false;
      studio.publish();
    }
  });
  app.post('/api/connection/check', async (_req, res) => {
    if (provider.check) await provider.check();
    studio.publish();
    res.json(provider.status());
  });
  app.post('/api/connection/probe', async (_req, res) => {
    if (studio.running || studio.busy) throw new Error('방송을 종료한 뒤 응답을 확인하세요.');
    studio.busy = true;
    try {
      res.json(await probe.run());
    } finally {
      studio.busy = false;
      studio.publish();
    }
  });
  app.post('/api/connection/probe/cancel', (_req, res) => res.json(probe.cancel()));
}
