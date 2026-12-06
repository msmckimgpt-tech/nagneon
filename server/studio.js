import { SocialRuntime } from './social-runtime.js';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { defaults } from '../shared/defaults.js';
import { Settings, Observation } from './schema.js';
import { Knowledge } from './knowledge.js';
import { Audience } from './audience.js';
import { Economy } from './economy.js';
import { Clips, ClipFeatures } from './clips.js';
import { SoundScene } from './sound-scene.js';
import { ConversationJournal } from './conversation-journal.js';
import { ChatHistory } from './chat-history.js';
import { AudienceAutonomy } from './audience-autonomy.js';
import { Ambient } from './ambient.js';
import { SpeechInbox } from './speech-inbox.js';
import { InputLatency } from './input-latency.js';
import { BroadcastTrace } from './broadcast-trace.js';
import { repeatedChat } from './chat-quality.js';
import { admitTranscriptCorrection, transcriptAnomaly } from './transcript-correction.js';
import { revisesLiveSituation } from './streamer-expression.js';
import { AiControl } from './ai-control.js';
import { BackgroundActivityScheduler } from './background-scheduler.js';
import { ViewingContinuity, SCREEN_REACTION_TTL_MS } from './viewing-continuity.js';
import { managerMaySpeak, replySource } from './live-response-policy.js';
import { VIDEO_REACTION_TTL_MS } from '../shared/temporal-policy.js';
import { sameViewingVisit } from './live-presence.js';
import { ReactionDiagnostics } from './reaction-diagnostics.js';
import { isPlayfulPushbackText } from './viewer-speech-adaptation.js';
import { BroadcastChronicle } from './broadcast-chronicle.js';
import { SpeechCapture } from './speech-screen.js';
import { adviceIntent, liveAdvicePolicy } from './advice-intent.js';
import { projectSpeech } from '../shared/speech-content.js';
import { viewerSpeechStyle } from './viewer-speech-style.js';
import {
  prepareReactionViewing,
  prepareLiveReaction,
  acceptLiveReaction,
  recordReactionExperience,
} from './studio-live-pipeline.js';

