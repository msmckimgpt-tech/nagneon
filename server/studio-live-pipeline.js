import { witnessedSpeech } from './speech-screen.js';
import { viewerKnowledgeByPersona, liveViewerContext } from './viewer-context.js';
import { requestsAdvice, liveAdvicePolicy } from './advice-intent.js';
import { SCREEN_REACTION_TTL_MS } from './viewing-continuity.js';
import { donationMessage } from './chat-attention.js';
import { repeatsDonation } from './live-response-policy.js';
import { projectSpeech } from '../shared/speech-content.js';
import { temporalVideo } from './temporal-video.js';
import { VIDEO_REACTION_TTL_MS } from '../shared/temporal-policy.js';
import { retainPresentReactions } from './live-presence.js';

export function prepareReactionViewing(studio, { image, video, speech, annotationOnly }) {
  let viewing;
  let frames = [];
  let screenTimeline;
  let idleConversation;
  let watchingCompany;

  if (studio.settings.mode === 'live') {
    studio.tickAudience();
    if (studio.autonomy?.waiting) return { skipped: 'audience-arrival' };
    const addressViewers = studio.audience.addressing(studio.settings, studio.now());
    const witnesses = studio.presentWitnesses();
    const temporal = temporalVideo(video, {
      now: studio.now(),
      sessionId: studio.sessionId,
      startedAt: studio.startedAt,
      joinedAt: witnesses.map((id) => studio.audience.data.members[id].joinedAt),
      previous: studio.viewing.last?.video,
    });
    if (temporal?.ignored) return { skipped: temporal.ignored };
    if (temporal) {
      frames = temporal.frames;
      screenTimeline = temporal.timeline;
      image = frames.at(-1)?.image;
    }
    const soundIds = studio.sound.events
      .filter(
        (e) =>
          !e.silent &&
          studio.now() - e.endedAt < 30000 &&
          e.witnesses.some((id) => witnesses.includes(id)),
      )
      .map((e) => e.id);
    const peerIds = studio.messages
      .filter(
        (m) =>
          !m.chatDriven &&
          !m.fictional &&
          m.time <= studio.now() &&
          studio.now() - m.time < 60000 &&
          (m.kind === 'donation'
            ? witnesses.some((id) => m.time >= studio.audience.data.members[id].joinedAt)
            : m.kind === 'chat' &&
              witnesses.includes(m.personaId) &&
              [...addressViewers(m.text)].some(
                (id) =>
                  id !== m.personaId &&
                  witnesses.includes(id) &&
                  m.time >= studio.audience.data.members[id].joinedAt,
              )),
      )
      .slice(-40)
      .map((m) => m.id);
    for (const id of new Set(
      witnesses.flatMap(
        (id) =>
          studio.externalChat
            ?.context(studio.audience.data.members[id].joinedAt)
            .map((m) => m.id) || [],
      ),
    ))
      peerIds.push(id);
    const ambient = studio.autonomy ? studio.ambient.snapshot() : null;
    if (annotationOnly && !image && !soundIds.length && !peerIds.length && !ambient?.active)
      return { annotationOnly: true };
    viewing = studio.viewing.observe({
      image,
      frames,
      screenTimeline,
      people: witnesses.map((id) => ({ id, joinedAt: studio.audience.data.members[id].joinedAt })),
      soundIds,
      peerIds,
      scope: studio.settings.category + ':' + studio.settings.gameId,
      at: studio.now(),
    });
    if (!image) studio.knowledge.lastSeen = null;
    if (!speech.trim() && !ambient?.active) {
      if (studio.viewing.unchanged(viewing)) idleConversation = studio.ambient.idle(witnesses);
      else watchingCompany = studio.ambient.idle(witnesses, { observing: true });
    }
    if (
      !speech.trim() &&
      !ambient?.active &&
      !idleConversation &&
      studio.viewing.unchanged(viewing)
    ) {
      try {
        if (
          image &&
          studio.knowledge.lastSeen &&
          studio.observation?.confidence >= 0.7 &&
          studio.settings.category === 'gaming'
        ) {
          const game = studio.settings.games.find((g) => g.id === studio.settings.gameId);
          studio.knowledge.observe(
            studio.settings.gameId === 'auto' ? studio.observation.game : game.name,
            studio.observation.scene,
            viewing.at,
            game.popularity,
            witnesses,
            new Map(witnesses.map((id) => [id, studio.audience.data.members[id]?.joinedAt])),
          );
          studio.publish();
        }
      } catch (error) {
        studio.failures++;
        studio.retryAt = studio.now() + Math.min(60000, 3000 * 2 ** studio.failures);
        studio.lastError = error.message;
        studio.log(error.message);
        studio.publish();
        throw error;
      }
      studio.failures = 0;
      studio.retryAt = 0;
      if (studio.lastError) {
        studio.lastError = '';
        studio.publish();
      }
      studio.viewing.acknowledge(viewing);
      return { skipped: 'unchanged-input' };
    }
  }
  return { image, viewing, frames, screenTimeline, idleConversation, watchingCompany };
}

