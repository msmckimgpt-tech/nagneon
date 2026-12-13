import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ContinuousListening } from '../src/continuous-listening.ts';
import { SubscriptionVoiceStream } from '../src/subscription-voice.ts';
import { LiveMicrophone } from '../src/live-microphone.ts';

const turn = () => new Promise((resolve) => setImmediate(resolve));
const device = (deviceId, groupId = 'group-' + deviceId, label = 'USB 마이크') => ({
  kind: 'audioinput',
  deviceId,
  groupId,
  label,
});
const desk = device('desk'),
  other = device('other'),
  builtin = device('builtin');
const alias = (mic) => device('default', mic.groupId, '기본 입력');
const initial = [alias(builtin), desk, other, builtin];
function makeStream(input) {
  const track = {
    readyState: 'live',
    label: input.label,
    stops: 0,
    muted: false,
    getSettings: () => ({ deviceId: input.deviceId, groupId: input.groupId }),
    stop() {
      this.stops++;
      this.readyState = 'ended';
    },
    end() {
      this.readyState = 'ended';
      this.onended?.();
    },
  };
  return { track, getTracks: () => [track], getAudioTracks: () => [track] };
}

async function studio(options = {}) {
  const f = {
    session: 'first',
    approved: true,
    devices: initial,
    opens: [],
    tracks: [],
    messages: [],
    current: null,
    starts: [],
    releases: 0,
    prepared: [],
    changes: 0,
    handlers: [],
    make: (mic) => {
      const stream = makeStream(mic);
      f.tracks.push(stream.track);
      return stream;
    },
  };
  const input = new LiveMicrophone({
    session: () => (f.approved ? f.session : null),
    devices: {
      enumerateDevices: async () => (f.scan ? f.scan() : f.devices),
      getUserMedia: async ({ audio, video }) => {
        assert.equal(video, false);
        const id = audio.deviceId?.exact || 'default';
        f.opens.push(id);
        if (f.allow) return f.allow(id);
        const mic = f.devices.find((d) => d.deviceId === id);
        if (!mic) throw new DOMException('없음', 'NotFoundError');
        return f.make(mic);
      },
    },
    prepare: async (signal) => {
      f.prepared.push(signal);
      if (f.prepare) await f.prepare(signal);
      return true;
    },
    listen: async (stream, remote, signal, valid, failed) => {
      assert.equal(valid(), true);
      assert.equal(remote, true);
      f.handlers.push({ valid, failed, signal });
      f.starts.push(stream.track.getSettings().deviceId);
      f.current = stream.track;
      await f.listen?.();
    },
    release: () => {
      f.current = null;
      f.releases++;
    },
    issue: (value) => f.messages.push(value),
    change: () => f.changes++,
    ...options,
  });
  f.input = input;
  f.list = async (devices, reason = 'devicechange') => {
    f.devices = devices;
    await input.refresh(reason);
  };
  await input.refresh();
  return f;
}

test('enumeration, setup, cancellation and idle do not grant capture or remember a previous ID', async () => {
  const f = await studio();
  f.session = null;
  await f.input.choose('desk', true);
  await f.input.refresh();
  await f.input.refresh('resume');
  assert.deepEqual(f.opens, []);
  assert.equal(f.input.choice, 'desk');
  await f.input.choose('off', true);
  f.session = 'fresh';
  await f.input.refresh('resume');
  assert.equal(f.input.choice, 'off');
  assert.deepEqual(f.opens, []);
  await f.input.choose('does-not-exist');
  assert.deepEqual(f.opens, []);
  await f.input.choose('default');
  assert.deepEqual(f.opens, ['builtin']);
  f.input.stop();
  assert.equal(f.tracks[0].stops, 1);
});

test('a verified return restores exactly once per loss without late warnings or a success notice', async () => {
  const f = await studio();
  await f.input.choose('desk');
  const oldEvents = [];
  for (let i = 1; i <= 5; i++) {
    const track = f.current;
    oldEvents.push(track.onended, f.handlers.at(-1).failed);
    await f.list([alias(other), other]);
    assert.equal(f.input.waiting, true);
    assert.equal(f.input.active, false);
    assert.equal(track.stops, 1);
    assert.deepEqual(
      f.input.inputs.map((d) => d.deviceId),
      ['other'],
    );
    assert.equal(f.messages.length, i * 2 - 1);
    const alert = f.messages.at(-1);
    assert.match(alert, /끊겼/);
    await f.list([other, device('desk', 'not-the-original')]);
    assert.equal(f.opens.length, i);
    await f.list([other, desk]);
    await Promise.all([f.input.refresh('devicechange'), f.input.refresh('resume')]);
    for (const event of oldEvents) event(new Error('이전 장치 오류'));
    assert.equal(f.messages.length, i * 2);
    assert.equal(f.messages.at(-1), '');
    assert.equal(f.input.active, true);
    assert.equal(f.input.waiting, false);
    assert.equal(f.opens.length, i + 1);
    assert.ok(f.opens.every((id) => id === 'desk'));
  }
  f.input.stop();
  assert.ok(f.tracks.every((track) => track.stops === 1));
});

