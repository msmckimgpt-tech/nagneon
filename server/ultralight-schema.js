import { Observation } from './schema.js';
import { cultureAnalysisFormat } from './culture/learning.js';
import { broadcastChatSchema } from './broadcast-chat.js';

const EMPTY_POSITIVE_MOMENT = {
  positive: false,
  impact: 0,
  reason: '',
  signature: '',
  supporters: [],
  donations: [],
};

function messageSchema({ local = false, liveText = false } = {}) {
  const item = {
    type: 'object',
    additionalProperties: false,
    required: [
      'personaId',
      'text',
      'kind',
      'spoiler',
      'replyTo',
      'advice',
      'meme',
      'intent',
      'donationFollowup',
    ],
    properties: {
      personaId: {
        type: 'string',
        minLength: 1,
        maxLength: 40,
        description: '발언할 관객 ID',
      },
      text: {
        type: 'string',
        minLength: 1,
        maxLength: 240,
        description: liveText
          ? '순간 채팅 한 마디. 감탄·웃음·단답이면 그대로 끝. 질문엔 필요한 답을 유지.'
          : '관객의 발언·댓글 본문',
      },
      kind: {
        type: 'string',
        enum: ['chat', 'notice'],
        description: '일반 채팅은 chat, 매니저 운영 안내만 notice',
      },
      spoiler: {
        type: 'boolean',
        description: '미래 스토리·숨겨진 공략·스포일러 포함 여부',
      },
      replyTo: local
        ? {
            anyOf: [{ type: 'string', format: 'uuid' }, { type: 'null' }],
            description: '직접 답하는 대상 메시지/댓글 ID 또는 null',
          }
        : {
            type: ['string', 'null'],
            description: '직접 답하는 대상 메시지/댓글 ID 또는 null',
          },
      advice: {
        type: 'boolean',
        description:
          '새 게임 조작·전략·해법을 권하면 true (의문형·농담 포장 간접 힌트 포함), 감상·응원은 false',
      },
      meme: {
        type: 'boolean',
        description: '외부 문화 학습 패턴 또는 방송 내부 밈을 직접 쓰면 true, 일상 속어는 false',
      },
      intent: {
        type: 'string',
        enum: ['reaction', 'reply', 'initiative', 'moderation'],
        description: 'reaction(순간 반응), reply(질문 답변), initiative(새 화제), moderation(매니저 공지)',
      },
      donationFollowup: {
        type: 'boolean',
        description: '후원과 같은 응답에서 별도 질문에 답할 때만 true',
      },
    },
  };
  return {
    type: 'array',
    maxItems: 8,
    description: '지금 칠 채팅 목록. 할 말이 없으면 빈 배열 []',
    items: item,
  };
}

const arrivalProp = {
  anyOf: [
    { type: 'null' },
    {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'personality', 'values', 'sociability', 'expertise'],
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 30 },
        personality: { type: 'string', minLength: 1, maxLength: 1200 },
        values: { type: 'string', minLength: 1, maxLength: 1000 },
        sociability: { type: 'number', minimum: 0, maximum: 1 },
        expertise: { type: 'number', minimum: 0, maximum: 1 },
      },
    },
  ],
};

const postProp = {
  anyOf: [
    { type: 'null' },
    {
      type: 'object',
      additionalProperties: false,
      required: ['title', 'body'],
      properties: {
        title: {
          type: 'string',
          minLength: 1,
          maxLength: 100,
          description: '게시판 글 제목 (짧고 자연스럽게)',
        },
        body: {
          type: 'string',
          minLength: 1,
          maxLength: 1000,
          description: '게시판 글 본문 (음슴체·반말·존댓말 등 자기 말투)',
        },
      },
    },
  ],
};

const positiveMomentProp = {
  type: 'object',
  additionalProperties: false,
  required: ['positive', 'impact', 'reason', 'signature', 'supporters', 'donations'],
  properties: {
    positive: { type: 'boolean', description: '함께 웃거나 의미 있는 긍정 교류/사건일 때만 true' },
    impact: { type: 'number', minimum: 0, maximum: 1 },
    reason: { type: 'string', maxLength: 200 },
    signature: { type: 'string', maxLength: 160 },
    supporters: { type: 'array', maxItems: 8, items: { type: 'string', minLength: 1, maxLength: 40 } },
    donations: {
      type: 'array',
      maxItems: 2,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['personaId', 'message', 'anonymous'],
        properties: {
          personaId: { type: 'string', minLength: 1, maxLength: 40 },
          message: { type: 'string', maxLength: 200 },
          anonymous: { type: 'boolean' },
        },
      },
    },
  },
};

