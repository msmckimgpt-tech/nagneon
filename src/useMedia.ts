import { useEffect, useRef, useState } from 'react';
import { useSystemSound } from './useSystemSound';
import { useSoundAnalysisSource } from './useSoundAnalysisSource';
import { api } from './api';
import type { State } from './types';
import { useClipBuffer } from './useClipBuffer';
import { ClipUploads } from './clip-uploads';
import { SpeechOutbox, type SpeechCapture } from './speech-flow';
import { ContinuousListening } from './continuous-listening.ts';
import { TemporalFrames } from './temporal-frames';
import { startTemporalCapture } from './temporal-capture';
import { prepareCapture, releaseCapture, type CapturePhase } from './capture-preparation';
import { LiveMicrophone } from './microphone-device';

export function useMedia(
  state: State | null,
  onError: (s: string) => void,
  onMicIssue?: (s: string) => void,
  connected = true,
) {
  const video = useRef<HTMLVideoElement>(null),
    screenStream = useRef<MediaStream | null>(null),
    micStream = useRef<MediaStream | null>(null);
  const captureVideo = useRef<HTMLVideoElement | null>(null),
    wasRunning = useRef(false),
    captureEpoch = useRef(0);
  const temporal = useRef(new TemporalFrames());
  const [captureRevision, setCaptureRevision] = useState(0);
  const [sharing, setSharing] = useState(false),
    [, refreshMic] = useState(0),
    [level, setLevel] = useState(0),
    [transcript, setTranscript] = useState(''),
    [delivery, setDelivery] = useState('');
  const micIssue = useRef(onMicIssue),
    connectedRef = useRef(connected);
  micIssue.current = onMicIssue;
  connectedRef.current = connected;
  const stoppedSession = useRef<string | null>(null),
    lastSession = useRef<string | null>(null);
  const input = useRef<LiveMicrophone | null>(null);
  if (!input.current)
    input.current = new LiveMicrophone({
      get devices() {
        return navigator.mediaDevices;
      },
      session: microphoneSession,
      prepare: prepareMic,
      listen: listenMic,
      release: releaseMic,
      issue: reportMic,
      change: () => refreshMic((revision) => revision + 1),
    });
  const microphone = input.current;
  const capturePreparation = useRef<AbortController | null>(null),
    [capturePreparing, setCapturePreparing] = useState<CapturePhase | null>(null);
  const listening = useRef<ContinuousListening | null>(null);
  const priorListeningDrain = useRef<Promise<void>>(Promise.resolve());
  const stateRef = useRef(state);
  stateRef.current = state;
  const pendingSpeech = useRef(new SpeechOutbox());
  const wake = useRef<() => void>(() => {});
  const clipUploads = useRef<ClipUploads | null>(null);
  const errorRef = useRef(onError);
  errorRef.current = onError;
  const [outputStream, setOutputStream] = useState<MediaStream | null>(null),
    [picture, setPicture] = useState(true);
  const pictureRef = useRef(true);
  const analysisStream = useSoundAnalysisSource(outputStream, (message) =>
    errorRef.current(message),
  );
  // Analysis owns audio-only clones. Model/decoder failures must not stop the
  // original system tracks or the independent hotclip recorder.
  const sound = useSystemSound(
    analysisStream,
    state?.running && state.settings.mode === 'live' ? state.sessionId : null,
    (message) =>
      errorRef.current(message + ' 소리 분석을 확인해주세요. 클립 녹음 연결은 별도로 유지합니다.'),
  );
  const clipRuntimeReady =
    !state?.runtimeComponents ||
    state.runtimeComponents.components.find((c) => c.id === 'audio')?.status === 'ready';
  const clips = useClipBuffer(
    picture ? screenStream.current : null,
    micStream.current,
    !!state?.running && !!state?.settings.clipBufferEnabled && clipRuntimeReady,
    state?.sessionId || null,
    outputStream,
    (message) => errorRef.current(message),
  );
  // Settings can enable clipping after an existing screen connection. Prepare
  // its decoder before buffering/uploading, including that entry point.
  const clipHasSource = !!screenStream.current || !!micStream.current || !!outputStream;
  useEffect(() => {
    if (!state?.running || !state.settings.clipBufferEnabled || !clipHasSource || clipRuntimeReady)
      return;
    const controller = new AbortController();
    void fetch('/api/runtime/prepare', {
      method: 'POST',
      headers: { 'X-Backseat-Client': 'studio', 'Content-Type': 'application/json' },
      body: JSON.stringify({ feature: 'clips' }),
      signal: controller.signal,
    })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw Error(result.error || '클립 구성 준비 실패');
      })
      .catch((error) => {
        if (!controller.signal.aborted) errorRef.current(error.message);
      });
    return () => controller.abort();
  }, [
    state?.running,
    state?.sessionId,
    state?.settings.clipBufferEnabled,
    clipHasSource,
    clipRuntimeReady,
  ]);
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const syncVisibility = () => {
      const v = video.current;
      if (!v || !pictureRef.current || !screenStream.current) return;
      if (document.hidden) {
        v.pause();
      } else {
        if (v.srcObject !== screenStream.current) v.srcObject = screenStream.current;
        void v.play().catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', syncVisibility);
    return () => document.removeEventListener('visibilitychange', syncVisibility);
  }, []);
  useEffect(() => {
    const v = video.current;
    const hidden = typeof document !== 'undefined' && document.hidden;
    if (v && pictureRef.current && screenStream.current && !hidden) {
      if (v.srcObject !== screenStream.current) v.srcObject = screenStream.current;
      if (v.paused) void v.play().catch(() => {});
    }
  });
  function endFrames() {
    const { sessionId, sourceId } = temporal.current;
    temporal.current.reset();
    if (sessionId && sourceId)
      void api('viewing-end', { sessionId, sourceId }).catch(() => {
        if (stateRef.current?.running)
          errorRef.current(
            '이전 화면의 반응 중단을 확인하지 못했습니다. 연결 상태를 확인해주세요.',
          );
      });
  }
  function stopSound() {
    if (!pictureRef.current) {
      stopScreen();
      return;
    }
    cancelCapture();
    clipUploads.current?.dispose();
    screenStream.current?.getAudioTracks().forEach((t) => t.stop());
    setOutputStream(null);
  }
  function cancelCapture() {
    captureEpoch.current++;
    capturePreparation.current?.abort();
    capturePreparation.current = null;
    setCapturePreparing(null);
  }
  function stopScreen() {
    cancelCapture();
    endFrames();
    clipUploads.current?.dispose();
    screenStream.current?.getTracks().forEach((t) => t.stop());
    screenStream.current = null;
    setOutputStream(null);
    setSharing(false);
    if (video.current) video.current.srcObject = null;
    if (captureVideo.current) {
      captureVideo.current.pause();
      captureVideo.current.srcObject = null;
    }
    captureVideo.current = null;
  }
  function stopPicture() {
    endFrames();
    clipUploads.current?.dispose();
    pictureRef.current = false;
    setPicture(false);
    setSharing(false);
    if (video.current) video.current.srcObject = null;
    if (captureVideo.current) {
      captureVideo.current.pause();
      captureVideo.current.srcObject = null;
    }
    captureVideo.current = null;
  }
  function microphoneSession() {
    const current = stateRef.current;
    if (
      !connectedRef.current ||
      !current?.running ||
      !current.sessionId ||
      current.settings.mode !== 'live' ||
      current.sessionId === stoppedSession.current
    )
      return null;
    const native = current.nativeAudio;
    if (
      native?.mode === 'remote' &&
      (!native.consent ||
        native.consentVersion !== 2 ||
        !native.configured ||
        current.ai?.policy.paused ||
        current.ai?.policy.features['native-audio'] === false)
    )
      return null;
    return JSON.stringify([current.sessionId, native?.mode, native?.transport]);
  }

  // The device owner never touches the screen or system-sound streams. Finish
  // already accepted speech in order, even across a manual device switch.
  function releaseMic() {
    if (micStream.current) clipUploads.current?.dispose();
    const listener = listening.current;
    listening.current = null;
    if (listener) {
      listener.stopCapture();
      priorListeningDrain.current = Promise.all([
        priorListeningDrain.current,
        listener.drained,
      ]).then(() => {});
    }
    micStream.current = null;
    setLevel(0);
    setTranscript('');
    setDelivery('');
  }

  async function prepareMic(signal: AbortSignal) {
    const response = await fetch('/api/audio/prepare', {
      method: 'POST',
      headers: { 'X-Backseat-Client': 'studio' },
      signal,
    });
    const prepared = await response.json();
    if (!response.ok) throw Error(prepared.error || '음성 인식기를 준비하지 못했습니다.');
    const native = stateRef.current?.nativeAudio;
    if (native && (native.mode === 'remote') !== (prepared.nativeAudio === true))
      throw Error('음성 전달 방식이 변경됐습니다.');
    return prepared.nativeAudio === true;
  }

  async function listenMic(
    stream: MediaStream,
    remote: boolean,
    signal: AbortSignal,
    current: () => boolean,
    failed: (error: Error) => void,
  ) {
    const s = stateRef.current!;
    const speechSessionId = s.sessionId,
      deliveryGate = priorListeningDrain.current;
    if (!speechSessionId || !current()) throw Error('진행 중인 방송이 없습니다.');
    const listener = new ContinuousListening({
      sessionId: speechSessionId,
      remote,
      signal,
      track: stream.getAudioTracks()[0],
      speechLatencyMode: s.settings.speechLatencyMode || 'fast',
      onLevel: (value) => {
        if (current()) setLevel(value);
      },
      attachScreen: (capture) => {
        capture.screen = temporal.current.speechWindow(capture.startedAt, capture.endedAt);
      },
      onTranscript: (text, capture, cues) => {
        void deliveryGate.then(() => {
          if (
            stateRef.current?.running &&
            stateRef.current.sessionId === speechSessionId &&
            stoppedSession.current !== speechSessionId
          ) {
            if (current()) {
              setTranscript(text);
              setDelivery(cues?.delivery || '');
            }
            say(text, 'microphone', capture);
          }
        });
      },
      onError: (message) => {
        if (current()) microphone.report(message);
      },
      onStorageFailure: () => {
        if (current())
          errorRef.current(
            '원음 복구 파일 저장에 일시 오류가 있었습니다. 저장 상태를 확인해주세요.',
          );
      },
      onCaptureFailure: (error) => failed(error || new Error('마이크 연속 입력이 끊겼습니다.')),
    });
    listening.current = listener;
    await listener.start();
    if (!current()) {
      listener.stopCapture();
      return;
    }
    micStream.current = stream;
  }

  function reportMic(message: string) {
    if (micIssue.current) micIssue.current(message);
    else if (message) errorRef.current(message);
  }
  function stopMic() {
    microphone.stop();
  }
  function startMic() {
    return microphone.start();
  }
  function stopAll() {
    stoppedSession.current = stateRef.current?.sessionId || null;
    stopScreen();
    stopMic();
    priorListeningDrain.current = Promise.resolve();
    if (pendingSpeech.current.items.some((item) => item.source === 'microphone'))
      errorRef.current('방송 종료 전에 전달되지 않은 음성 발언이 있어 이 PC에 임시 보관했습니다.');
    pendingSpeech.current.clear();
  }
  async function share(sourceId?: string, options = { systemAudio: false, picture: true }) {
    if (capturePreparation.current) return;
    const ticket = ++captureEpoch.current,
      preparation = new AbortController();
    capturePreparation.current = preparation;
    try {
      if (stateRef.current?.runtimeComponents && stateRef.current.settings.clipBufferEnabled) {
        setCapturePreparing('source');
        const response = await fetch('/api/runtime/prepare', {
          method: 'POST',
          headers: { 'X-Backseat-Client': 'studio', 'Content-Type': 'application/json' },
          body: JSON.stringify({ feature: 'clips' }),
          signal: preparation.signal,
        });
        const result = await response.json();
        if (!response.ok) throw Error(result.error || '추가 구성 준비 실패');
        preparation.signal.throwIfAborted();
      }
      const prepared = await prepareCapture({
        signal: preparation.signal,
        onPhase: setCapturePreparing,
        picture: options.picture,
        acquisitionTimeoutMs: sourceId ? 30000 : 0,
        acquire: async () => {
          if (sourceId && window.backseat)
            await window.backseat.selectSource(sourceId, options.systemAudio);
          if (preparation.signal.aborted) throw new DOMException('화면 연결 취소', 'AbortError');
          return navigator.mediaDevices.getDisplayMedia({
            video: {
              width: { ideal: 960, max: 1280 },
              height: { ideal: 540, max: 720 },
              frameRate: { ideal: 8, max: 12 },
            },
            audio: options.systemAudio
              ? ({
                  echoCancellation: false,
                  noiseSuppression: false,
                  autoGainControl: false,
                  restrictOwnAudio: true,
                } as MediaTrackConstraints)
              : false,
          });
        },
      });
      if (ticket !== captureEpoch.current || preparation.signal.aborted) {
        releaseCapture(prepared);
        return;
      }
      const { stream, video: capture } = prepared;
      if (
        options.systemAudio &&
        !stream.getAudioTracks().some((track) => track.readyState === 'live')
      ) {
        releaseCapture(prepared);
        throw new Error(
          '게임·시스템 소리를 받지 못해 방송을 시작하지 않았습니다. 소리 공유를 포함해 다시 연결해주세요.',
        );
      }
      if (stateRef.current?.obsInput?.phase !== 'disconnected' && stateRef.current?.obsInput) {
        try {
          await api('obs/disconnect');
        } catch (e) {
          releaseCapture(prepared);
          throw e;
        }
      }
      if (ticket !== captureEpoch.current || preparation.signal.aborted) {
        releaseCapture(prepared);
        return;
      }
      endFrames();
      clipUploads.current?.dispose();
      const previous = screenStream.current,
        previousVideo = captureVideo.current;
      screenStream.current = stream;
      captureVideo.current = capture;
      previous?.getTracks().forEach((t) => t.stop());
      if (previousVideo) {
        previousVideo.pause();
        previousVideo.srcObject = null;
      }
      pictureRef.current = options.picture;
      setPicture(options.picture);
      setOutputStream(stream.getAudioTracks().length ? stream : null);
      if (options.systemAudio && !stream.getAudioTracks().length)
        errorRef.current('Windows 출력 소리를 받지 못했습니다. 소리 연결을 다시 선택해주세요.');
      for (const track of stream.getAudioTracks())
        track.onended = () => {
          if (screenStream.current === stream) stopSound();
        };
      // The tab's preview can disappear while play() is pending. Only the
      // independent capture player owns sharing; preview teardown is harmless.
      const v = video.current;
      if (v) {
        v.srcObject = options.picture ? stream : null;
        const hidden = typeof document !== 'undefined' && document.hidden;
        if (options.picture && !hidden) void v.play().catch(() => {});
      }
      if (ticket !== captureEpoch.current) return;
      setSharing(options.picture);
      setCaptureRevision((n) => n + 1);
      stream.getVideoTracks()[0].onended = () => {
        if (screenStream.current === stream) stopScreen();
      };
      return true;
    } catch (e) {
      if (ticket === captureEpoch.current && !preparation.signal.aborted)
        errorRef.current(e instanceof Error ? e.message : '화면 공유를 시작하지 못했습니다.');
    } finally {
      if (capturePreparation.current === preparation) {
        capturePreparation.current = null;
        setCapturePreparing(null);
      }
    }
  }
  useEffect(() => {
    const capture = captureVideo.current;
    temporal.current.reset();
    if (
      !sharing ||
      !capture ||
      !state?.running ||
      state.settings.mode !== 'live' ||
      !state.sessionId
    )
      return;
    temporal.current.reset(state.sessionId, crypto.randomUUID());
    const stop = startTemporalCapture(capture, temporal.current, (e) => {
      stopScreen();
      errorRef.current(e instanceof Error ? e.message : '연속 화면을 수집하지 못했습니다.');
    });
    return () => {
      stop();
      endFrames();
    };
  }, [
    sharing,
    captureRevision,
    state?.running,
    state?.sessionId,
    state?.settings.mode,
    state?.settings.gameId,
    state?.settings.category,
  ]);
  function say(
    text: string,
    source: 'keyboard' | 'microphone' = 'keyboard',
    capture?: SpeechCapture,
  ) {
    const s = stateRef.current;
    if (!s?.running) {
      errorRef.current('방송을 먼저 시작해주세요.');
      return;
    }
    if (!pendingSpeech.current.add(text, s.sessionId, source, capture)) {
      errorRef.current('전달할 말이 많이 밀렸어요. 관객 응답 후 마지막 말을 다시 입력해주세요.');
      return;
    }
    wake.current();
  }
  useEffect(() => {
    if (
      !state?.running ||
      !state.sessionId ||
      !state.settings.autoHighlights ||
      !state.settings.clipBufferEnabled ||
      !clips.buffering
    )
      return;
    const sessionId = state.sessionId,
      source = screenStream.current,
      microphone = micStream.current,
      withPicture = pictureRef.current;
    const uploads = new ClipUploads({
      sessionId,
      takeAt: clips.takeAt,
      onError: (message) => errorRef.current(message),
      allowed: () =>
        !!stateRef.current?.running &&
        stateRef.current.sessionId === sessionId &&
        stateRef.current.settings.autoHighlights &&
        stateRef.current.settings.clipBufferEnabled &&
        pictureRef.current === withPicture &&
        screenStream.current === source &&
        micStream.current === microphone,
    });
    clipUploads.current = uploads;
    return () => {
      uploads.dispose();
      if (clipUploads.current === uploads) clipUploads.current = null;
    };
  }, [
    state?.running,
    state?.sessionId,
    state?.settings.autoHighlights,
    state?.settings.clipBufferEnabled,
    clips.buffering,
    picture,
    screenStream.current,
    micStream.current,
    outputStream,
  ]);
  useEffect(() => {
    clipUploads.current?.add(state?.clips || []);
  }, [
    state?.clips,
    state?.running,
    state?.sessionId,
    state?.settings.autoHighlights,
    state?.settings.clipBufferEnabled,
    clips.buffering,
    picture,
    screenStream.current,
    micStream.current,
    outputStream,
  ]);
  const micSession = microphoneSession();
  useEffect(() => {
    const session = state?.running ? state.sessionId : null;
    if (
      (lastSession.current && lastSession.current !== session) ||
      (microphone.session && microphone.session !== micSession)
    )
      stopMic();
    lastSession.current = session;
    if (!state || !connected || (state.running && !micSession)) {
      if (microphone.choice !== 'off' || microphone.waiting) stopMic();
      if (!state || !connected) return;
    }
    if (
      micSession &&
      (state.nativeAudio?.mode !== 'remote' || state.nativeAudio.transport !== 'subscription') &&
      microphone.choice !== 'off' &&
      !microphone.session
    )
      void startMic();
    const changed = () => {
      void microphone.refresh('devicechange');
    };
    const resume = () => {
      if (document.visibilityState !== 'hidden') void microphone.refresh('resume');
    };
    const leave = () => stopMic();
    void microphone.refresh();
    navigator.mediaDevices?.addEventListener('devicechange', changed);
    window.addEventListener('focus', resume);
    window.addEventListener('pageshow', resume);
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', resume);
    return () => {
      navigator.mediaDevices?.removeEventListener('devicechange', changed);
      window.removeEventListener('focus', resume);
      window.removeEventListener('pageshow', resume);
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [!!state, connected, state?.running, state?.sessionId, micSession]);

  useEffect(() => {
    const native = state?.nativeAudio;
    if (
      native?.mode === 'remote' &&
      native.inputEpoch &&
      native.inputEpoch === listening.current?.inputEpoch &&
      !native.active &&
      microphone.active
    ) {
      microphone.stop('마이크 음성 연결을 확인하세요.');
    }
  }, [state?.nativeAudio?.active, state?.nativeAudio?.inputEpoch, microphone.active]);
  useEffect(() => {
    if (!state?.running) return;
    let disposed = false,
      inFlight = false,
      nextAttemptAt = 0,
      idleStreak = 0,
      speechVersion = 0,
      answeredVersion = 0;
    const session = state.sessionId;
    const tick = async () => {
      const s = stateRef.current;
      if (disposed || !s?.running || s.sessionId !== session) return;
      try {
        await pendingSpeech.current.flush(async (item, signal) => {
          const response = await fetch('/api/speech', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Backseat-Client': 'studio' },
            body: JSON.stringify(item),
            signal,
          });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '발언을 전달하지 못했습니다.');
          speechVersion++;
          return result;
        });
      } catch (e) {
        if (!disposed)
          errorRef.current(
            e instanceof Error ? e.message : '발언 전달 실패 · 다시 시도하고 있습니다.',
          );
      }
      const current = stateRef.current;
      if (
        disposed ||
        inFlight ||
        !current?.running ||
        current.sessionId !== session ||
        current.busy
      )
        return;
      if (
        speechVersion +
          (current.nativeAudio?.applied || 0) +
          (current.subscriptionSound?.applied || 0) ===
          answeredVersion &&
        Date.now() < nextAttemptAt
      )
        return;
      inFlight = true;
      const window =
          !current.obsInput?.sourceId && current.settings.mode === 'live'
            ? temporal.current.window(Date.now())
            : undefined,
        requestedAt = Date.now(),
        requestSpeechVersion =
          speechVersion +
          (current.nativeAudio?.applied || 0) +
          (current.subscriptionSound?.applied || 0);
      try {
        const result = await api<{
          ok?: boolean;
          skipped?: string;
          nonSpeech?: boolean;
          transcriptionNeedsReview?: boolean;
        }>('react', {
          video: window,
          ...(current.settings.mode === 'live' && current.obsInput?.sourceId
            ? { obsSourceId: current.obsInput.sourceId }
            : {}),
        });
        if (
          window &&
          ((result.ok && !result.transcriptionNeedsReview) ||
            ['unchanged-input', 'stale-screen'].includes(result.skipped || ''))
        )
          temporal.current.acknowledge(window);
        if (
          result.ok ||
          ['unchanged-input', 'stale-screen', 'backoff'].includes(result.skipped || '')
        ) {
          answeredVersion = requestSpeechVersion;
          const hadSpeechOrMessage =
            requestSpeechVersion >
              (current.nativeAudio?.applied || 0) + (current.subscriptionSound?.applied || 0) ||
            speechVersion > answeredVersion ||
            (result.ok && result.skipped !== 'unchanged-input' && !result.nonSpeech);
          if (result.skipped === 'unchanged-input' || result.skipped === 'backoff') {
            idleStreak++;
          } else if (hadSpeechOrMessage) {
            idleStreak = 0;
          }
          const baseMs = current.settings.intervalSeconds * 1000;
          const factor = idleStreak >= 3 ? 3 : idleStreak >= 2 ? 2 : 1;
          const effectiveMs =
            factor > 1 ? Math.min(Math.max(baseMs, 15000), baseMs * factor) : baseMs;
          nextAttemptAt = Date.now() + effectiveMs;
        } else {
          const pendingSpeechRetry =
            speechVersion +
              (stateRef.current?.nativeAudio?.applied || 0) +
              (stateRef.current?.subscriptionSound?.applied || 0) >
            answeredVersion;
          nextAttemptAt = Date.now() + (pendingSpeechRetry ? 500 : 1500);
        }
        if (result.transcriptionNeedsReview && !disposed)
          errorRef.current('음성을 확실하게 이해하지 못했어요. 마지막 말을 다시 들려주세요.');
      } catch (e) {
        if (!disposed) errorRef.current(e instanceof Error ? e.message : '관객 응답 실패');
      } finally {
        inFlight = false;
      }
    };
    wake.current = () => void tick();
    void tick();
    const timer = setInterval(() => void tick(), 1500);
    return () => {
      disposed = true;
      wake.current = () => {};
      clearInterval(timer);
    };
  }, [state?.running, state?.sessionId]);
  // Subscription speech is received by the server, bypassing the local outbox.
  // Wake on its receipt instead of waiting up to 1.5 seconds for the screen poll.
  useEffect(() => {
    if (state?.running && !state.busy) wake.current();
  }, [state?.nativeAudio?.applied, state?.subscriptionSound?.applied, state?.busy, state?.running]);
  useEffect(() => {
    if (state) {
      if (wasRunning.current && !state.running) stopAll();
      wasRunning.current = state.running;
    }
  }, [state?.running]);
  useEffect(
    () => () => {
      microphone.stop();
      pendingSpeech.current.clear();
      temporal.current.reset();
      captureEpoch.current++;
      capturePreparation.current?.abort();
      capturePreparation.current = null;
      screenStream.current?.getTracks().forEach((t) => t.stop());
      if (captureVideo.current) {
        captureVideo.current.pause();
        captureVideo.current.srcObject = null;
      }
    },
    [],
  );
  return {
    video,
    sharing,
    capturePreparing,
    cancelCapture,
    soundSharing: !!outputStream,
    soundStatus: sound.status,
    soundLevel: sound.level,
    soundProblem: sound.problem,
    stopSound,
    microphone,
    mic: microphone.active,
    get micChoice() {
      return microphone.choice;
    },
    micPreparing: microphone.pending,
    level,
    transcript,
    delivery,
    share,
    stopPicture,
    stopScreen,
    startMic,
    reconnectMic: () => microphone.reconnect(),
    stopMic,
    stopAll,
    say,
    clipBuffering: clips.buffering,
  };
}
