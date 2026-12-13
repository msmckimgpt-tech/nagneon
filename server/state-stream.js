// Compute a public wire snapshot once per synchronous broadcast. The source
// can be mutated between calls. Keep only JSON values, never source references.
function snapshot(serialized) {
  const current = JSON.parse(serialized);
  return {
    current,
    serialized,
    fields: new Map(Object.entries(current).map(([key, value]) => [key, JSON.stringify(value)])),
  };
}

function messageChanges(before, after, full) {
  const old = new Map(before.map((m) => [m.id, m]));
  const next = new Set(after.map((m) => m.id));
  if (old.size !== before.length || next.size !== after.length) return;
  const removed = before.filter((m) => !next.has(m.id)).map((m) => m.id);
  const upsert = after.filter((m) => JSON.stringify(m) !== JSON.stringify(old.get(m.id)));
  const expected = [
    ...before.filter((m) => next.has(m.id)).map((m) => m.id),
    ...after.filter((m) => !old.has(m.id)).map((m) => m.id),
  ];
  const order = after.map((m) => m.id);
  const delta = { removed, upsert };
  if (order.some((id, i) => id !== expected[i])) delta.order = order;
  return JSON.stringify(delta).length < full.length ? delta : undefined;
}

function frameFor(previous, next, reconcileDisplay) {
  const { current, fields, serialized } = next;
  if (!previous || Object.keys(previous.current).some((key) => !fields.has(key))) {
    return `data: ${serialized}\n\n`;
  }
  const set = Object.create(null);
  let messages;
  for (const [key, value] of Object.entries(current)) {
    if (fields.get(key) === previous.fields.get(key) && !(key === 'settings' && reconcileDisplay)) {
      continue;
    }
    if (key === 'messages') {
      messages = messageChanges(previous.current.messages || [], value, fields.get(key));
      if (messages) continue;
    }
    set[key] = value;
  }
  if (!Object.keys(set).length && !messages) return '';
  const patch = JSON.stringify({ set, ...(messages ? { messages } : {}) });
  return patch.length < serialized.length
    ? `event: state-patch\ndata: ${patch}\n\n`
    : `data: ${serialized}\n\n`;
}

export class StateStream {
  previous = null;
  reconcileDisplay = false;

  displayed(value) {
    // A separate chat-display frame may have changed the client even when the
    // next full state equals the last snapshot (including after backpressure).
    this.reconcileDisplay =
      this.previous?.current.settings?.showStreamerMessages !== value.showStreamerMessages;
  }

  encode(state, batch = {}) {
    const serialized = (batch.serialized ??= JSON.stringify(state));
    if (!this.reconcileDisplay && serialized === this.previous?.serialized) return '';
    const next = (batch.snapshot ??= snapshot(serialized));
    // Only listeners whose last accepted snapshot is identical can share a delta.
    // The short-lived batch never becomes part of the next snapshot.
    if (batch.base !== this.previous || batch.reconcileDisplay !== this.reconcileDisplay) {
      batch.frame = frameFor(this.previous, next, this.reconcileDisplay);
      batch.base = this.previous;
      batch.reconcileDisplay = this.reconcileDisplay;
    }
    this.previous = next;
    this.reconcileDisplay = false;
    return batch.frame;
  }
}

// A stalled window gets the latest snapshot after drain, not an unbounded
// backlog of historical snapshots. The last accepted frame remains the base.
export class StateFeed {
  static broadcast(feeds, state) {
    const batch = {};
    for (const feed of feeds) feed.send(state, batch);
  }

  constructor(response, { patches = false, currentState }) {
    this.response = response;
    this.currentState = currentState;
    this.encoder = patches ? new StateStream() : null;
    this.blocked = false;
    this.dirty = false;
    this.closed = false;
    this.drain = () => {
      this.blocked = false;
      if (this.dirty) {
        this.dirty = false;
        this.send(this.currentState());
      }
    };
    response.on('drain', this.drain);
  }
  write(frame) {
    if (this.closed || !frame) return;
    if (this.blocked) {
      this.dirty = true;
      return;
    }
    this.blocked = !this.response.write(frame);
  }
  send(state, batch = {}) {
    if (this.closed) return;
    if (this.blocked) {
      this.dirty = true;
      return;
    }
    this.write(
      this.encoder
        ? this.encoder.encode(state, batch)
        : `data: ${(batch.serialized ??= JSON.stringify(state))}\n\n`,
    );
  }
  display(value) {
    if (!this.closed && !this.blocked) this.encoder?.displayed(value);
    this.write(`event: chat-display\ndata: ${JSON.stringify(value)}\n\n`);
  }
  heartbeat() {
    if (!this.blocked) this.write(': heartbeat\n\n');
  }
  close() {
    this.closed = true;
    this.response.off('drain', this.drain);
  }
}