const clipPicksProp = {
  type: 'array',
  maxItems: 2,
  description: '관객이 남기고 싶은 인상적 순간 최대 2개 (없으면 [])',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['personaId', 'title', 'reason', 'signature', 'soundId', 'speechId'],
    properties: {
      personaId: { type: 'string', minLength: 1, maxLength: 40 },
      title: { type: 'string', minLength: 1, maxLength: 100 },
      reason: { type: 'string', minLength: 1, maxLength: 240 },
      signature: { type: 'string', minLength: 1, maxLength: 160 },
      soundId: { type: 'string', maxLength: 80 },
      speechId: { type: 'string', maxLength: 100 },
    },
  },
};

const viewerChangesProp = {
  type: 'array',
  maxItems: 2,
  description: '실제 대화를 계기로 취향이 조금 달라진 관객 최대 2명 (대부분 [])',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['personaId', 'preference', 'nickname', 'reason', 'evidence', 'sociabilityDelta'],
    properties: {
      personaId: { type: 'string', minLength: 1, maxLength: 40 },
      preference: { type: 'string', minLength: 1, maxLength: 200 },
      nickname: { type: 'string', maxLength: 30 },
      reason: { type: 'string', minLength: 1, maxLength: 200 },
      evidence: { type: 'string', minLength: 1, maxLength: 300 },
      sociabilityDelta: { type: 'number', minimum: -0.05, maximum: 0.05 },
    },
  },
};

function transcriptCorrectionsProp(local) {
  return {
    type: 'array',
    maxItems: 4,
    description: '음성 인식(transcriptCandidates)의 명백한 표기 오류 최소 교정 (확신 >=0.9만, 없으면 [])',
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['messageId', 'text', 'confidence', 'reason'],
      properties: {
        messageId: local ? { type: 'string', format: 'uuid' } : { type: 'string' },
        text: { type: 'string', minLength: 1, maxLength: 3000 },
        confidence: { type: 'number', minimum: 0, maximum: 1 },
        reason: { type: 'string', minLength: 1, maxLength: 240 },
      },
    },
  };
}

const communityVotesProp = {
  type: 'array',
  maxItems: 3,
  description: '글/클립 추천 여부 (독립 판단)',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['personaId', 'recommended'],
    properties: {
      personaId: { type: 'string', minLength: 1, maxLength: 40 },
      recommended: { type: 'boolean' },
    },
  },
};

function hasLiveMedia(args = {}) {
  return Boolean(
    args.image ||
      args.frames?.length ||
      args.screenTimeline?.frames?.length ||
      args.liveSpeech?.some((entry) => entry?.capture?.screen?.frames?.length),
  );
}

function buildSchema(properties) {
  return {
    type: 'object',
    additionalProperties: false,
    required: Object.keys(properties),
    properties,
  };
}

/**
 * 요청 성격에 맞춰 최소 필드만 요구하는 Ultralight 계약을 고른다.
 * 채팅·글쓰기 계약에서는 항상 `messages`를 첫 번째 필드로 배치해 분석 어미 전염을 막는다.
 */
