// Device IDs are handles for the current browser session. Never load an old
// preference, infer an input from a label, or reopen the Windows default alias.
export type MicrophoneInput = { deviceId: string; groupId: string; label: string };
type Target = Pick<MicrophoneInput, 'deviceId' | 'groupId'>;
type Devices = Pick<MediaDevices, 'getUserMedia' | 'enumerateDevices'>;
type Attempt = {
  session: string;
  target: Target | null;
  controller: AbortController;
  stream?: MediaStream;
  ready: boolean;
  usedDefault?: boolean;
  timer?: ReturnType<typeof setTimeout>;
};
type Owner = {
  devices: Devices;
  session: () => string | null;
  prepare: (signal: AbortSignal) => Promise<boolean>;
  listen: (
    stream: MediaStream,
    remote: boolean,
    signal: AbortSignal,
    current: () => boolean,
    failed: (error: Error) => void,
  ) => Promise<void>;
  release: () => void;
  issue: (message: string) => void;
  change: () => void;
  timeoutMs?: number;
};
export const concreteMicrophones = (devices: MediaDeviceInfo[]) =>
  devices.filter(
    (device) =>
      device.kind === 'audioinput' &&
      device.deviceId &&
      !['default', 'communications'].includes(device.deviceId),
  );

function unique(devices: MicrophoneInput[], target: Target) {
  const matches = devices.filter((d) => d.deviceId === target.deviceId);
  if (matches.length !== 1) return null;
  const match = matches[0];
  return !target.groupId || match.groupId === target.groupId ? match : null;
}

function byGroup(devices: MicrophoneInput[], groupId?: string) {
  if (!groupId) return null;
  const matches = devices.filter((d) => d.groupId === groupId);
  return matches.length === 1 ? unique(devices, matches[0]) : null;
}

const disconnected = '마이크 연결이 끊겼습니다.';

const releaseStream = (stream?: MediaStream) => {
  for (const track of stream?.getTracks() || []) {
    track.onended = track.onmute = track.onunmute = null;
    track.stop();
  }
};

export class LiveMicrophone {
  private owner: Owner;
  private revision = 0;
  private latest: Promise<void> | null = null;
  private cancelScan?: () => void;
  private attempt: Attempt | null = null;
  private missing: { target: Target; session: string } | null = null;
  private preferred: Target | null = null;
  private defaultInput: Target | null = null;
  private problem = '';
  inputs: MicrophoneInput[] = [];
  choice = 'off';

  constructor(owner: Owner) {
    this.owner = owner;
  }

  get active() {
    return this.attempt?.ready === true;
  }
  get pending() {
    return !!this.attempt && !this.attempt.ready;
  }
  get waiting() {
    return !!this.missing;
  }
  get session() {
    return this.attempt?.session || this.missing?.session;
  }

  report(message: string) {
    if (this.problem === message) return;
    this.problem = message;
    this.owner.issue(message);
  }

  private owns(a: Attempt) {
    return this.attempt === a && this.owner.session() === a.session && !a.controller.signal.aborted;
  }

  private release() {
    ++this.revision;
    this.cancelScan?.();
    this.missing = null;
    this.preferred = null;
    this.choice = 'off';
    const a = this.attempt;
    this.attempt = null;
    if (!a) return;
    clearTimeout(a.timer);
    try {
      this.owner.release();
    } finally {
      a.controller.abort();
      releaseStream(a.stream);
    }
  }

  stop(message = '') {
    this.release();
    this.report(message);
    this.owner.change();
  }

  // An ended track may precede devicechange. An enumeration that still
  // contains the disconnected device must not immediately reopen it.
  private lost(a: Attempt, absent: boolean) {
    if (!this.owns(a)) return;
    const target = a.ready && a.target;
    this.release();
    if (target) this.missing = { session: a.session, target };
    this.report(target ? disconnected : '마이크를 다시 선택하세요.');
    this.owner.change();
    if (!absent) void this.refresh('ended');
  }

  refresh(reason: 'devicechange' | 'resume' | 'ended' | 'list' | 'verify' = 'list') {
    const scan = this.scan(reason);
    this.latest = scan;
    return scan;
  }