test('track end before an updated inventory, silent audio, and a return on app focus', async () => {
  const f = await studio();
  await f.input.choose('desk');
  const track = f.current;
  track.muted = true;
  track.onmute();
  await turn();
  assert.equal(f.input.active, true);
  assert.deepEqual(f.messages, []);
  track.end();
  await turn();
  assert.equal(f.input.waiting, true);
  assert.deepEqual(f.opens, ['desk']);
  await f.list([other], 'resume');
  assert.equal(f.input.waiting, true);
  await f.list([desk, other], 'resume');
  assert.deepEqual(f.opens, ['desk', 'desk']);
  assert.equal(f.messages.at(-1), '');
  f.input.stop();
});

test('only the newest inventory can remove or restore an input', async () => {
  const f = await studio();
  await f.input.choose('desk');
  for (const present of [false, true]) {
    const gate = Promise.withResolvers();
    f.scan = () => gate.promise;
    const stale = f.input.refresh('devicechange');
    f.scan = null;
    await f.list(present ? [desk] : [other]);
    const sent = [...f.opens],
      messages = [...f.messages];
    gate.resolve(present ? [other] : [desk]);
    await stale;
    assert.equal(f.input.active, present);
    assert.deepEqual(f.opens, sent);
    assert.deepEqual(f.messages, messages);
    assert.equal(f.input.inputs[0].deviceId, present ? 'desk' : 'other');
  }
  f.input.stop();
});

test('a different choice, off, revocation or another broadcast revokes a pending return', async () => {
  for (const transition of ['replace', 'off', 'quit', 'consent', 'session']) {
    const f = await studio();
    await f.input.choose('desk');
    await f.list([other]);
    if (transition === 'replace') await f.input.choose('other');
    else if (transition === 'consent') f.approved = false;
    else if (transition === 'session') f.session = 'second';
    else if (transition === 'off') await f.input.choose('off');
    else f.input.stop();
    await f.list(initial);
    await f.input.refresh('resume');
    assert.deepEqual(f.opens, transition === 'replace' ? ['desk', 'other'] : ['desk'], transition);
    assert.equal(f.input.active, transition === 'replace');
    f.input.stop();
  }
});

test('no name or default fallback after missing, permission denied or replacement during prepare', async () => {
  for (const name of [
    'NotAllowedError',
    'SecurityError',
    'NotFoundError',
    'OverconstrainedError',
    'TimeoutError',
    'AbortError',
  ]) {
    const f = await studio();
    f.allow = async () => {
      throw new DOMException('error', name);
    };
    await f.input.choose('desk');
    f.allow = null;
    await f.list([other]);
    await f.list(initial);
    assert.deepEqual(f.opens, ['desk'], name);
    assert.equal(f.input.active, false);
    assert.equal(f.input.waiting, false);
    assert.ok(f.messages.at(-1));
  }
  const f = await studio();
  f.prepare = async () => {
    f.devices = [other, alias(other)];
  };
  await f.input.choose('desk');
  assert.deepEqual(f.opens, []);
  assert.equal(f.input.active, false);
});

test('preparation, permission and listener races release late streams and never activate a stale listener', async () => {
  for (const stage of ['prepare', 'permission', 'listener']) {
    for (const change of ['cancel', 'timeout', 'generation', 'switch', 'revoke']) {
      const f = await studio({ timeoutMs: change === 'timeout' ? 25 : 5000 });
      const gate = Promise.withResolvers();
      if (stage === 'prepare') f.prepare = () => gate.promise;
      if (stage === 'permission') f.allow = () => gate.promise;
      if (stage === 'listener') f.listen = () => gate.promise;
      const start = f.input.choose('desk');
      await turn();
      assert.equal(f.input.pending, true);
      const signal = f.prepared[0];
      if (change === 'timeout') await start;
      if (change === 'cancel') f.input.stop();
      if (change === 'generation') f.session = 'later';
      if (change === 'revoke') f.approved = false;
      if (change === 'switch') {
        f.allow = f.prepare = f.listen = null;
        await f.input.choose('other');
      }
      gate.resolve(stage === 'permission' ? f.make(desk) : undefined);
      await start;
      await turn();
      await f.list(initial);
      const switched = change === 'switch';
      assert.equal(signal.aborted, true, stage + ' ' + change);
      assert.equal(f.input.active, switched, stage + ' ' + change);
      assert.deepEqual(f.opens, [
        ...(stage === 'prepare' ? [] : ['desk']),
        ...(switched ? ['other'] : []),
      ]);
      for (const track of f.tracks)
        assert.equal(track.stops, track === f.current ? 0 : 1, stage + ' ' + change);
      if (switched) assert.equal(f.current.getSettings().deviceId, 'other');
      f.input.stop();
    }
  }
});