export function selectUltralightContract(args = {}, { local = false } = {}) {
  if (args.cultureSource) {
    return {
      kind: 'culture',
      name: 'culture_analysis',
      sceneObserved: false,
      schema: buildSchema({ cultureAnalysis: cultureAnalysisFormat }),
      normalize: (raw) => normalizeObservation(raw, false),
    };
  }

  const specialKind = args.special?.kind;

  if (specialKind === 'audience-arrival' || specialKind === 'social-birth') {
    return {
      kind: 'arrival',
      name: 'audience_arrival',
      sceneObserved: false,
      schema: buildSchema({ arrival: arrivalProp }),
      normalize: (raw) => normalizeObservation(raw, false),
    };
  }

  if (args.connectionProbe) {
    return {
      kind: 'probe',
      name: 'connection_probe',
      sceneObserved: false,
      schema: buildSchema({ messages: messageSchema({ local }) }),
      normalize: (raw) => normalizeObservation(raw, false),
    };
  }

  if (specialKind === 'social-read') {
    return {
      kind: 'community-read',
      name: 'community_read',
      sceneObserved: false,
      schema: buildSchema({ communityVotes: communityVotesProp }),
      normalize: (raw) => normalizeObservation(raw, false),
    };
  }

  if (['social-daily', 'social-mention', 'community-review'].includes(specialKind)) {
    const creativeImages = Boolean(
      specialKind === 'social-daily' &&
        typeof args.special?.instruction === 'string' &&
        args.special.instruction.includes('창작 이미지 옵션'),
    );
    const props = {
      messages: messageSchema({ local }),
      post: postProp,
      ...(creativeImages ? { scene: { type: 'string', maxLength: 600 } } : {}),
    };
    return {
      kind: 'community-post',
      name: 'community_post',
      sceneObserved: creativeImages,
      schema: buildSchema(props),
      normalize: (raw) => normalizeObservation(raw, creativeImages),
    };
  }

  if (['social-discuss', 'gallery-comment', 'clip-comment'].includes(specialKind)) {
    const withMedia = Boolean(
      specialKind === 'clip-comment' && (args.special?.clipMedia || args.frames?.length),
    );
    const props = {
      messages: messageSchema({ local }),
      communityVotes: communityVotesProp,
      ...(withMedia
        ? {
            game: { type: 'string', maxLength: 120 },
            scene: { type: 'string', maxLength: 600 },
            confidence: { type: 'number', minimum: 0, maximum: 1 },
          }
        : {}),
    };
    return {
      kind: 'community-comment',
      name: 'community_comment',
      sceneObserved: withMedia,
      schema: buildSchema(props),
      normalize: (raw) => normalizeObservation(raw, withMedia),
    };
  }

  if (['thought', 'interview', 'contract'].includes(specialKind) || args.offStream) {
    return {
      kind: specialKind ? 'special-private' : 'offstream-reflection',
      name: specialKind ? 'special_private' : 'offstream_reflection',
      sceneObserved: false,
      schema: buildSchema({ messages: messageSchema({ local }) }),
      normalize: (raw) => normalizeObservation(raw, false),
    };
  }

  // Live broadcast paths
  const media = hasLiveMedia(args);
  const hasTranscript = Array.isArray(args.transcriptCandidates) && args.transcriptCandidates.length > 0;
  const quietCompany = args.ambient?.id === 'quiet-company' && !media && !hasTranscript;

  if (quietCompany) {
    return {
      kind: 'live-quiet',
      name: 'live_quiet',
      sceneObserved: false,
      maxOutputTokens: 1000,
      schema: broadcastChatSchema(buildSchema({ messages: messageSchema({ local, liveText: true }) }), args),
      normalize: (raw) => normalizeObservation(raw, false),
    };
  }

  const nullablePositiveMoment = { anyOf: [{ type: 'null' }, positiveMomentProp] };

  if (!media) {
    const props = {
      messages: messageSchema({ local, liveText: true }),
      ...(hasTranscript ? { transcriptCorrections: transcriptCorrectionsProp(local) } : {}),
      positiveMoment: nullablePositiveMoment,
      clipPicks: clipPicksProp,
      viewerChanges: viewerChangesProp,
    };
    return {
      kind: 'live-text',
      name: 'live_text',
      sceneObserved: false,
      maxOutputTokens: 1000,
      schema: broadcastChatSchema(buildSchema(props), args),
      normalize: (raw) => normalizeObservation(raw, false),
    };
  }

  const props = {
    messages: messageSchema({ local, liveText: true }),
    game: { type: 'string', maxLength: 120 },
    scene: { type: 'string', maxLength: 600 },
    confidence: { type: 'number', minimum: 0, maximum: 1 },
    excitement: { type: 'number', minimum: 0, maximum: 1 },
    ...(hasTranscript ? { transcriptCorrections: transcriptCorrectionsProp(local) } : {}),
    positiveMoment: nullablePositiveMoment,
    clipPicks: clipPicksProp,
    viewerChanges: viewerChangesProp,
  };
  return {
    kind: 'live-vision',
    name: 'live_vision',
    sceneObserved: true,
    maxOutputTokens: 1400,
    schema: broadcastChatSchema(buildSchema(props), args),
    normalize: (raw) => normalizeObservation(raw, true),
  };
}

/**
 * 경량 계약 응답을 내부 `Observation` 정본 스키마로 정규화한다.
 * `sceneObserved=false`일 때는 임의 고신뢰/고흥분 더미값 대신 0과 빈 문자열을 유지해
 * 후원·지식 저장의 오발동을 차단한다.
 */
export function normalizeObservation(raw, sceneObserved = true) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const hydrated = {
    cultureAnalysis: input.cultureAnalysis ?? null,
    communityVotes: input.communityVotes ?? [],
    transcriptCorrections: input.transcriptCorrections ?? [],
    arrival: input.arrival ?? null,
    viewerChanges: input.viewerChanges ?? [],
    clipPicks: input.clipPicks ?? [],
    game: input.game ?? '',
    scene: input.scene ?? '',
    confidence: Number.isFinite(input.confidence) ? input.confidence : 0,
    excitement: Number.isFinite(input.excitement) ? input.excitement : 0,
    positiveMoment: input.positiveMoment ?? structuredClone(EMPTY_POSITIVE_MOMENT),
    post: input.post ?? null,
    sceneObserved: input.sceneObserved ?? sceneObserved,
    messages: input.messages ?? [],
  };
  return Observation.parse(hydrated);
}
