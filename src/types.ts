export type TutorialState = {
  version: 1;
  status: 'new' | 'active' | 'paused' | 'completed' | 'skipped';
  step: string;
  skipped: string[];
  originalMode: 'live' | 'rehearsal' | null;
  originalDisplay: boolean | null;
  arrival: null | {
    id: string;
    status: 'pending' | 'completed' | 'failed';
    personaId?: string;
    error?: string;
  };
  overlayAdjusted: boolean;
  overlayClosed: boolean;
};
import type { ClipSummary } from './HotClips';

export type GalleryPost = {
  id: string;
  title?: string;
  category?: string;
  name: string;
  text: string;
  time: number;
  kind: string;
};
export type LoungeState = {
  ownedThemes: string[];
  activeTheme: string;
  ownedChimes: string[];
  activeChime: string;
  chimeMuted: boolean;
  sessionGoal: number;
  viewerBadges: Record<string, { label: string; awardedAt: number }>;
  stamps: Record<string, { label: string; at: number }>;
};
export type EconomyRules = {
  prices?: { profile?: number; relations?: number; thought?: number; interview?: number };
  lounge?: {
    themes: { id: string; label: string; cost: number; desc: string }[];
    chimes: { id: string; label: string; cost: number; desc: string }[];
    viewerBadgeCost: number;
    badgePresets: string[];
    stampCost: number;
    stampPresets: string[];
  };
};
export type EconomyState = {
  balance: number;
  wallets: Record<
    string,
    {
      balance?: number;
      cap: number;
      nextRefillAt?: number | null;
      locked?: boolean;
      mood?: string;
      patronage?: { count: number; total: number; maxAmount: number; styleLabel: string };
    }
  >;
  ledger: {
    id: string;
    at: number;
    kind: string;
    amount: number;
    text: string;
    name?: string;
    personaId?: string;
    anonymous?: boolean;
    tier?: number;
    combo?: number;
  }[];
  lounge?: LoungeState;
  rules?: EconomyRules;
};
export type Persona = {
  id: string;
  name: string;
  color: string;
  role: 'viewer' | 'manager';
  personality?: string;
  enabled: boolean;
  sociability?: number;
  expertise?: number;
  values?: string;
  system?: boolean;
  profileUnlocked?: boolean;
  relationsUnlocked?: boolean;
};
export type Game = { id: string; name: string; genre: string; context: string; popularity: number };
export type DiscoverySettings = {
  enabled: boolean;
  arrivalSeconds: number;
  mix: { clip: number; guide: number; fan: number; discussion: number; browse: number };
};
export type Settings = {
  overlayMode: 'private' | 'public';
  speechDevice: 'gpu' | 'cpu';
  speechLatencyMode?: 'balanced' | 'fast';
  communityActivityEnabled: boolean;
  contextualTranscription: boolean;
  showStreamerMessages: boolean;
  clipBufferEnabled: boolean;
  autoHighlights: boolean;
  pointsEnabled: boolean;
  discovery: DiscoverySettings;
  title: string;
  streamer: string;
  gameId: string;
  mode: 'live' | 'rehearsal';
  category: 'gaming' | 'just-chatting';
  crowdStyle: 'cozy' | 'lively' | 'stadium';
  chatTone?: 'cozy' | 'chzzk' | 'spicy';
  lurkRatio: number;
  communityCulture: string;
  memesEnabled: boolean;
  cultureDomains: string[];
  streamerStyle: string;
  adviceMode: 'on-request' | 'always' | 'never';
  webSearch: boolean;
  mistakenAdvice: number;
  attentionSeeking: number;
  intervalSeconds: number;
  chatPace: number;
  managerId: string;
  managerRules: string;
  blockedWords: string[];
  slowModeSeconds: number;
  spoilerGuard: boolean;
  personas: Persona[];
  games: Game[];
};
export type Message = {
  historySequence?: number;
  donation?: { amount: number; anonymous: boolean };
  donationTier?: number;
  donationCombo?: number;
  transcription?: {
    source: 'microphone';
    correction?: { text: string; confidence: number; reason: string; at: number };
  };
  id: string;
  personaId: string;
  name: string;
  color: string;
  text: string;
  kind: string;
  time: number;
};
export type SoundState = {
  connected: boolean;
  busy: boolean;
  source: string;
  last: null | {
    endedAt: number;
    silent: boolean;
    volumeDb: number;
    classes: { label: string; score: number; peak: number }[];
    systemSpeech: string;
  };
};
// A stopped broadcast may retain its last ID; initial/failed starts have none.
export type BroadcastSessionState =
  { running: true; sessionId: string } | { running: false; sessionId: string | null };