test('auto recovery is consumed even if denied, cancelled, interrupted, or timed out', async () => {
  for (const action of ['deny', 'cancel', 'timeout', 'unplug', 'switch', 'stop']) {
    const f = await studio();
    await f.input.choose('desk');
    await f.list([other]);
    const oldTrack = f.tracks[0];
    const gate = Promise.withResolvers();
    f.allow = () => gate.promise;
    const recovery = f.list(initial);
    await turn();
    assert.equal(f.input.pending, true);
    assert.equal(f.messages.at(-1), '');
    assert.equal(oldTrack.stops, 1);
    f.allow = null;
    if (action === 'deny' || action === 'timeout')
      gate.reject(
        new DOMException('failed', action === 'deny' ? 'NotAllowedError' : 'TimeoutError'),
      );
    else {
      if (action === 'unplug') await f.list([other]);
      if (action === 'switch') await f.input.choose('other');
      if (action === 'cancel' || action === 'stop') f.input.stop();
      gate.resolve(f.make(desk));
    }
    await recovery;
    await f.list(initial);
    assert.deepEqual(
      f.opens,
      action === 'switch' ? ['desk', 'desk', 'other'] : ['desk', 'desk'],
      action,
    );
    assert.equal(f.input.active, action === 'switch');
    assert.equal(f.input.waiting, false);
    if (action !== 'deny' && action !== 'timeout') assert.equal(f.tracks.at(-1).stops, 1, action);
    f.input.stop();
  }
});

test('a changed or ambiguous default cannot silently redirect a live capture', async () => {
  const f = await studio();
  await f.input.choose('default');
  assert.deepEqual(f.opens, ['builtin']);
  await f.list([alias(other), other, builtin]);
  assert.deepEqual(f.opens, ['builtin']);
  assert.equal(f.current.getSettings().deviceId, 'builtin');
  await f.list([other, alias(other)]);
  assert.equal(f.input.waiting, true);
  assert.deepEqual(f.opens, ['builtin']);
  await f.list([other, builtin, alias(other)]);
  assert.deepEqual(f.opens, ['builtin', 'builtin']);
  f.input.stop();
  await f.list([]);
  f.allow = async () => f.make(device('default', '', ''));
  await f.input.choose('default');
  assert.equal(f.input.active, true);
  await f.list([alias(other), other]);
  assert.equal(f.input.active, false);
  await f.list(initial);
  assert.deepEqual(f.opens, ['builtin', 'builtin', 'default']);
  assert.ok(f.tracks.every((t) => t.stops === 1));
});

test('revoking access while disconnected cancels the recovery intent', async () => {
  for (const denied of ['auth', 'list']) {
    const f = await studio();
    await f.input.choose('desk');
    await f.list([other]);
    if (denied === 'auth') f.approved = false;
    else f.scan = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
    await f.input.refresh('devicechange');
    f.approved = true;
    f.scan = null;
    await f.list(initial);
    assert.deepEqual(f.opens, ['desk']);
    assert.equal(f.input.waiting, false);
    assert.equal(f.input.active, false);
  }
});

test('replacing an alias or a returned stream with a different track is rejected before listening', async () => {
  for (const value of [other, device('desk', 'unrelated'), device('default')]) {
    const f = await studio();
    f.allow = async () => f.make(value);
    await f.input.choose('desk');
    assert.deepEqual(f.opens, ['desk']);
    assert.equal(f.tracks[0].stops, 1);
    assert.deepEqual(f.starts, []);
    assert.equal(f.input.waiting, false);
  }
});

