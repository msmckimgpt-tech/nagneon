import test from 'node:test';
import assert from 'node:assert/strict';
import { acquireMicrophone, MicrophoneRetry, microphoneFailure } from '../src/microphone-device.ts';
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
function stream(id = 'usb-headset') {
  const track = {
    label: 'Test headset',
    readyState: 'live',
    stops: 0,
    getSettings: () => ({ deviceId: id, groupId: 'usb' }),
    stop() {
      this.stops++;
      this.readyState = 'ended';
    },
  };
  return { track, getTracks: () => [track], getAudioTracks: () => [track] };
}
test('microphone uses exact saved input first, then falls back by matching label and default input', async () => {
  const value = stream();
  let constraint;
  const mediaDevices = {
    getUserMedia: async (options) => {
      constraint = options;
      return value;
    },
    enumerateDevices: async () => [],
  };
  const signal = new AbortController().signal;
  const result = await acquireMicrophone({ deviceId: 'usb-headset', label: 'Test headset', signal, mediaDevices });
  assert.deepEqual(constraint.audio.deviceId, { exact: 'usb-headset' });
  assert.equal(result.choice.deviceId, 'usb-headset');

  const rematched = stream('usb-headset-port2');
  const calls = [];
  mediaDevices.getUserMedia = async (options) => {
    calls.push(options.audio.deviceId);
    if (options.audio.deviceId?.exact === 'usb-headset') throw new DOMException('gone', 'OverconstrainedError');
    if (options.audio.deviceId?.exact === 'usb-headset-port2') return rematched;
    throw new Error('Unexpected fallback');
  };
  mediaDevices.enumerateDevices = async () => [
    { kind: 'audioinput', deviceId: 'usb-headset-port2', groupId: 'usb2', label: 'Test headset' },
  ];
  const labelResult = await acquireMicrophone({
    deviceId: 'usb-headset',
    label: 'Test headset',
    signal,
    mediaDevices,
  });
  assert.equal(labelResult.choice.deviceId, 'usb-headset-port2');
  assert.deepEqual(calls, [{ exact: 'usb-headset' }, { exact: 'usb-headset-port2' }]);

  const fallbackDefault = stream('builtin-mic');
  mediaDevices.getUserMedia = async (options) => {
    if (options.audio.deviceId) throw new DOMException('gone', 'NotFoundError');
    return fallbackDefault;
  };
  mediaDevices.enumerateDevices = async () => [];
  const defaultResult = await acquireMicrophone({
    deviceId: 'usb-headset',
    label: 'Missing headset',
    signal,
    mediaDevices,
  });
  assert.equal(defaultResult.choice.deviceId, 'builtin-mic');
});
test('first start resolves default alias to a concrete device when unique, or keeps default gracefully', async () => {
  const signal = new AbortController().signal;
  const mediaDevices = {
    getUserMedia: async () => stream('default'),
    enumerateDevices: async () => [
      { kind: 'audioinput', deviceId: 'default', groupId: 'usb', label: 'Default' },
      { kind: 'audioinput', deviceId: 'usb-headset', groupId: 'usb', label: 'Test headset' },
    ],
  };
  assert.equal(
    (await acquireMicrophone({ deviceId: '', signal, mediaDevices })).choice.deviceId,
    'usb-headset',
  );
  const directDefault = stream('default');
  mediaDevices.getUserMedia = async () => directDefault;
  mediaDevices.enumerateDevices = async () => [];
  const resolved = await acquireMicrophone({ deviceId: '', signal, mediaDevices });
  assert.equal(resolved.choice.deviceId, 'default');
  assert.equal(directDefault.track.stops, 0);
});
test('stop and timeout settle promptly and release devices that permission UI returns later', async () => {
  for (const timeout of [false, true]) {
    const gate = deferred(),
      controller = new AbortController(),
      value = stream();
    const attempt = acquireMicrophone({
      deviceId: 'usb-headset',
      signal: controller.signal,
      timeoutMs: timeout ? 10 : 5000,
      mediaDevices: { getUserMedia: () => gate.promise, enumerateDevices: async () => [] },
    });
    const rejected = assert.rejects(attempt, { name: timeout ? 'TimeoutError' : 'AbortError' });
    if (!timeout) controller.abort();
    await rejected;
    gate.resolve(value);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(value.track.stops, 1);
  }
});
test('automatic retries are bounded across reconnects and user stop cannot reactivate input', () => {
  const retry = new MicrophoneRetry();
  assert.equal(retry.ready(0), false);
  retry.request();
  assert.equal(retry.ready(0), true);
  for (let n = 1; n <= 3; n++) {
    assert.equal(retry.fail(true, n * 10000), true);
    assert.equal(retry.ready(n * 10000), false);
    assert.equal(retry.ready(n * 10000 + n * 1000), true);
  }
  assert.equal(retry.fail(true, 40000), false);
  assert.equal(retry.ready(90000), false);
  retry.request();
  assert.equal(retry.fail(true, 10000), true);
  assert.equal(retry.failures, 1);
  retry.resetFailures();
  assert.equal(retry.failures, 0);
  assert.equal(retry.ready(10000), true);
  retry.request();
  retry.stop();
  assert.equal(retry.fail(true), false);
  assert.equal(retry.ready(Date.now() + 100000), false);
  for (const name of ['NotAllowedError', 'SecurityError', 'TimeoutError', 'AbortError']) {
    retry.request();
    assert.equal(retry.fail(microphoneFailure(new DOMException('test', name)).retryable), false);
  }
  for (const name of ['NotFoundError', 'OverconstrainedError']) {
    retry.request();
    assert.equal(retry.fail(microphoneFailure(new DOMException('test', name)).retryable), true);
  }
});

