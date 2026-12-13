import { addGenrePresets, genrePresets } from '../shared/genre-presets.js';
import { DebugPanel } from './DebugPanel';
import { StorageSettings } from './StorageSettings';
import { NativeAudioSettings } from './NativeAudioSettings';
import { ReactionDiagnostics } from './ReactionDiagnostics';
import { InputLatencyDiagnostics } from './InputLatencyDiagnostics';
import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Check, MessageSquare, Plus, Radio, SlidersHorizontal, X, type LucideIcon } from 'lucide-react';
import { api } from './api';
import { AccessibleDialog } from './AccessibleDialog';
import { ConnectionPanel } from './ConnectionPanel';
import { CrowdPresets } from './CrowdPresets';
import type { Game, Settings, State } from './types';
import './settings-dialog.css';

type TabId = 'broadcast' | 'mood' | 'connection';

const TABS: { id: TabId; label: string; Icon: LucideIcon }[] = [
  { id: 'broadcast', label: '방송', Icon: Radio },
  { id: 'mood', label: '관객·분위기', Icon: MessageSquare },
  { id: 'connection', label: '연결', Icon: SlidersHorizontal },
];

const tabId = (id: TabId) => `settings-tab-${id}`;
const panelId = (id: TabId) => `settings-panel-${id}`;