  private async scan(reason: string) {
    const session = this.owner.session();
    if (this.session && this.session !== session) this.stop();
    const token = ++this.revision;
    // A browser enumeration cannot be cancelled. Stop waiting for it when
    // another scan wins, including during a permission prompt.
    this.cancelScan?.();
    const stale = new Promise<null>((resolve) => {
      this.cancelScan = () => resolve(null);
    });
    let all: MediaDeviceInfo[] | null;
    try {
      all = await Promise.race([this.owner.devices.enumerateDevices(), stale]);
    } catch (error) {
      if (token !== this.revision || session !== this.owner.session()) return;
      this.inputs = [];
      this.defaultInput = null;
      if (
        error instanceof Error &&
        ['NotAllowedError', 'SecurityError', 'AbortError', 'TimeoutError'].includes(error.name)
      ) {
        if (this.attempt || this.missing || this.choice !== 'off')
          this.stop('마이크 권한과 연결을 확인하세요.');
        else this.owner.change();
        return;
      }
      // A focus/list scan can supersede either verification. A failed
      // enumeration must never act like a valid list with hidden labels.
      if (
        this.pending ||
        (this.active && reason === 'devicechange') ||
        (!this.attempt && this.choice !== 'off')
      )
        this.stop('마이크를 확인할 수 없습니다. 입력을 다시 선택하세요.');
      else this.owner.change();
      return;
    }
    if (!all || token !== this.revision || session !== this.owner.session()) return;
    this.cancelScan = undefined;
    this.inputs = concreteMicrophones(all).map(({ deviceId, groupId, label }) => ({
      deviceId,
      groupId: groupId || '',
      label,
    }));
    this.defaultInput = byGroup(
      this.inputs,
      all.find((d) => d.kind === 'audioinput' && d.deviceId === 'default')?.groupId,
    );
    const a = this.attempt,
      loss = this.missing;
    if (a && this.owns(a)) {
      // A concrete track is independent of changes to the Windows default.
      // An unresolved default cannot safely follow a device change.
      if (!a.target && reason === 'verify') {
        // A first, explicit default selection can reveal names and the
        // concrete device only after permission. Never infer it by label.
        a.target = a.stream
          ? byGroup(this.inputs, a.stream.getAudioTracks()[0]?.getSettings?.().groupId)
          : this.defaultInput;
      } else if (
        !a.target &&
        (reason === 'devicechange' || (reason === 'resume' && this.defaultInput))
      ) {
        this.stop('기본 마이크를 확인할 수 없습니다. 직접 다시 선택하세요.');
        return;
      }
      if (a.target && !unique(this.inputs, a.target)) {
        this.lost(a, true);
        return;
      }
      if (a.stream && (reason === 'devicechange' || reason === 'resume' || reason === 'verify')) {
        const [track] = a.stream.getAudioTracks();
        if (track.readyState === 'ended') {
          // Focus or devicechange can be the first evidence of a missed end.
          // Only a previously live, still unique input may be reopened.
          if (a.ready && a.target && reason !== 'verify')
            return this.open(a.target.deviceId, a.target);
          return this.lost(a, false);
        }
        const settings = track.getSettings?.();
        const current = settings?.deviceId;
        if (
          a.target &&
          ((current && current !== 'default' && current !== a.target.deviceId) ||
            (settings?.groupId && a.target.groupId && settings.groupId !== a.target.groupId) ||
            (a.usedDefault &&
              this.defaultInput &&
              this.defaultInput.deviceId !== a.target.deviceId))
        ) {
          this.stop('기본 마이크가 변경됐습니다. 직접 다시 선택하세요.');
          return;
        }
      }
    } else if (loss && loss.session === session) {
      const found = unique(this.inputs, loss.target);
      this.report(found ? '' : disconnected);
      if (found && (reason === 'devicechange' || reason === 'resume')) {
        // Consume the intent before starting any asynchronous work.
        this.missing = null;
        await this.open(found.deviceId, found);
        return;
      }
    } else if (
      (this.preferred && !unique(this.inputs, this.preferred)) ||
      (this.choice === 'default' &&
        !this.preferred &&
        (reason === 'devicechange' || this.defaultInput))
    ) {
      this.stop();
      return;
    }
    this.owner.change();
  }

  // Outside a broadcast an explicit selection arms only the next start.
  // Turning off or changing the choice invalidates any old recovery ticket.
  async choose(value: string, beforeBroadcast = false) {
    if (value === 'off') return this.stop();
    const selected =
      value === 'default'
        ? this.defaultInput
        : unique(this.inputs, { deviceId: value, groupId: '' });
    if (!selected && value !== 'default') return this.stop('사용할 마이크를 다시 선택하세요.');
    if (beforeBroadcast) {
      this.release();
      this.choice = selected?.deviceId || value;
      this.preferred = selected;
      this.report('');
      this.owner.change();
      return;
    }
    await this.open(value, selected);
  }

