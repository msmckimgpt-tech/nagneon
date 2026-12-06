import {
  ownProfileWriter,
  inspectWorldFormat,
  markWorldFormat,
  backupWorldV1,
} from './profile-writer.js';
import {
  readProfileFormat,
  requiredProfileFormat,
  mergeProfileFormat,
} from './profile-capabilities.js';
import { socialRoutes } from './social-runtime.js';
import { DebugConfig, initialDebug, withDebugPrompt, debugRoutes } from './debug-mode.js';
import express from 'express';
import { createServer } from 'node:http';
import { listenBrowserLoopback, validateBrowserListenPort } from './browser-loopback.js';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OpenAIProvider } from './provider.js';
import { ProviderChoice, ProviderSelection, hostedModelEnv } from './provider-choice.js';
import { OllamaProvider } from './ollama-provider.js';
import { ConfiguredApiProvider } from './configured-api-provider.js';
import { CodexProvider } from './codex-provider.js';
import { AgyProvider } from './agy-provider.js';
import { Knowledge } from './knowledge.js';
import { soundRoutes } from './sound-routes.js';
import { LocalSpeech } from './local-speech.js';
import { SpeechRecoveryStore } from './speech-recovery-store.js';
import { MicrophoneConfig, defaultMicrophoneConfig } from '../shared/microphone-config.js';
import { SpeechRetentionConfig, defaultSpeechRetention } from '../shared/speech-retention.js';
import { Audience } from './audience.js';
import { Economy } from './economy.js';
import { Clips } from './clips.js';
import { Studio } from './studio.js';
import { BroadcastTrace } from './broadcast-trace.js';
import { AiControl, AiControlData, emptyAiControl } from './ai-control.js';
import { NativeAudio, NativeAudioConfig } from './native-audio.js';
import { throwAudioFailures } from './audio-lifetime.js';
import { nativeAudioRoutes } from './native-audio-routes.js';
import { SubscriptionSound, subscriptionSoundRoutes } from './subscription-sound.js';
import { Settings } from './schema.js';
import { z } from 'zod';
import { defaults } from '../shared/defaults.js';
import { JsonStore } from './storage.js';
import { KnowledgeData, AudienceData, EconomyData, ClipsData } from './data-schema.js';
import { createLocalAccess, connectPage, connectScript } from './local-access.js';
import { existsSync } from 'node:fs';
import { OnboardingData, initialOnboarding } from './onboarding.js';
import { ConnectionProbe } from './connection-probe.js';
import { ConversationJournal, emptyJournal } from './conversation-journal.js';
import { JournalStore } from './journal-store.js';
import {
  BroadcastChronicle,
  BroadcastChronicleData,
  emptyChronicle,
} from './broadcast-chronicle.js';
import { World, WorldData, migrateWorld } from './world.js';
import { RequestLifetime, ownProviderRequests } from './request-lifetime.js';
import { ObsInput } from './obs-input.js';
import { externalChatRoutes } from './external-chat-session.js';
import { RuntimeComponents } from './runtime-components.js';
import { registerBroadcastRoutes } from './routes/broadcast.js';
import { registerAudienceRoutes } from './routes/audience.js';
import { registerSettingsRoutes } from './routes/settings.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export async function startServer(options = {}) {
  validateBrowserListenPort(
    options.port === undefined ? Number(process.env.PORT) || 4318 : options.port,
  );
  const release =
    options.persist === false
      ? () => {}
      : ownProfileWriter(options.dataDir || resolve(root, 'data'));
  const cleanups = [];
  try {
    const service = await startServerImpl(options, (cleanup) => cleanups.push(cleanup));
    const close = service.close;
    let closing;
    service.close = () => {
      if (closing) return closing;
      let complete, fail;
      closing = new Promise((done, reject) => {
        complete = done;
        fail = reject;
      });
      (async () => {
        const errors = [];
        try {
          await close();
        } catch (error) {
          errors.push(error);
        }
        try {
          release();
        } catch (error) {
          errors.push(error);
        }
        if (errors.length === 1) throw errors[0];
        if (errors.length) throw new AggregateError(errors, '앱 종료 정리를 완료하지 못했습니다.');
      })().then(complete, fail);
      return closing;
    };
    return service;
  } catch (error) {
    await Promise.allSettled(cleanups.map((cleanup) => Promise.resolve().then(cleanup)));
    release();
    throw error;
  }
}