test('stopped and timed-out input attempts never enumerate or request a fallback after settling', async () => {
  for (const timeout of [false, true]) {
    for (const phase of ['saved', 'unlabelled', 'enumeration', 'rematched', 'default']) {
      const controller = new AbortController();
      const gate = Promise.withResolvers();
      const pending = deferred();
      const calls = [];
      const late = stream('late-input');
      const missing = () => new DOMException('input gone', 'NotFoundError');
      const hold = () => {
        pending.resolve();
        return gate.promise;
      };
      const mediaDevices = {
        async getUserMedia({ audio }) {
          const id = audio.deviceId?.exact || 'default';
          calls.push(id);
          if (id === 'saved') {
            if (phase === 'saved' || phase === 'unlabelled') return hold();
            throw missing();
          }
          if (id === phase) return hold();
          return late;
        },
        async enumerateDevices() {
          calls.push('enumeration');
          if (phase === 'enumeration') return hold();
          return phase === 'default' ? [] : [replacement];
        },
      };
      const replacement = { kind: 'audioinput', label: 'Headset', deviceId: 'rematched' };
      const attempt = acquireMicrophone({
        signal: controller.signal,
        deviceId: 'saved',
        label: phase === 'unlabelled' ? '' : 'Headset',
        timeoutMs: timeout ? 10 : 5000,
        mediaDevices,
      });
      const rejected = assert.rejects(attempt, { name: timeout ? 'TimeoutError' : 'AbortError' });
      await pending.promise;
      const sent = [...calls];
      if (!timeout) controller.abort();
      await rejected;
      if (phase === 'enumeration') gate.resolve([replacement]);
      else if (phase === 'default') gate.resolve(late);
      else gate.reject(missing());
      await new Promise((done) => setImmediate(done));
      assert.deepEqual(calls, sent, phase);
      assert.equal(late.track.stops, phase === 'default' ? 1 : 0);
    }
  }
});

test('stop while resolving the device name releases the acquired track once', async () => {
  const controller = new AbortController();
  const pending = deferred();
  const names = deferred();
  const value = stream('default');
  const attempt = acquireMicrophone({
    signal: controller.signal,
    deviceId: '',
    mediaDevices: {
      getUserMedia: async () => value,
      enumerateDevices: () => {
        pending.resolve();
        return names.promise;
      },
    },
  });
  const rejected = assert.rejects(attempt, { name: 'AbortError' });
  await pending.promise;
  controller.abort();
  await rejected;
  assert.equal(value.track.stops, 1);
  names.resolve([]);
  await new Promise((done) => setImmediate(done));
  assert.equal(value.track.stops, 1);
});