export class Studio extends EventEmitter {
  constructor({
    provider,
    settings = defaults,
    persist = () => {},
    world,
    now = Date.now,
    random = Math.random,
    knowledge = new Knowledge(),
    audience = new Audience(),
    journal = new ConversationJournal(),
    economy,
    clips,
    chronicle,
    aiControl,
    trace,
    storageStatus = () => ({ warnings: [], recovered: [] }),
  } = {}) {
    super();
    this.runtime = { snapshot: () => ({}), beforeStop: [] };
    this.ai = aiControl || new AiControl({ now: () => this.now() });
    this.provider = this.ai.wrap(provider);
    this.settings = Settings.parse(settings);
    this.persist = persist;
    this.now = now;
    this.trace = trace || new BroadcastTrace({ now });
    this.random = random;
    this.storageStatus = storageStatus;
    this.audience = audience;
    this.journal = journal;
    this.knowledge = knowledge;
    this.running = false;
    this.messages = [];
    this.chatHistory = new ChatHistory(this);
    this.events = [];
    this.queue = [];
    this.controller = new AbortController();
    this.epoch = 0;
    this.economy = economy || new Economy(undefined, () => {}, now);
    this.economy.ensureWallets(this.settings.personas);
    this.clips = clips || new Clips({ now });
    this.chronicle = chronicle || new BroadcastChronicle();
    this.clipFeatures = new ClipFeatures(this, this.clips);
    this.sound = new SoundScene(this);
    this.viewing = new ViewingContinuity();
    this.reactions = new ReactionDiagnostics(now, (row) => this.trace.reaction(row));
    this.inputLatency = new InputLatency(now);
    this.resetCounters();
    this.immediatePump = null;
    this.closingTimers = [];
    this.timer = setInterval(() => this.pump(), 100);
    this.timer.unref();
    this.world = world;
    this.ambient = new Ambient(this);
    if (world) {
      world.bind(this);
      this.autonomy = new AudienceAutonomy(this, world);
    }
    this.social = new SocialRuntime(this);
    this.journal.beforeForget = (ids) => this.social.forget('journal', ids);
    this.backgroundScheduler = new BackgroundActivityScheduler(this);
    this.ai.bind({
      context: () => ({
        settings: this.settings,
        sessionId: this.sessionId,
        localSpeech: this.provider.localSpeech,
        community: this.backgroundScheduler.snapshot(),
        social: { enabled: this.social.enabled() },
      }),
      onChange: () => this.publish(),
      onPolicy: (affected, before) => {
        this.runtime?.onAiPolicy?.(affected);
        const after = this.ai.data.policy;
        if (
          affected.includes('community') ||
          before.paused !== after.paused ||
          before.background !== after.background ||
          before.features.community !== after.features.community
        )
          this.backgroundScheduler.interrupt();
        if (affected.includes('reaction') || affected.includes('ambient')) {
          if (affected.includes(this.liveReaction?.aiFeature)) this.liveReaction.controller.abort();
          this.queue = this.queue.filter(
            (m) => m.origin !== 'live' || !affected.includes(m.aiFeature || 'reaction'),
          );
          this.speechInbox.clear();
          this.ambient.reset();
          this.viewing.reset();
        }
      },
    });
  }
  get communityActivity() {
    return this.backgroundScheduler;
  }
  resetCounters() {
    this.reactions.reset();
    this.inputLatency.reset();
    this.speechInbox = new SpeechInbox();
    this.liveReaction = null;
    this.endedVideoSources = new Map();
    this.lastRecap = null;
    this.lastRecapPrivate = null;
    this.ambient?.reset();
    this.sound?.stop();
    this.viewing.reset();
    this.calls = 0;
    this.tokens = 0;
    this.busy = false;
    this.audioBusy = false;
    this.lastRequest = 0;
    this.lastCompletedAt = 0;
    this.idleNoSpeechStreak = 0;
    this.sessionGameSeconds = new Map();
    this.lastObservedGame = '';
    this.lastObservedGameAt = 0;
    this.lastSpeaker = new Map();
    this.observation = null;
    this.lastError = '';
    this.sessionId = null;
    this.startedAt = null;
    this.voiceCues = null;
    this.failures = 0;
    this.retrySuccesses = 0;
    this.retryFailures = 0;
    this.retryAt = 0;
  }
  endVideo({ sessionId, sourceId }) {
    if (sessionId !== this.sessionId || !this.running) return { ok: true };
    for (const [id, at] of this.endedVideoSources)
      if (this.now() - at > 120000) this.endedVideoSources.delete(id);
    this.endedVideoSources.set(sourceId, this.now());
    if (
      this.liveReaction?.sourceId === sourceId ||
      this.liveReaction?.speechSourceIds?.has(sourceId)
    ) {
      this.liveReaction.superseded = true;
      this.liveReaction.controller.abort();
    }
    this.queue = this.queue.filter((m) => m.screenSourceId !== sourceId);
    if (this.viewing.last?.video?.sourceId === sourceId) {
      this.viewing.reset();
      this.knowledge.lastSeen = null;
      this.observation = null;
    }
    this.publish();
    return { ok: true };
  }
  attachRuntime(runtime) {
    this.runtime = runtime;
  }
  state() {
    return {
      ambient: this.ambient.snapshot(),
      sound: this.sound.snapshot(),
      journal: this.journal.summary(),
      storage: this.storageStatus(),
      settings: this.world?.publicSettings() || this.settings,
      autonomy: this.autonomy?.snapshot(),
      clips: this.clips.list(),
      economy: this.economy.snapshot(
        this.settings.personas,
        {
          sessionId: this.running ? this.sessionId : null,
        },
        this.world
          ? {
              unlockedProfiles: new Set(
                this.settings.personas
                  .filter((p) => !p.system && this.world.revealed(p.id, 'profile'))
                  .map((p) => p.id),
              ),
            }
          : {},
      ),
      lastRecap: this.lastRecap,
      previousEnding: (() => {
        const latest = this.chronicle?.data?.entries?.[0];
        if (!latest?.endingBeat) return null;
        return {
          sessionId: latest.sessionId,
          date: latest.date,
          endedAt: latest.endedAt,
          endingBeat: latest.endingBeat,
          witnessCount: Array.isArray(latest.witnesses) ? latest.witnesses.length : 0,
        };
      })(),
      audience: this.world?.publicAudience() || {
        ...this.audience.data,
        communityActivity: undefined,
        posts: [],
        presence: this.audience.presence,
      },
      knowledge: Object.values(this.knowledge.entries),
      running: this.running,
      sessionId: this.sessionId,
      startedAt: this.startedAt,
      messages: this.messages.map((message) => this.chatHistory.message(message)),
      chatHistory: this.chatHistory.snapshot(),
      events: this.events,
      observation: this.observation,
      ai: this.ai.snapshot(),
      calls: this.calls,
      tokens: this.tokens,
      busy: this.busy && !this.backgroundScheduler?.active,
      communityActivity: this.backgroundScheduler?.snapshot(),
      social: this.social?.summary(),
      lastError: this.lastError,
      provider: this.provider.status(),
      queued: this.queue.length,
      ...this.runtime.snapshot(),
    };
  }
  publish() {
    this.trace.observePresence(this.sessionId, this.settings, this.audience);
    this.emit('state', this.state());
  }
  receiveSpeech({
    id,
    sessionId,
    text,
    source = 'keyboard',
    capture,
    interpretation = false,
    capturedHearers,
  }) {
    this.communityActivity.interrupt();
    if (!this.running || sessionId !== this.sessionId)
      throw new Error('이미 끝난 방송의 발언은 전달할 수 없습니다.');
    if (
      capture &&
      (source !== 'microphone' ||
        !Number.isFinite(capture.startedAt) ||
        !Number.isFinite(capture.endedAt) ||
        capture.startedAt < this.startedAt - 2000 ||
        capture.endedAt > this.now() + 2000 ||
        capture.endedAt <= capture.startedAt ||
        capture.endedAt - capture.startedAt > 15000)
    )
      throw new Error('발언을 녹음한 시각을 확인하세요.');
    if (capture) {
      capture = SpeechCapture.parse(capture);
      if (capture.screen && capture.screen.sessionId !== sessionId)
        throw new Error('이미 끝난 방송의 화면은 전달할 수 없습니다.');
    }
    if (this.settings.mode === 'live' && !this.ai.allowed('reaction'))
      throw new Error(this.ai.reason('reaction'));
    const hearers = this.presentWitnesses().filter(
      (id) =>
        (!capture || this.audience.data.members[id]?.joinedAt <= capture.startedAt) &&
        (!capturedHearers || capturedHearers.includes(id)),
    );
    const result = this.speechInbox.receive(
      id,
      text,
      () =>
        this.publishMessage(
          {
            ...this.prepareMessage('streamer', text, 'streamer'),
            ...(source === 'microphone' && !interpretation
              ? { transcription: { source: 'microphone' } }
              : {}),
          },
          { witnesses: hearers, publishState: false },
        ),
      source,
      capture,
      hearers,
    );
    const projection = projectSpeech({ text, source, capture });
    const annotationOnly = !!projection.nonverbal?.length && !projection.text.trim();
    if (!result.duplicate) {
      this.inputLatency.receive(id, capture);
      this.trace.inputReceived(this.sessionId, id, capture, source, result.messageId);
      if (!annotationOnly) this.clearMomentQueue(text);
      // A screen-only analysis should yield to the person speaking. The live
      // session signal and paid interactions are deliberately left intact.
      if (
        !annotationOnly &&
        this.liveReaction &&
        (!this.liveReaction.hasSpeech || revisesLiveSituation(text) || adviceIntent(text).refused)
      ) {
        this.liveReaction.superseded = true;
        this.liveReaction.controller.abort();
      }
    }
    this.publish();
    return { ...result, pending: this.speechInbox.pending.length };
  }
  log(text) {
    this.events.push({ id: randomUUID(), time: this.now(), text });
    this.events = this.events.slice(-60);
  }
  clearMomentQueue(speech) {
    const cancelled = revisesLiveSituation(speech) || adviceIntent(speech).refused;
    this.queue = this.queue.filter(
      (m) =>
        m.origin !== 'live' ||
        (!cancelled &&
          m.replySourceId &&
          this.messages.some((source) => source.id === m.replySourceId)),
    );
  }
  invalidateRemovedMessages(ids, clear = false) {
    const operation = this.liveReaction;
    if (!operation || (!clear && !ids.some((id) => operation.conversationSourceIds?.has(id))))
      return;
    // Removal has already persisted. Ignore even providers that finish after
    // abort, and keep surviving speech pending for a fresh request.
    operation.removedSource = true;
    operation.superseded = true;
    operation.controller.abort();
  }
  setChatDisplay(showStreamerMessages) {
    if (typeof showStreamerMessages !== 'boolean')
      throw new Error('표시 설정은 참 또는 거짓이어야 합니다.');
    const result = { showStreamerMessages };
    if (this.settings.showStreamerMessages === showStreamerMessages) return result;
    const next = { ...this.settings, showStreamerMessages };
    this.persist(next);
    this.settings = next;
    // A display preference does not invalidate messages, memories or audience state.
    this.emit('chat-display', result);
    return result;
  }
  correctTranscripts(proposals, candidates) {
    let rejected = false;
    const rejectedIds = new Set();
    const eligible = new Map(candidates.map((e) => [e.messageId, e]));
    for (const proposal of proposals || []) {
      const original = eligible.get(proposal.messageId);
      if (!original) continue;
      eligible.delete(proposal.messageId);
      if (proposal.text?.trim() === original.text) continue;
      if (!admitTranscriptCorrection(original.text, proposal)) {
        rejected = true;
        rejectedIds.add(proposal.messageId);
        continue;
      }
      const correction = {
        text: proposal.text.trim(),
        confidence: proposal.confidence,
        reason: proposal.reason,
        at: this.now(),
      };
      try {
        if (this.journal.annotateTranscription(original.messageId, correction)) {
          const message = this.messages.find((m) => m.id === original.messageId);
          if (message) message.transcription = { source: 'microphone', correction };
          this.speechInbox.annotate(original.messageId, correction.text);
          this.publish();
        } else {
          rejected = true;
          rejectedIds.add(proposal.messageId);
        }
      } catch (error) {
        this.log('음성 교정 저장을 미뤘습니다. ' + error.message);
        rejected = true;
        rejectedIds.add(proposal.messageId);
      }
    }
    return { rejected, rejectedIds };
  }
  configure(settings) {
    if (this.busy && !this.backgroundScheduler?.active)
      throw new Error('관객 응답이 끝난 뒤 설정을 변경하세요.');
    if (this.backgroundScheduler?.active) this.backgroundScheduler.interrupt();
    if (this.running && settings?.mode && settings.mode !== this.settings.mode)
      throw new Error('방송 모드(리허설/실제 방송)는 방송을 종료한 뒤 변경하세요.');
    const next = Settings.parse(this.autonomy ? this.autonomy.configure(settings) : settings);
    this.economy.ensureWallets(next.personas);
    this.persist(next);
    this.settings = next;
    this.publish();
  }
  clearClosingTimers() {
    for (const timer of this.closingTimers) clearTimeout(timer);
    this.closingTimers = [];
  }
  scheduleClosingFarewells(speakers, stopEpoch) {
    const shuffled = [...speakers].sort(() => this.random() - 0.5);
    const maxCount = Math.min(3, shuffled.length);
    if (maxCount <= 0) return;
    const count = 1 + Math.floor(this.random() * maxCount);
    const politePool = ['수고하셨습니다', '오늘 재밌었어요', '잘 자요', '들어가세요'];
    const casualPool = ['수고함', '잘자', 'ㅇㅋ ㅂㅂ', '오늘 잼썼다', 'ㅂㅂ'];
    const used = new Set();
    let delay = 1200 + Math.floor(this.random() * 900);
    for (const persona of shuffled.slice(0, count)) {
      const style = viewerSpeechStyle(persona, this.audience.data.members[persona.id]);
      const pool = style.register === 'polite' ? politePool : casualPool;
      const available = pool.filter((item) => !used.has(item));
      const choices = available.length ? available : pool;
      const line = choices[Math.floor(this.random() * choices.length) % choices.length];
      used.add(line);
      const timer = setTimeout(() => {
        this.closingTimers = this.closingTimers.filter((t) => t !== timer);
        if (this.running || this.epoch !== stopEpoch) return;
        const msg = this.prepareMessage(persona.id, line, 'chat');
        this.chatHistory.record(msg);
        this.messages.push(msg);
        this.publish();
      }, delay);
      timer.unref?.();
      this.closingTimers.push(timer);
      delay += 900 + Math.floor(this.random() * 900);
    }
  }
  start() {
    this.clearClosingTimers();
    this.backgroundScheduler.interrupt();
    if (this.running) return;
    if (this.settings.mode === 'live' && !this.provider.status().configured)
      throw new Error('방송 설정에서 ChatGPT 계정 또는 선택한 AI 제공처의 연결을 확인하세요.');
    this.controller.abort();
    this.controller = new AbortController();
    this.epoch++;
    this.queue = [];
    this.messages = [];
    this.events = [];
    this.resetCounters();
    this.chatHistory.reset();
    try {
      if (this.settings.mode === 'live') this.social.startLive();
      this.running = true;
      this.sessionId = randomUUID();
      this.startedAt = this.now();
      this.ai.startSession(this.sessionId);
      if (this.settings.mode === 'live') {
        this.audience.start(this.settings, this.now()).forEach((e) => this.log(e));
        this.autonomy?.start();
      }
    } catch (error) {
      this.running = false;
      this.sessionId = null;
      this.startedAt = null;
      this.controller.abort();
      this.lastError = error.message;
      this.publish();
      throw error;
    }
    this.trace.session(this.sessionId, true);
    if (this.settings.mode === 'live') {
      void this.provider.warmup?.()?.catch?.(() => {});
    }
    this.log(this.settings.mode === 'live' ? 'AI 방송 시작' : '리허설 시작');
    this.publish();
  }
  stop({ closing = false } = {}) {
    this.clearClosingTimers();
    const wasRunning = this.running;
    const closingSpeakers =
      wasRunning && this.settings.mode === 'live'
        ? (() => {
            const active = this.settings.personas.filter(
              (p) => p.enabled && !p.system && this.audience.presence?.[p.id] === 'active',
            );
            const nonManagers = active.filter((p) => p.id !== this.settings.managerId);
            return nonManagers.length > 0 ? nonManagers : active;
          })()
        : [];
    this.backgroundScheduler?.interrupt();
    this.sound.stop();
    this.running = false;
    this.epoch++;
    this.controller.abort();
    void this.provider.resetSession?.()?.catch?.(() => {});
    this.busy = false;
    this.audioBusy = false;
    this.queue = [];
    if (this.immediatePump) {
      clearTimeout(this.immediatePump);
      this.immediatePump = null;
    }
    this.speechInbox.clear();
    this.knowledge.lastSeen = null;
    this.ambient?.reset();
    for (const [label, stop] of this.runtime.beforeStop) {
      try {
        stop();
      } catch (error) {
        this.lastError = `${label} 연결 해제 실패: ${error.message}`;
        this.log(this.lastError);
      }
    }
    // Storage failure must never keep the live session or its pending model alive.
    const endedSessionId = this.sessionId;
    const sessionWitnesses =
      wasRunning && this.settings.mode === 'live'
        ? this.settings.personas
            .filter(
              (p) =>
                !p.system &&
                this.audience.data.members[p.id]?.joinedAt >= (this.startedAt ?? Infinity),
            )
            .map((p) => p.id)
        : [];
    for (const [label, save] of [
      [
        '연대기',
        () => {
          if (!wasRunning || this.settings.mode !== 'live' || !endedSessionId) return;
          const sessionClips = this.clips.list().filter((c) => c.sessionId === endedSessionId);
          const sessionDonations = (this.economy.data.ledger || []).filter(
            (e) => e.kind === 'donation' && e.at >= (this.startedAt ?? 0),
          );
          const sessionMsgs = this.messages.filter(
            (m) => !m.fictional && m.time >= (this.startedAt ?? 0),
          );
          const endedAt = this.now();
          const durationSeconds = this.startedAt
            ? Math.max(0, Math.floor((endedAt - this.startedAt) / 1000))
            : 0;
          const publicByDonor = new Map();
          const allByDonor = new Map();
          let maxCombo = 0;
          let anonymousCount = 0;
          for (const d of sessionDonations) {
            maxCombo = Math.max(maxCombo, d.combo || 1);
            if (d.anonymous) anonymousCount++;
            else if (d.personaId) {
              const cur = publicByDonor.get(d.personaId) || {
                personaId: d.personaId,
                name: d.name || '관객',
                total: 0,
              };
              cur.total += d.amount || 0;
              publicByDonor.set(d.personaId, cur);
            }
            if (d.personaId) {
              const curAll = allByDonor.get(d.personaId) || {
                personaId: d.personaId,
                name: d.name || '관객',
                total: 0,
                hasAnonymous: false,
              };
              curAll.total += d.amount || 0;
              if (d.anonymous) curAll.hasAnonymous = true;
              allByDonor.set(d.personaId, curAll);
            }
          }
          const publicMvp =
            [...publicByDonor.values()].sort((a, b) => b.total - a.total)[0] || null;
          const allMvp = [...allByDonor.values()].sort((a, b) => b.total - a.total)[0] || null;
          const longestObserved = [...(this.sessionGameSeconds || new Map()).entries()].sort(
            (a, b) => b[1] - a[1],
          )[0]?.[0];
          const obsGame = String(this.observation?.game || '').trim();
          const cleanObsGame = ['자동 인식', '알 수 없음', 'unknown', 'none', '없음'].includes(
            obsGame.toLocaleLowerCase(),
          )
            ? ''
            : obsGame;
          const presetGame =
            this.settings.gameId !== 'auto'
              ? this.settings.games.find((g) => g.id === this.settings.gameId)?.name || ''
              : this.settings.category === 'just-chatting'
                ? 'Just Chatting'
                : '';
          const gameName =
            longestObserved || cleanObsGame || this.lastObservedGame || presetGame || '';
          const streamerMsgs = sessionMsgs.filter((m) => m.kind === 'streamer' && m.text?.trim());
          const meaningful = (text) => {
            const clean = String(text || '').replace(/[\s\p{P}\p{S}ㅋㅎㅠㅜ]+/gu, '');
            return clean.length >= 4 && !/^[ㄱ-ㅎㅏ-ㅣ]+$/u.test(clean);
          };
          const lastStreamer =
            [...streamerMsgs].reverse().find((m) => meaningful(m.text)) || streamerMsgs.at(-1);
          const endingJournal = lastStreamer
            ? this.journal.data.entries.find((e) => e.id === lastStreamer.id)
            : null;
          const endingWitnessIds = endingJournal ? endingJournal.witnesses : sessionWitnesses;
          const anonDonorIds = new Set(
            sessionDonations.filter((d) => d.anonymous && d.personaId).map((d) => d.personaId),
          );
          const personaById = new Map(this.settings.personas.map((p) => [p.id, p]));
          const endingWitnessNames = [];
          for (const id of endingWitnessIds || []) {
            if (id === 'anonymous' || anonDonorIds.has(id)) continue;
            const p = personaById.get(id);
            if (!p || p.system || endingWitnessNames.includes(p.name)) continue;
            endingWitnessNames.push(p.name);
            if (endingWitnessNames.length >= 8) break;
          }
          this.lastRecap = {
            sessionId: endedSessionId,
            endedAt,
            durationSeconds,
            game: gameName,
            title: this.settings.title,
            totalPoints: sessionDonations.reduce((sum, d) => sum + (d.amount || 0), 0),
            donationCount: sessionDonations.length,
            anonymousCount,
            maxCombo,
            chatCount: sessionMsgs.filter((m) => m.kind !== 'streamer').length,
            publicMvp,
            endingBeat: lastStreamer ? lastStreamer.text.trim().slice(0, 140) : '',
            endingWitnessNames,
            clips: sessionClips.slice(0, 2).map((c) => ({
              id: c.id,
              title: c.title,
              creatorName: c.creator?.name || null,
              reason: c.creator?.reason || c.scene || '',
            })),
          };
          this.lastRecapPrivate = { allMvp };
          this.chronicle?.recordSession({
            sessionId: endedSessionId,
            endedAt,
            game: gameName,
            title: this.settings.title,
            messages: sessionMsgs,
            clips: sessionClips,
            donations: sessionDonations,
            witnesses: sessionWitnesses,
            endingBeatWitnesses: endingWitnessIds,
          });
        },
      ],
      ['관객', () => this.audience.stop()],
      ['시청 시간', () => this.autonomy?.stop()],
    ]) {
      try {
        save();
      } catch (error) {
        this.lastError = `${label} 종료 기록 저장 실패: ${error.message}`;
        this.log(this.lastError);
      }
    }
    if (wasRunning) this.trace.session(this.sessionId, false);
    this.log('방송 종료 · 대기 반응 취소');
    this.publish();
    if (!closing && wasRunning && this.settings.mode === 'live' && closingSpeakers.length > 0) {
      this.scheduleClosingFarewells(closingSpeakers, this.epoch);
    }
  }
  close() {
    this.clearClosingTimers();
    this.ai.close();
    this.backgroundScheduler.close();
    this.stop({ closing: true });
    clearInterval(this.timer);
  }
  prepareMessage(personaId, text, kind = 'chat') {
    const p = this.settings.personas.find((p) => p.id === personaId);
    return {
      id: randomUUID(),
      personaId,
      name: p?.name || this.settings.streamer,
      color: p?.color || '#ffffff',
      text,
      kind,
      time: this.now(),
    };
  }
  publishMessage(msg, { witnesses = this.presentWitnesses(), publishState = true } = {}) {
    this.chatHistory.record(msg);
    this.messages.push(msg);
    if (this.running && this.settings.mode === 'live')
      try {
        this.journal.record(msg, {
          sessionId: this.sessionId,
          witnesses,
          title: this.settings.title,
        });
        this.trace.savedMessage(this.sessionId, msg, witnesses);
      } catch (error) {
        this.log(`대화 기억 보관 실패: ${error.message}`);
        this.lastError = '대화는 표시됐지만 기억에 보관하지 못했습니다. ' + error.message;
      }
    if (this.settings.mode === 'live')
      try {
        this.audience.message(msg.personaId, msg.text, this.settings);
        this.autonomy?.recordStyleTrial?.(msg);
      } catch (error) {
        this.log(`관객 기억 저장 실패: ${error.message}`);
        this.lastError = error.message;
      }
    if (this.running && this.settings.mode === 'live' && msg.kind === 'chat') {
      try {
        this.chronicle?.markMemeUsed?.(msg.text, msg.personaId, this.now());
      } catch {
        /* ignore non-critical meme usage telemetry failure */
      }
    }
    this.messages = this.messages.slice(-500);
    // Speech publishes after its receipt and pending-reaction cancellation are complete.
    if (publishState) this.publish();
    return msg;
  }
  addMessage(personaId, text, kind = 'chat') {
    return this.publishMessage(this.prepareMessage(personaId, text, kind));
  }
  moderate(action, id) {
    if (action === 'delete') {
      this.journal.forget([id]);
      this.invalidateRemovedMessages([id]);
      this.speechInbox.forget(id);
      this.messages = this.messages.filter((m) => m.id !== id);
      this.chatHistory.invalidate();
      this.queue = this.queue.filter((m) => {
        if (m.replySourceId !== id && !m.conversationSourceIds?.includes(id)) return true;
        this.reactions.drop(m.diagnosticId, 'cleared');
        return false;
      });
      this.log('메시지 삭제');
    }
    if (action === 'ban' || action === 'unban') {
      const p = this.settings.personas.find((p) => p.id === id);
      if (!p) throw new Error('관객을 찾을 수 없습니다.');
      if (action === 'ban' && p.id === this.settings.managerId)
        throw new Error('매니저 변경은 방송 설정에서 할 수 있습니다.');
      const next = {
        ...this.settings,
        personas: this.settings.personas.map((p) =>
          p.id === id ? { ...p, enabled: action === 'unban' } : p,
        ),
      };
      this.persist(next);
      this.settings = next;
      this.queue = this.queue.filter((m) => m.personaId !== id);
      this.log(`${p.name} ${action === 'ban' ? '차단' : '차단 해제'}`);
      if (this.running && this.settings.mode === 'live') {
        if (action === 'ban') this.audience.setPresence(id, 'away', this.now());
        else if (this.audience.data.members[id]?.joinedAt >= this.startedAt)
          this.audience.setPresence(id, 'active', this.now());
        else if (this.autonomy) this.audience.presence[id] = 'away';
        else if (this.settings.discovery.enabled) this.audience.presence[id] = 'waiting';
        else this.log(this.audience.join(p, this.settings, this.now()));
      }
    }
    if (action === 'clear') {
      this.journal.forget(this.messages.map((m) => m.id));
      this.invalidateRemovedMessages([], true);
      this.chatHistory.invalidate({ clear: true });
      this.speechInbox.clear();
      this.messages = [];
      this.queue = [];
      this.log('채팅 비우기');
    }
    this.publish();
  }
  admittedAdvice(requestId) {
    // A retry after downstream storage failure is the same speech request.
    // Count shown hints and still-deliverable queued hints, not discarded work.
    return requestId
      ? [
          ...this.messages,
          ...this.queue.filter(
            (m) =>
              (!Number.isFinite(m.expiresAt) || this.now() < m.expiresAt) &&
              sameViewingVisit(this.audience, m.personaId, m.viewingVisit),
          ),
        ].filter((m) => m.advice && m.adviceRequestId === requestId).length
      : 0;
  }
  accept(
    observation,
    observedAt = this.now(),
    fictional = false,
    origin = 'other',
    {
      expiresAt,
      chatDriven = false,
      loreIds,
      screenSourceId,
      visits,
      banterAllowed,
      advicePolicy,
      adviceRequestId,
      diagnosticId,
      responseStartedAt,
      externalIds,
      conversationSourceIds,
      viewerContext,
      speech = '',
      streamState = null,
      aiFeature,
    } = {},
  ) {
    const obs = Observation.parse(observation);
    if (!fictional && obs.sceneObserved !== false) {
      this.observation = {
        game: obs.game,
        scene: obs.scene,
        confidence: obs.confidence,
        excitement: obs.excitement,
        positiveMoment: {
          positive: obs.positiveMoment.positive,
          impact: obs.positiveMoment.impact,
        },
        at: observedAt,
      };
      const obsGame = String(obs.game || '').trim();
      if (
        obs.confidence >= 0.7 &&
        obsGame &&
        !['자동 인식', '알 수 없음', 'unknown', 'none', '없음'].includes(
          obsGame.toLocaleLowerCase(),
        )
      ) {
        const step = this.lastObservedGameAt
          ? Math.min(60, Math.max(1, (observedAt - this.lastObservedGameAt) / 1000))
          : 5;
        this.sessionGameSeconds.set(obsGame, (this.sessionGameSeconds.get(obsGame) || 0) + step);
        this.lastObservedGame = obsGame;
        this.lastObservedGameAt = observedAt;
      }
    }
    const responseWait =
      origin === 'live' && this.settings.mode === 'live' && Number.isFinite(responseStartedAt)
        ? Math.max(0, this.now() - responseStartedAt)
        : 0;
    const state = streamState || {
      delay: 0,
      first: true,
      admittedCount: 0,
      admittedHints: this.admittedAdvice(adviceRequestId),
      responseWait,
    };
    if (streamState && state.first) {
      state.responseWait = responseWait;
    }
    const duplicateContext =
      origin === 'live'
        ? { addressViewers: this.audience.addressing(this.settings, this.now()) }
        : undefined;
    const burst = origin === 'live' && (obs.excitement >= 0.65 || obs.messages.length >= 3);
    const remainingPace = Math.max(0, this.settings.chatPace - state.admittedCount);
    const batch = obs.messages.slice(0, remainingPace);
    this.reactions.reject(diagnosticId, 'pace', Math.max(0, obs.messages.length - remainingPace));
    for (const m of batch) {
      this.admitSingleMessage(m, {
        origin,
        expiresAt,
        chatDriven,
        loreIds,
        externalIds,
        conversationSourceIds,
        screenSourceId,
        visits,
        banterAllowed,
        advicePolicy,
        adviceRequestId,
        diagnosticId,
        viewerContext,
        speech,
        duplicateContext,
        burst,
        aiFeature,
        state,
      });
    }
    this.publish();
  }

