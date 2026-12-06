import { useEffect, useRef, useState } from 'react';
import { ContinuousListening } from './continuous-listening';
export function useSystemSound(
  stream: MediaStream | null,
  sessionId: string | null,
  onError: (message: string) => void,
) {
  const [status, setStatus] = useState('꺼짐'),
    [level, setLevel] = useState(0),
    [problem, setProblem] = useState('');
  const error = useRef(onError);
  error.current = onError;
  useEffect(() => {
    if (!stream || !sessionId) {
      setStatus(stream ? '방송 시작 대기' : '꺼짐');
      setLevel(0);
      setProblem('');
      return;
    }
    const id = crypto.randomUUID(),
      controller = new AbortController();
    let disposed = false;
    let listener: ContinuousListening | null = null;
    let subscriptionRetries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const disconnect = () => {
      void fetch(`/api/sound/${id}`, {
        method: 'DELETE',
        headers: { 'X-Backseat-Client': 'studio' },
        keepalive: true,
      }).catch(() => {});
    };
    function dispose() {
      if (disposed) return;
      disposed = true;
      controller.abort();
      listener?.stopCapture();
      clearTimeout(timer);
      disconnect();
    }
    function fail(e: unknown) {
      if (disposed) return;
      dispose();
      setStatus('연결 오류');
      setLevel(0);
      const message = (
        e instanceof Error ? e.message : '시스템 소리를 연결하지 못했습니다.'
      ).replaceAll('마이크', '게임·시스템 소리');
      setProblem(message);
      error.current(message);
    }
    function retrySubscription(candidate: ContinuousListening, cause: unknown) {
      if (disposed || listener !== candidate) return;
      listener = null;
      candidate.stopCapture();
      const live = stream?.getAudioTracks().some((track) => track.readyState === 'live');
      if (!live || subscriptionRetries >= 3) {
        fail(cause);
        return;
      }
      subscriptionRetries++;
      const message = (
        cause instanceof Error ? cause.message : '소리 연결이 끊겼습니다.'
      ).replaceAll('마이크', '게임·시스템 소리');
      setProblem(message);
      setLevel(0);
      setStatus('다시 연결 중 · ' + subscriptionRetries + '/3');
      timer = setTimeout(
        () => {
          if (!disposed) void connectSubscription();
        },
        [1000, 2000, 5000][subscriptionRetries - 1],
      );
    }
    async function connectSubscription() {
      if (disposed) return;
      const track = stream?.getAudioTracks().find((track) => track.readyState === 'live');
      if (!track) {
        fail(Error('시스템 출력 소리 트랙이 종료됐습니다.'));
        return;
      }
      const candidate: ContinuousListening = new ContinuousListening({
        remote: true,
        inputSource: 'system-output',
        sessionId: sessionId!,
        signal: controller.signal,
        track,
        onLevel: (value) => {
          if (!disposed && listener === candidate) setLevel(value);
        },
        onTranscript: () => {},
        onError: (message) => {
          if (!disposed && listener === candidate)
            error.current(message.replaceAll('마이크', '게임·시스템 소리'));
        },
        onCaptureFailure: (cause) =>
          retrySubscription(candidate, cause || Error('소리 연결이 끊겼습니다.')),
        onStorageFailure: () => {
          if (!disposed && listener === candidate) {
            const msg =
              '게임·시스템 소리 원음 백업 저장에 일시 오류가 있었지만 실시간 청취는 계속 유지합니다.';
            setProblem(msg);
            error.current(msg);
          }
        },
      });
      listener = candidate;
      try {
        await candidate.start();
      } catch (cause) {
        retrySubscription(candidate, cause);
        return;
      }
      if (disposed || listener !== candidate) {
        candidate.stopCapture();
        return;
      }
      setProblem('');
      setStatus('구독 소리 연결됨');
    }
    const start = async () => {
      setStatus('게임·시스템 소리 연결 중');
      setProblem('');
      const res = await fetch('/api/sound/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Backseat-Client': 'studio' },
        body: JSON.stringify({ id }),
        signal: controller.signal,
      });
      const value = await res.json();
      if (!res.ok) throw Error(value.error);
      if (disposed) return;
      const soundOnly = new MediaStream(stream!.getAudioTracks());
      if (!soundOnly.getTracks().length) throw Error('시스템 출력 소리 트랙을 받지 못했습니다.');
      if (value.transport === 'subscription') {
        await connectSubscription();
        return;
      }
      throw Error('시스템 소리 인지는 구독 음성 연결에서만 사용할 수 있습니다.');
    };
    void start().catch(fail);
    return dispose;
  }, [stream, sessionId]);
  return { status, level, problem };
}