  async reconnect() {
    const a = this.attempt;
    if (!a?.ready || !this.owns(a) || !a.target || !unique(this.inputs, a.target))
      return this.stop();
    await this.open(a.target.deviceId, a.target);
  }

  async start() {
    if (this.attempt || this.missing) return;
    const value = this.choice === 'off' ? 'default' : this.choice;
    await this.open(value, this.preferred || (value === 'default' ? this.defaultInput : null));
  }

  private async open(value: string, target: Target | null) {
    const session = this.owner.session();
    this.release();
    if (!session) return this.stop('방송 상태와 음성 전송 동의를 확인하세요.');
    if (!target && value !== 'default') return this.stop('사용할 마이크를 다시 선택하세요.');
    const a: Attempt = { session, target, controller: new AbortController(), ready: false };
    this.attempt = a;
    this.choice = value;
    this.report('');
    this.owner.change();
    const signal = a.controller.signal;
    a.timer = setTimeout(() => {
      if (this.owns(a) && !a.ready) this.stop('마이크 연결 시간이 지났습니다. 다시 선택하세요.');
    }, this.owner.timeoutMs ?? 30000);
    // Permission prompts cannot be aborted. The continuation retains
    // ownership of any late stream, even if the caller has returned.
    const cancelled = new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => resolve(), { once: true });
    });
    await Promise.race([cancelled, this.connect(a)]);
  }

  private async verify(a: Attempt) {
    let scan = this.refresh('verify');
    while (this.owns(a)) {
      await scan;
      if (!this.latest || scan === this.latest) break;
      scan = this.latest;
    }
  }

  private async connect(a: Attempt) {
    const signal = a.controller.signal;
    const current = () => this.owns(a);
    try {
      const remote = await this.owner.prepare(signal);
      if (!current()) return;
      await this.verify(a);
      if (!current()) return;
      const exact = a.target?.deviceId;
      a.usedDefault = !exact;
      const stream = await this.owner.devices.getUserMedia({
        video: false,
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          ...(exact ? { deviceId: { exact } } : {}),
        },
      });
      if (!current()) return releaseStream(stream);
      a.stream = stream;
      const [track, ...extra] = stream.getAudioTracks();
      const ended = () => track.readyState === 'ended' || stream.active === false;
      if (!track || extra.length || stream.getTracks().length !== 1 || ended())
        throw Error('마이크 입력을 확인할 수 없습니다.');
      const { deviceId, groupId } = track.getSettings?.() || {};
      const id = deviceId && !['default', 'communications'].includes(deviceId) ? deviceId : '';
      if (
        a.target &&
        (id !== a.target.deviceId || (a.target.groupId && groupId && a.target.groupId !== groupId))
      )
        throw Error('선택한 마이크가 바뀌었습니다. 다시 선택하세요.');
      if (id) a.target = { deviceId: id, groupId: groupId || a.target?.groupId || '' };
      else if (!exact) a.target = byGroup(this.inputs, groupId);
      track.onended = () => this.lost(a, false);
      track.onmute = () => {
        if (current()) void this.refresh();
      };
      // The user may have changed inputs while the system permission
      // prompt was visible. Verify again before passing audio to a listener.
      await this.verify(a);
      if (!current()) return;
      if (ended()) return this.lost(a, false);
      await this.owner.listen(stream, remote, signal, current, (error) => {
        if (!current()) return;
        if (ended() || error.name === 'NotFoundError') this.lost(a, false);
        else this.stop(error.message);
      });
      if (!current()) return;
      if (ended()) return this.lost(a, true);
      clearTimeout(a.timer);
      a.ready = true;
      if (a.target && unique(this.inputs, a.target)) this.choice = a.target.deviceId;
      this.report('');
      this.owner.change();
    } catch (error) {
      if (current()) {
        const message =
          error instanceof Error && ['NotAllowedError', 'SecurityError'].includes(error.name)
            ? '마이크 사용 권한을 확인하세요.'
            : error instanceof Error
              ? error.message
              : '마이크 연결 실패';
        this.stop(message + ' 선택한 장치로 다시 연결하려면 목록에서 선택하세요.');
      }
    } finally {
      if (this.attempt === a && !current()) this.stop();
    }
  }
}