  admitSingleMessage(
    m,
    {
      origin = 'other',
      expiresAt,
      chatDriven = false,
      loreIds,
      externalIds,
      conversationSourceIds,
      screenSourceId,
      visits,
      banterAllowed,
      advicePolicy,
      adviceRequestId,
      diagnosticId,
      viewerContext,
      speech = '',
      duplicateContext,
      burst = false,
      aiFeature,
      state,
    },
  ) {
    if (state.admittedCount >= this.settings.chatPace) {
      this.reactions.reject(diagnosticId, 'pace');
      return false;
    }
    const context = viewerContext?.[m.personaId];
    const durableReply = origin === 'live' && replySource(m, context, speech);
    const messageExpiresAt = durableReply ? undefined : expiresAt;
    if (origin === 'live' && Number.isFinite(messageExpiresAt) && this.now() >= messageExpiresAt) {
      this.reactions.reject(diagnosticId, 'expired');
      return false;
    }
    const p = this.settings.personas.find((p) => p.id === m.personaId && p.enabled);
    const hasOtherViewers = this.settings.personas.some(
      (other) =>
        other.enabled &&
        !other.system &&
        other.id !== this.settings.managerId &&
        ['active', 'lurking'].includes(this.audience.presence[other.id]),
    );
    if (
      origin === 'live' &&
      this.settings.mode === 'live' &&
      viewerContext &&
      p?.id === this.settings.managerId &&
      !managerMaySpeak(m, context, { persona: p, hasOtherViewers })
    ) {
      this.reactions.reject(diagnosticId, 'manager-role');
      return false;
    }
    const blocked =
      this.autonomy?.violatesStyleBoundary?.(m.personaId, m.text) ||
      (origin === 'live' &&
        this.settings.chatTone === 'cozy' &&
        isPlayfulPushbackText(m.text) &&
        !banterAllowed?.[m.personaId]) ||
      this.settings.blockedWords.some((w) =>
        m.text
          .normalize('NFKC')
          .toLocaleLowerCase()
          .includes(w.normalize('NFKC').toLocaleLowerCase()),
      );
    const recent = [...this.messages.slice(-60), ...this.queue];
    const duplicate =
      origin === 'live'
        ? repeatedChat(m, recent, this.now(), duplicateContext)
        : recent.some((x) => x.text === m.text);
    if (!p || blocked || duplicate || (m.spoiler && this.settings.spoilerGuard)) {
      this.reactions.reject(
        diagnosticId,
        !p ? 'disabled' : blocked ? 'blocked' : duplicate ? 'duplicate' : 'spoiler',
      );
      if (p && !duplicate) this.log(`매니저: ${p.name} 메시지 보류`);
      return false;
    }
    if (origin === 'live' && m.advice) {
      const policy = advicePolicy || liveAdvicePolicy('', this.settings.adviceMode, this.messages);
      if (
        !policy.allowed ||
        (policy.maxMessages !== null && state.admittedHints >= policy.maxMessages)
      ) {
        this.reactions.reject(diagnosticId, 'advice');
        return false;
      }
      state.admittedHints++;
    }
    state.delay += burst ? 250 + this.random() * 650 : 600 + this.random() * 1600;
    if (state.first) {
      state.delay = Math.max(0, state.delay - state.responseWait);
      state.first = false;
    }
    this.reactions.admit(diagnosticId);
    const queued = {
      ...m,
      origin,
      chatDriven,
      ...(loreIds?.length ? { loreIds } : {}),
      ...(externalIds?.length ? { externalIds } : {}),
      ...(conversationSourceIds?.length ? { conversationSourceIds } : {}),
      ...(diagnosticId ? { diagnosticId } : {}),
      ...(durableReply ? { replySourceId: durableReply.id } : {}),
      ...(m.advice && adviceRequestId ? { adviceRequestId } : {}),
      ...(origin === 'live' && this.settings.mode === 'live'
        ? {
            viewingVisit:
              visits?.get(m.personaId) ?? this.audience.data.members[m.personaId]?.joinedAt,
          }
        : {}),
      ...(screenSourceId ? { screenSourceId } : {}),
      ...(Number.isFinite(messageExpiresAt) ? { expiresAt: messageExpiresAt } : {}),
      ...(aiFeature ? { aiFeature } : {}),
      createdAt: this.now(),
      kind: m.kind === 'notice' && p.id === this.settings.managerId ? 'notice' : 'chat',
      due: this.now() + state.delay,
    };
    this.queue.push(queued);
    this.trace.queued(queued);
    state.admittedCount++;
    if (queued.due <= this.now()) this.scheduleImmediatePump();
    return true;
  }
  scheduleImmediatePump() {
    if (!this.running || this.immediatePump || !this.timer || this.timer._destroyed) return;
    this.immediatePump = setTimeout(() => {
      this.immediatePump = null;
      if (this.running) this.pump();
    }, 0);
    this.immediatePump.unref?.();
  }
  tickAudience() {
    if (this.settings.mode !== 'live') return;
    const before = this.audience.presenceRevision,
      events = this.audience.tick(this.settings, this.now(), this.observation?.excitement || 0);
    events.forEach((e) => this.log(e));
    if (events.length || before !== this.audience.presenceRevision) this.publish();
    try {
      if (!this.social?.arrive()) this.autonomy?.tick();
    } catch (error) {
      this.lastError = error.message;
    }
  }
  pump() {
    this.externalChat?.prune();
    if (!this.running) {
      this.backgroundScheduler?.tick();
      return;
    }
    const now = this.now();
    this.tickAudience();
    const count = this.queue.length;
    this.queue = this.queue.filter((m) => {
      if (m.origin !== 'live') return true;
      const expired = Number.isFinite(m.expiresAt) && now >= m.expiresAt,
        absent =
          this.settings.mode === 'live' &&
          !sameViewingVisit(this.audience, m.personaId, m.viewingVisit);
      const removedSource =
        m.replySourceId && !this.messages.some((source) => source.id === m.replySourceId);
      if (expired || absent || removedSource) {
        this.reactions.drop(m.diagnosticId, expired ? 'expired' : absent ? 'absent' : 'cleared');
        return false;
      }
      return true;
    });
    if (this.queue.length !== count) this.publish();
    const index = this.queue.findIndex(
      (m) =>
        m.due <= now &&
        now - (this.lastSpeaker.get(m.personaId) || 0) >= this.settings.slowModeSeconds * 1000,
    );
    if (index < 0) {
      this.backgroundScheduler?.tick();
      return;
    }
    const [m] = this.queue.splice(index, 1);
    if (!this.settings.personas.some((p) => p.id === m.personaId && p.enabled)) {
      this.reactions.drop(m.diagnosticId, 'disabled');
      return;
    }
    if (
      m.origin === 'live' &&
      repeatedChat(m, this.messages.slice(-60), now, {
        addressViewers: this.audience.addressing(this.settings, now),
      })
    ) {
      this.reactions.drop(m.diagnosticId, 'duplicate');
      return;
    }
    this.lastSpeaker.set(m.personaId, now);
    try {
      const delivered = this.publishMessage({
        ...this.prepareMessage(m.personaId, m.text, m.kind),
        ...(m.meme ? { meme: true } : {}),
        ...(m.advice
          ? { advice: true, ...(m.adviceRequestId ? { adviceRequestId: m.adviceRequestId } : {}) }
          : {}),
        ...(m.chatDriven ? { chatDriven: true } : {}),
      });
      this.reactions.delivered(m.diagnosticId);
      this.inputLatency.publish(m.diagnosticId, delivered.id);
      this.trace.publishedMessage(m, delivered);
    } catch (error) {
      this.reactions.drop(m.diagnosticId, 'delivery-error');
      this.lastError = error.message;
      this.log(`채팅 기록 저장 실패: ${error.message}`);
      this.publish();
    }
  }
  reserveCall() {
    this.calls++;
  }
  reactionFailed() {
    this.retrySuccesses = 0;
    this.retryFailures = Math.min(5, this.retryFailures + 1);
    this.failures = this.retryFailures;
    this.retryAt = this.now() + Math.min(60000, 3000 * 2 ** this.failures);
  }
  reactionRecovered() {
    this.retryAt = 0;
    // 한 번의 성공만으로 불안정한 연결의 실패 이력을 지우지 않는다.
    this.retrySuccesses = Math.min(3, this.retrySuccesses + 1);
    if (this.retrySuccesses === 3) {
      this.failures = 0;
      this.retryFailures = 0;
    }
  }
  // 요청 캡처 시점의 목격자 스냅샷: 화면을 함께 본 것으로 인정할, 이번 세션에 실제 입장한(joinedAt>=startedAt) active/lurking 관객.
  // 모델 응답이 지연되어 그 사이 입장/이탈이 생겨도 이 스냅샷을 기준으로 목격을 판단한다(늦게 온 관객은 목격자가 아니다).
  presentWitnesses() {
    if (this.settings.mode !== 'live') return [];
    return this.settings.personas
      .filter(
        (p) =>
          p.enabled &&
          ['active', 'lurking'].includes(this.audience.presence[p.id]) &&
          this.audience.data.members[p.id]?.joinedAt >= this.startedAt,
      )
      .map((p) => p.id);
  }
  async react(input) {
    const sessionId = this.sessionId,
      result = await this.reactInput(input);
    if (sessionId === this.sessionId && this.settings.mode === 'live' && result?.skipped)
      this.reactions.skip(result.skipped);
    return result;
  }
  async reactInput({ image, video, speech = '' }) {
    if (this.backgroundScheduler.active) await this.backgroundScheduler.yield();
    else this.backgroundScheduler.interrupt();
    if (video && this.endedVideoSources.has(video.sourceId)) return { skipped: 'ended-screen' };
    if (!this.running) throw new Error('방송을 먼저 시작하세요.');
    if (
      this.settings.mode === 'live' &&
      !this.ai.allowed('reaction') &&
      !this.ai.allowed('ambient')
    ) {
      this.speechInbox.clear();
      return { skipped: 'ai-blocked' };
    }
    if (this.busy) return { skipped: 'busy' };
    if (this.autonomy?.waiting) return { skipped: 'audience-arrival' };
    let speechBatch = speech ? { text: speech, ids: [] } : this.speechInbox.batch();
    speech = speechBatch.text;
    const annotationOnly =
      !speech.trim() && speechBatch.ids.length && speechBatch.nonverbal?.length;
    if (annotationOnly) {
      this.speechInbox.acknowledge(speechBatch.ids);
      speech = '';
      // These receipts contain no words. Their hearer boundary must not trim
      // independent current screen/sound/chat input to the earlier listeners.
      speechBatch = { text: '', ids: [] };
      if (this.settings.mode !== 'live') return { ok: true, nonSpeech: true };
    }
    const uncertain = this.speechInbox
      .sources(speechBatch.ids)
      .filter(
        (e) => e.source === 'microphone' && !e.capture?.listening && transcriptAnomaly(e.text),
      );
    if (uncertain.length) {
      const ids = new Set(uncertain.map((e) => e.messageId));
      this.speechInbox.acknowledge(
        this.speechInbox.pending.filter((e) => ids.has(e.messageId)).map((e) => e.id),
      );
      this.log('음성 인식에 긴 반복이 있어 해당 발언의 해석을 보류했습니다.');
      this.publish();
      return { ok: true, transcriptionNeedsReview: true };
    }
    const speechHearers = speechBatch.ids.length ? this.speechInbox.hearers(speechBatch.ids) : null;
    if (this.now() < this.retryAt) return { skipped: 'backoff' };
    if (
      this.now() - Math.max(this.lastRequest, this.lastCompletedAt || 0, this.viewing.checkedAt) <
        this.settings.intervalSeconds * 1000 &&
      !speech
    )
      return { skipped: 'interval' };
    const minSpeechInterval = this.settings.speechLatencyMode === 'balanced' ? 2000 : 800;
    if (speech && this.now() - this.lastRequest < minSpeechInterval) return { skipped: 'interval' };
    const epoch = this.epoch;
    const prepared = this.prepareReactionViewing({ image, video, speech, annotationOnly });
    if (prepared.annotationOnly) return { ok: true, nonSpeech: true };
    if (prepared.skipped) return prepared;
    const { viewing, frames, screenTimeline, idleConversation, watchingCompany } = prepared;
    if (
      speech.trim() ||
      this.sound?.events?.some((e) => !e.silent && this.now() - e.endedAt < 30000)
    ) {
      this.idleNoSpeechStreak = 0;
    } else if (!idleConversation && this.idleNoSpeechStreak >= 2) {
      const baseMs = this.settings.intervalSeconds * 1000;
      const backoffMs =
        this.idleNoSpeechStreak >= 3
          ? Math.min(Math.max(baseMs, 15000), baseMs * 3)
          : Math.min(Math.max(baseMs, 15000), baseMs * 2);
      if (this.now() - Math.max(this.lastRequest, this.lastCompletedAt || 0) < backoffMs) {
        this.reactions.skip('backoff');
        return { skipped: 'backoff' };
      }
    }
    image = prepared.image;
    const aiFeature = idleConversation ? 'ambient' : 'reaction';
    if (this.settings.mode === 'live' && !this.ai.allowed(aiFeature)) {
      this.speechInbox.acknowledge(speechBatch.ids);
      return { skipped: 'ai-blocked' };
    }
    let diagnosticId,
      diagnosticOutcome = 'accepted';
    const operation = {
      controller: new AbortController(),
      hasSpeech: !!speech,
      aiFeature,
      superseded: false,
      sourceId: idleConversation ? undefined : screenTimeline?.sourceId,
    };
    this.liveReaction = operation;
    const signal = AbortSignal.any([this.controller.signal, operation.controller.signal]);
    this.lastRequest = viewing?.at ?? this.now();
    this.busy = true;
    const beforeMsgsLen = this.messages.length;
    const beforeQueueLen = this.queue.length;
    this.lastError = '';
    this.publish();
    try {
      if (
        speech &&
        !speechBatch.ids.length &&
        !(this.messages.at(-1)?.kind === 'streamer' && this.messages.at(-1)?.text === speech)
      ) {
        this.clearMomentQueue(speech);
        this.addMessage('streamer', speech, 'streamer');
      }
      if (this.settings.mode === 'rehearsal') {
        const rehearsal = this.reactRehearsal(speech);
        if (rehearsal) return rehearsal;
      } else {
        const context = this.prepareLiveReaction({
          speech,
          speechBatch,
          speechHearers,
          viewing,
          screenTimeline,
          idleConversation,
          watchingCompany,
          operation,
        });
        const {
          eligiblePersonas,
          eligibleSettings,
          witnesses,
          personalContext,
          transcriptCandidates,
          viewerKnowledge,
          liveSpeech,
          adviceRequested,
          advicePolicy,
          ambient,
        } = context;
        const hasConfiguredViewers = this.settings.personas.some(
          (p) => p.enabled && !p.system && p.id !== this.settings.managerId,
        );
        const eligibleViewers = eligiblePersonas.filter(
          (p) => !p.system && p.id !== this.settings.managerId,
        ).length;
        const mgrCtx = personalContext.viewerContext[this.settings.managerId];
        const managerCanSpeak =
          eligiblePersonas.some((p) => p.id === this.settings.managerId) &&
          (mgrCtx?.conversationRhythm?.addressed ||
            (mgrCtx?.chatHistory || []).some((m) => !m.fictional && m.kind === 'chat'));
        if (hasConfiguredViewers && eligibleViewers === 0 && !managerCanSpeak) {
          if (viewing) this.viewing.acknowledge(viewing);
          this.speechInbox.acknowledge(speechBatch.ids);
          this.reactions.skip('no-eligible-viewers');
          return { skipped: 'no-eligible-viewers' };
        }
        this.reserveCall();
        diagnosticId = this.reactions.begin({
          hasSpeech: !!speech,
          frameCount: idleConversation ? 0 : frames.length || (image ? 1 : 0),
          present: witnesses.length,
          eligible: eligiblePersonas.length,
          eligibleViewers,
          lurkingEligible: eligiblePersonas.filter(
            (p) => this.audience.presence[p.id] === 'lurking',
          ).length,
          company: idleConversation ? 'idle' : watchingCompany ? 'watching' : null,
          latestFrameAt: idleConversation ? undefined : screenTimeline?.through,
        });
        this.inputLatency.request(diagnosticId, speechBatch.ids, {
          screenThrough: screenTimeline?.through,
        });
        this.trace.requested(this, diagnosticId, context, speechBatch.ids, screenTimeline?.through);
        this.trace.reaction(this.reactions.row(diagnosticId));
        const responseStartedAt = this.now();
        const streamVisualExpiresAt = screenTimeline
          ? screenTimeline.through + VIDEO_REACTION_TTL_MS
          : context.capturedAt + SCREEN_REACTION_TTL_MS;
        const streamState =
          !idleConversation && !transcriptCandidates.length && this.settings.mode === 'live'
            ? {
                delay: 0,
                first: true,
                admittedCount: 0,
                admittedHints: this.admittedAdvice(context.adviceRequestId),
                responseWait: 0,
                absentCount: 0,
                consumed: [],
              }
            : null;
        const streamBanterAllowed = streamState
          ? Object.fromEntries(
              Object.entries(personalContext.viewerContext).map(([id, value]) => [
                id,
                value.playfulPushback?.allowed === true,
              ]),
            )
          : null;
        const streamDupContext = streamState
          ? { addressViewers: this.audience.addressing(this.settings, this.now()) }
          : null;
        const streamChatDriven = !speech.trim() && this.viewing.sameExternalInput(viewing);
        const onStreamMessage = streamState
          ? (rawMsg) => {
              if (epoch !== this.epoch || !this.running || operation.superseded) return;
              if (screenTimeline && !operation.hasSpeech && this.now() >= streamVisualExpiresAt)
                return;
              const parsed = Observation.shape.messages.element.safeParse({
                kind: 'chat',
                spoiler: false,
                ...rawMsg,
              });
              if (!parsed.success) return;
              const m = parsed.data;
              const present =
                context.visits.has(m.personaId) &&
                sameViewingVisit(this.audience, m.personaId, context.visits.get(m.personaId)) &&
                context.audience.eligible.includes(m.personaId);
              if (!present) {
                streamState.absentCount++;
                streamState.consumed.push({ key: `${m.personaId}\0${m.text}`, absent: true });
                this.reactions.reject(diagnosticId, 'absent');
                return;
              }
              streamState.responseWait = Math.max(0, this.now() - responseStartedAt);
              streamState.consumed.push({ key: `${m.personaId}\0${m.text}`, absent: false });
              const admitted = this.admitSingleMessage(m, {
                origin: 'live',
                expiresAt: streamVisualExpiresAt,
                chatDriven: streamChatDriven,
                loreIds: [...operation.loreIds],
                externalIds: operation.externalIds,
                conversationSourceIds: [...operation.conversationSourceIds],
                screenSourceId: screenTimeline?.sourceId,
                visits: context.visits,
                banterAllowed: streamBanterAllowed,
                advicePolicy,
                adviceRequestId: context.adviceRequestId,
                diagnosticId,
                viewerContext: personalContext.viewerContext,
                speech,
                duplicateContext: streamDupContext,
                burst: true,
                aiFeature,
                state: streamState,
              });
              if (admitted) this.publish();
            }
          : undefined;
        const result = await this.provider.react(
          {
            aiFeature,
            settings: eligibleSettings,
            history: [],
            previous: null,
            image: idleConversation ? undefined : image,
            frames: idleConversation ? [] : frames,
            screenTimeline: idleConversation ? undefined : screenTimeline,
            speech,
            viewerKnowledge,
            adviceRequested,
            advicePolicy,
            ...personalContext,
            liveSpeech,
            transcriptCandidates,
            ambient,
            ...(onStreamMessage ? { onStreamMessage } : {}),
            voiceCues:
              !idleConversation && this.voiceCues && this.now() - this.voiceCues.at < 30000
                ? this.voiceCues
                : null,
          },
          signal,
        );
        this.trace.modelResult(diagnosticId, result);
        this.ai.assertCurrent(result);
        const previousQueue = new Set(this.queue);
        const accepted = this.acceptLiveReaction({
          context,
          result,
          operation,
          epoch,
          diagnosticId,
          responseStartedAt,
          speech,
          speechBatch,
          viewing,
          screenTimeline,
          idleConversation,
          image,
          streamState,
          aiFeature,
        });
        for (const message of this.queue)
          if (!previousQueue.has(message)) message.aiFeature = aiFeature;
        if (!accepted) this.ai.accepted(result);
        if (accepted) {
          diagnosticOutcome = accepted.outcome;
          return accepted.result;
        }
      }
      if (viewing) this.viewing.acknowledge(viewing);
      this.speechInbox.acknowledge(speechBatch.ids);
      this.reactionRecovered();
      return { ok: true };
    } catch (error) {
      if (Number.isFinite(error.aiGenerated)) {
        this.reactions.generated(diagnosticId, error.aiGenerated);
        if (operation.removedSource)
          this.reactions.reject(diagnosticId, 'cleared', error.aiGenerated);
      }
      if (epoch !== this.epoch) {
        diagnosticOutcome = 'stopped';
        return { skipped: 'stopped' };
      }
      if (['ai_blocked', 'ai_cancelled'].includes(error.code)) {
        diagnosticOutcome = 'stopped';
        this.speechInbox.acknowledge(speechBatch.ids);
        return { skipped: 'ai-blocked' };
      }
      diagnosticOutcome = operation.superseded
        ? 'superseded'
        : epoch !== this.epoch
          ? 'stopped'
          : 'error';
      if (operation.superseded && epoch === this.epoch) return { skipped: 'superseded' };
      if (epoch === this.epoch) {
        this.reactionFailed();
        this.lastError = error.message;
        this.log(error.message);
      }
      throw error;
    } finally {
      this.reactions.finish(diagnosticId, diagnosticOutcome);
      this.trace.finishRequest(diagnosticId, diagnosticOutcome);
      if (this.liveReaction === operation) this.liveReaction = null;
      if (epoch === this.epoch) {
        if (!operation.superseded) {
          this.lastCompletedAt = this.now();
          if (diagnosticOutcome === 'accepted') {
            const produced =
              this.messages.length > beforeMsgsLen ||
              this.queue.length > beforeQueueLen ||
              (this.observation?.excitement ?? 0) >= 0.4;
            if (speech.trim() || produced) this.idleNoSpeechStreak = 0;
            else this.idleNoSpeechStreak = (this.idleNoSpeechStreak || 0) + 1;
          }
        }
        this.busy = false;
        this.publish();
      }
    }
  }
  prepareReactionViewing(args) {
    return prepareReactionViewing(this, args);
  }

