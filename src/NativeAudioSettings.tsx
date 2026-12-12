import { useEffect, useState } from 'react';
import { api } from './api';
import type { State } from './types';
import { MicrophoneSettings } from './MicrophoneSettings';

export function NativeAudioSettings({ state, disabled }: { state: State; disabled: boolean }) {
  const current = state.nativeAudio;
  const [mode, setMode] = useState<'local' | 'remote'>(current?.mode || 'remote');
  const [consent, setConsent] = useState(
    (current?.transport === 'subscription' && current.consent && current.consentVersion === 2) ||
      false,
  );
  const [pending, setPending] = useState(false),
    [message, setMessage] = useState('');
  useEffect(() => {
    if (current) {
      setMode(current.mode);
      setConsent(
        current.transport === 'subscription' && current.consent && current.consentVersion === 2,
      );
    }
  }, [current?.mode, current?.consent, current?.consentVersion, current?.transport]);
  if (!current) return null;
  async function save() {
    setPending(true);
    setMessage('');
    try {
      await api('native-audio/config', {
        mode,
        transport: 'subscription',
        consent: mode === 'remote' && consent,
        consentVersion: 2,
      });
      setMessage('음성 연결 설정을 저장했습니다. 방송 시작 시 적용됩니다.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '음성 연결을 저장하지 못했습니다.');
    } finally {
      setPending(false);
    }
  }
  const stages = {
    preparing: '구독 음성 연결 준비 중',
    connected: '마이크 입력 준비 중',
    listening: '구독 음성 청취 중',
    received: '발언 접수 · 계속 청취 중',
    stopped: '마이크 꺼짐',
  };
  return (
    <>
      <MicrophoneSettings state={state} />
      <fieldset
        className="provider-picker-fields"
        disabled={disabled || pending}
        aria-label="마이크 원음 이해"
      >
        <legend>마이크 음성 연결</legend>
        <label>
          음성 전달 방식{' '}
          <select
            aria-label="음성 전달 방식"
            value={mode}
            onChange={(event) => setMode(event.target.value as typeof mode)}
          >
            <option value="remote">ChatGPT 구독 음성</option>
            <option value="local">기존 로컬 음성 인식</option>
          </select>
        </label>
        {mode === 'remote' && (
          <>
            <p>
              마이크를 미리 선택하면 방송 시작과 함께 연결합니다. 방송 중에도 마이크 목록에서
              켜고 끄거나 바꿀 수 있습니다. GPT의 답변 소리는 재생하지 않습니다.
            </p>
            <p className="field-note">
              기존 ChatGPT 구독 포함량을 사용합니다. API 키와 별도 결제는 필요하지 않습니다.
              연결이나 한도에 문제가 생기면 중지하며 유료 API 또는 로컬 음성 인식으로 자동 전환하지
              않습니다.
            </p>
            <p className="field-note">
              관객은 마이크 발언, 선택한 게임 화면, 게임·시스템 소리 속 발언을 함께 참고합니다.
              게임 방송에서는 게임·시스템 소리도 함께 연결됩니다. 다른 앱의
              알림·음악·통화도 Windows 출력 소리에 포함됩니다. 다른 창의 화면은 보내지 않습니다.
            </p>
            <label className="set-check">
              <input
                type="checkbox"
                checked={consent}
                onChange={(event) => setConsent(event.target.checked)}
              />
              <span>
                마이크의 원음·주변 발언과 Windows 출력 전체 소리가 OpenAI로 전송되고, ChatGPT 구독
                포함량을 사용함을 확인했습니다.
              </span>
            </label>
            <p className="field-note">
              마이크를 끄면 마이크 전송을 중단합니다. 방송을 종료하거나 상단 AI 상태 버튼에서 AI
              호출을 차단하면 두 소리의 전송과 관객 반영을 중단합니다. 복구용 원음은 이 PC에 임시
              보관하며 정해진 보관 주기에 따라 자동 정리됩니다. 이미 전송된 데이터는 회수할 수
              없으며 제공처의 데이터 처리 조건이 적용됩니다.
            </p>
          </>
        )}
        <button
          className="secondary"
          onClick={() => void save()}
          disabled={mode === 'remote' && !consent}
        >
          {pending ? '저장 중…' : '음성 연결 적용'}
        </button>
        <p role="status">
          {message ||
            (current.active
              ? stages[current.stage || 'listening']
              : mode === 'remote'
                ? '방송에서 마이크를 켜면 구독 연결을 확인합니다.'
                : '기존 로컬 음성 인식 사용')}
        </p>
        {!!current.pending && (
          <p className="field-note">
            확인이 끝나지 않은 원음 {current.pending}구간을 보존하고 있습니다. 조용했던 구간도
            포함될 수 있습니다. 지난 방송의 원음은 새 방송에 자동 전달하지 않습니다.
          </p>
        )}
      </fieldset>
    </>
  );
}
