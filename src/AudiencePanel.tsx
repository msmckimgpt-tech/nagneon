import { useEffect, useRef, useState } from 'react';
import { Users, Trash2 } from 'lucide-react';
import { api } from './api';
import type { Persona, State } from './types';
import { presenceLabel } from './Discovery';

function ViewerCard({
  person,
  state,
  onError,
}: {
  person: Persona;
  state: State;
  onError: (text: string) => void;
}) {
  const member = state.audience.members[person.id];
  const [note, setNote] = useState(member?.note || '');
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const editVersion = useRef(0);
  const lastRemoteNote = useRef(member?.note || '');
  useEffect(() => {
    const remote = member?.note || '';
    if (remote === lastRemoteNote.current) return;
    lastRemoteNote.current = remote;
    if (!dirty) setNote(remote);
  }, [member?.note, dirty]);
  async function act(path: string, body?: unknown, method?: string) {
    onError('');
    setPending(true);
    try {
      await api(path, body, method);
      return true;
    } catch (error) {
      onError(error instanceof Error ? error.message : '관객 정보 처리 실패');
      return false;
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="panel persona-card" aria-label={`${person.name} 관객`}>
      <span className="avatar large" style={{ color: person.color, background: person.color + '19' }}>
        {person.name[0]}
      </span>
      <span className="status-pill">
        {person.id === state.settings.managerId ? '매니저' : presenceLabel(state.audience.presence[person.id])}
      </span>
      <h2>{person.name}</h2>
      {member?.aliases?.length > 0 && (
        <p className="field-note">이전 이름: {member.aliases.map((a) => a.name).join(' → ')}</p>
      )}
      <p>{person.personality || '함께 대화를 나누면 성격과 취향이 드러납니다.'}</p>
      {person.values && <p>{person.values}</p>}
      {member?.origin?.label && <span className="status-pill">{member.origin.label}</span>}
      <div className="tags">
        <span>함께한 방송 {member?.sessions || 0}회</span>
        <span>시청 {Math.floor((member?.seconds || 0) / 60)}분</span>
        {typeof member?.recognized === 'number' && <span>호명 {member.recognized}회</span>}
      </div>
      <label>
        나만의 메모
        <textarea
          aria-label={`${person.name} 메모`}
          maxLength={2000}
          value={note}
          onChange={(e) => {
            editVersion.current++;
            setNote(e.target.value);
            setDirty(true);
            setSaved(false);
          }}
          placeholder="닉네임이 바뀌어도 이 관객에게 남는 메모"
        />
      </label>
      <div className="feature-buttons">
        <button
          className="secondary"
          disabled={pending || !dirty}
          onClick={async () => {
            const version = editVersion.current;
            if (
              (await act(`audience/${person.id}/note`, { text: note }, 'PUT')) &&
              version === editVersion.current
            ) {
              setDirty(false);
              setSaved(true);
            }
          }}
        >
          메모 저장
        </button>
        <button
          className="text-button"
          disabled={pending || person.id === state.settings.managerId}
          onClick={() => void act('audience/' + person.id, undefined, 'DELETE')}
        >
          <Trash2 size={14} /> 관객 제거
        </button>
      </div>
      {saved && <small role="status">메모를 저장했습니다.</small>}
    </section>
  );
}

export function AudiencePanel({ state, onError }: { state: State; onError: (text: string) => void }) {
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const id = useRef(sessionStorage.getItem('backseat-arrival-request'));
  const viewers = state.settings.personas.filter((p) => !p.system);

  async function meet() {
    setPending(true);
    setNotice('새로운 관객이 방송을 발견하고 있어요. 이름과 취향은 첫 만남에서 정해집니다.');
    id.current ||= crypto.randomUUID();
    sessionStorage.setItem('backseat-arrival-request', id.current);
    try {
      const receipt = await api<{ status: string; error?: string }>('audience/arrive', {
        requestId: id.current,
      });
      if (receipt.status !== 'pending') {
        id.current = null;
        sessionStorage.removeItem('backseat-arrival-request');
      }
      setNotice(
        receipt.status === 'completed'
          ? '새로운 관객이 입장했습니다.'
          : receipt.error || '관객을 구성하는 중입니다.',
      );
    } catch (error) {
      setNotice(
        (error instanceof Error ? error.message : '만남을 완료하지 못했습니다.') +
          ' 다시 누르면 같은 요청의 결과를 확인합니다.',
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <section className="panel feature-body acquisition">
        <div className="panel-heading">
          <div>
            <Users size={18} />
            <b>방송에서 만난 사람들</b>
          </div>
          <span>{viewers.length}명</span>
        </div>
        <p>
          에고서치(바깥 커뮤니티)에서 내 방송을 보고 관심이 생긴 주민이 자연스럽게 들르거나, 방송 중
          바로 새로운 관객을 초대할 수 있습니다.
        </p>
        <p className="field-note">
          이름과 성향을 미리 고를 수 없어요. 함께한 대화로 취향이 달라지거나 스스로 닉네임을
          바꾸기도 합니다. 만난 관객의 성향과 유입 배경은 별도 비용 없이 바로 확인할 수 있어요.
        </p>
        <button
          className="primary"
          disabled={pending || state.autonomy?.pending || !state.running || state.settings.mode !== 'live'}
          onClick={() => void meet()}
        >
          {pending || state.autonomy?.pending
            ? '첫 만남 요청을 진행하는 중…'
            : id.current
              ? '지난 만남 결과 확인'
              : '새로운 관객 초대 (무료)'}
        </button>
        <p className="field-note">
          실제 AI 방송이 켜져 있을 때 요청할 수 있습니다. 현재 관객의 이야기가 끝나면 첫 만남을
          시작합니다.
        </p>
        {notice && <p role="status">{notice}</p>}
      </section>
      <div className="persona-grid">
        {viewers.map((p) => (
          <ViewerCard key={p.id} person={p} state={state} onError={onError} />
        ))}
      </div>
      {!viewers.length && (
        <section className="panel feature-body">
          <h2>아직 만나기 전이에요</h2>
          <p>
            방송을 시작하고 새로운 관객을 초대하거나, 에고서치에서 주민들이 관심을 가질 때까지 천천히
            방송해보세요.
          </p>
        </section>
      )}
    </>
  );
}
