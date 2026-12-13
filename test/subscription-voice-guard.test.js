import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { attachSubscriptionVoiceGuard } from '../desktop/subscription-voice-guard.cjs';
function setup() {
  const contents = new EventEmitter(),
    window = new EventEmitter();
  let destroyed = 0,
    stops = 0;
  Object.assign(window, {
    webContents: contents,
    isDestroyed: () => destroyed > 0,
    destroy() {
      destroyed++;
      window.emit('closed');
    },
  });
  const voice = {
    session: { active: true },
    stop() {
      stops++;
      return Promise.resolve();
    },
  };
  const dispose = attachSubscriptionVoiceGuard({ window, voice });
  return {
    contents,
    voice,
    dispose,
    get destroyed() {
      return destroyed;
    },
    get stops() {
      return stops;
    },
  };
}
test('renderer process crash stops orphaned voice once without destroying the app window', () => {
  const p = setup();
  p.contents.emit('render-process-gone');
  p.contents.emit('render-process-gone');
  assert.equal(p.destroyed, 0);
  assert.equal(p.stops, 1);
  p.dispose();
});
test('transient unresponsive lag or heartbeat delay never destroys window or drops voice', async () => {
  const p = setup();
  p.contents.emit('unresponsive');
  p.voice.session = { active: true, stopReason: 'heartbeat-timeout' };
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(p.destroyed, 0);
  assert.equal(p.stops, 0);
  p.dispose();
});
test('inactive voice session does not trigger stop on render-process-gone', () => {
  const p = setup();
  p.voice.session.active = false;
  p.contents.emit('render-process-gone');
  assert.equal(p.destroyed, 0);
  assert.equal(p.stops, 0);
  p.dispose();
});
