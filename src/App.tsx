import { CommunitySpace } from './CommunitySpace';
import { version as appVersion } from '../package.json';
import { RuntimeDownloads } from './RuntimeDownloads';
import { TextReactions } from './TextReactions';
import { Brand } from './Brand';
import { useChatReceipt } from './useChatReceipt';
import { ExternalChatPanel } from './ExternalChatPanel';
import { memo, useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  Activity,
  ArrowUpRight,
  AudioLines,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Gamepad2,
  LayoutDashboard,
  MessageCircle,
  Mic,
  MicOff,
  Monitor,
  Pause,
  Play,
  Radio,
  Search,
  Send,
  Settings2,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Users,
  Volume2,
  X,
} from 'lucide-react';
import { api } from './api';
import { DonationBadge } from './DonationBadge';
import { BroadcastRecapModal, DonationHistory, DonationToast, SessionGoalBar } from './Donations';
import { HotClips } from './HotClips';
import { SettingsDialog } from './SettingsDialog';
import { AudiencePanel } from './AudiencePanel';
import { Onboarding } from './Onboarding';
import './studio-layout.css';
import { SoundPanel } from './SoundPanel';
import { ObsPanel } from './ObsPanel';
import { CapturePicker } from './CapturePicker';
import { ChatDisplayToggle } from './ChatDisplayToggle';
import { ChatBriefing } from './ChatBriefing';
import { useMedia } from './useMedia';
import { MicrophoneContext, MicrophonePicker } from './MicrophoneSettings';
import { useChatFollow } from './useChatFollow';
import { useChatHistory } from './useChatHistory';
import { useStudioState } from './useStudioState';
import { compressChatMessages, viewerMicroCues, type ViewerMicroCue } from './chat-ux';
import type { Message, Settings, State } from './types';
import { createNavigationHistory, type NavigationDirection } from '../shared/navigation-history.js';
import { subscribeNavigationInputs } from '../shared/navigation-input.js';

const time = (n: number) =>
  new Date(n).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });

const ChatLine = memo(function ChatLine({
  message,
  moderate,
  managerId,
  badgeLabel,
  cue,
}: {
  message: Message;
  moderate?: (action: string, id: string) => void;
  managerId: string;
  badgeLabel?: string;
  cue?: ViewerMicroCue;
}) {
  return (
    <div className={'chat-line ' + message.kind} data-message-id={message.id}>
      <span className="chat-time">{time(message.time)}</span>
      <div>
        <strong style={{ color: message.color }}>
          {message.personaId === managerId && <Shield size={12} />} {message.name}
        </strong>
        {badgeLabel && <span className="viewer-gratitude-badge">{badgeLabel}</span>}
        {cue?.isFirstVisit && <span className="chat-micro-tag">NEW</span>}
        {cue?.priorAlias && <span className="chat-micro-tag">구 {cue.priorAlias}</span>}
        {cue?.noteWhisper && <span className="chat-note-whisper">{cue.noteWhisper}</span>}
        <DonationBadge
          donation={message.donation}
          tier={message.donationTier}
          combo={message.donationCombo}
        />
        <span className="chat-text">{message.transcription?.correction?.text || message.text}</span>
      </div>
      {moderate && (
        <button
          className="delete-message icon"
          title="메시지 삭제"
          onClick={() => moderate('delete', message.id)}
        >
          <X size={12} />
        </button>
      )}
    </div>
  );
});

function renderChatItems(
  messages: Message[],
  state: State,
  {
    publicMode,
    moderate,
    managerId,
    viewerBadges,
  }: {
    publicMode: boolean;
    moderate?: (action: string, id: string) => void;
    managerId: string;
    viewerBadges: Record<string, { label: string }>;
  },
) {
  const seenViewerIds = new Set<string>();
  return compressChatMessages(messages).map((item) => {
    if (item.kind === 'chant') {
      const namesLabel =
        item.names.length <= 2
          ? item.names.join(', ')
          : `${item.names.slice(0, 2).join(', ')} 외 ${item.names.length - 2}명`;
      return (
        <div className="chat-chant-chip" key={item.id}>
          <span className="chat-time">{time(item.time)}</span>
          <span className="chat-chant-label">{item.label}</span>
          <b>×{item.count}</b>
          {namesLabel && <small>{namesLabel}</small>}
        </div>
      );
    }
    const m = item.message;
    const cue = viewerMicroCues(m, state, { publicMode, seenViewerIds });
    return (
      <ChatLine
        key={m.id}
        message={m}
        moderate={moderate}
        managerId={managerId}
        badgeLabel={m.personaId !== 'anonymous' ? viewerBadges[m.personaId]?.label : undefined}
        cue={cue}
      />
    );
  });
}