async function startServerImpl(
  {
    port = Number(process.env.PORT) || 4318,
    dataDir = resolve(root, 'data'),
    provider,
    persist = true,
    localSpeech = true,
    speechWorker,
    browserConnect = false,
    developmentOrigin,
    runtime = {},
    obsClientFactory,
    youtubeFactory,
    chzzkFactory,
    authFactory,
    openExternalAuth,
    providerFactories,
    providerSwitchAllowed = () => true,
    nativeAudioProviderFactory,
  } = {},
  onResource = () => {},
) {
  const access = createLocalAccess({ browserConnect });
  let expectedHost;
  const stores = [];
  const worldFormat = persist ? inspectWorldFormat(dataDir) : { protected: false, migrate: false };
  let profileFormat = persist ? readProfileFormat(dataDir) : null;
  const namedStores = new Map();
  const protectExpandedReaders = (required) => {
    if (!required) return;
    const next = mergeProfileFormat(profileFormat, required);
    if (JSON.stringify(next) === JSON.stringify(profileFormat)) return;
    const clip = namedStores.get('clips');
    if (!existsSync(clip.store.file)) clip.store.save(clip.data);
    profileFormat = markWorldFormat(dataDir, required);
    for (const name of ['world', 'clips']) namedStores.get(name).store.forbidRecovery = true;
  };
  const useStore = (name, schema, initial) => {
    if (!persist)
      return { data: initial(), save: () => {}, scheduleSave: () => {}, flush: () => null };
    const store = new JsonStore(resolve(dataDir, name + '.json'), {
      validate: (value) => schema.parse(value),
      initial,
      backupCount: 3,
      skipUnchanged: name === 'world' || name === 'ai-control',
      forbidRecovery:
        (name === 'world' && worldFormat.protected) ||
        (name === 'clips' && profileFormat?.minReader >= 3),
    });
    const data = store.load();
    stores.push(store);
    namedStores.set(name, { store, data });
    return {
      data,
      save: (value) => {
        if (name === 'world' || name === 'clips') {
          const validated = schema.parse(value);
          protectExpandedReaders(requiredProfileFormat(name, validated));
          return store.save(validated);
        }
        return store.save(value);
      },
      scheduleSave: (value, hooks) => store.scheduleSave(value, 1500, hooks),
      flush: () => store.flush(),
    };
  };

  let providerChoice;
  if (!provider && process.env.AI_PROVIDER === 'agy') {
    provider = new AgyProvider(process.env);
  }
  if (!provider) {
    const selectionStore = useStore('provider-choice', ProviderSelection.nullable(), () => null);
    const initial =
      selectionStore.data ||
      (process.env.AI_PROVIDER === 'ollama'
        ? {
            kind: 'ollama',
            model: process.env.OLLAMA_MODEL || 'unconfigured',
            base: process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434',
            contextSize: Number(process.env.OLLAMA_CONTEXT_SIZE || 65536),
          }
        : { kind: process.env.AI_PROVIDER === 'openai' ? 'openai' : 'codex' });
    providerChoice = new ProviderChoice({
      initial,
      save: selectionStore.save,
      factories: providerFactories || {
        codex: (config) =>
          new CodexProvider({
            ...process.env,
            ...hostedModelEnv(config),
            ...(runtime.codexBin ? { CODEX_BIN: runtime.codexBin } : {}),
          }),
        openai: (config) => new OpenAIProvider({ ...process.env, ...hostedModelEnv(config) }),
        configuredApi: (config) => new ConfiguredApiProvider(config),
        ollama: (config) =>
          new OllamaProvider({
            OLLAMA_MODEL: config.model,
            OLLAMA_BASE_URL: config.base,
            OLLAMA_CONTEXT_SIZE: config.contextSize,
            ...(process.env.BACKSEAT_PIPELINE
              ? { BACKSEAT_PIPELINE: process.env.BACKSEAT_PIPELINE }
              : {}),
            ...(config.think !== undefined ? { OLLAMA_THINK: String(config.think) } : {}),
          }),
      },
    });
    provider = providerChoice.proxy;
  }
  if (provider.check) await provider.check();

  const speech = speechWorker || new LocalSpeech(runtime.speech);
  onResource(() => speech.close?.());
  const runtimeComponents = runtime.components ? new RuntimeComponents(runtime.components) : null;
  if (runtimeComponents) {
    onResource(() => runtimeComponents.close());
    runtime.speech.prepare = (signal, device) =>
      runtimeComponents.prepare('microphone', signal, device);
  }
  const providerStatus = provider.status.bind(provider);
  provider.status = () => ({
    ...providerStatus(),
    localAudio: speech.ready,
    localAudioModel: speech.model,
    localAudioDevice: speech.device,
    audioFallback: speech.fallback,
    audioError: speech.error,
    audioPreparing: !!speech.child && !speech.ready && !speech.error,
  });
  if (localSpeech) {
    provider.localSpeech = true;
    provider.transcribe = (buffer, _mime, signal) => speech.transcribe(buffer, signal);
  }

  let debug;
  const requests = new RequestLifetime();
  onResource(() => requests.close());
  provider = ownProviderRequests(
    withDebugPrompt(provider, () => debug?.read()),
    requests,
  );
  let closing;

  const hasWorld =
    persist &&
    ['world.json', 'world.json.bak.1', 'world.json.bak.2', 'world.json.bak.3'].some((n) =>
      existsSync(resolve(dataDir, n)),
    );
  const hasPreviousSettings =
    hasWorld ||
    (persist &&
      ['settings.json', 'settings.json.bak.1', 'settings.json.bak.2', 'settings.json.bak.3'].some(
        (n) => existsSync(resolve(dataDir, n)),
      ));
  const settingsStore = hasWorld
    ? null
    : useStore('settings', Settings, () => structuredClone(defaults));
  const onboardingStore = useStore('onboarding', OnboardingData, () =>
    initialOnboarding(hasPreviousSettings),
  );
  const debugStore = useStore('debug', DebugConfig, initialDebug);
  const knowledgeStore = useStore('knowledge', KnowledgeData, () => ({}));
  const audienceStore = hasWorld
    ? null
    : useStore('audience', AudienceData, () => new Audience().data);
  const economyStore = hasWorld ? null : useStore('economy', EconomyData, () => new Economy().data);
  const worldStore = useStore('world', WorldData, () =>
    migrateWorld(settingsStore.data, audienceStore.data, economyStore.data, {
      fresh: !hasPreviousSettings,
    }),
  );
  const aiStore = useStore('ai-control', AiControlData, () => {
    const value = emptyAiControl();
    value.policy.background = true;
    return value;
  });
  const clipsStore = useStore('clips', ClipsData, () => []);
  const chronicleStore = useStore('broadcast-chronicle', BroadcastChronicleData, emptyChronicle);
  const microphoneStore = useStore('microphone', MicrophoneConfig, defaultMicrophoneConfig);
  const speechRetentionStore = useStore(
    'speech-retention',
    SpeechRetentionConfig,
    defaultSpeechRetention,
  );
  const nativeAudioStore = useStore('native-audio', NativeAudioConfig, () => ({
    mode: persist && !hasPreviousSettings ? 'remote' : 'local',
    transport: 'subscription',
    consent: false,
  }));
  const journalStorage = persist ? new JournalStore(dataDir) : null;
  const journalStore = {
    data: journalStorage?.load() || emptyJournal(),
    save: (value) => {
      if (!journalStorage) return;
      protectExpandedReaders(requiredProfileFormat('journal', value));
      journalStorage.save(value);
    },
  };
  if (journalStorage) stores.push(journalStorage);

  if (persist && !existsSync(resolve(dataDir, 'onboarding.json')))
    onboardingStore.save(onboardingStore.data);
  if (persist) {
    backupWorldV1(dataDir);
    for (const [name, data] of [
      ['world', worldStore.data],
      ['clips', clipsStore.data],
      ['journal', journalStore.data],
    ])
      protectExpandedReaders(requiredProfileFormat(name, data));
    profileFormat = markWorldFormat(dataDir);
  }
  if (!hasWorld || worldFormat.migrate) worldStore.save(worldStore.data);

  const world = new World(worldStore.data, worldStore.save);
  const speechRecovery = persist
    ? new SpeechRecoveryStore(resolve(dataDir, 'speech-recovery'), {
        policy: () => speechRetentionStore.data,
        isActive: (sessionId) => studio.running && studio.sessionId === sessionId,
      })
    : null;
  if (
    stores.some(
      (store) =>
        store.recoveredFrom && (store === journalStorage || store.file?.endsWith('clips.json')),
    )
  )
    world.change((d) => {
      d.socialWorld.quarantined = true;
    });
  world.recover();

  const knowledge = new Knowledge(knowledgeStore.data, knowledgeStore.save);
  const audience = new Audience(world.data.audience, (value) => world.part('audience', value));
  const journal = new ConversationJournal(journalStore.data, journalStore.save, {
    legacyAudienceIds: () => {
      const settings = world.snapshot().settings;
      return settings.personas
        .filter((persona) => persona.role === 'viewer' && persona.id !== settings.managerId)
        .map((persona) => persona.id);
    },
  });
  const economy = new Economy(world.data.economy, (value) => world.part('economy', value));
  const clips = new Clips({
    data: clipsStore.data,
    dir: persist ? resolve(dataDir, 'clip-media') : undefined,
    save: clipsStore.save,
  });
  const chronicle = new BroadcastChronicle(chronicleStore.data, chronicleStore.save);
  const storageStatus = () => ({
    warnings: stores.flatMap((s) => s.warnings).slice(-6),
    recovered: stores.filter((s) => s.recoveredFrom).map((s) => s.recoveredFrom),
  });
  const aiControl = new AiControl(aiStore);
  if (stores.some((s) => s.file?.endsWith('ai-control.json') && s.recoveredFrom))
    aiControl.storageError =
      'AI 사용 기록을 백업에서 복구해 새 호출을 차단했습니다. 사용 기록과 실행 허용 설정을 확인해주세요.';

  const studio = new Studio({
    trace: new BroadcastTrace({ dir: persist ? resolve(dataDir, 'broadcast-trace') : undefined }),
    aiControl,
    provider,
    settings: world.data.settings,
    persist: (value) => world.part('settings', value),
    world,
    knowledge,
    audience,
    journal,
    economy,
    clips,
    chronicle,
    storageStatus,
  });
  studio.trace.lifecycle('service', 'started', undefined, 'startup');
  onResource(() => studio.trace.lifecycle('service', 'failed', undefined, 'startup'));

  const nativeAudio = new NativeAudio({
    studio,
    recovery: speechRecovery,
    config: nativeAudioStore.data,
    save: nativeAudioStore.save,
    dir: persist ? resolve(dataDir, 'native-audio') : undefined,
    key: nativeAudioStore.data.transport === 'subscription' ? '' : process.env.OPENAI_API_KEY || '',
    subscriptionBin: provider.bin || provider.codex?.bin,
    subscriptionEnv: provider.env || provider.codex?.env,
    releaseLocal: () => speech.stopWorker?.(),
    providerFactory: nativeAudioProviderFactory,
  });
  onResource(() => nativeAudio.close());

  const subscriptionSound = new SubscriptionSound({
    studio,
    recovery: speechRecovery,
    dir: persist ? resolve(dataDir, 'native-audio', 'system-subscription') : undefined,
    bin: provider.bin || provider.codex?.bin,
    env: provider.env || provider.codex?.env,
    config: () => nativeAudio.config,
  });
  onResource(() => subscriptionSound.close());

  const stopSpeechInputs = (reason) =>
    Promise.allSettled([
      Promise.resolve().then(() => nativeAudio.stop(reason)),
      Promise.resolve().then(() => subscriptionSound.stop(reason)),
    ]).then((results) =>
      results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : [])),
    );

  const appendSpeechRaw = (entry) => {
    const owner = subscriptionSound.inputs.has(entry.inputEpoch) ? subscriptionSound : nativeAudio;
    return owner.acceptInput(entry, async () => {
      if (!speechRecovery) throw new Error('로컬 원음 보존을 사용할 수 없습니다.');
      let captureStopErrors = Promise.resolve([]);
      let captureOk = false;
      try {
        if (subscriptionSound.inputs.has(entry.inputEpoch)) subscriptionSound.capture(entry);
        else nativeAudio.capture(entry);
        captureOk = true;
      } catch {
        nativeAudio.error =
          '원격 청취 입력을 확인하지 못해 전송을 중단했습니다. 원음 저장은 계속합니다.';
        captureStopErrors = stopSpeechInputs('capture-invalid');
      }
      let result;
      try {
        result = await speechRecovery.append({
          ...entry,
          source: subscriptionSound.inputs.has(entry.inputEpoch) ? 'system-output' : 'microphone',
        });
      } catch (error) {
        if (captureOk && typeof owner.markStorageDegraded === 'function') {
          owner.markStorageDegraded(entry.inputEpoch, error);
          try {
            studio.publish();
          } catch {}
          return {
            duplicate: false,
            degraded: true,
            durableThrough: entry.startFrame + entry.frameCount,
            storageNearlyFull: false,
          };
        }
        nativeAudio.error = error.message;
        const stopped = await Promise.all([captureStopErrors, stopSpeechInputs('storage-error')]);
        const failures = [error, ...stopped.flat()];
        try {
          studio.publish();
        } catch (publishError) {
          failures.push(publishError);
        }
        throwAudioFailures(failures);
      }
      let storedError;
      try {
        if (subscriptionSound.inputs.has(entry.inputEpoch))
          await subscriptionSound.stored(entry, result);
        else await nativeAudio.stored(entry, result);
      } catch (error) {
        storedError = error;
      }
      throwAudioFailures([storedError, ...(await captureStopErrors)]);
      return result;
    });
  };

  onResource(() => studio.close());
  onResource(() => studio.backgroundScheduler.yield());
  provider = studio.provider;

  const app = express();
  if (providerChoice) providerChoice.onFallback = () => studio.reserveCall();
  const probe = new ConnectionProbe(provider, () => studio.publish());
  const obsInput = new ObsInput({
    createClient: obsClientFactory,
    onChange: () => studio.publish(),
    onEnd: (sourceId) => studio.endVideo({ sessionId: studio.sessionId, sourceId }),
  });

  app.disable('x-powered-by');
  app.use((_req, res, next) =>
    requests.controller.signal.aborted
      ? res.status(503).json({ error: '앱을 종료하고 있습니다.' })
      : next(),
  );
  app.use((req, res, next) => {
    const host = req.headers.host || '';
    if (host !== expectedHost)
      return res.status(403).json({ error: '올바른 로컬 앱 연결만 허용됩니다.' });
    const allowed = new Set([`http://${host}`, ...(developmentOrigin ? [developmentOrigin] : [])]);
    if (req.headers.origin && !allowed.has(req.headers.origin))
      return res.status(403).json({ error: '다른 사이트의 요청은 허용하지 않습니다.' });
    if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-backseat-client'] !== 'studio')
      return res.status(403).json({ error: '올바른 앱 요청이 아닙니다.' });
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'",
    );
    next();
  });
  if (browserConnect) {
    app.get('/connect', (_req, res) => res.type('html').send(connectPage));
    app.get('/connect.js', (_req, res) => res.type('js').send(connectScript));
    app.post('/api/session', express.json({ limit: '1kb' }), (req, res) =>
      access.redeem(req.body?.token, res)
        ? res.json({ ok: true })
        : res.status(401).json({ error: '연결 주소가 만료되었거나 올바르지 않습니다.' }),
    );
  }
  app.use((req, res, next) =>
    access.authenticated(req)
      ? next()
      : res
          .status(401)
          .json({ error: '앱 연결 인증이 필요합니다. Nagneon 창에서 다시 연결하세요.' }),
  );
  app.post('/api/social/threads/:id/attachments', (_req, res) =>
    res.status(403).json({
      code: 'resident-attachments-only',
      error: '이 게시글에는 스트리머가 파일을 추가할 수 없습니다. 주민의 첨부는 열람할 수 있어요.',
    }),
  );
  app.use(express.json({ limit: '3mb' }));
  app.use((req, res, next) =>
    probe.controller &&
    !['GET', 'HEAD'].includes(req.method) &&
    !['/api/connection/probe/cancel', '/api/stop', '/api/ai/policy'].includes(req.path)
      ? res.status(409).json({ error: '연결 응답 확인을 마친 뒤 다시 시도하세요.' })
      : next(),
  );
  app.use((req, res, next) =>
    providerChoice?.changing &&
    !['GET', 'HEAD'].includes(req.method) &&
    !['/api/stop', '/api/ai/policy'].includes(req.path)
      ? res.status(409).json({ error: 'AI 제공처 변경을 마친 뒤 다시 시도하세요.' })
      : next(),
  );

  socialRoutes(app, studio, persist ? resolve(dataDir, 'social-media') : undefined);
  debug = debugRoutes(app, studio, debugStore, {
    idle: () =>
      !requests.pending.size &&
      !providerChoice?.changing &&
      !probe.controller &&
      providerSwitchAllowed(),
  });
  const external = externalChatRoutes(app, studio, {
    youtubeFactory,
    chzzkFactory,
    authFactory,
    openExternalAuth,
  });

  // Single runtime assembly contract (AGENTS.md §5)
  studio.attachRuntime({
    snapshot: () => ({
      onboarding: { ...onboardingStore.data },
      connectionProbe: probe.status(),
      nativeAudio: nativeAudio.snapshot(),
      microphone: microphoneStore.data,
      subscriptionSound: subscriptionSound.snapshot(),
      ...(providerChoice ? { providerChoice: providerChoice.snapshot() } : {}),
      obsInput: obsInput.snapshot(),
      debug: debug.summary(),
      externalChat: external.snapshot(),
      ...(runtimeComponents ? { runtimeComponents: runtimeComponents.snapshot() } : {}),
    }),
    beforeStop: [
      ['원격 원음', () => nativeAudio.stop('broadcast-stop')],
      ['게임·시스템 소리', () => subscriptionSound.stop('broadcast-stop')],
      ['외부 채팅', () => external.disconnect()],
      ['OBS', () => obsInput.disconnect()],
    ],
    onAiPolicy: (affected) => {
      if (affected.includes('native-audio')) {
        nativeAudio.stop('policy');
        void subscriptionSound.stop('policy');
      }
    },
  });

  nativeAudioRoutes(app, nativeAudio, studio);
  subscriptionSoundRoutes(app, subscriptionSound, studio);
  soundRoutes(app, studio, subscriptionSound);
  if (runtimeComponents) runtimeComponents.onChange = () => studio.publish();

  app.use(async (req, _res, next) => {
    if (!['GET', 'HEAD'].includes(req.method)) await studio.backgroundScheduler.yield();
    next();
  });

  registerSettingsRoutes(app, {
    studio,
    onboardingStore,
    provider,
    providerChoice,
    providerSwitchAllowed,
    requests,
    probe,
    nativeAudio,
    runtimeComponents,
  });
  registerAudienceRoutes(app, { studio, economy, knowledge, journal });
  registerBroadcastRoutes(app, {
    studio,
    clips,
    obsInput,
    probe,
    nativeAudio,
    localSpeech,
    speech,
    speechRecovery,
    appendSpeechRaw,
    microphoneStore,
    journal,
  });

  app.use(express.static(resolve(root, 'dist')));
  app.get(['/', '/overlay'], (_req, res) =>
    res.sendFile('index.html', { root: resolve(root, 'dist') }),
  );
  app.use((error, _req, res, _next) =>
    res.status(error instanceof z.ZodError ? 400 : 409).json({
      error:
        error instanceof z.ZodError
          ? '입력 설정을 확인하세요: ' + error.issues.map((i) => i.message).join(', ')
          : error.message || '요청 처리 실패',
    }),
  );

  const server = await listenBrowserLoopback(createServer(app), { port });
  expectedHost = `127.0.0.1:${server.address().port}`;
  void runtimeComponents?.inspectInstalled();
  const health = setInterval(() => studio.publish(), 5000);
  health.unref();
  if (speechRecovery)
    void speechRecovery
      .sweep()
      .catch((error) => console.warn('마이크 원음 보존 정리 실패:', error.message));
  const speechRetention = setInterval(() => {
    if (speechRecovery)
      void speechRecovery
        .sweep()
        .catch((error) => console.warn('마이크 원음 보존 정리 실패:', error.message));
  }, 60000);
  speechRetention.unref();
  studio.trace.lifecycle('service', 'completed', undefined, 'startup');

  return {
    server,
    studio,
    appendSpeechRaw,
    nativeAudio,
    subscriptionSound,
    obsInput,
    url: `http://${expectedHost}`,
    accessToken: access.token,
    close: () => {
      if (closing) return closing;
      let complete, fail;
      closing = new Promise((done, reject) => {
        complete = done;
        fail = reject;
      });
      (async () => {
        const closingAt = performance.now();
        studio.trace.lifecycle('service', 'started');
        clearInterval(health);
        clearInterval(speechRetention);
        const invoke = (component, fn) => {
          const started = performance.now();
          studio.trace.lifecycle(component, 'started');
          let task;
          try {
            task = Promise.resolve(fn());
          } catch (error) {
            task = Promise.reject(error);
          }
          return task.then(
            (value) => {
              studio.trace.lifecycle(component, 'completed', performance.now() - started);
              return value;
            },
            (error) => {
              studio.trace.lifecycle(component, 'failed', performance.now() - started);
              throw error;
            },
          );
        };
        const tasks = [
          invoke('obs', () => obsInput.disconnect()),
          invoke('native-audio', () => nativeAudio.close()),
          invoke('system-audio', () => subscriptionSound.close()),
          invoke('runtime-components', () => runtimeComponents?.close()),
          invoke('requests', () => requests.close()),
          invoke('probe', () => probe.cancel()),
          invoke('studio', async () => {
            studio.close();
            aiControl.flush?.();
            await provider.close?.();
          }),
          invoke('speech', () => speech.close()),
          invoke('community', () => studio.backgroundScheduler.yield()),
          invoke(
            'http',
            () =>
              new Promise((done, fail) => {
                server.close((error) => (error ? fail(error) : done()));
                server.closeAllConnections();
              }),
          ),
        ];
        return Promise.allSettled(tasks).then((results) => {
          const errors = results
            .filter((result) => result.status === 'rejected')
            .map((result) => result.reason);
          studio.trace.lifecycle(
            'service',
            errors.length ? 'failed' : 'completed',
            performance.now() - closingAt,
          );
          if (errors.length)
            throw new AggregateError(errors, '앱 종료 정리를 완료하지 못했습니다.');
        });
      })().then(complete, fail);
      return closing;
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const service = await startServer({
    browserConnect: true,
    developmentOrigin: 'http://127.0.0.1:5173',
  });
  console.log(
    `Nagneon 개발용 일회용 연결 주소 (공유하지 마세요):\n${service.url}/connect#${service.accessToken}`,
  );
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.on(signal, () => service.close().then(() => process.exit(0)));
}