export function prepareLiveReaction(
  studio,
  {
    speech,
    speechBatch,
    speechHearers,
    viewing,
    screenTimeline,
    idleConversation,
    watchingCompany,
    operation,
  },
) {
  const game = studio.settings.games.find((g) => g.id === studio.settings.gameId);
  const name = game.id === 'auto' ? studio.observation?.game || '알 수 없음' : game.name;
  const adviceRequested = requestsAdvice(speech, studio.settings.adviceMode);
  const ambient = idleConversation || watchingCompany || studio.ambient.context(speech);
  const reactive = !ambient?.quiet && (!!speech.trim() || !studio.viewing.unchanged(viewing));
  const addressViewers = studio.audience.addressing(studio.settings, studio.lastRequest);
  const audience = studio.audience.context(
    studio.settings,
    speech,
    studio.observation?.excitement || 0,
    {
      hearers: speechHearers,
      company: ambient?.id === 'quiet-company',
      reactive,
      addressViewers,
    },
  );
  operation.loreIds = new Set();
  const eligiblePersonas = studio.settings.personas.filter((p) => audience.eligible.includes(p.id));
  const eligibleSettings = { ...studio.settings, personas: eligiblePersonas };
  const witnesses = studio
    .presentWitnesses()
    .filter((id) => !speechHearers || speechHearers.includes(id));
  const capturedAt = studio.lastRequest;
  const witnessVisits = new Map(
    witnesses.map((id) => [id, studio.audience.data.members[id]?.joinedAt]),
  );
  const visits = new Map(
    eligiblePersonas.map((p) => [p.id, studio.audience.data.members[p.id]?.joinedAt]),
  );
  const personalContext = liveViewerContext(
    audience,
    eligiblePersonas,
    studio.messages,
    screenTimeline?.sourceChanged ? null : studio.observation,
    {
      journal: studio.journal.forRequest?.() ?? studio.journal,
      social: studio.social,
      clips: studio.clips,
      economy: studio.economy,
      speech,
      sound: studio.sound,
      now: capturedAt,
      viewing,
      externalChat: studio.externalChat,
      privateMembers: studio.audience.data.members,
      chronicle: studio.chronicle,
      currentGame: name,
      addressViewers,
    },
  );
  operation.externalIds = [
    ...new Set(
      Object.values(personalContext.viewerContext).flatMap((p) =>
        (p.externalChat || []).map((m) => m.id),
      ),
    ),
  ];
  const transcriptCandidates = studio.settings.contextualTranscription
    ? studio.speechInbox.candidates(speechBatch.ids)
    : [];
  const viewerKnowledge =
    studio.settings.category === 'just-chatting'
      ? null
      : viewerKnowledgeByPersona(studio.knowledge.get(name, game.popularity), eligiblePersonas, {
          popularity: game.popularity,
        });
  const liveSpeech = witnessedSpeech(
    studio.speechInbox.sources(speechBatch.ids).map(projectSpeech),
    {
      sessionId: studio.sessionId,
      now: studio.now(),
      joinedAt: eligiblePersonas.map((p) => studio.audience.data.members[p.id]?.joinedAt),
      endedSources: studio.endedVideoSources,
    },
  );
  operation.speechSourceIds = new Set(
    liveSpeech.map((s) => s.capture?.screen?.sourceId).filter(Boolean),
  );
  operation.conversationSourceIds = new Set(
    [
      ...liveSpeech.map((s) => s.messageId),
      ...Object.values(personalContext.viewerContext).flatMap((p) => [
        ...p.chatHistory.map((m) => m.id),
        ...(p.recollections || []).map((m) => m.sourceId),
      ]),
      ...(!speechBatch.ids.length && speech
        ? [studio.messages.findLast((m) => m.kind === 'streamer' && m.text === speech)?.id]
        : []),
    ].filter(Boolean),
  );
  const adviceRequestId =
    speechBatch.ids.at(-1) ||
    (speech
      ? studio.messages.findLast((m) => m.kind === 'streamer' && m.text === speech)?.id
      : undefined);
  let advicePolicy = liveAdvicePolicy(speech, studio.settings.adviceMode, studio.messages);
  if (advicePolicy?.maxMessages === 1 && studio.admittedAdvice(adviceRequestId) > 0)
    advicePolicy = { allowed: false, scope: 'response-reserved', maxMessages: 0 };
  return {
    game,
    audience,
    eligiblePersonas,
    eligibleSettings,
    witnesses,
    capturedAt,
    witnessVisits,
    visits,
    personalContext,
    transcriptCandidates,
    viewerKnowledge,
    liveSpeech,
    adviceRequested,
    advicePolicy,
    adviceRequestId,
    ambient,
  };
}