  reactRehearsal(speech) {
    const trimmed = String(speech || '').trim();
    const isQuestion = /[?？]/.test(trimmed);
    const lines = !trimmed
      ? ['ㅎㅇ', '왔다', '오 켰네', '오늘 뭐함?', '리허설이네 ㅋㅋ', '화면 떴다']
      : isQuestion
        ? ['글쎄 나도 잘', '일단 해보고 정하죠', '오 괜찮은데', '그건 취향 차이일듯']
        : ['오 들림', 'ㅋㅋㅋ', '방장 오늘 뭐부터 함', 'ㄹㅇ?', '가보자고', '오호'];
    const active = this.settings.personas.filter((p) => p.enabled && !p.system);
    const offset = Math.floor(this.random() * lines.length);
    if (!active.length) {
      this.addMessage(
        this.settings.managerId,
        '지금은 리허설입니다. 관객이 아직 없어요. 화면 배치와 채팅 입력을 먼저 살펴보세요.',
        'notice',
      );
      return { ok: true, rehearsal: true };
    }
    this.accept(
      {
        game: '리허설',
        scene: '리허설 대기 중',
        confidence: 0,
        excitement: 0.35,
        messages: active.slice(0, this.settings.chatPace).map((p, i) => ({
          personaId: p.id,
          text: lines[(offset + i) % lines.length],
          kind: 'chat',
          spoiler: false,
        })),
      },
      this.now(),
      false,
      'live',
    );
  }

  prepareLiveReaction(args) {
    return prepareLiveReaction(this, args);
  }
  acceptLiveReaction(args) {
    return acceptLiveReaction(this, args);
  }
  recordReactionExperience(args) {
    return recordReactionExperience(this, args);
  }
  async transcribe(buffer, mime, requestSignal) {
    if (!this.running || this.settings.mode !== 'live')
      throw new Error('음성 인식은 실제 AI 방송에서 사용할 수 있습니다.');
    if (this.audioBusy) throw new Error('이전 음성을 인식하고 있습니다.');
    if (!this.provider.localSpeech) this.reserveCall();
    this.audioBusy = true;
    const epoch = this.epoch;
    this.publish();
    const signal = requestSignal
      ? AbortSignal.any([this.controller.signal, requestSignal])
      : this.controller.signal;
    try {
      const result = await this.provider.transcribe(buffer, mime, signal);
      if (epoch !== this.epoch || !this.running || signal.aborted) return { text: '' };
      const value = typeof result === 'string' ? { text: result } : result;
      if (value.cues) this.voiceCues = { ...value.cues, at: this.now() };
      return value;
    } finally {
      if (epoch === this.epoch) {
        this.audioBusy = false;
        this.publish();
      }
    }
  }
}