test('the last enumeration must finish before acquisition, even if an older success arrives first', async () => {
  const f = await studio(),
    first = Promise.withResolvers(),
    second = Promise.withResolvers();
  f.scan = () => first.promise;
  const start = f.input.choose('desk');
  await turn();
  f.scan = () => second.promise;
  const refresh = f.input.refresh('devicechange');
  first.resolve(initial);
  await turn();
  assert.deepEqual(f.opens, []);
  second.resolve([other]);
  await Promise.all([start, refresh]);
  assert.deepEqual(f.opens, []);
  assert.equal(f.input.pending, false);
});

test('a clone terminating before the source releases the input and ignores a duplicate end', async () => {
  const f = await studio();
  await f.input.choose('desk');
  const end = f.current.onended;
  f.devices = [other];
  f.handlers[0].failed(new DOMException('input ended', 'NotFoundError'));
  await turn();
  end();
  assert.equal(f.input.waiting, true);
  assert.equal(f.messages.length, 1);
  await f.list(initial);
  assert.deepEqual(f.opens, ['desk', 'desk']);
  assert.deepEqual(f.messages.slice(1), ['']);
  f.input.stop();
});

test('a stalled older scan cannot postpone a newer confirmed device indefinitely', async () => {
  const f = await studio();
  const stalled = Promise.withResolvers();
  f.scan = () => stalled.promise;
  const opening = f.input.choose('desk');
  await turn();
  assert.deepEqual(f.opens, []);
  f.scan = null;
  await f.list(initial);
  await turn();
  assert.equal(f.input.active, true);
  stalled.resolve([]);
  await opening;
  await turn();
  assert.deepEqual(f.opens, ['desk']);
  assert.equal(f.input.active, true);
  f.input.stop();
});

test('a permission result is checked against the inventory before listening', async () => {
  for (const after of [[other], [other, device('desk', 'unrelated')], [desk, desk]]) {
    const f = await studio();
    f.allow = async () => {
      f.devices = after;
      return f.make(desk);
    };
    await f.input.choose('desk');
    assert.deepEqual(f.starts, []);
    assert.equal(f.tracks[0].stops, 1);
    assert.equal(f.input.waiting, false);
    await f.list(initial);
    assert.deepEqual(f.opens, ['desk']);
  }
});

test('an explicit default with hidden labels is resolved by the active track, never by name', async () => {
  const f = await studio();
  await f.list([]);
  f.allow = async () => {
    f.devices = initial;
    return f.make(alias(builtin));
  };
  await f.input.choose('default');
  assert.deepEqual(f.opens, ['default']);
  assert.equal(f.input.active, true);
  assert.equal(f.input.choice, 'builtin');
  assert.equal(f.input.inputs.length, 3);
  f.allow = null;
  await f.list([alias(other), other]);
  assert.deepEqual(f.opens, ['default']);
  await f.list([alias(other), other, builtin]);
  assert.deepEqual(f.opens, ['default', 'builtin']);
  f.input.stop();
});

test('changing an unresolved default while permission is open cannot authorize another input', async () => {
  const f = await studio();
  await f.list([]);
  const gate = Promise.withResolvers();
  f.allow = () => gate.promise;
  const start = f.input.choose('default');
  await turn();
  await f.list([alias(other), other]);
  gate.resolve(f.make(other));
  await start;
  await turn();
  assert.deepEqual(f.starts, []);
  assert.equal(f.tracks[0].stops, 1);
  assert.equal(f.input.waiting, false);
  await f.list(initial);
  assert.deepEqual(f.opens, ['default']);
});

test('a visible device clears the disconnected message before recovery and cancellation is final', async () => {
  const f = await studio();
  await f.input.choose('desk');
  f.current.end();
  await turn();
  assert.equal(f.messages.at(-1), '');
  assert.equal(f.input.waiting, true);
  assert.deepEqual(f.opens, ['desk']);
  await f.input.choose('off');
  await f.list(initial);
  await f.input.refresh('resume');
  assert.deepEqual(f.opens, ['desk']);
  assert.equal(f.input.waiting, false);
  assert.equal(f.messages.at(-1), '');
});

test('a missing device list API does not turn an explicit default request into an unchecked capture', async () => {
  let requests = 0;
  const f = await studio({
    devices: {
      getUserMedia: async () => {
        requests++;
        return makeStream(builtin);
      },
    },
  });
  await f.input.choose('default');
  assert.equal(requests, 0);
  assert.equal(f.input.active || f.input.pending || f.input.waiting, false);
  assert.deepEqual(f.starts, []);
});

