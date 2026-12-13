import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ConversationJournal, JOURNAL_LIMIT, JournalData } from '../server/conversation-journal.js';
import { JournalStore } from '../server/journal-store.js';
import { LONG_SPEECH_FORMAT } from '../server/profile-capabilities.js';

const sessionId = randomUUID();
const message = (text = '정원의 물결') => ({
  id: randomUUID(),
  time: 10,
  name: '방장',
  personaId: 'streamer',
  text,
  transcription: { source: 'microphone' },
});
const correction = { text: '정원의 물길', confidence: 0.96, reason: '문맥', at: 11 };
const append = (journal, item) => journal.record(item, { sessionId, witnesses: ['a', 'b', 'a'] });

async function fixture(t, protect) {
  const dir = await mkdtemp(join(tmpdir(), 'backseat-append-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new JournalStore(dir);
  const journal = new ConversationJournal(store.load(), store.writer(protect));
  return { store, journal, reload: () => new JournalStore(dir).load() };
}

test('new speech is fully validated once at the store and published only after the index commits', async (t) => {
  const { store, journal, reload } = await fixture(t);
  const first = message();
  append(journal, first);
  journal.annotateTranscription(first.id, correction);
  const previous = journal.data;
  const parse = t.mock.method(JournalData, 'parse');
  const save = store.index.save.bind(store.index);
  t.mock.method(store.index, 'save', (next) => {
    assert.equal(journal.data, previous);
    assert.equal(store.current.revision, previous.revision);
    return save(next);
  });
  const last = message('새 발언');
  append(journal, last);
  append(journal, last);
  assert.equal(parse.mock.callCount(), 1);
  assert.equal(parse.mock.calls[0].arguments[0].entries[0], previous.entries[0]);
  assert.equal(journal.data.revision, previous.revision + 1);
  assert.notEqual(journal.data.entries[0], previous.entries[0]);
  assert.notEqual(journal.data.entries[0], store.data.entries[0]);
  previous.entries[0].witnesses.push('old');
  previous.entries[0].transcription.correction.text = '이전 사본 오염';
  last.transcription.source = 'external';
  assert.deepEqual(journal.data, reload());
  assert.deepEqual(journal.data.entries[0].witnesses, ['a', 'b']);
  assert.equal(journal.data.entries[0].transcription.correction.text, correction.text);
  journal.data.entries[0].witnesses.push('reader');
  assert.deepEqual(store.rows.get(first.id).entry.witnesses, ['a', 'b']);
});

test('ordinary adapters never borrow live nested data, even if they expose an unrelated append method', () => {
  let reject = false;
  const save = (data) => {
    data.entries[0].witnesses.length = 0;
    if (data.entries[0].donation) data.entries[0].donation.amount = 99;
    if (reject) throw Error('write rejected');
  };
  save.append = () => assert.fail('unexpected adapter');
  const journal = new ConversationJournal(undefined, save);
  append(journal, {
    id: randomUUID(),
    time: 1,
    name: '익명의 관객',
    personaId: 'anonymous',
    text: '달빛',
    kind: 'donation',
    donation: { amount: 12, anonymous: true },
  });
  const before = journal.data;
  reject = true;
  assert.throws(() => append(journal, message()), /write rejected/);
  assert.equal(journal.data, before);
  assert.equal(before.entries[0].donation.amount, 12);
  assert.deepEqual(before.entries[0].witnesses, ['a', 'b']);
});

test('malformed old rows and incompatible readers block an append before publication', async (t) => {
  const guard = [];
  const { journal, reload } = await fixture(t, (format) => {
    guard.push(format);
    if (format) throw Error('reader too old');
  });
  append(journal, message());
  const before = structuredClone(journal.data);
  journal.data.entries[0].witnesses.push('constructor');
  assert.throws(() => append(journal, message()), /witnesses/);
  journal.data.entries[0].witnesses.pop();
  assert.throws(() => append(journal, message('장'.repeat(3001))), /reader too old/);
  assert.deepEqual(guard, [null, LONG_SPEECH_FORMAT]);
  assert.deepEqual(journal.data, before);
  assert.deepEqual(reload(), before);
});

test('append, correction, pin and delete failures preserve data and cache through restart and retry', async (t) => {
  const { journal, store, reload } = await fixture(t);
  const first = message(),
    next = message('새 길');
  append(journal, first);
  for (const act of [
    () => append(journal, next),
    () => journal.annotateTranscription(first.id, correction),
    () => journal.pin(first.id, true),
    () => journal.forget([next.id]),
  ]) {
    journal.recall('a', '정원');
    const data = journal.data,
      expected = structuredClone(data);
    const cache = new Map(journal.normalized),
      disk = await readFile(store.file);
    const fail = t.mock.method(store.index, 'save', () => {
      throw Error('index rejected');
    });
    assert.throws(act, /index rejected/);
    fail.mock.restore();
    assert.equal(journal.data, data);
    assert.deepEqual(data, expected);
    assert.deepEqual(journal.normalized, cache);
    assert.deepEqual(await readFile(store.file), disk);
    assert.deepEqual(reload(), expected);
    act();
    assert.equal(journal.data.revision, expected.revision + 1);
    assert.deepEqual(reload(), journal.data);
  }
  assert.equal(journal.data.entries.length, 1);
  assert.equal(journal.data.entries[0].pinned, true);
  assert.deepEqual(journal.data.entries[0].transcription.correction, correction);
});

test('at capacity a failed append keeps the oldest unpinned source and a damaged retry recovers the backup', async (t) => {
  const { store, reload } = await fixture(t);
  const entries = Array.from({ length: JOURNAL_LIMIT }, (_, i) => ({
    id: randomUUID(),
    sessionId,
    at: i,
    personaId: 'a',
    name: '가',
    text: '단서 ' + i,
    witnesses: ['a'],
    fictional: false,
    title: '',
    pinned: i === 0,
  }));
  store.save({ version: 1, revision: 1, entries });
  const j = new ConversationJournal(store.load(), store.writer());
  const before = j.data,
    next = message();
  const failure = t.mock.method(store.index, 'save', () => {
    throw Error('disk full');
  });
  assert.throws(() => append(j, next), /disk full/);
  failure.mock.restore();
  assert.equal(j.data, before);
  assert.ok(j.normalized.has(entries[1].id));
  assert.deepEqual(reload(), before);
  append(j, next);
  assert.equal(j.data.entries.length, JOURNAL_LIMIT);
  assert.equal(j.data.entries[0].id, entries[0].id);
  assert.equal(j.data.entries[1].id, entries[2].id);
  assert.equal(j.data.entries.at(-1).id, next.id);
  assert.ok(!j.normalized.has(entries[1].id));
  assert.deepEqual(reload(), j.data);
  await writeFile(
    join(store.chunkDir, store.current.chunks[next.id.slice(0, 2)] + '.json'),
    'damaged',
  );
  const fresh = new JournalStore(store.dir);
  assert.deepEqual(fresh.load(), before);
  assert.ok(fresh.recoveredFrom && fresh.warnings.length);
});