export function App() {
  const overlay = location.pathname === '/overlay';
  const { state, connected } = useStudioState();
  const [error, setError] = useState('');
  const [dismissedServerError, setDismissedServerError] = useState('');
  useEffect(() => {
    if (!state?.lastError || state.lastError !== dismissedServerError) setDismissedServerError('');
  }, [state?.lastError]);
  const [settingsTab, setSettingsTab] = useState<'broadcast' | 'mood' | 'connection'>('broadcast');
  const composeInput = useRef<HTMLInputElement>(null);
  const [communitySection, setCommunitySection] = useState<'outside' | 'clips'>('outside');
  const [tab, setTabState] = useState('studio'),
    [draft, setDraft] = useState<Settings | null>(null),
    [modal, setModal] = useState(false),
    [captureSound, setCaptureSound] = useState<boolean | null>(null),
    [text, setText] = useState('');
  const [now, setNow] = useState(Date.now()),
    [through, setThrough] = useState(false);
  const [initialGuide, setInitialGuide] = useState<boolean | null>(null);
  const [overlayTransparency, setOverlayTransparency] = useState(0);
  const [donationsOpen, setDonationsOpen] = useState(false);
  const [donationsTab, setDonationsTab] = useState<'history' | 'lounge' | 'recap'>('history');
  const [recapModalOpen, setRecapModalOpen] = useState(false);
  const wasRunningRef = useRef(false);
  const seenRecapIdRef = useRef<string | null>(null);
  const [externalStripOpen, setExternalStripOpen] = useState(false);
  const [tabHistory] = useState(() => createNavigationHistory('studio'));

  const navigateTab = useCallback(
    (destination: string) => setTabState(tabHistory.push(destination).current),
    [tabHistory],
  );
  const moveTabHistory = useCallback(
    (direction: NavigationDirection) => setTabState(tabHistory.move(direction).current),
    [tabHistory],
  );
  const chatEnd = useRef<HTMLDivElement>(null);
  const [micIssue, setMicIssue] = useState('');
  const micSelect = useRef<HTMLSelectElement>(null);
  const media = useMedia(overlay ? null : state, setError, setMicIssue, connected);
  const subscriptionStartPending = useRef(false);
  const broadcastAfterCapture = useRef(false);

  useEffect(() => {
    if (!overlay && state?.running && subscriptionStartPending.current) {
      subscriptionStartPending.current = false;
      if (media.micChoice !== 'off') void media.startMic();
    }
  }, [overlay, state?.running, state?.sessionId]);

  useEffect(() => {
    const timer = overlay ? undefined : setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [overlay]);

  const chatFollow = useChatFollow(
    chatEnd,
    state?.messages.at(-1)?.id || '',
    state?.sessionId || '',
  );
  const chatHistory = useChatHistory(state, !overlay, chatFollow.preserve);

  useChatReceipt(
    state?.sessionId || null,
    chatHistory.messages
      .filter(
        (message) =>
          state?.settings.showStreamerMessages !== false ||
          (message.kind !== 'streamer' && message.personaId !== 'streamer'),
      )
      .slice(-100)
      .map((message) => message.id),
    !overlay && tab === 'studio' && !!state?.running,
  );

  useEffect(() => {
    if (state && initialGuide === null) setInitialGuide(state.onboarding?.status === 'new');
  }, [state, initialGuide]);

  useEffect(() => {
    if (overlay || !state) return;
    if (state.running) {
      wasRunningRef.current = true;
      return;
    }
    const recap = state.lastRecap;
    if (
      wasRunningRef.current &&
      recap &&
      recap.sessionId !== seenRecapIdRef.current &&
      (recap.durationSeconds >= 60 || recap.donationCount > 0 || recap.clips.length > 0)
    ) {
      wasRunningRef.current = false;
      seenRecapIdRef.current = recap.sessionId;
      setRecapModalOpen(true);
    } else if (!state.running) {
      wasRunningRef.current = false;
    }
  }, [overlay, state?.running, state?.lastRecap?.sessionId]);

  useEffect(() => window.backseat?.onOverlayState(setThrough), []);

  useEffect(() => {
    if (overlay) return;
    return subscribeNavigationInputs(window, window.backseat?.onNavigationHistory, moveTabHistory);
  }, [overlay, moveTabHistory]);

  const action = useCallback(async (path: string, body?: unknown, method?: string) => {
    try {
      setError('');
      return await api(path, body, method);
    } catch (e) {
      setError(e instanceof Error ? e.message : '요청 실패');
    }
  }, []);

  useEffect(() => {
    if (
      overlay ||
      !broadcastAfterCapture.current ||
      !media.soundSharing ||
      media.capturePreparing ||
      state?.running
    )
      return;
    broadcastAfterCapture.current = false;
    subscriptionStartPending.current =
      state?.nativeAudio?.mode === 'remote' &&
      state.nativeAudio.transport === 'subscription' &&
      state.nativeAudio.consent;
    void action('start').then((result) => {
      if (!result) subscriptionStartPending.current = false;
    });
  }, [overlay, media.soundSharing, media.capturePreparing, state?.running, action]);

  const moderate = useCallback(
    (actionName: string, id: string) => void action('moderate', { action: actionName, id }),
    [action],
  );

  function openSettings(tabName: 'broadcast' | 'mood' | 'connection' = 'broadcast') {
    if (!state) return;
    setSettingsTab(tabName);
    setDraft(structuredClone(state.settings));
    setModal(true);
  }

  async function screen() {
    if (media.capturePreparing) return;
    if (window.backseat) setCaptureSound(true);
    else await media.share(undefined, { systemAudio: true, picture: true });
  }

  async function openOverlay() {
    if (window.backseat) await window.backseat.openOverlay();
    else window.open('/overlay', 'backseat-overlay', 'width=420,height=700');
  }

  function submit() {
    if (!text.trim() || !state?.running) return;
    media.say(text.trim());
    setText('');
  }

  if (!state || initialGuide === null)
    return (
      <div className="loading">
        <Radio size={32} />
        <h2>방송실에 연결 중</h2>
        <p>로컬 서비스가 실행 중인지 확인해주세요.</p>
      </div>
    );

  const s = state.settings;
  const active = s.personas.filter((p) => p.enabled);
  const manager = s.personas.find((p) => p.id === s.managerId);
  const showMessage = (m: Message) =>
    s.showStreamerMessages !== false || (m.kind !== 'streamer' && m.personaId !== 'streamer');
  const shownMessages = chatHistory.messages.filter(showMessage);
  const present =
    state.running && s.mode === 'live'
      ? active.filter((p) => ['active', 'lurking'].includes(state.audience.presence[p.id]))
      : active;
  const elapsed = state.startedAt ? Math.max(0, Math.floor((now - state.startedAt) / 1000)) : 0;
  const clock = [Math.floor(elapsed / 3600), Math.floor(elapsed / 60) % 60, elapsed % 60]
    .map((v) => String(v).padStart(2, '0'))
    .join(':');

  const recentPicks = state.clips
    .filter(
      (c) => c.source === 'spectator' && (!state.sessionId || c.sessionId === state.sessionId),
    )
    .slice(0, 2);

  const obsPhase = state.obsInput?.phase;
  const extPhase = state.externalChat?.phase;

  const activeTheme = state.economy.lounge?.activeTheme || 'default';
  const sessionGoal = state.economy.lounge?.sessionGoal || 150;
  const viewerBadges = state.economy.lounge?.viewerBadges || {};
  const sessionDonationTotal = state.messages
    .filter((m) => m.kind === 'donation')
    .reduce((sum, m) => sum + (m.donation?.amount || 0), 0);

  if (overlay)
    return (
      <div
        className="overlay-shell"
        data-studio-theme={activeTheme}
        style={{ '--overlay-opacity': 1 - overlayTransparency / 100 } as CSSProperties}
      >
        {s.overlayMode === 'public' && (
          <div className="overlay-public-disclosure">
            AI 관객과 함께하는 방송 · 가상 후원 연출
            <br />
            <small>관객 수와 후원은 플랫폼의 실제 시청자·금전 후원이 아닙니다</small>
            <br />
            <small>AI 반응은 이전 장면이나 대화에 늦게 도착할 수 있습니다</small>
          </div>
        )}
        <DonationToast messages={state.messages} publicMode={s.overlayMode === 'public'} />
        <div className="overlay-grip">
          <span>
            <i className={'dot ' + (state.running ? 'green' : '')} /> NAGNEON · CHAT
          </span>
          <div className="overlay-controls" data-overlay-interactive>
            <ChatDisplayToggle shown={s.showStreamerMessages !== false} />
            {window.backseat && (
              <button
                title="클릭 통과 전환 · Ctrl+Shift+F10"
                onClick={async () => setThrough(await window.backseat!.toggleClickThrough())}
              >
                {through ? '통과 중' : '고정'}
              </button>
            )}
            <button
              title="오버레이 닫기"
              onClick={async () => {
                if (window.backseat) await window.backseat.closeOverlay();
                else window.close();
              }}
            >
              <X size={14} />
            </button>
          </div>
        </div>
        {!through && (
          <label className="overlay-opacity" data-overlay-interactive>
            투명도{' '}
            <input
              type="range"
              min={0}
              max={90}
              step={5}
              value={overlayTransparency}
              onChange={(e) => setOverlayTransparency(Number(e.target.value))}
              aria-label="오버레이 투명도"
            />
            <output>{overlayTransparency}%</output>
          </label>
        )}
        <SessionGoalBar messages={state.messages} goal={sessionGoal} now={now} />
        <div className="overlay-chat">
          {!state.running && state.messages.length === 0 && <p className="muted">방송 대기 중</p>}
          {renderChatItems(state.messages.filter(showMessage).slice(-60), state, {
            publicMode: s.overlayMode === 'public',
            managerId: s.managerId,
            viewerBadges,
          })}
          <div ref={chatEnd} />
        </div>
        {chatFollow.unread && (
          <button className="chat-jump" onClick={chatFollow.jump}>
            새 채팅 보기 ↓
          </button>
        )}
        <div className="overlay-bottom">
          {s.mode === 'rehearsal' ? 'REHEARSAL' : 'AUDIENCE'} ·{' '}
          {present.filter((p) => !p.system).length}명{!connected && ' · 연결 끊김'}
        </div>
      </div>
    );

  if (initialGuide)
    return (
      <MicrophoneContext.Provider value={media.microphone}>
        <Onboarding
          state={state}
          onDone={() => {
            setInitialGuide(false);
            navigateTab('studio');
          }}
        />
      </MicrophoneContext.Provider>
    );

  const navItems = [
    { id: 'studio', label: '방송실', icon: LayoutDashboard },
    { id: 'community', label: '에고서치', icon: Search },
    { id: 'audience', label: '관객', icon: Users },
  ];

  const pageMeta = {
    studio: {
      title: '방송실',
      desc: '화면·음성·시스템 소리 연결과 실시간 관객 채팅을 진행합니다.',
    },
    community: {
      title: '에고서치',
      desc: '바깥 커뮤니티의 내 방송 반응과 관객이 남긴 핫클립 피드백을 확인합니다.',
    },
    audience: {
      title: '관객',
      desc: '방송과 에고서치에서 만난 로컬 AI 관객과 메모를 관리합니다.',
    },
  }[tab] || { title: '방송실', desc: '' };

  return (
    <div className="app-shell" data-studio-theme={activeTheme}>
      <aside className="sidebar">
        <a className="brand" href="/">
          <Brand />
        </a>
        <span className="sidebar-label">NAGNEON</span>
        <nav aria-label="주 메뉴">
          {navItems.map((item) => (
            <button
              key={item.id}
              className={tab === item.id ? 'selected' : ''}
              onClick={() => navigateTab(item.id)}
            >
              <item.icon size={18} />
              {item.label}
              {tab === item.id && <span className="nav-indicator" />}
            </button>
          ))}
        </nav>
        <div className="sidebar-card">
          <div className="mini-icon">
            <Radio size={18} />
          </div>
          <b>{s.mode === 'live' ? 'AI 관객 연결됨' : '리허설 모드'}</b>
          <p>{state.running ? '방송 진행 중입니다.' : '대기 중 · 오버레이를 열 수 있습니다.'}</p>
          <button onClick={() => void openOverlay()}>
            오버레이 열기 <ArrowUpRight size={15} />
          </button>
        </div>
        {window.backseat && (
          <button
            className="secondary"
            title="오버레이 클릭 통과"
            onClick={async () => setThrough(await window.backseat!.toggleClickThrough())}
          >
            {through ? '클릭 통과 끄기' : '클릭 통과 켜기'}
          </button>
        )}
        <div className="sidebar-bottom">
          <button onClick={() => openSettings('broadcast')}>
            <Settings2 size={17} /> 방송 설정
          </button>
          <div className="account">
            <span className="avatar streamer">
              {Array.from(s.streamer.trim())[0]?.toUpperCase() || 'P'}
            </span>
            <div>
              <b>{s.streamer}</b>
              <small>PERSONAL STUDIO</small>
            </div>
            <span className="dot green" />
          </div>
        </div>
      </aside>

      <div className={tab === 'studio' ? 'workspace studio-workspace' : 'workspace'}>
        <header className="topbar">
          <div className="breadcrumbs">
            내 스튜디오 <ChevronRight size={13} />
            <b>{pageMeta.title}</b>
          </div>
          <div className="top-status">
            {(state.ai || !connected) && (
              <button
                className="ai-status-link"
                disabled={!connected}
                title="클릭하여 AI 호출 일시 차단/재개 전환"
                onClick={() =>
                  void action('ai/policy', { paused: !state.ai?.policy.paused }, 'PATCH')
                }
              >
                {!connected
                  ? 'AI 상태 확인 불가'
                  : state.ai?.policy.paused
                    ? 'AI 호출 차단됨 (클릭해 재개)'
                    : state.ai?.active.length
                      ? `AI ${state.ai.active.length}개 실행 중`
                      : state.ai?.policy.background
                        ? 'AI 정상 · 바깥 활동 ON'
                        : 'AI 정상 · 바깥 활동 OFF'}
              </button>
            )}
            <button
              className="text-button"
              style={{ fontSize: 12 }}
              onClick={() => openSettings('connection')}
            >
              연결 설정
            </button>
            <span className={'dot ' + (connected ? 'green' : 'red')} />
            {connected ? '연결됨' : '연결 끊김'}
            <span className="divider" />
            <span>{state.running ? 'ON AIR' : 'STANDBY'}</span>
          </div>
        </header>

        <main>
          <RuntimeDownloads state={state} activeOnly />
          <DonationToast messages={state.messages} />
          <section className="page-heading">
            <div>
              <div className="eyebrow">NAGNEON STUDIO</div>
              <h1>{pageMeta.title}</h1>
              <p>{pageMeta.desc}</p>
            </div>
            <button
              className="secondary"
              onClick={() => {
                setDonationsTab('history');
                setDonationsOpen(true);
              }}
            >
              보유 {state.economy.balance}P · 받은 후원
            </button>
            <button className="secondary" onClick={() => void openOverlay()}>
              <Clapperboard size={16} /> 오버레이 <ArrowUpRight size={15} />
            </button>
          </section>

          {state.storage.warnings.length > 0 && (
            <div className="storage-notice panel" role="status">
              <b>저장 기록을 확인해주세요</b>
              {state.storage.warnings.map((warning, i) => (
                <p key={i}>{warning}</p>
              ))}
            </div>
          )}

          {(error || (state.lastError && state.lastError !== dismissedServerError)) && (
            <div role="alert" className="alert">
              {error || state.lastError}
              <button
                className="icon"
                aria-label="알림 닫기"
                onClick={() => {
                  setError('');
                  if (state.lastError) setDismissedServerError(state.lastError);
                }}
              >
                <X size={15} />
              </button>
            </div>
          )}

          {tab === 'studio' && (
            <>
              <div className="stats-row">
                <div className="stat">
                  <span>
                    함께하는 관객 <Users size={15} />
                  </span>
                  <b>
                    {present.filter((p) => !p.system).length}
                    <small>명</small>
                  </b>
                  <em>현재 참여 관객</em>
                </div>
                <div className="stat">
                  <span>
                    채팅 메시지 <MessageCircle size={15} />
                  </span>
                  <b>
                    {state.messages.filter((m) => m.kind !== 'streamer').length}
                    <small>개</small>
                  </b>
                  <em>이번 방송 누적</em>
                </div>
                <div className="stat">
                  <span>
                    방송 시간 <Activity size={15} />
                  </span>
                  <b className="mono">{state.running ? clock : '00:00:00'}</b>
                  <em>{state.running ? '방송 진행 중' : '방송 대기 중'}</em>
                </div>
                <div className="stat">
                  <span>
                    보유 포인트 · 오늘 후원 <Sparkles size={15} />
                  </span>
                  <b>
                    {state.economy.balance}
                    <small>P</small> / +{sessionDonationTotal}
                    <small>P</small>
                  </b>
                  <em>라운지에서 테마·배지·성향 열람</em>
                </div>
              </div>

              <div className="studio-grid">
                <div className="stage-column">
                  <section className="panel stage">
                    <div className="panel-heading">
                      <div>
                        <span className={'badge ' + (state.running ? 'live' : '')}>
                          {state.running
                            ? s.mode === 'rehearsal'
                              ? 'REHEARSAL'
                              : 'LIVE'
                            : 'OFFLINE'}
                        </span>
                        <b>{s.title}</b>
                      </div>
                      <button
                        className="icon"
                        aria-label="방송 설정"
                        onClick={() => openSettings('broadcast')}
                        title="방송 설정"
                      >
                        <SlidersHorizontal size={17} />
                      </button>
                    </div>
                    <div className={'preview ' + (media.sharing ? 'has-video' : '')}>
                      <video ref={media.video} autoPlay muted playsInline />
                      {!media.sharing && (
                        <div className="preview-empty">
                          <div className="screen-icon">
                            <Monitor size={31} />
                          </div>
                          <h2>
                            {state.obsInput?.sourceId
                              ? state.obsInput.selectedScene
                              : s.category === 'just-chatting'
                                ? 'Just Chatting 대기 중'
                                : '화면 연결 대기 중'}
                          </h2>
                          <p>
                            {state.obsInput?.sourceId
                              ? '선택한 OBS 장면을 함께 보고 있어요.'
                              : s.category === 'just-chatting'
                                ? '방송을 시작하고 키보드나 마이크로 인사해보세요. 화면은 선택 사항이에요.'
                                : '화면을 연결하면 관객이 함께 봅니다.'}
                          </p>
                          <button
                            className="primary"
                            disabled={!!media.capturePreparing}
                            onClick={() => void screen()}
                          >
                            <Monitor size={16} />{' '}
                            {state.obsInput?.sourceId
                              ? '일반 화면으로 전환'
                              : s.category === 'just-chatting'
                                ? '화면 연결 (선택)'
                                : '게임 화면 연결'}
                          </button>
                          <small>직접 선택한 화면만 공유됩니다</small>
                        </div>
                      )}
                      {media.sharing && (
                        <div className="preview-caption">
                          <span className="dot green" /> 선택한 화면 미리보기{' '}
                          <button onClick={media.stopPicture}>화면 공유 중지</button>
                        </div>
                      )}
                    </div>
                    {media.capturePreparing && (
                      <div className="capture-preparation">
                        <div role="status">
                          <b>화면 연결 준비 중</b>
                          <span>
                            {media.capturePreparing === 'source'
                              ? '선택한 화면에 연결하고 있어요.'
                              : '첫 화면을 기다리고 있어요. 게임 창을 표시해주세요.'}
                            {media.sharing ? ' 준비되면 지금 화면에서 전환됩니다.' : ''}
                          </span>
                        </div>
                        <button className="secondary" onClick={media.cancelCapture}>
                          연결 취소
                        </button>
                      </div>
                    )}
                    <div className="stage-controls">
                      <div>
                        <button
                          className={media.mic ? 'control active' : 'control'}
                          title="마이크"
                          aria-label={
                            media.micPreparing
                              ? '마이크 연결 취소'
                              : media.microphone.waiting
                                ? '마이크 자동 복구 취소'
                                : media.mic
                                  ? micIssue
                                    ? '마이크 다시 연결'
                                    : '마이크 끄기'
                                  : '마이크 선택'
                          }
                          aria-description={micIssue || undefined}
                          disabled={!connected || !state.running || s.mode !== 'live'}
                          onClick={() => {
                            if (micIssue && media.mic) {
                              void media.reconnectMic();
                              return;
                            }
                            if (media.mic || media.micPreparing || media.microphone.waiting) {
                              media.stopMic();
                              return;
                            }
                            const picker = micSelect.current;
                            picker?.focus();
                            try {
                              picker?.showPicker?.();
                            } catch {
                              /* Keep keyboard focus on the selector. */
                            }
                          }}
                        >
                          {micIssue ? (
                            <MicOff size={18} color="var(--ui-status-error)" />
                          ) : (
                            <Mic size={18} />
                          )}
                          <span>
                            {media.micPreparing
                              ? '마이크 연결 중'
                              : media.mic
                                ? '마이크 켜짐'
                                : '마이크'}
                          </span>
                        </button>
                        <div className="audio-meter">
                          {Array.from({ length: 11 }, (_, i) => (
                            <i
                              key={i}
                              style={{
                                height: 6 + (i % 4) * 4,
                                background: media.level > i / 12 ? 'var(--neon)' : undefined,
                              }}
                            />
                          ))}
                        </div>
                        <MicrophonePicker
                          input={media.microphone}
                          state={state}
                          controlRef={micSelect}
                        />
                        <button
                          className={
                            media.soundSharing &&
                            !media.soundProblem &&
                            ['구독 소리 연결됨', '듣는 중'].includes(media.soundStatus)
                              ? 'control active'
                              : 'control'
                          }
                          title="게임·시스템 소리는 구독 음성 연결로 함께 공유합니다"
                          disabled={!!media.capturePreparing && !media.soundSharing}
                          onClick={() => void screen()}
                        >
                          <Volume2 size={18} />
                          <span>
                            {media.soundProblem || media.soundSharing
                              ? '게임·시스템 소리 · ' + media.soundStatus
                              : '게임·시스템 소리 연결'}
                          </span>
                        </button>
                        <button
                          className="icon"
                          aria-label="화면 선택"
                          title="화면 선택"
                          disabled={!!media.capturePreparing}
                          onClick={() => void screen()}
                        >
                          <Monitor size={18} />
                        </button>
                      </div>
                      <button
                        data-action="start"
                        className={state.running ? 'stop-button' : 'primary'}
                        disabled={!connected}
                        onClick={async () => {
                          if (state.running) {
                            subscriptionStartPending.current = false;
                            broadcastAfterCapture.current = false;
                            media.stopAll();
                            await action('stop');
                          } else {
                            if (
                              s.mode === 'live' &&
                              state.nativeAudio?.mode === 'remote' &&
                              (!state.nativeAudio.consent || state.nativeAudio.consentVersion !== 2)
                            ) {
                              openSettings('connection');
                              setError(
                                '방송 전에 마이크와 게임·시스템 소리의 전송 범위를 확인해주세요.',
                              );
                              return;
                            }
                            if (
                              s.mode === 'live' &&
                              s.category === 'gaming' &&
                              !media.soundSharing
                            ) {
                              broadcastAfterCapture.current = true;
                              await screen();
                              return;
                            }
                            subscriptionStartPending.current =
                              s.mode === 'live' &&
                              state.nativeAudio?.mode === 'remote' &&
                              state.nativeAudio.transport === 'subscription' &&
                              state.nativeAudio.consent;
                            const result = await action('start');
                            if (!result) subscriptionStartPending.current = false;
                          }
                        }}
                      >
                        {state.running ? (
                          <>
                            <Pause size={15} /> 방송 종료
                          </>
                        ) : (
                          <>
                            <Play size={15} fill="currentColor" />{' '}
                            {s.mode === 'rehearsal' ? '리허설 시작' : '방송 시작'}
                          </>
                        )}
                      </button>
                    </div>
                  </section>

                  <section className="panel external-strip" aria-label="OBS 및 외부 채팅 연결">
                    <button
                      type="button"
                      className="external-strip-toggle"
                      aria-expanded={externalStripOpen}
                      onClick={() => setExternalStripOpen((v) => !v)}
                    >
                      <span>
                        외부 연동 (OBS · 치지직 · 유튜브)
                        <span className="status-pill" style={{ marginLeft: 8 }}>
                          OBS {obsPhase === 'connected' ? '연결됨' : '대기'}
                        </span>
                        <span className="status-pill" style={{ marginLeft: 6 }}>
                          외부채팅 {extPhase === 'connected' ? '연결됨' : '대기'}
                        </span>
                      </span>
                      {externalStripOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                    </button>
                    {externalStripOpen && (
                      <div className="external-strip-body">
                        <ObsPanel state={state} onSelected={media.stopPicture} onError={setError} />
                        <ExternalChatPanel state={state} onError={setError} />
                      </div>
                    )}
                  </section>

                  {recentPicks.length > 0 && (
                    <section
                      className="panel spectator-picks-banner"
                      aria-label="관객이 뽑은 흥미 장면 피드백"
                    >
                      <div className="panel-heading">
                        <div>
                          <Sparkles size={16} />
                          <b>관객 흥미 장면 피드백 ({recentPicks.length})</b>
                        </div>
                        <button
                          className="text-button"
                          onClick={() => {
                            setCommunitySection('clips');
                            navigateTab('community');
                          }}
                        >
                          핫클립에서 보기 <ChevronRight size={14} />
                        </button>
                      </div>
                      <div className="spectator-picks-list">
                        {recentPicks.map((clip) => (
                          <button
                            key={clip.id}
                            type="button"
                            className="spectator-pick-row"
                            onClick={() => {
                              setCommunitySection('clips');
                              navigateTab('community');
                            }}
                          >
                            <b>
                              {clip.creator?.name || '관객'} · {clip.title}
                            </b>
                            <small>{clip.creator?.reason || clip.scene}</small>
                          </button>
                        ))}
                      </div>
                    </section>
                  )}

                  <section className="panel perception">
                    <div className="panel-heading">
                      <div>
                        <span className="mini-icon">
                          <Radio size={16} />
                        </span>
                        <b>방송 입력 · 상태</b>
                      </div>
                      <span className="status-pill">{state.running ? 'ON AIR' : '대기 중'}</span>
                    </div>
                    <div className="perception-body">
                      <div className="game-tile">
                        <Gamepad2 size={27} />
                      </div>
                      <div>
                        <b>
                          {s.gameId === 'auto'
                            ? state.observation?.game && state.observation.game !== '알 수 없음'
                              ? state.observation.game
                              : '자동 인식'
                            : s.games.find((g) => g.id === s.gameId)?.name || '자동 인식'}
                        </b>
                        <div className="tags" style={{ marginTop: 6 }}>
                          <span>{media.sharing ? '화면 연결됨' : '화면 미연결'}</span>
                          <span>
                            {s.adviceMode === 'on-request'
                              ? '요청 시 훈수'
                              : s.adviceMode === 'never'
                                ? '훈수 끔'
                                : '훈수 허용'}
                          </span>
                          <span>
                            {s.chatTone === 'cozy'
                              ? '순한맛'
                              : s.chatTone === 'chzzk'
                                ? '기본 치지직'
                                : '매운맛'}
                          </span>
                        </div>
                      </div>
                    </div>
                    {media.transcript && (
                      <div className="transcript">
                        <AudioLines size={15} />
                        <span>나의 목소리</span> {media.transcript}{' '}
                        {media.delivery && <small>({media.delivery} · 추정 단서)</small>}
                      </div>
                    )}
                    <SoundPanel
                      sound={state.sound}
                      enabled={media.soundSharing}
                      status={media.soundStatus}
                      problem={media.soundProblem}
                      remote={state.nativeAudio?.mode === 'remote'}
                      level={media.soundLevel}
                    />
                  </section>

                  {!state.running && (
                    <section className="panel crew">
                      <div className="panel-heading">
                        <div>
                          <Users size={16} />
                          <b>오늘의 관객</b>
                          <span className="count">{present.filter((p) => !p.system).length}</span>
                        </div>
                        <button className="text-button" onClick={() => navigateTab('audience')}>
                          모두 보기 <ChevronRight size={14} />
                        </button>
                      </div>
                      <div className="crew-list">
                        {present.slice(0, 5).map((p) => (
                          <div key={p.id}>
                            <span
                              className="avatar"
                              style={{ color: p.color, background: p.color + '19' }}
                            >
                              {p.name[0]}
                            </span>
                            <b>{p.name}</b>
                            <small>{p.id === s.managerId ? '매니저' : '관객'}</small>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}
                </div>

                <aside className="panel chat-panel">
                  <div className="panel-heading">
                    <div>
                      <MessageCircle size={17} />
                      <b>관객 채팅</b>
                      <span className="count">{present.filter((p) => !p.system).length}</span>
                    </div>
                    <ChatDisplayToggle shown={s.showStreamerMessages !== false} />
                    <button
                      className="icon"
                      aria-label="채팅 비우기"
                      title="채팅 비우기"
                      onClick={() => moderate('clear', '')}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                  <div className="chat-room-label">
                    <span className="dot green" />
                    {s.mode === 'rehearsal' ? '리허설 채팅' : s.title || '라이브 채팅'}
                    <ChatBriefing state={state} now={now} />
                  </div>
                  <SessionGoalBar messages={state.messages} goal={sessionGoal} now={now} />
                  {s.managerRules.trim() && (
                    <div className="pinned">
                      <Shield size={17} />
                      <div>
                        <b>{manager?.name || '매니저'} 매니저</b>
                        <p>{s.managerRules.slice(0, 100)}</p>
                      </div>
                    </div>
                  )}
                  <div className="chat-scroll">
                    {state.sessionId && (
                      <div className="chat-history-controls">
                        {chatHistory.hasMore ? (
                          <button
                            className="secondary"
                            disabled={chatHistory.loading}
                            onClick={() => void chatHistory.loadMore()}
                          >
                            {chatHistory.loading ? '이전 채팅 불러오는 중…' : '이전 채팅 더보기'}
                          </button>
                        ) : chatHistory.messages.length > 0 ? (
                          <p className="muted">보관된 이전 채팅을 모두 불러왔어요.</p>
                        ) : null}
                        {chatHistory.error && <p role="alert">{chatHistory.error}</p>}
                      </div>
                    )}
                    {state.running &&
                      !chatHistory.hasMore &&
                      state.previousEnding?.endingBeat &&
                      state.previousEnding.sessionId !== state.sessionId && (
                        <div className="previous-ending-divider">
                          지난 방송 ({state.previousEnding.date}) · &ldquo;
                          {state.previousEnding.endingBeat}&rdquo;
                        </div>
                      )}
                    {shownMessages.length === 0 && (
                      <div className="chat-empty">
                        <MessageCircle size={30} />
                        <b>채팅 대기 중</b>
                        <p>방송을 시작하면 채팅이 올라옵니다.</p>
                      </div>
                    )}
                    {renderChatItems(shownMessages, state, {
                      publicMode: false,
                      moderate,
                      managerId: s.managerId,
                      viewerBadges,
                    })}
                    <div ref={chatEnd} />
                  </div>
                  {(chatFollow.unread || chatHistory.pausedTail) && (
                    <button
                      className="chat-jump"
                      onClick={() => {
                        chatHistory.showLatest();
                        chatFollow.jump();
                      }}
                    >
                      새 채팅 보기 ↓
                    </button>
                  )}
                  <div className="chat-compose">
                    <div className="compose-box">
                      <TextReactions
                        disabled={!state.running}
                        onSelect={(reaction) => {
                          const input = composeInput.current,
                            start = input?.selectionStart ?? text.length,
                            end = input?.selectionEnd ?? start;
                          const next = text.slice(0, start) + reaction + text.slice(end);
                          if (next.length <= 3000) {
                            setText(next);
                            requestAnimationFrame(() => {
                              input?.focus();
                              input?.setSelectionRange(
                                start + reaction.length,
                                start + reaction.length,
                              );
                            });
                          } else {
                            setError('채팅은 3000자까지 입력할 수 있어요.');
                            input?.focus();
                          }
                        }}
                      />
                      <input
                        ref={composeInput}
                        aria-label="관객에게 말하기"
                        placeholder={
                          state.running
                            ? '관객에게 말을 걸어보세요...'
                            : '방송을 시작하면 대화할 수 있어요'
                        }
                        disabled={!state.running}
                        value={text}
                        maxLength={3000}
                        onChange={(e) => setText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit();
                        }}
                      />
                      <button
                        className="icon"
                        aria-label="보내기"
                        title="보내기"
                        disabled={!state.running || !text.trim()}
                        onClick={submit}
                      >
                        <Send size={17} />
                      </button>
                    </div>
                    <div className="compose-hint">
                      <span>
                        <Shield size={12} /> {manager?.name} 관리 중
                      </span>
                    </div>
                  </div>
                </aside>
              </div>
            </>
          )}

          {tab === 'audience' && <AudiencePanel state={state} onError={setError} />}

          {tab === 'community' && (
            <CommunitySpace
              state={state}
              onError={setError}
              section={communitySection}
              setSection={setCommunitySection}
            >
              <HotClips state={state} onError={setError} />
            </CommunitySpace>
          )}

          <footer>
            <span>
              <span className="dot green" /> 로컬 AI 관객 방송실
            </span>
            <span>
              NAGNEON · <span aria-label="앱 버전">{appVersion}</span> <span className="divider" />{' '}
              나그네온 방송실
            </span>
          </footer>
        </main>
      </div>

      {captureSound !== null && (
        <CapturePicker
          initialSound={captureSound}
          onClose={() => {
            broadcastAfterCapture.current = false;
            setCaptureSound(null);
          }}
          onSelect={(id, options) => {
            setCaptureSound(null);
            void media.share(id, options).then((ready) => {
              if (!ready) broadcastAfterCapture.current = false;
            });
          }}
        />
      )}

      {donationsOpen && (
        <DonationHistory
          state={state}
          initialTab={donationsTab}
          onClose={() => setDonationsOpen(false)}
          onOpenClips={() => {
            setDonationsOpen(false);
            setCommunitySection('clips');
            navigateTab('community');
          }}
          revision={
            (state.economy.ledger.at(-1)?.id || '') +
            s.personas.map((p) => p.id + ':' + p.name).join('|') +
            ':' +
            state.economy.balance
          }
        />
      )}

      {recapModalOpen && state.lastRecap && (
        <BroadcastRecapModal
          recap={state.lastRecap}
          balance={state.economy.balance}
          onClose={() => setRecapModalOpen(false)}
          onOpenLounge={() => {
            setRecapModalOpen(false);
            setDonationsTab('lounge');
            setDonationsOpen(true);
          }}
          onOpenClips={() => {
            setRecapModalOpen(false);
            setCommunitySection('clips');
            navigateTab('community');
          }}
        />
      )}

      {modal && draft && (
        <MicrophoneContext.Provider value={media.microphone}>
          <SettingsDialog
            state={state}
            initial={draft}
            initialTab={settingsTab}
            onClose={() => setModal(false)}
            onSaved={() => setModal(false)}
          />
        </MicrophoneContext.Provider>
      )}
    </div>
  );
}