test('a failed latest list cannot authorize an open or delivery even when it supersedes verification', async () => {
  for (const reason of ['resume', 'list']) {
    for (const during of ['prepare', 'permission']) {
      const f = await studio();
      const held = Promise.withResolvers();
      let scans = 0;
      f.scan = () => (++scans === (during === 'prepare' ? 1 : 2) ? held.promise : initial);
      const opening = f.input.choose('desk');
      await turn();
      f.scan = () => Promise.reject(new Error('inventory unavailable'));
      await f.input.refresh(reason);
      held.resolve(initial);
      await opening;
      await turn();
      assert.equal(f.input.active || f.input.pending || f.input.waiting, false);
      assert.deepEqual(f.starts, []);
      assert.deepEqual(f.opens, during === 'prepare' ? [] : ['desk']);
      assert.ok(f.tracks.every((t) => t.stops === 1));
      f.scan = null;
      await f.list(initial);
      assert.deepEqual(f.starts, []);
    }
  }
});

test('default selection requires a successful inventory and cannot follow a different device before start', async () => {
  const f = await studio();
  await f.list([]);
  f.scan = () => Promise.reject(new Error('inventory unavailable'));
  await f.input.choose('default');
  assert.deepEqual(f.opens, []);
  f.scan = null;
  f.session = null;
  await f.input.choose('default', true);
  await f.list(initial, 'resume');
  assert.equal(f.input.choice, 'off');
  await f.input.choose('default', true);
  assert.equal(f.input.choice, 'builtin');
  await f.list([alias(other), other, builtin]);
  f.session = 'second';
  await f.input.start();
  assert.deepEqual(f.opens, ['builtin']);
  f.input.stop();
});

test('resume or devicechange can discover a missed track end and confirm the same input in one event', async () => {
  for (const reason of ['resume', 'devicechange']) {
    const f = await studio();
    await f.input.choose('desk');
    const old = f.current,
      late = old.onended;
    old.readyState = 'ended';
    await f.input.refresh(reason);
    late();
    await f.input.refresh(reason);
    assert.equal(f.input.active, true);
    assert.notEqual(f.current, old);
    assert.equal(old.stops, 1);
    assert.deepEqual(f.opens, ['desk', 'desk']);
    assert.deepEqual(f.messages, []);
    f.input.stop();
  }
});

test('history and screen diagnostics do not turn a healthy microphone red or mask a later track end', async (t) => {
  const notices = [],
    failures = [],
    reads = Promise.withResolvers();
  const previous = globalThis.MediaStreamTrackProcessor;
  let stopped = 0;
  globalThis.MediaStreamTrackProcessor = class {
    readable = {
      getReader: () => ({
        read: () => reads.promise,
        cancel: async () => {},
      }),
    };
  };
  t.mock.method(globalThis, 'fetch', async (path) => {
    switch (path) {
      case '/api/native-audio/start':
        return Response.json({ transport: 'subscription', startedAt: Date.now() });
      case '/api/native-audio/recovery':
      case '/api/native-audio/context':
        return Response.json({ error: '합성 실패' }, { status: 503 });
      case '/api/audio/raw':
        return Response.json({ durableThrough: 16000 });
      case '/api/native-audio/stop':
        return Response.json({});
      default:
        throw Error('Unexpected request ' + path);
    }
  });
  for (const method of ['connect', 'attach', 'registerClock'])
    t.mock.method(SubscriptionVoiceStream.prototype, method, async () => {});
  const listener = new ContinuousListening({
    sessionId: '11111111-1111-4111-8111-111111111111',
    track: {
      clone: () => ({
        stop: () => {
          stopped++;
        },
      }),
    },
    remote: true,
    onLevel() {},
    onTranscript() {},
    onError: (message) => notices.push(message),
    onCaptureFailure: (error) => failures.push(error),
  });
  t.after(() => {
    listener.close();
    if (previous === undefined) delete globalThis.MediaStreamTrackProcessor;
    else globalThis.MediaStreamTrackProcessor = previous;
  });
  await listener.start();
  listener.acceptFrames({ startFrame: 0, samples: new Int16Array(16000) });
  await turn();
  assert.equal(listener.status().recoveryFailed, true);
  assert.equal(listener.status().missedContexts, 1);
  assert.equal(listener.status().durable, 16000);
  assert.deepEqual(notices, []);
  assert.deepEqual(failures, []);
  assert.equal(stopped, 0);
  reads.resolve({ done: true });
  await turn();
  assert.equal(failures.length, 1);
  assert.equal(failures[0].name, 'NotFoundError');
  assert.equal(notices.length, 1);
  assert.equal(stopped, 1);
});
