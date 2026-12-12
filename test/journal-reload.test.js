import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JournalStore } from '../server/journal-store.js';

const entry = {
  id: 'aabbccdd-1234-4234-8234-123456789abc',
  sessionId: '12345678-1111-4222-8333-123456789000',
  at: 100,
  personaId: 'streamer',
  name: '방장',
  text: '오늘의 이야기',
  witnesses: ['a', 'b'],
  fictional: false,
  pinned: false,
  title: '합성 방송',
};

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'nagneon-journal-load-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new JournalStore(dir);
  store.load();
  store.save({ version: 1, revision: 1, entries: [entry] });
  return { dir, store };
}

test('each index candidate is read once, returning an independent copy on every load', async (t) => {
  const { dir } = await fixture(t);
  const reader = new JournalStore(dir);
  const check = t.mock.method(reader, 'readSnapshot');
  const one = reader.load();
  assert.equal(check.mock.callCount(), 1);
  one.entries[0].witnesses.reverse();
  assert.deepEqual(reader.data.entries[0].witnesses, ['a', 'b']);
  assert.deepEqual(reader.rows.get(entry.id).entry.witnesses, ['a', 'b']);
  reader.save({ ...one, revision: 2 });
  assert.equal(check.mock.callCount(), 1);
  const two = reader.load();
  assert.equal(check.mock.callCount(), 2);
  assert.deepEqual(two.entries[0].witnesses, ['b', 'a']);
  two.entries[0].witnesses.length = 0;
  reader.save({ ...two, revision: 3 });
  assert.deepEqual(new JournalStore(dir).load().entries[0].witnesses, []);
});

test('invalid primary falls back once and a failed reload cannot publish a stale candidate', async (t) => {
  const { store, dir } = await fixture(t);
  store.save({ version: 1, revision: 2, entries: [{ ...entry, text: '새 원문' }] });
  const chunk = join(store.chunkDir, store.current.chunks.aa + '.json');
  const good = await readFile(chunk);
  await writeFile(chunk, 'corrupt');
  const reader = new JournalStore(dir);
  const check = t.mock.method(reader, 'readSnapshot');
  const fallback = reader.load();
  assert.equal(check.mock.callCount(), 2);
  assert.equal(fallback.revision, 1);
  assert.equal(reader.recoveredFrom, store.file + '.bak.1');
  const backupChunk = join(store.chunkDir, reader.current.chunks.aa + '.json');
  await writeFile(backupChunk, 'invalid backup');
  const previous = reader.current;
  assert.throws(() => reader.load(), /손상/);
  assert.equal(check.mock.callCount(), 4);
  assert.equal(reader.current, previous);
  assert.deepEqual(reader.data, fallback);
  await writeFile(chunk, good);
  const recovered = reader.load();
  assert.equal(check.mock.callCount(), 5);
  assert.equal(recovered.revision, 2);
  assert.equal(recovered.entries[0].text, '새 원문');
  assert.equal(reader.recoveredFrom, null);
});