export function SettingsDialog({
  state,
  initial,
  onClose,
  onSaved,
  initialTab = 'broadcast',
}: {
  state: State;
  initialTab?: TabId;
  initial: Settings;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<Settings>(() => structuredClone(initial));
  const [blockedWordsText, setBlockedWordsText] = useState(() => initial.blockedWords.join(', '));
  const [active, setActive] = useState<TabId>(initialTab);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [knowledgeGame, setKnowledgeGame] = useState('');
  const [knowledgeNote, setKnowledgeNote] = useState('');

  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const initialFocusRef = useRef<HTMLElement | null>(null);

  const connectionLocked = state.running || state.busy;

  function update<K extends keyof Settings>(field: K, value: Settings[K]) {
    setDraft((prev) => ({ ...prev, [field]: value }));
  }
  function updateGame(index: number, patch: Partial<Game>) {
    setDraft((prev) => ({
      ...prev,
      games: prev.games.map((g, i) => (i === index ? { ...g, ...patch } : g)),
    }));
  }
  const missingGenres = genrePresets.filter(
    (game) => !draft.games.some((existing) => existing.id === game.id),
  ).length;
  function addGame() {
    setDraft((prev) => ({
      ...prev,
      games: [
        ...prev.games,
        {
          id: crypto.randomUUID(),
          name: '새 게임',
          genre: '기타',
          context: '화면에 보이는 상황을 함께 관찰하며 배운다.',
          popularity: 0.2,
        },
      ],
    }));
  }

  const managerOptions = useMemo(() => {
    const list = initial.personas.filter((p) => p.enabled).map((p) => ({ id: p.id, name: p.name }));
    if (draft.managerId && !list.some((p) => p.id === draft.managerId)) {
      const current = initial.personas.find((p) => p.id === draft.managerId);
      list.unshift({ id: draft.managerId, name: current ? current.name : '현재 매니저 (시스템)' });
    }
    return list;
  }, [initial.personas, draft.managerId]);

  async function save() {
    if (pending) return;
    setPending(true);
    setError('');
    try {
      const payload: Record<string, unknown> = { ...draft };
      delete payload.personas;
      await api('settings', payload, 'PUT');
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : '설정을 저장하지 못했어요.');
    } finally {
      setPending(false);
    }
  }

  async function connectKey() {
    if (connectionLocked || pending || !apiKey) return;
    setPending(true);
    setError('');
    try {
      await api('connection', { apiKey });
      setApiKey('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'API 키를 연결하지 못했어요.');
    } finally {
      setPending(false);
    }
  }

  function onTabKey(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (index + 1) % TABS.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (index - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = TABS.length - 1;
    if (next < 0) return;
    e.preventDefault();
    setActive(TABS[next].id);
    tabRefs.current[next]?.focus();
  }

  const describe = state.running
    ? '방송 중에도 방송·관객 설정을 바로 반영할 수 있어요. 방송 모드, AI 연결, 저장 위치는 방송 종료 후 변경할 수 있습니다.'
    : '방송실, 관객 분위기, 연결 환경을 간편하게 설정하세요.';

  function renderPanel(id: TabId) {
    switch (id) {
      case 'broadcast':
        return (
          <>
            <label className="set-field">
              방송 제목
              <input
                value={draft.title}
                maxLength={100}
                onChange={(e) => update('title', e.target.value)}
              />
            </label>
            <label className="set-field">
              스트리머 이름
              <input
                value={draft.streamer}
                maxLength={40}
                onChange={(e) => update('streamer', e.target.value)}
              />
            </label>
            <div className="set-row">
              <label className="set-field">
                방송 모드
                <select
                  value={draft.mode}
                  disabled={state.running}
                  onChange={(e) => update('mode', e.target.value as Settings['mode'])}
                >
                  <option value="rehearsal">리허설</option>
                  <option value="live">관객 연결 · ChatGPT</option>
                </select>
              </label>
              <label className="set-field">
                방송 카테고리
                <select
                  value={draft.category}
                  onChange={(e) => update('category', e.target.value as Settings['category'])}
                >
                  <option value="gaming">게임 방송</option>
                  <option value="just-chatting">Just Chatting · 화면 없이 소통</option>
                </select>
              </label>
            </div>
            <label className="set-field">
              지금 플레이하는 게임
              <select value={draft.gameId} onChange={(e) => update('gameId', e.target.value)}>
                {draft.games.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="set-field">
              오버레이 사용 방식
              <select
                value={draft.overlayMode || 'private'}
                onChange={(e) =>
                  update('overlayMode', e.target.value as Settings['overlayMode'])
                }
              >
                <option value="private">개인용 · 나만 보는 관객</option>
                <option value="public">공개용 · AI 관객 표시와 함께 방송에 공개</option>
              </select>
            </label>
            <p className="field-note">
              공개용은 방송 캡처를 허용하고 AI 관객·가상 후원 표시를 유지해요. 송출 전 OBS 미리보기에서
              확인하세요.
            </p>
            <h3>핫클립 녹화와 장면 피드백</h3>
            <label className="set-check">
              <input
                type="checkbox"
                checked={draft.clipBufferEnabled}
                onChange={(e) => update('clipBufferEnabled', e.target.checked)}
              />
              <span>
                방송 중 저부하 영상·음성 클립 버퍼 사용 (720p/24fps HW 우선)
                <small>
                  게임 성능 저하를 줄이며 최근 구간을 보관해 관객이 고른 순간을 클립으로 저장합니다.
                </small>
              </span>
            </label>
            <label className="set-check">
              <input
                type="checkbox"
                checked={draft.autoHighlights}
                onChange={(e) => update('autoHighlights', e.target.checked)}
              />
              <span>
                관객의 흥미 장면 자동 픽 허용
                <small>
                  방송 중 관객이 재미있어한 순간과 이유를 포착해 바로 피드백을 남깁니다.
                </small>
              </span>
            </label>
            <details className="panel-details">
              <summary>게임 프로필 · 사전 지식 관리 ({draft.games.length}개)</summary>
              <div className="connection-actions" style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="secondary"
                  disabled={missingGenres === 0 || draft.games.length + missingGenres > 100}
                  onClick={() =>
                    setDraft((prev) => ({ ...prev, games: addGenrePresets(prev.games) }))
                  }
                >
                  <Plus size={15} /> {missingGenres === 0 ? '장르 기본값 추가됨' : '장르 기본값 추가'}
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={draft.games.length >= 100}
                  onClick={addGame}
                >
                  <Plus size={15} /> 새 게임 추가
                </button>
              </div>
              {draft.games.map((g, i) => (
                <div className="persona-editor" key={g.id}>
                  <div className="set-row">
                    <label className="set-field">
                      게임 이름
                      <input
                        value={g.name}
                        maxLength={80}
                        onChange={(e) => updateGame(i, { name: e.target.value })}
                      />
                    </label>
                    <label className="set-field">
                      인지도 {Math.round(g.popularity * 100)}%
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={g.popularity}
                        onChange={(e) => updateGame(i, { popularity: Number(e.target.value) })}
                      />
                    </label>
                  </div>
                  <label className="set-field">
                    관찰 지침
                    <textarea
                      value={g.context}
                      maxLength={3000}
                      onChange={(e) => updateGame(i, { context: e.target.value })}
                    />
                  </label>
                </div>
              ))}
              <div style={{ marginTop: 12 }}>
                <b>관객에게 게임 지식 직접 알려주기</b>
                <div className="set-row" style={{ marginTop: 6 }}>
                  <input
                    placeholder="게임 이름"
                    value={knowledgeGame}
                    onChange={(e) => setKnowledgeGame(e.target.value)}
                    maxLength={120}
                  />
                  <input
                    placeholder="공략·스토리 메모"
                    value={knowledgeNote}
                    onChange={(e) => setKnowledgeNote(e.target.value)}
                    maxLength={3000}
                  />
                  <button
                    type="button"
                    className="secondary"
                    disabled={!knowledgeGame.trim() || !knowledgeNote.trim()}
                    onClick={async () => {
                      await api('knowledge', { name: knowledgeGame, text: knowledgeNote });
                      setKnowledgeNote('');
                    }}
                  >
                    추가
                  </button>
                </div>
                {state.knowledge.map((k) => (
                  <div
                    key={k.name}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginTop: 6,
                    }}
                  >
                    <small>
                      {k.name} · {Math.floor(k.seconds / 60)}분 · 메모 {k.notes.length}개
                    </small>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => void api('knowledge', { name: k.name }, 'DELETE')}
                    >
                      지우기
                    </button>
                  </div>
                ))}
              </div>
            </details>
          </>
        );

      case 'mood':
        return (
          <>
            <CrowdPresets
              draft={draft}
              locked={false}
              onChange={(patch) => setDraft((previous) => ({ ...previous, ...patch }))}
            />
            <div className="set-row">
              <label className="set-field">
                커뮤니티 규모와 리듬
                <select
                  value={draft.crowdStyle}
                  onChange={(e) => update('crowdStyle', e.target.value as Settings['crowdStyle'])}
                >
                  <option value="cozy">소규모 단골 방송</option>
                  <option value="lively">활발한 중규모 채팅</option>
                  <option value="stadium">대규모 응원형 채팅</option>
                </select>
              </label>
              <label className="set-field">
                채팅 말결 톤
                <select
                  value={draft.chatTone || 'spicy'}
                  onChange={(e) =>
                    update('chatTone', e.target.value as NonNullable<Settings['chatTone']>)
                  }
                >
                  <option value="spicy">매운맛 자유난장 (짧은 반말·속어·놀림)</option>
                  <option value="chzzk">기본 치지직 (자연 구어체)</option>
                  <option value="cozy">순한맛 Cozy (존댓말 비중 유지)</option>
                </select>
              </label>
            </div>
            <label className="set-field">
              음성 반응 속도
              <select
                value={draft.speechLatencyMode || 'fast'}
                onChange={(e) =>
                  update(
                    'speechLatencyMode',
                    e.target.value as NonNullable<Settings['speechLatencyMode']>,
                  )
                }
              >
                <option value="fast">빠른 반응 (300ms 침묵 감지 · 음성 키프레임 우선)</option>
                <option value="balanced">안정형 (450ms 침묵 감지 · 긴 호흡용)</option>
              </select>
            </label>
            <label className="set-field">
              초기 잠수 관객 비율 {Math.round(draft.lurkRatio * 100)}%
              <input
                type="range"
                min={0}
                max={0.9}
                step={0.05}
                value={draft.lurkRatio}
                onChange={(e) => update('lurkRatio', Number(e.target.value))}
              />
            </label>
            <label className="set-field">
              방송 안팎의 커뮤니티 규범
              <textarea
                value={draft.communityCulture}
                maxLength={2000}
                onChange={(e) => update('communityCulture', e.target.value)}
              />
            </label>
            <label className="set-check">
              <input
                type="checkbox"
                checked={draft.memesEnabled ?? true}
                onChange={(e) => update('memesEnabled', e.target.checked)}
              />
              <span>상황에 맞는 자연스러운 밈 표현 허용</span>
            </label>
            <label className="set-field">
              스트리머 성향
              <textarea
                value={draft.streamerStyle}
                maxLength={2000}
                onChange={(e) => update('streamerStyle', e.target.value)}
              />
            </label>
            <div className="set-row">
              <label className="set-field">
                훈수 정책
                <select
                  value={draft.adviceMode}
                  onChange={(e) => update('adviceMode', e.target.value as Settings['adviceMode'])}
                >
                  <option value="on-request">요청할 때만</option>
                  <option value="always">자유롭게 훈수</option>
                  <option value="never">훈수 금지</option>
                </select>
              </label>
              <label className="set-field">
                잘못된 게임 훈수 연출 {Math.round(draft.mistakenAdvice * 100)}%
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={draft.mistakenAdvice}
                  onChange={(e) => update('mistakenAdvice', Number(e.target.value))}
                />
              </label>
            </div>
            <label className="set-field">
              관심 끌기 연출 {Math.round(draft.attentionSeeking * 100)}%
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={draft.attentionSeeking}
                onChange={(e) => update('attentionSeeking', Number(e.target.value))}
              />
            </label>
            <label className="set-check">
              <input
                type="checkbox"
                checked={draft.webSearch}
                onChange={(e) => update('webSearch', e.target.checked)}
              />
              <span>훈수 요청 시 인터넷 공략 검색 허용</span>
            </label>
            <h3>매니저 · 채팅 규칙</h3>
            <div className="set-row">
              <label className="set-field">
                매니저 임명
                <select
                  value={draft.managerId}
                  onChange={(e) => update('managerId', e.target.value)}
                >
                  {managerOptions.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="set-field">
                관객별 슬로우 모드 (초)
                <input
                  type="number"
                  min={0}
                  max={60}
                  value={draft.slowModeSeconds}
                  onChange={(e) => update('slowModeSeconds', Number(e.target.value))}
                />
              </label>
            </div>
            <label className="set-field">
              한 번에 표시할 채팅 수
              <input
                type="number"
                min={1}
                max={8}
                value={draft.chatPace}
                onChange={(e) => update('chatPace', Number(e.target.value))}
              />
            </label>
            <label className="set-field">
              매니저 운영 지침
              <textarea
                value={draft.managerRules}
                maxLength={3000}
                onChange={(e) => update('managerRules', e.target.value)}
              />
            </label>
            <label className="set-field">
              금칙어 (쉼표로 구분)
              <input
                value={blockedWordsText}
                onChange={(e) => {
                  const raw = e.target.value;
                  setBlockedWordsText(raw);
                  update(
                    'blockedWords',
                    raw
                      .split(',')
                      .map((w) => w.trim())
                      .filter(Boolean),
                  );
                }}
              />
            </label>
            <label className="set-check">
              <input
                type="checkbox"
                checked={draft.spoilerGuard}
                onChange={(e) => update('spoilerGuard', e.target.checked)}
              />
              <span>스포일러 필터 사용</span>
            </label>
            <label className="set-check">
              <input
                type="checkbox"
                checked={draft.showStreamerMessages !== false}
                onChange={(e) => update('showStreamerMessages', e.target.checked)}
              />
              <span>채팅창과 오버레이에 내 발언 표시</span>
            </label>
          </>
        );

      case 'connection':
        return (
          <>
            <ConnectionPanel state={state} showNativeAudio={false} />
            {!['codex', 'ollama'].includes(state.provider.kind || '') && (
              <label className="set-field">
                OpenAI API 키 (앱 종료 시 삭제)
                <div className="inline-form">
                  <input
                    type="password"
                    autoComplete="off"
                    value={apiKey}
                    placeholder="API 키"
                    onChange={(e) => setApiKey(e.target.value)}
                  />
                  <button
                    type="button"
                    className="secondary"
                    disabled={connectionLocked || pending || !apiKey}
                    onClick={() => void connectKey()}
                  >
                    연결
                  </button>
                </div>
              </label>
            )}
            <div className="set-row">
              <label className="set-field">
                AI 반응 최소 간격 (초)
                <input
                  type="number"
                  min={5}
                  max={120}
                  value={draft.intervalSeconds}
                  onChange={(e) => update('intervalSeconds', Number(e.target.value))}
                />
              </label>
            </div>
            <h3>음성 연결 · 저부하 설정</h3>
            <NativeAudioSettings state={state} disabled={connectionLocked} />
            <label className="set-field">
              로컬 폴백 음성 인식 장치 (비구독 모드용)
              <select
                value={draft.speechDevice ?? 'gpu'}
                onChange={(e) => update('speechDevice', e.target.value as Settings['speechDevice'])}
              >
                <option value="gpu">GPU (사용 불가 시 CPU)</option>
                <option value="cpu">CPU</option>
              </select>
            </label>
            <label className="set-check">
              <input
                type="checkbox"
                checked={draft.contextualTranscription !== false}
                onChange={(e) => update('contextualTranscription', e.target.checked)}
              />
              <span>게임과 대화 맥락으로 음성 오인식 교정</span>
            </label>
            <h3>백그라운드 자율 활동 · 저장소</h3>
            <label className="set-check">
              <input
                type="checkbox"
                checked={draft.communityActivityEnabled !== false}
                onChange={(e) => update('communityActivityEnabled', e.target.checked)}
              />
              <span>
                에고서치 · 핫클립 자율 피드백 허용
                <small>
                  방송이 쉬는 동안 관객과 주민이 바깥 커뮤니티 글을 쓰고 핫클립에 댓글·추천을 남깁니다
                  (0-CPU 메타데이터 기반).
                </small>
              </span>
            </label>
            <StorageSettings locked={connectionLocked} />
            <details className="panel-details">
              <summary>진단 · 디버그 프롬프트</summary>
              <DebugPanel
                locked={connectionLocked}
                observation={state.observation}
                onSettingsSaved={onSaved}
              />
              <ReactionDiagnostics />
              <InputLatencyDiagnostics />
            </details>
          </>
        );
    }
  }

  return (
    <AccessibleDialog
      className="settings-dialog"
      labelledBy="settings-dialog-title"
      describedBy="settings-dialog-desc"
      initialFocus={initialFocusRef}
      onClose={onClose}
    >
      <header className="modal-title">
        <div>
          <h2 id="settings-dialog-title">나의 방송 설정</h2>
          <p id="settings-dialog-desc">{describe}</p>
        </div>
        <button type="button" className="icon" aria-label="방송 설정 창 닫기" onClick={onClose}>
          <X />
        </button>
      </header>

      <div role="tablist" aria-label="방송 설정 범주" className="settings-tabs">
        {TABS.map((t, i) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={tabId(t.id)}
            aria-selected={active === t.id}
            aria-controls={panelId(t.id)}
            tabIndex={active === t.id ? 0 : -1}
            ref={(el) => {
              tabRefs.current[i] = el;
              if (t.id === active) initialFocusRef.current = el;
            }}
            onClick={() => setActive(t.id)}
            onKeyDown={(e) => onTabKey(e, i)}
          >
            <t.Icon size={14} /> {t.label}
          </button>
        ))}
      </div>

      <div className="settings-body">
        {TABS.map((t) => (
          <div
            key={t.id}
            className="settings-panel"
            role="tabpanel"
            id={panelId(t.id)}
            aria-labelledby={tabId(t.id)}
            hidden={active !== t.id}
            tabIndex={0}
          >
            {renderPanel(t.id)}
          </div>
        ))}
      </div>

      {error && (
        <p role="alert" className="settings-error">
          {error}
        </p>
      )}
      <footer className="modal-footer">
        <button type="button" className="secondary" onClick={onClose}>
          취소
        </button>
        <button type="button" className="primary" disabled={pending} onClick={save}>
          <Check size={16} /> {pending ? '저장 중…' : '저장하기'}
        </button>
      </footer>
    </AccessibleDialog>
  );
}