export function acceptLiveReaction(
  studio,
  {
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
    streamState = null,
    aiFeature,
  },
) {
  const {
    capturedAt,
    visits,
    audience,
    advicePolicy,
    transcriptCandidates,
    adviceRequestId,
    witnesses,
    witnessVisits,
    personalContext,
    game,
  } = context;
  studio.reactions.generated(diagnosticId, result.observation.messages.length);
  studio.inputLatency.response(diagnosticId);
  if (epoch !== studio.epoch || !studio.running) {
    return { outcome: 'stopped', result: { skipped: 'stopped' } };
  }
  studio.tokens += Number(result.usage?.total_tokens) || 0;
  if (operation.superseded) {
    if (streamState?.consumed.length) {
      studio.queue = studio.queue.filter((m) => m.diagnosticId !== diagnosticId);
    }
    if (operation.removedSource)
      studio.reactions.reject(diagnosticId, 'cleared', result.observation.messages.length);
    return { outcome: 'superseded', result: { skipped: 'superseded' } };
  }
  const visualExpiresAt = screenTimeline
    ? screenTimeline.through + VIDEO_REACTION_TTL_MS
    : capturedAt + SCREEN_REACTION_TTL_MS;
  if (
    screenTimeline &&
    !idleConversation &&
    !operation.hasSpeech &&
    studio.now() >= visualExpiresAt
  ) {
    if (streamState?.consumed.length) {
      studio.queue = studio.queue.filter((m) => m.diagnosticId !== diagnosticId);
    }
    studio.reactions.reject(diagnosticId, 'expired', result.observation.messages.length);
    studio.viewing.acknowledge(viewing);
    studio.observation = null;
    studio.knowledge.lastSeen = null;
    return { outcome: 'stale-screen', result: { skipped: 'stale-screen' } };
  }
  const observation = retainPresentReactions(result.observation, visits, studio.audience);
  const eligibleMessages = observation.messages.filter((m) =>
    audience.eligible.includes(m.personaId),
  );
  const rawAbsent = result.observation.messages.length - eligibleMessages.length;
  studio.reactions.reject(
    diagnosticId,
    'absent',
    Math.max(0, rawAbsent - (streamState?.absentCount || 0)),
  );
  if (idleConversation) {
    studio.reactions.reject(diagnosticId, 'pace', Math.max(0, eligibleMessages.length - 1));
    studio.accept(
      { ...observation, messages: eligibleMessages.slice(0, 1) },
      capturedAt,
      true,
      'live',
      {
        diagnosticId,
        responseStartedAt,
        externalIds: operation.externalIds,
        loreIds: [...operation.loreIds],
        conversationSourceIds: [...operation.conversationSourceIds],
        chatDriven: true,
        visits,
        banterAllowed: Object.fromEntries(
          Object.entries(personalContext.viewerContext).map(([id, value]) => [
            id,
            value.playfulPushback?.allowed === true,
          ]),
        ),
        advicePolicy,
        expiresAt: capturedAt + SCREEN_REACTION_TTL_MS,
        viewerContext: personalContext.viewerContext,
        speech,
      },
    );
    studio.viewing.acknowledge(viewing);
    studio.reactionRecovered();
    return { outcome: 'accepted', result: { ok: true } };
  }
  const correction = studio.correctTranscripts(
    result.observation.transcriptCorrections,
    transcriptCandidates,
  );
  let finalMessages = eligibleMessages;
  if (correction.rejected) {
    const hasIndependentVisual = Boolean(image || screenTimeline);
    const independentMessages = hasIndependentVisual
      ? eligibleMessages.filter(
          (m) => m.intent !== 'reply' && !(m.replyTo && correction.rejectedIds.has(m.replyTo)),
        )
      : [];
    if (!independentMessages.length) {
      studio.log('음성 교정의 의미가 불확실해 이 반응을 보류했습니다.');
      studio.speechInbox.acknowledge(speechBatch.ids);
      return {
        outcome: 'transcription-review',
        result: { ok: true, transcriptionNeedsReview: true },
      };
    }
    studio.log('음성 교정 제안은 보류하고 독립 화면 반응만 전달했습니다.');
    finalMessages = independentMessages;
  }
  const chatDriven = !speech.trim() && studio.viewing.sameExternalInput(viewing);
  const consumed = streamState ? [...streamState.consumed] : [];
  const remainingMessages = streamState
    ? finalMessages.filter((m) => {
        const k = `${m.personaId}\0${m.text}`;
        const idx = consumed.findIndex((c) => !c.absent && c.key === k);
        if (idx >= 0) {
          consumed.splice(idx, 1);
          return false;
        }
        return true;
      })
    : finalMessages;
  studio.accept({ ...observation, messages: remainingMessages }, capturedAt, false, 'live', {
    diagnosticId,
    responseStartedAt,
    externalIds: operation.externalIds,
    loreIds: [...operation.loreIds],
    conversationSourceIds: [...operation.conversationSourceIds],
    chatDriven,
    visits,
    banterAllowed: Object.fromEntries(
      Object.entries(personalContext.viewerContext).map(([id, value]) => [
        id,
        value.playfulPushback?.allowed === true,
      ]),
    ),
    advicePolicy,
    adviceRequestId,
    screenSourceId: screenTimeline?.sourceId,
    expiresAt: visualExpiresAt,
    viewerContext: personalContext.viewerContext,
    speech,
    streamState,
    aiFeature,
  });
  studio.recordReactionExperience({
    observation,
    result,
    speech,
    speechBatch,
    chatDriven,
    image,
    witnesses,
    capturedAt,
    witnessVisits,
    personalContext,
    game,
    diagnosticId,
    stale: studio.now() >= visualExpiresAt,
  });
}

