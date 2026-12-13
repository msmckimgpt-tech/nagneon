import { createContext, useContext, type Ref } from 'react';
import type { LiveMicrophone } from './live-microphone';
import type { State } from './types';

// Settings and the control bar share the same live owner. Mounting a dialog
// does not request media, persist preferences or restart the current input.
export const MicrophoneContext = createContext<LiveMicrophone | null>(null);

export function MicrophonePicker({
  input,
  state,
  controlRef,
}: {
  input: LiveMicrophone;
  state: State;
  controlRef?: Ref<HTMLSelectElement>;
}) {
  const compact = !!controlRef;
  const locked = state.running && state.settings.mode !== 'live';
  const value = input.waiting ? 'waiting' : input.choice;
  return (
    <select
      className={compact ? 'mic-picker' : undefined}
      ref={controlRef}
      aria-label={compact ? '방송 마이크' : '사용할 마이크'}
      disabled={locked}
      value={value}
      onChange={(event) => void input.choose(event.currentTarget.value, !state.running)}
    >
      {input.waiting && (
        <option value="waiting" disabled>
          마이크 선택
        </option>
      )}
      <option value="off">{value === 'off' ? '마이크 꺼짐' : '끄기'}</option>
      <option value="default">기본 마이크</option>
      {input.inputs.map(({ deviceId, label }, index) => {
        const repeated = label && input.inputs.some((d, i) => i !== index && d.label === label);
        return (
          <option key={deviceId} value={deviceId}>
            {label || '입력 마이크'}
            {!label || repeated ? ' ' + (index + 1) : ''}
          </option>
        );
      })}
    </select>
  );
}

export function MicrophoneSettings({ state }: { state: State }) {
  const input = useContext(MicrophoneContext);
  if (!input) return null;
  return (
    <fieldset className="provider-picker-fields" aria-label="입력 마이크">
      <legend>입력 마이크</legend>
      <label>
        사용할 마이크 <MicrophonePicker input={input} state={state} />
      </label>
      <p className="field-note">
        {state.running
          ? '선택하면 바로 전환합니다. 쓰던 마이크가 돌아오면 이번 방송에서만 다시 연결합니다.'
          : '선택한 마이크는 다음 방송에서만 켭니다. 권한을 허용하기 전에는 이름이 보이지 않을 수 있습니다.'}
      </p>
    </fieldset>
  );
}
