import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { ConversationJournal } from '../server/conversation-journal.js';
import { liveViewerContext } from '../server/viewer-context.js';

const sessionId = randomUUID();
function add(journal, text, witnesses = ['a', 'b'], extra = {}) {
  const item = {
    id: randomUUID(),
    time: journal.data.revision + 1,
    name: '방장',
    personaId: 'streamer',
    text,
    ...extra,
  };
  journal.record(item, { sessionId, witnesses });
  return item;
}
const sources = (quotes) => quotes.map((q) => q.sourceId);

test('long and short questions agree on repeated pairs, exact hits, roots and UTF-16 boundaries', () => {
  const journal = new ConversationJournal();
  const question = '가나가나 달빛정원 사과조합 봄날 ABCD 잔디𐐀별';
  const padding = Array.from({ length: 30 }, (_, i) => '다른검색문장' + i).join(' ');
  for (const text of [
    '가나 가나 가나 달빛 정원 ABXY 봄날 사과',
    '가나가나 달빛정원 사과조합 ABCD 잔디𐐀별',
    '나가 나가 나가 빛정 빛정 빛정 잔디𐐀',
    '나가 가나 사과 봄날',
    '없는 내용',
  ])
    add(journal, text);
  const direct = journal.prepareMatches(question);
  const indexed = journal.prepareMatches(question + ' ' + padding);
  const entries = journal.data.entries;
  for (const entry of [...entries, ...entries.slice().reverse()]) {
    assert.deepEqual(indexed(entry), direct(entry));
  }
  assert.deepEqual(indexed(entries[0]), [
    { word: '가나가나', match: 1 / 3 },
    { word: '달빛정원', match: 1 / 3 },
    { word: '봄날', match: 1 },
    { word: '사과', match: 1 },
  ]);
  assert.equal(indexed(entries[1])[0].match, 1);
  assert.ok(!indexed(entries[2]).some((hit) => hit.word === '가나가나'));
  assert.equal(indexed(entries[3])[0].match, 0.5);
  assert.deepEqual(indexed(entries[4]), []);
});

test('match a shared entry once per request, including misses, while keeping visibility and exclusions per viewer', (t) => {
  const j = new ConversationJournal();
  const shared = add(j, '정원에 달빛이 비친다');
  add(j, '풍경 소리');
  const first = add(j, '정원 앞', ['a']);
  const second = add(j, '정원 뒤', ['b']);
  const skip = add(j, '정원 밖');
  add(j, '정원 '.repeat(10), ['a', 'b'], { transcription: { source: 'microphone' } });
  const lookup = t.mock.method(j, 'normalizedText');
  const request = j.forRequest();
  assert.deepEqual(sources(request.recall('a', '정원', [skip.id])), [shared.id, first.id]);
  assert.deepEqual(sources(request.recall('b', '정원', [skip.id, shared.id])), [second.id]);
  assert.deepEqual(sources(request.recall('b', '정원', [skip.id])), [shared.id, second.id]);
  assert.deepEqual(request.recall('absent', '정원'), []);
  assert.equal(lookup.mock.callCount(), 4);
  request.recall('a', '정원');
  assert.equal(lookup.mock.callCount(), 5);
  j.forRequest().recall('a', '정원');
  assert.equal(lookup.mock.callCount(), 9);
});

test('rare words are weighted within the eligible history, independent of viewer order', () => {
  const j = new ConversationJournal();
  const x = add(j, '정원'),
    y = add(j, '은하수');
  const xs = [],
    ys = [];
  for (let i = 0; i < 4; i++) {
    xs.push(add(j, '정원 ' + i, ['a']).id);
    ys.push(add(j, '은하수 ' + i, ['b']).id);
  }
  const expected = { a: [y.id, ...xs.slice(-2)], b: [x.id, ...ys.slice(-2)] };
  for (const order of [
    ['a', 'b'],
    ['b', 'a'],
  ]) {
    const request = j.forRequest();
    for (const id of order) {
      assert.deepEqual(sources(request.recall(id, '정원 은하수')), expected[id]);
      assert.deepEqual(
        request.recall(id, '정원 은하수', [x.id]),
        j.recall(id, '정원 은하수', [x.id]),
      );
    }
  }
});

test('change of question, correction, pin, append and deletion invalidate request matching', (t) => {
  const j = new ConversationJournal();
  const voice = add(j, '구슬', ['a'], { transcription: { source: 'microphone' } });
  const request = j.forRequest();
  const prep = t.mock.method(j, 'prepareMatches');
  request.recall('a', '구슬');
  request.recall('b', '별빛');
  request.recall('a', '별빛');
  assert.equal(prep.mock.callCount(), 2);
  j.annotateTranscription(voice.id, { text: '별빛', confidence: 0.98, at: 9, reason: '문맥' });
  assert.equal(request.recall('a', '별빛')[0].transcriptionCorrection.text, '별빛');
  j.pin(voice.id, true);
  request.recall('a', '별빛');
  const more = add(j, '별빛');
  assert.deepEqual(sources(request.recall('b', '별빛')), [more.id]);
  j.forget([voice.id]);
  assert.deepEqual(sources(request.recall('a', '별빛')), [more.id]);
  assert.equal(prep.mock.callCount(), 6);
  assert.equal(request.data, j.data);
});

test('live packets keep witnessed donations anonymous, copies independent and the latest 35 sources excluded', () => {
  const j = new ConversationJournal();
  const gift = add(j, '함께한 밤', ['a'], {
    personaId: 'anonymous',
    name: '익명의 관객',
    donation: { amount: 20, anonymous: true },
    kind: 'donation',
  });
  const history = Array.from({ length: 36 }, (_, i) => add(j, '후원 ' + i));
  const personas = [{ id: 'a' }, { id: 'b' }];
  const audience = { eligible: ['a', 'b'], members: personas.map((p) => ({ ...p, joinedAt: 0 })) };
  const context = (journal) =>
    liveViewerContext(audience, personas, history, null, {
      journal,
      speech: '익명 후원 20포인트',
      now: 1000,
    });
  const request = j.forRequest();
  const actual = context(request);
  assert.deepEqual(actual, context(j));
  const { a, b } = actual.viewerContext;
  assert.deepEqual(sources(a.recollections), [gift.id, history[0].id]);
  assert.deepEqual(sources(b.recollections), [history[0].id]);
  assert.equal(a.recollections[0].speakerId, 'anonymous');
  assert.equal(a.recollections[0].speaker, '익명의 관객');
  a.recollections[0].donation.amount = 7;
  assert.equal(context(request).viewerContext.a.recollections[0].donation.amount, 20);
});