export function recordReactionExperience(
  studio,
  {
    observation,
    result,
    speech,
    speechBatch,
    chatDriven,
    image,
    witnesses,
    capturedAt,
    witnessVisits,
    personalContext,
    game,
    diagnosticId,
    stale = false,
  },
) {
  studio.audience.observePresence(observation, witnesses, capturedAt, studio.now(), {
    visual: !!image,
    chatActivity: studio.messages.slice(-60),
  });
  const hasSound = Boolean(
    studio.sound?.events?.some(
      (e) =>
        !e.silent &&
        studio.now() - e.endedAt >= -5000 &&
        studio.now() - e.endedAt < 30000 &&
        e.witnesses.some((id) => witnesses.includes(id)),
    ),
  );
  const donations = studio.economy.reward({
    observation,
    settings: studio.settings,
    audience: studio.audience,
    hasInput: !stale && !chatDriven && (!!image || !!speech || hasSound),
    paid: false,
  });
  for (const d of donations) studio.publishMessage(donationMessage(d));
  const donated = donations.map((d) => studio.economy.data.ledger.find((e) => e.id === d.id));
  if (donated.length)
    studio.queue = studio.queue.filter((m) => {
      if (
        m.diagnosticId !== diagnosticId ||
        !donated.some((d) =>
          repeatsDonation(m, d, studio.now(), personalContext.viewerContext[m.personaId]),
        )
      )
        return true;
      studio.reactions.drop(m.diagnosticId, 'duplicate');
      return false;
    });
  let picked = [];
  if (studio.autonomy) {
    const clipSpeech = studio.speechInbox.sources(speechBatch.ids);
    const styleSourceId = speechBatch.ids.length
      ? speechBatch.ids.join(',').slice(0, 200)
      : `${studio.sessionId}:${capturedAt}`;
    try {
      studio.autonomy.observeStyleScene?.(speech, witnesses, {
        sourceId: styleSourceId,
        capturedAt,
      });
      studio.autonomy.evolve(observation.viewerChanges, speech, witnesses, {
        sourceId: styleSourceId,
        capturedAt,
      });
      picked =
        studio.clipFeatures.spectatorPicks(observation, {
          image,
          speech: speechBatch.ids.length ? clipSpeech.map((e) => e.text).join('\n') : speech,
          witnesses,
          capturedAt,
          liveSpeech: clipSpeech,
          heardByViewer: Object.fromEntries(
            Object.entries(personalContext.viewerContext).map(([id, p]) => [id, p.heardSounds]),
          ),
        }) || [];
    } catch (error) {
      studio.log(`관객 경험 저장 보류: ${error.message}`);
    }
  }
  if (
    picked.length === 0 &&
    studio.settings.autoHighlights &&
    observation.positiveMoment?.positive &&
    observation.positiveMoment.impact >= 0.8 &&
    observation.confidence >= 0.75 &&
    observation.excitement >= 0.8
  ) {
    const clipText = `${observation.positiveMoment.reason || ''} ${observation.scene || ''}`
      .normalize('NFKC')
      .toLocaleLowerCase();
    const hasBlockedWord = (studio.settings.blockedWords || []).some((w) =>
      clipText.includes(
        String(w || '')
          .normalize('NFKC')
          .toLocaleLowerCase(),
      ),
    );
    const normSig = String(observation.positiveMoment.signature || '')
      .normalize('NFKC')
      .toLocaleLowerCase()
      .replace(/[\s\p{P}\p{S}]+/gu, '');
    const signature = normSig ? `${studio.sessionId}:auto:${normSig}` : '';
    const onCooldown = studio.clips.data.some(
      (c) => c.source !== 'manual' && studio.now() - c.createdAt < 60000,
    );
    const dupSig = signature && studio.clips.data.some((c) => c.signature === signature);
    if (!hasBlockedWord && !onCooldown && !dupSig) {
      try {
        studio.clips.create({
          game: game.id === 'auto' ? observation.game : game.name,
          scene: observation.scene,
          title: observation.positiveMoment.reason,
          participants: studio.settings.personas
            .filter((p) => witnesses.includes(p.id) && !p.system)
            .map((p) => ({ id: p.id, name: p.name })),
          messages: studio.messages,
          image,
          sessionId: studio.sessionId,
          source: 'automatic-moment',
          startedAt: studio.startedAt,
          signature,
          observedAt: capturedAt,
        });
        studio.publish();
      } catch (error) {
        studio.log(`자동 핫클립 저장 보류: ${error.message}`);
      }
    }
  }
  if (
    studio.settings.category !== 'just-chatting' &&
    image &&
    result.observation.confidence >= 0.7
  ) {
    studio.knowledge.observe(
      game.id === 'auto' ? result.observation.game : game.name,
      result.observation.scene,
      capturedAt,
      game.popularity,
      witnesses,
      witnessVisits,
    );
    studio.publish();
  }
}
