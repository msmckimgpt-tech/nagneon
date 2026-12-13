import { useEffect, useState } from 'react';
import { Award, Gift, X } from 'lucide-react';
import { AccessibleDialog } from './AccessibleDialog';
import { api } from './api';
import type { BroadcastRecap, Message, State } from './types';
import './donations.css';

export function DonationToast({
  messages,
  publicMode = false,
}: {
  messages: Message[];
  publicMode?: boolean;
}) {
  const [now, setNow] = useState(Date.now());
  const recent = messages
    .filter((m) => m.kind === 'donation' && m.time <= Date.now() && Date.now() - m.time < 12000)
    .slice(-2);
  const expiry = recent.length ? Math.min(...recent.map((m) => m.time + 12000)) : 0;

  useEffect(() => {
    if (!expiry) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1, expiry - Date.now()));
    return () => clearTimeout(timer);
  }, [expiry, now]);

  return (
    <div className="donation-toasts" role="status" aria-live="polite">
      {recent.map((m) => {
        const amount = m.donation?.amount || 0;
        const tier = m.donationTier || (amount >= 70 ? 3 : amount >= 30 ? 2 : 1);
        const combo = m.donationCombo || 1;
        return (
          <div className={`donation-toast tier-${tier}`} key={m.id}>
            <Gift size={22} />
            <div>
              <div className="donation-toast-head">
                <b>
                  {m.name} · {amount}P
                </b>
                {combo >= 2 && <span className="donation-combo-chip">×{combo} COMBO</span>}
              </div>
              <p>{m.text}</p>
              {publicMode && <small>AI 관객의 가상 포인트 · 실제 금전 후원이 아닙니다</small>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function SessionGoalBar({
  messages,
  goal = 150,
  now,
}: {
  messages: Message[];
  goal?: number;
  now: number;
}) {
  const donations = messages.filter((m) => m.kind === 'donation');
  const total = donations.reduce((sum, m) => sum + (m.donation?.amount || 0), 0);
  const latest = donations.at(-1);
  const activeCombo =
    latest && now - latest.time <= 180000 && (latest.donationCombo || 1) >= 2
      ? latest.donationCombo || 1
      : 0;
  const pct = Math.min(100, Math.round((total / Math.max(50, goal)) * 100));
  return (
    <div className="session-goal-bar" aria-label="세션 응원 목표">
      <div className="session-goal-head">
        <span>
          오늘의 응원 목표 · <b>{total}P</b> / {goal}P ({pct}%)
        </span>
        {activeCombo >= 2 && <span className="donation-combo-chip">×{activeCombo} 콤보</span>}
      </div>
      <div className="session-goal-track">
        <div className="session-goal-fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

type Donation = {
  id: string;
  at: number;
  amount: number;
  text: string;
  anonymous: boolean;
  donorId?: string;
  donorName: string;
  currentName: string | null;
};

function RecapCard({
  recap,
  balance,
  onOpenLounge,
  onOpenClips,
}: {
  recap: BroadcastRecap;
  balance: number;
  onOpenLounge?: () => void;
  onOpenClips?: () => void;
}) {
  const [includeAnon, setIncludeAnon] = useState(false);
  const [privateRecap, setPrivateRecap] = useState<BroadcastRecap | null>(
    recap.allMvp ? recap : null,
  );
  const [loadingAnon, setLoadingAnon] = useState(false);

  async function toggleAnon(checked: boolean) {
    setIncludeAnon(checked);
    if (checked && !privateRecap) {
      setLoadingAnon(true);
      try {
        const res = await api<{ recap: BroadcastRecap | null }>('donations', undefined, 'GET');
        if (res.recap) setPrivateRecap(res.recap);
      } finally {
        setLoadingAnon(false);
      }
    }
  }

  const mvp = includeAnon ? privateRecap?.allMvp || recap.publicMvp : recap.publicMvp;
  const mins = Math.floor(recap.durationSeconds / 60);
  const secs = recap.durationSeconds % 60;

  return (
    <div>
      <div className="lounge-row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
        <small className="muted">
          {recap.game || '방송'} · {mins}분 {secs}초 · 채팅 {recap.chatCount}개
        </small>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, width: 'auto', fontSize: 12 }}>
          <input
            type="checkbox"
            style={{ width: 'auto' }}
            checked={includeAnon}
            onChange={(e) => void toggleAnon(e.target.checked)}
          />
          익명 포함 보기 (스트리머 전용)
        </label>
      </div>
      <div className="recap-kpis">
        <div className="recap-kpi">
          <span>오늘 총 후원</span>
          <b>{recap.totalPoints}P</b>
          <small>{recap.donationCount}건</small>
        </div>
        <div className="recap-kpi">
          <span>최고 콤보</span>
          <b>×{Math.max(1, recap.maxCombo)}</b>
          <small>보유 {balance}P</small>
        </div>
        <div className="recap-kpi">
          <span>오늘의 MVP</span>
          <b style={{ fontSize: 14 }}>{mvp ? mvp.name : '공개 후원 없음'}</b>
          <small>
            {mvp ? `${mvp.total}P` : loadingAnon ? '불러오는 중…' : includeAnon ? '후원 없음' : '익명 제외 기준'}
          </small>
        </div>
      </div>
      {recap.clips.length > 0 && (
        <div className="recap-clips">
          <strong style={{ fontSize: 12.5 }}>관객이 뽑은 순간</strong>
          {recap.clips.map((c) => (
            <div className="recap-clip-item" key={c.id}>
              <b>
                {c.creatorName ? `${c.creatorName} · ` : ''}
                {c.title}
              </b>
              {c.reason && <p style={{ margin: '4px 0 0', fontSize: 12 }}>{c.reason}</p>}
            </div>
          ))}
        </div>
      )}
      {(recap.endingBeat || (recap.endingWitnessNames && recap.endingWitnessNames.length > 0)) && (
        <div className="recap-ending-note">
          {recap.endingBeat && <p>마지막 말: &ldquo;{recap.endingBeat}&rdquo;</p>}
          {recap.endingWitnessNames && recap.endingWitnessNames.length > 0 && (
            <small className="muted">
              끝까지 함께한 관객: {recap.endingWitnessNames.join(', ')}
            </small>
          )}
        </div>
      )}
      {(onOpenLounge || (onOpenClips && recap.clips.length > 0)) && (
        <div className="lounge-row">
          {onOpenLounge && (
            <button className="primary" onClick={onOpenLounge}>
              포인트 라운지 열기 ({balance}P)
            </button>
          )}
          {onOpenClips && recap.clips.length > 0 && (
            <button className="secondary" onClick={onOpenClips}>
              핫클립 보러 가기
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function BroadcastRecapModal({
  recap,
  balance,
  onClose,
  onOpenLounge,
  onOpenClips,
}: {
  recap: BroadcastRecap;
  balance: number;
  onClose: () => void;
  onOpenLounge: () => void;
  onOpenClips: () => void;
}) {
  return (
    <AccessibleDialog
      onClose={onClose}
      className="recap-dialog"
      labelledBy="recap-modal-title"
      describedBy="recap-modal-desc"
    >
      <div className="modal-header">
        <h2 id="recap-modal-title">오늘 방송 리캡</h2>
        <button className="icon" aria-label="방송 리캡 닫기" onClick={onClose}>
          <X size={20} />
        </button>
      </div>
      <p id="recap-modal-desc" className="muted" style={{ marginTop: 6 }}>
        방금 마친 방송 기록입니다.
      </p>
      <RecapCard
        recap={recap}
        balance={balance}
        onOpenLounge={onOpenLounge}
        onOpenClips={onOpenClips}
      />
    </AccessibleDialog>
  );
}

export function DonationHistory({
  onClose,
  revision,
  state,
  initialTab = 'history',
  onOpenClips,
}: {
  onClose: () => void;
  revision: string;
  state?: State;
  initialTab?: 'history' | 'lounge' | 'recap';
  onOpenClips?: () => void;
}) {
  const [segment, setSegment] = useState<'history' | 'lounge' | 'recap'>(initialTab);
  const [entries, setEntries] = useState<Donation[] | null>(null);
  const [recap, setRecap] = useState<BroadcastRecap | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [badgeViewerId, setBadgeViewerId] = useState('');
  const [badgeLabel, setBadgeLabel] = useState('분위기 메이커');
  const [stampClipId, setStampClipId] = useState('');
  const [stampLabel, setStampLabel] = useState('방장 인증');

  useEffect(() => {
    let active = true;
    setError('');
    void api<{ entries: Donation[]; recap?: BroadcastRecap | null }>('donations', undefined, 'GET')
      .then((result) => {
        if (!active) return;
        setEntries(result.entries);
        setRecap(result.recap || null);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [revision, retry]);

  const viewers =
    state?.settings.personas.filter(
      (p) => !p.system && p.id !== state.settings.managerId && state.audience.members[p.id]?.sessions > 0,
    ) || [];
  const lounge = state?.economy.lounge;
  const rules = state?.economy.rules?.lounge;
  const balance = state?.economy.balance ?? 0;

  useEffect(() => {
    if (!badgeViewerId && viewers.length > 0) setBadgeViewerId(viewers[0].id);
  }, [badgeViewerId, viewers.length]);
  useEffect(() => {
    if (!stampClipId && state?.clips?.length) setStampClipId(state.clips[0].id);
  }, [stampClipId, state?.clips?.length]);

  async function runAction(path: string, body: unknown, okMessage: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api(path, body, 'POST');
      setNotice(okMessage);
    } catch (e) {
      setError(e instanceof Error ? e.message : '요청 처리에 실패했습니다.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AccessibleDialog
      onClose={onClose}
      className="donation-history"
      labelledBy="donation-history-title"
      describedBy="donation-history-help"
    >
      <div className="modal-header">
        <h2 id="donation-history-title">
          받은 후원 · 포인트 라운지{' '}
          {state ? <small style={{ color: '#ffdc9e', fontWeight: 700 }}>보유 {balance}P</small> : null}
        </h2>
        <button className="icon" aria-label="후원 내역 닫기" onClick={onClose}>
          <X size={20} />
        </button>
      </div>
      <div className="donation-modal-tabs" role="tablist" aria-label="후원 및 포인트 메뉴">
        <button
          role="tab"
          aria-selected={segment === 'history'}
          className={segment === 'history' ? 'active' : ''}
          onClick={() => setSegment('history')}
        >
          받은 후원
        </button>
        {state && (
          <button
            role="tab"
            aria-selected={segment === 'lounge'}
            className={segment === 'lounge' ? 'active' : ''}
            onClick={() => setSegment('lounge')}
          >
            포인트 라운지 ({balance}P)
          </button>
        )}
        <button
          role="tab"
          aria-selected={segment === 'recap'}
          className={segment === 'recap' ? 'active' : ''}
          onClick={() => setSegment('recap')}
        >
          최근 리캡
        </button>
      </div>

      {error && (
        <p role="alert">
          {error} <button onClick={() => setRetry((n) => n + 1)}>다시 불러오기</button>
        </p>
      )}
      {notice && (
        <p role="status" style={{ color: 'var(--neon)' }}>
          {notice}
        </p>
      )}

      {segment === 'history' && (
        <>
          <p id="donation-history-help">
            스트리머만 보는 내역이에요. 익명으로 전한 응원의 주인공도 여기서 확인할 수 있어요. 최근 포인트 거래 300건에 포함된 후원을 보여드려요.
          </p>
          {!entries && !error && <p role="status">후원 내역을 불러오는 중이에요.</p>}
          {entries?.length === 0 && (
            <p className="muted">아직 받은 후원이 없습니다.</p>
          )}
          <div className="donation-history-list">
            {entries?.map((d) => (
              <article key={d.id}>
                <header>
                  <b>{d.donorName}</b>
                  <span>{d.amount}P</span>
                  {d.anonymous && <small>공개: 익명</small>}
                </header>
                {d.currentName && d.currentName !== d.donorName && <p>현재 닉네임: {d.currentName}</p>}
                <p>{d.text || '메시지 없이 보낸 응원'}</p>
                <footer>
                  <time dateTime={new Date(d.at).toISOString()}>
                    {new Date(d.at).toLocaleString('ko-KR')}
                  </time>
                  <small>관객 ID: {d.donorId || '이전 기록 없음'}</small>
                </footer>
              </article>
            ))}
          </div>
          <p className="field-note">공개 채팅과 오버레이에는 익명 후원자의 이름이 표시되지 않아요.</p>
        </>
      )}

      {segment === 'lounge' && state && lounge && rules && (
        <div className="lounge-section" id="donation-history-help">
          <div className="lounge-group">
            <div className="lounge-row" style={{ justifyContent: 'space-between' }}>
              <b>방송실 · 오버레이 테마</b>
              <small className="muted">보유 포인트 {balance}P</small>
            </div>
            <div className="lounge-catalog">
              {rules.themes.map((t) => {
                const owned = lounge.ownedThemes.includes(t.id);
                const active = lounge.activeTheme === t.id;
                return (
                  <div key={t.id} className={`lounge-card${active ? ' active' : ''}`}>
                    <div>
                      <b>{t.label}</b>
                      <p style={{ margin: '4px 0', fontSize: 12 }}>{t.desc}</p>
                    </div>
                    {active ? (
                      <span className="status-pill">적용 중</span>
                    ) : owned ? (
                      <button
                        className="secondary"
                        disabled={busy}
                        onClick={() =>
                          void runAction('economy/lounge/equip', { activeTheme: t.id }, `${t.label} 테마를 적용했습니다.`)
                        }
                      >
                        적용하기
                      </button>
                    ) : (
                      <button
                        className="primary"
                        disabled={busy || balance < t.cost}
                        onClick={() =>
                          void runAction(
                            'economy/lounge/buy',
                            { requestId: crypto.randomUUID(), itemKind: 'theme', itemId: t.id },
                            `${t.label} 테마를 해금하고 적용했습니다!`,
                          )
                        }
                      >
                        {t.cost}P 해금
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="lounge-group">
            <div className="lounge-row" style={{ justifyContent: 'space-between' }}>
              <b>세션 응원 목표</b>
              <div className="lounge-row">
                {[100, 150, 250, 400].map((goal) => (
                  <button
                    key={goal}
                    className={lounge.sessionGoal === goal ? 'primary' : 'secondary'}
                    disabled={busy}
                    onClick={() =>
                      void runAction(
                        'economy/lounge/equip',
                        { sessionGoal: goal },
                        `세션 응원 목표를 ${goal}P로 설정했습니다.`,
                      )
                    }
                  >
                    {goal}P
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="lounge-group">
            <b>
              <Award size={14} /> 단골 관객 감사 배지 수여 ({rules.viewerBadgeCost}P)
            </b>
            {viewers.length === 0 ? (
              <p className="field-note">먼저 방송에서 일반 관객을 만나야 배지를 수여할 수 있어요.</p>
            ) : (
              <div className="lounge-row">
                <select
                  aria-label="배지를 받을 관객"
                  style={{ width: 'auto', flex: 1 }}
                  value={badgeViewerId}
                  onChange={(e) => setBadgeViewerId(e.target.value)}
                >
                  {viewers.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="감사 배지 문구"
                  style={{ width: 'auto', flex: 1 }}
                  value={badgeLabel}
                  onChange={(e) => setBadgeLabel(e.target.value)}
                >
                  {rules.badgePresets.map((preset) => (
                    <option key={preset} value={preset}>
                      {preset}
                    </option>
                  ))}
                </select>
                <button
                  className="primary"
                  disabled={busy || !badgeViewerId || balance < rules.viewerBadgeCost}
                  onClick={() =>
                    void runAction(
                      'economy/lounge/badge',
                      { requestId: crypto.randomUUID(), personaId: badgeViewerId, label: badgeLabel },
                      `감사 배지 '${badgeLabel}'를 수여했습니다!`,
                    )
                  }
                >
                  {rules.viewerBadgeCost}P 수여
                </button>
              </div>
            )}
          </div>

          <div className="lounge-group">
            <b>핫클립 방장 인증 스탬프 ({rules.stampCost}P)</b>
            {state.clips.length === 0 ? (
              <p className="field-note">핫클립이 생기면 여기서 바로 인증 스탬프를 찍을 수 있어요.</p>
            ) : (
              <div className="lounge-row">
                <select
                  aria-label="인증할 핫클립"
                  style={{ width: 'auto', flex: 1 }}
                  value={stampClipId}
                  onChange={(e) => setStampClipId(e.target.value)}
                >
                  {state.clips.slice(0, 15).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="인증 스탬프 문구"
                  style={{ width: 'auto' }}
                  value={stampLabel}
                  onChange={(e) => setStampLabel(e.target.value)}
                >
                  {rules.stampPresets.map((preset) => (
                    <option key={preset} value={preset}>
                      {preset}
                    </option>
                  ))}
                </select>
                <button
                  className="primary"
                  disabled={busy || !stampClipId || balance < rules.stampCost}
                  onClick={() =>
                    void runAction(
                      'economy/lounge/stamp',
                      {
                        requestId: crypto.randomUUID(),
                        targetKind: 'clip',
                        targetId: stampClipId,
                        label: stampLabel,
                      },
                      `핫클립에 '${stampLabel}' 스탬프를 남겼습니다!`,
                    )
                  }
                >
                  {rules.stampCost}P 인증
                </button>
              </div>
            )}
          </div>
          <p className="field-note">
            관객의 숨겨진 성향과 관계 정보는 [관객] 탭에서 포인트를 사용해 열람할 수 있어요.
          </p>
        </div>
      )}

      {segment === 'recap' && (
        <div id="donation-history-help">
          {!recap ? (
            <p className="muted">아직 종료된 라이브 방송 리캡이 없어요. 방송을 마친 뒤 여기서 정산을 확인할 수 있어요.</p>
          ) : (
            <RecapCard
              recap={recap}
              balance={balance}
              onOpenLounge={() => setSegment('lounge')}
              onOpenClips={onOpenClips}
            />
          )}
        </div>
      )}
    </AccessibleDialog>
  );
}