export type BroadcastRecap = {
  sessionId: string;
  endedAt: number;
  durationSeconds: number;
  game: string;
  title: string;
  totalPoints: number;
  donationCount: number;
  anonymousCount: number;
  maxCombo: number;
  chatCount: number;
  publicMvp: { personaId: string; name: string; total: number } | null;
  allMvp?: { personaId: string; name: string; total: number; hasAnonymous?: boolean } | null;
  endingBeat?: string;
  endingWitnessNames?: string[];
  clips: { id: string; title: string; creatorName: string | null; reason: string }[];
};
export type PreviousEnding = {
  sessionId: string;
  date: string;
  endedAt: number;
  endingBeat: string;
  witnessCount: number;
};
export type State = BroadcastSessionState & {
  lastRecap?: BroadcastRecap | null;
  previousEnding?: PreviousEnding | null;
  microphone?: { deviceId: string; label: string };
  nativeAudio?: {
    inputEpoch?: string;
    startedAt?: number;
    mode: 'local' | 'remote';
    transport?: 'subscription' | 'api';
    stage?: 'preparing' | 'connected' | 'listening' | 'received' | 'stopped';
    consent: boolean;
    consentVersion?: 2;
    configured: boolean;
    model: string;
    active: boolean;
    error: string;
    captured?: number;
    durable?: number;
    pending?: number;
    applied?: number;
    uncertain?: number;
    expired?: number;
  };
  subscriptionSound?: {
    active: boolean;
    stage?: string;
    error: string;
    captured: number;
    durable: number;
    applied: number;
    pending: number;
  };
  social?: {
    revision: number;
    enabled: boolean;
    arrivalsEnabled: boolean;
    quarantined: boolean;
    status: string;
    blockedReason: string;
    residents: number;
    threads: number;
  } | null;
  ai?: import('./ai-types').AiState;
  runtimeComponents?: {
    preparing?: boolean;
    components: Array<{
      id: string;
      label: string;
      status: 'idle' | 'checking' | 'downloading' | 'installing' | 'ready' | 'error';
      downloadedBytes: number;
      downloadBytes: number;
      installedBytes: number;
      installBytes: number;
      error: string;
    }>;
  };
  tutorial?: TutorialState;
  debug?: { enabled: boolean; customPrompt: boolean };
  providerChoice?: {
    routing?: import('./ProviderRouting').RoutingState | null;
    config: {
      kind: 'codex' | 'openai' | 'ollama';
      model?: string;
      effort?: string;
      base?: string;
      contextSize?: number;
    };
    changing: boolean;
  };
  externalChat?: {
    chzzkCallback?: string;
    phase: string;
    error?: string;
    source: null | {
      id: string;
      platform: string;
      channelId: string;
      sessionId: string;
      startedAt: number;
    };
    messages: { id: string; platform: string; name: string; text: string; receivedAt: number }[];
  };
  obsInput?: {
    phase: string;
    scenes: string[];
    selectedScene: string;
    sourceId: string;
    error: string;
  };
  autonomy?: { pending: boolean; price: number; broadcastSeconds: number };
  ambient?: { active: null | { id: string; title: string }; quiet: boolean };
  sound?: SoundState;
  journal?: { revision: number; count: number; pinned: number; limit: number; pinLimit: number };
  onboarding?: {
    version: 1;
    status: 'new' | 'completed' | 'existing' | 'skipped';
    completedAt: number | null;
  };
  connectionProbe?: ProbeState;
  storage: { warnings: string[]; recovered: string[] };
  clips: ClipSummary[];
  economy: EconomyState;
  settings: Settings;
  culture?: {
    active: string | null;
    error: string;
    sources: {
      origin: string;
      nextAt: number;
      checkedAt: number;
      analyzedAt: number;
      error: string;
      patternCount: number;
      status: 'unavailable' | 'uncollected' | 'no-patterns' | 'stale' | 'ready';
    }[];
  };
  audience: {
    presence: Record<string, string>;
    members: Record<
      string,
      {
        sessions: number;
        seconds: number;
        note?: string;
        aliases: { name: string; at: number }[];
        recognized?: number;
        affinity?: number;
        preferences?: { text: string; reason: string; evidence: string; at: number }[];
        peers?: Record<string, number>;
        origin?: { key: string; label: string; firstSeenAt: number };
        joinedAt?: number;
      }
    >;
    lore: { id: string; text: string; createdAt?: number; expiresAt?: number | null }[];
    posts: GalleryPost[];
  };
  startedAt: number | null;
  messages: Message[];
  chatHistory?: { revision: number; hasMore: boolean };
  events: { id: string; time: number; text: string }[];
  observation: {
    game: string;
    scene: string;
    confidence: number;
    excitement: number;
    at: number;
  } | null;
  calls: number;
  tokens: number;
  busy: boolean;
  lastError: string;
  queued: number;
  knowledge: {
    name: string;
    seconds: number;
    observations: { id: string; text: string; at: number }[];
    notes: { id: string; text: string; at: number }[];
  }[];
  provider: {
    configured: boolean;
    model: string;
    effort: string;
    kind?: string;
    authMessage?: string;
    authState?: string;
    audioError?: string;
    audioConfigured?: boolean;
    transcriptionModel: string;
    localAudio?: boolean;
    localAudioDevice?: string;
    audioFallback?: boolean;
    audioPreparing?: boolean;
  };
};
export type Source = { id: string; name: string; kind?: 'screen' | 'window'; thumbnail: string };
export type AccountState = {
  status:
    | 'idle'
    | 'checking'
    | 'starting'
    | 'waiting'
    | 'connected'
    | 'failed'
    | 'cancelling'
    | 'cancelled'
    | 'expired';
  method?: 'browser' | 'device';
  url?: string;
  code?: string;
  expiresAt?: number;
  message?: string;
};
export type ProbeState = {
  status: 'untested' | 'checking' | 'ready' | 'failed' | 'cancelled';
  startedAt?: number;
  checkedAt?: number;
  latencyMs?: number;
  model?: string;
  effort?: string;
  reply?: string;
  tokens?: number;
  reason?: string;
  message?: string;
};
declare global {
  interface Window {
    backseat?: {
      storageStatus: () => Promise<{ profile: string; defaultProfile: string; isolated: boolean }>;
      changeStorage: (useDefault: boolean) => Promise<boolean>;
      appendSpeechRaw: (entry: {
        sessionId: string;
        inputEpoch: string;
        sequence: number;
        startFrame: number;
        frameCount: number;
        data: Uint8Array;
        capture?: import('./speech-flow').SpeechCapture;
      }) => Promise<{ duplicate: boolean; durableThrough: number; storageNearlyFull?: boolean }>;
      sources: () => Promise<Source[]>;
      sourcePreviews?: (type: 'screen' | 'window') => Promise<Source[]>;
      selectSource: (id: string, systemAudio?: boolean) => Promise<void>;
      openOverlay: () => Promise<void>;
      toggleClickThrough: () => Promise<boolean>;
      closeOverlay: () => Promise<void>;
      onOverlayState: (fn: (value: boolean) => void) => () => void;
      onNavigationHistory?: (fn: (direction: 'back' | 'forward') => void) => () => void;
      accountStatus: () => Promise<AccountState>;
      startAccountLogin: (method: 'browser' | 'device') => Promise<AccountState>;
      cancelAccountLogin: () => Promise<AccountState>;
      openAccountLogin: () => Promise<void>;
      onAccountState: (fn: (value: AccountState) => void) => () => void;
    };
  }
}
