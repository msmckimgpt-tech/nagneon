export type MicrophoneChoice = { deviceId: string; label: string };
import { concreteMicrophones } from './live-microphone.ts';
export { concreteMicrophones, LiveMicrophone } from './live-microphone.ts';

// Compatibility for callers of the old saved-preference API. The studio uses
// LiveMicrophone exclusively and never supplies persisted device preferences.

// Browser permission prompts cannot be aborted. Keep ownership of late streams
// even when a stop, source change or timeout has already settled this attempt.
export function acquireMicrophone({
  deviceId,
  label = '',
  signal,
  mediaDevices = navigator.mediaDevices,
  timeoutMs = 30000,
}: {
  deviceId: string;
  label?: string;
  signal: AbortSignal;
  mediaDevices?: Pick<MediaDevices, 'getUserMedia' | 'enumerateDevices'>;
  timeoutMs?: number;
}): Promise<{ stream: MediaStream; choice: MicrophoneChoice }> {
  return new Promise((resolve, reject) => {
    let settled = false,
      stream: MediaStream | undefined;
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    };
    const stop = (value?: MediaStream) => value?.getTracks().forEach((track) => track.stop());
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      stop(stream);
      reject(error);
    };
    const abort = () => fail(new DOMException('마이크 연결을 취소했습니다.', 'AbortError'));
    const timer = setTimeout(
      () =>
        fail(
          new DOMException(
            '마이크 연결 시간이 지났습니다. 권한과 장치를 확인한 뒤 다시 연결해주세요.',
            'TimeoutError',
          ),
        ),
      timeoutMs,
    );
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) {
      abort();
      return;
    }
    const baseAudio = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    };
    const openByConstraints = async (exactDeviceId?: string) =>
      mediaDevices.getUserMedia({
        audio: {
          ...baseAudio,
          ...(exactDeviceId ? { deviceId: { exact: exactDeviceId } } : {}),
        },
        video: false,
      });
    const isDeviceConstraintMiss = (error: unknown) => {
      const name = error instanceof Error ? error.name : '';
      return name === 'OverconstrainedError' || name === 'NotFoundError';
    };
    void (async () => {
      let value: MediaStream;
      if (deviceId && !['default', 'communications'].includes(deviceId)) {
        try {
          value = await openByConstraints(deviceId);
        } catch (firstError) {
          // An old permission result must not start a new request after stop or timeout.
          if (settled) return;
          if (!isDeviceConstraintMiss(firstError)) throw firstError;
          let matchedId = '';
          if (label) {
            try {
              const all = concreteMicrophones(await mediaDevices.enumerateDevices());
              const sameLabel = all.find((d) => d.label === label);
              if (sameLabel) matchedId = sameLabel.deviceId;
            } catch {}
          }
          if (settled) return;
          if (matchedId) {
            try {
              value = await openByConstraints(matchedId);
            } catch (secondError) {
              if (settled) return;
              if (!isDeviceConstraintMiss(secondError)) throw secondError;
              value = await openByConstraints();
            }
          } else {
            value = await openByConstraints();
          }
        }
      } else {
        value = await openByConstraints();
      }
      if (settled) {
        stop(value);
        return;
      }
      stream = value;
      const track = value.getAudioTracks()[0];
      if (!track || track.readyState !== 'live')
        throw new DOMException(
          '마이크 입력이 종료됐습니다. 장치를 다시 연결해주세요.',
          'NotReadableError',
        );
      const settings = track.getSettings();
      let resolved = settings.deviceId || '';
      if (!resolved || ['default', 'communications'].includes(resolved)) {
        try {
          const candidates = concreteMicrophones(await mediaDevices.enumerateDevices()).filter(
            (device) =>
              (settings.groupId && device.groupId === settings.groupId) ||
              (track.label && device.label === track.label),
          );
          if (candidates.length === 1) resolved = candidates[0].deviceId;
          else if (!resolved) resolved = 'default';
        } catch {
          if (!resolved) resolved = 'default';
        }
      }
      // After stream assignment, fail() already owns the tracks on cancellation.
      if (settled) return;
      if (track.readyState !== 'live')
        throw new DOMException('마이크가 연결 중에 분리됐습니다.', 'NotFoundError');
      settled = true;
      cleanup();
      resolve({
        stream: value,
        choice: {
          deviceId: resolved,
          label: (track.label || label || '기본 마이크').slice(0, 200),
        },
      });
    })().catch(fail);
  });
}

export function microphoneFailure(error: unknown): { message: string; retryable: boolean } {
  const name = error instanceof Error ? error.name : '';
  const messages: Record<string, string> = {
    NotAllowedError:
      '마이크 권한이 거절됐습니다. Windows와 앱의 마이크 권한을 허용한 뒤 다시 연결해주세요.',
    SecurityError: '마이크 접근이 차단됐습니다. Windows와 앱의 권한 설정을 확인해주세요.',
    NotFoundError:
      '연결 가능한 마이크를 찾지 못했습니다. 장치 연결이나 Windows 소리 입력 설정을 확인해주세요.',
    OverconstrainedError: '선택한 마이크를 사용할 수 없습니다. 연결 설정에서 장치를 확인해주세요.',
    NotReadableError:
      '마이크에서 입력을 받지 못했습니다. 다른 앱의 독점 사용이나 장치 연결을 확인해주세요.',
  };
  return {
    message:
      messages[name] || (error instanceof Error ? error.message : '마이크 연결에 실패했습니다.'),
    retryable: ![
      'AbortError',
      'TimeoutError',
      'NotAllowedError',
      'SecurityError',
    ].includes(name),
  };
}

// A user start grants at most three automatic retries across an outage burst.
// Once a mic connection stays stable, resetFailures() restores the retry budget.
export class MicrophoneRetry {
  requested = false;
  failures = 0;
  nextAt = 0;
  request() {
    this.requested = true;
    this.failures = 0;
    this.nextAt = 0;
  }
  resetFailures() {
    this.failures = 0;
    this.nextAt = 0;
  }
  stop() {
    this.requested = false;
    this.nextAt = Infinity;
  }
  ready(now = Date.now()) {
    return this.requested && now >= this.nextAt;
  }
  fail(retryable: boolean, now = Date.now()) {
    if (!this.requested) return false;
    if (!retryable || this.failures >= 3) {
      this.stop();
      return false;
    }
    this.failures++;
    this.nextAt = now + Math.min(5000, 1000 * this.failures);
    return true;
  }
}
