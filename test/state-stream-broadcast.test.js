import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { StateFeed } from '../server/state-stream.js';
import { applyStatePatch } from '../shared/state-patch.js';

function receiver(currentState, patches = true) {
  const response = new EventEmitter();
  const frames = [];
  const client = { accept: true, frames, drain: () => response.emit('drain') };
  response.write = (frame) => {
    if (frame.startsWith(':')) return client.accept;
    frames.push(frame);
    const data = JSON.parse(frame.slice(frame.indexOf('data: ') + 6));
    if (frame.startsWith('event: chat-display')) {
      client.state.settings.showStreamerMessages = data.showStreamerMessages;
    } else if (frame.startsWith('event: state-patch')) {
      client.state = applyStatePatch(client.state, data);
    } else client.state = data;
    return client.accept;
  };
  client.feed = new StateFeed(response, { patches, currentState });
  return client;
}

const msg = (n) => ({ id: String(n), text: '합성 채팅 ' + n + ' '.repeat(100) });
const fresh = () => ({
  settings: { showStreamerMessages: true, mode: 'rehearsal' },
  messages: Array.from({ length: 40 }, (_, i) => msg(i)),
  calls: 0,
});

test('a blocked display toggle reconciles even when the latest snapshot equals the original', () => {
  const source = fresh();
  const client = receiver(() => source);
  client.feed.send(source);
  const original = client.state.messages;
  client.accept = false;
  source.settings.showStreamerMessages = false;
  client.feed.display({ showStreamerMessages: false });
  assert.equal(client.state.settings.showStreamerMessages, false);
  source.settings.showStreamerMessages = true;
  client.feed.display({ showStreamerMessages: true });
  assert.equal(client.frames.length, 2);
  client.accept = true;
  client.drain();
  assert.deepEqual(client.state, source);
  assert.equal(client.state.messages, original);
  client.feed.send(source);
  assert.equal(client.frames.length, 3);
  client.feed.close();
});

test('one public snapshot per broadcast, independent patch bases, no stale nested data', () => {
  const source = fresh();
  let serializations = 0;
  Object.defineProperty(source, 'toJSON', {
    value() { serializations++; return { ...this }; },
  });
  const a = receiver(() => source);
  const b = receiver(() => source);
  const full = receiver(() => source, false);
  const feeds = new Set([a.feed, b.feed, full.feed]);
  const publish = () => {
    const before = serializations;
    StateFeed.broadcast(feeds, source);
    assert.equal(serializations, before + 1);
  };
  publish();
  const first = a.state.messages[3];
  a.accept = false;
  source.calls++;
  publish();
  source.messages.splice(0, 1);
  source.messages.push(msg(40));
  source.settings.mode = 'live';
  publish();
  assert.equal(a.state.messages[0].id, '0');
  assert.equal(a.frames.length, 2);
  for (const x of [b, full]) assert.deepEqual(x.state, { ...source });
  a.accept = true;
  a.drain();
  assert.equal(a.state.messages[2], first);
  assert.deepEqual(a.state, { ...source });
  const late = receiver(() => source);
  feeds.add(late.feed);
  source.messages.reverse();
  source.messages[2].text = '교정한 내용';
  publish();
  assert.match(late.frames[0], /^data: /);
  for (const x of [a, b, full, late]) assert.deepEqual(x.state, { ...source });
  delete source.calls;
  publish();
  for (const x of [a, b, full, late]) {
    assert.deepEqual(x.state, { ...source });
    x.feed.close();
  }
  const before = serializations;
  StateFeed.broadcast(feeds, source);
  assert.equal(serializations, before);
});

test('display-only changes belong to one client and do not affect sibling cursors or retry', () => {
  const source = fresh();
  const a = receiver(() => source);
  const b = receiver(() => source);
  const send = () => StateFeed.broadcast([a.feed, b.feed], source);
  send();
  a.feed.display({ showStreamerMessages: false });
  assert.equal(b.state.settings.showStreamerMessages, true);
  source.circular = source;
  assert.throws(send, /circular/i);
  delete source.circular;
  source.calls++;
  send();
  assert.deepEqual(a.state, source);
  assert.deepEqual(b.state, source);
  assert.ok(a.frames.at(-1).includes('showStreamerMessages'));
  assert.ok(!b.frames.at(-1).includes('showStreamerMessages'));
  source.messages[0].id = '2';
  send();
  for (const x of [a, b]) {
    assert.deepEqual(x.state, source);
    x.feed.close();
  }
});

test('all stalled clients skip encoding and each resumes with the newest public state', () => {
  let source = fresh();
  const clients = [receiver(() => source), receiver(() => source)];
  const broadcast = () => StateFeed.broadcast(clients.map((x) => x.feed), source);
  for (const x of clients) x.accept = false;
  broadcast();
  source.circular = source;
  assert.doesNotThrow(broadcast);
  source = fresh();
  source.messages = [msg(333)];
  for (const x of clients) {
    x.accept = true;
    x.drain();
    assert.deepEqual(x.state, source);
    assert.equal(x.frames.length, 2);
    x.feed.close();
  }
});

test('authenticated HTTP subscribers share one event and reconnect with a fresh snapshot', { timeout: 15000 }, async (t) => {
  const { startServer } = await import('../server/index.js');
  const service = await startServer({
    port: 0,
    persist: false,
    localSpeech: false,
    provider: { status: () => ({ configured: false }) },
  });
  const studio = service.studio;
  const streams = [];
  t.after(async () => {
    for (const stream of streams) stream.abort();
    await service.close();
  });
  async function connect(usePatches) {
    const abort = new AbortController();
    streams.push(abort);
    const response = await fetch(service.url + '/api/events' + (usePatches ? '?transport=patches' : ''), {
      signal: abort.signal,
      headers: { Authorization: 'Bearer ' + service.accessToken },
    });
    assert.equal(response.status, 200);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffered = '';
    let current;
    return async () => {
      while (!buffered.includes('\n\n')) {
        const { done, value } = await reader.read();
        assert.equal(done, false);
        buffered += value;
      }
      const cut = buffered.indexOf('\n\n');
      const frame = buffered.slice(0, cut);
      buffered = buffered.slice(cut + 2);
      const data = JSON.parse(frame.slice(frame.indexOf('data: ') + 6));
      if (frame.startsWith('data:')) current = data;
      else {
        assert.ok(usePatches);
        assert.match(frame, /^event: state-patch/);
        current = applyStatePatch(current, data);
      }
      return current;
    };
  }
  const a = await connect(true);
  const b = await connect(true);
  const legacy = await connect(false);
  for (const next of [a, b, legacy]) assert.deepEqual((await next()).messages, []);
  let reads = 0;
  const event = studio.state();
  event.messages = Array.from({ length: 80 }, (_, i) => msg(i));
  event.accounting = { toJSON() { reads++; return { value: 7 }; } };
  for (const label of ['원문', '교정']) {
    event.messages[4].text = label;
    studio.emit('state', event);
    for (const next of [a, b, legacy]) {
      const received = await next();
      assert.deepEqual(received.messages, event.messages);
      assert.deepEqual(received.accounting, { value: 7 });
    }
  }
  assert.equal(reads, 2);
  const latest = await (await connect(true))();
  assert.equal(latest.accounting, undefined);
  assert.deepEqual(latest.messages, []);
});
