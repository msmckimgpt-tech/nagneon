import test from 'node:test';
import assert from 'node:assert/strict';
import { createMessageStreamExtractor } from '../server/stream-messages.js';
import { OpenAIProvider } from '../server/provider.js';
import { ConfiguredApiProvider } from '../server/configured-api-provider.js';
import { OllamaProvider } from '../server/ollama-provider.js';
import { Studio } from '../server/studio.js';
import { Audience } from '../server/audience.js';
import { defaults } from '../shared/defaults.js';

function sseStream(events) {
  const encoder = new TextEncoder();
  let i = 0;
  return new ReadableStream({
    pull(controller) {
      if (i >= events.length) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(`data: ${events[i++]}\n\n`));
    },
  });
}

function ndjsonStream(rows) {
  const encoder = new TextEncoder();
  let i = 0;
  return new ReadableStream({
    pull(controller) {
      if (i >= rows.length) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(JSON.stringify(rows[i++]) + '\n'));
    },
  });
}

test('createMessageStreamExtractor emits completed messages across chunk splits and handles braces/escapes inside strings', () => {
  const got = [];
  const ex = createMessageStreamExtractor((m, idx) => got.push({ idx, m }));

  const sample = JSON.stringify({
    messages: [
      { personaId: 'momo', text: '중괄호 {테스트} "따옴표" ㅋㅋ' },
      { personaId: 'pop', text: '두번째 [배열] \\"이스케이프\\"' },
    ],
    positiveMoment: null,
  });

  // 7바이트씩 잘게 쪼개서 스트리밍 시뮬레이션
  for (let i = 0; i < sample.length; i += 7) {
    ex.push(sample.slice(i, i + 7));
  }

  assert.equal(got.length, 2);
  assert.equal(got[0].idx, 0);
  assert.equal(got[0].m.text, '중괄호 {테스트} "따옴표" ㅋㅋ');
  assert.equal(got[1].idx, 1);
  assert.equal(got[1].m.text, '두번째 [배열] \\"이스케이프\\"');
});

test('OpenAIProvider streams SSE deltas incrementally via onStreamMessage and falls back on application/json', async () => {
  const fullJson = JSON.stringify({
    messages: [
      {
        personaId: 'momo',
        text: '벽에 던지네 ㅋㅋ',
        kind: 'chat',
        spoiler: false,
        replyTo: null,
        advice: false,
        meme: false,
        intent: 'reaction',
        donationFollowup: false,
      },
      {
        personaId: 'pop',
        text: 'ㅋㅋㅋㅋㅋ',
        kind: 'chat',
        spoiler: false,
        replyTo: null,
        advice: false,
        meme: false,
        intent: 'reaction',
        donationFollowup: false,
      },
    ],
    positiveMoment: null,
    clipPicks: [],
    viewerChanges: [],
  });

  const chunks = [
    JSON.stringify({ type: 'response.output_text.delta', delta: fullJson.slice(0, fullJson.indexOf('},{') + 1) }),
    JSON.stringify({ type: 'response.output_text.delta', delta: fullJson.slice(fullJson.indexOf('},{') + 1) }),
    JSON.stringify({
      type: 'response.completed',
      response: { status: 'completed', usage: { input_tokens: 100, output_tokens: 50 } },
    }),
    '[DONE]',
  ];

  const streamed = [];
  const openai = new OpenAIProvider({ OPENAI_API_KEY: 'test-key' }, async (_url, init) => {
    assert.equal(JSON.parse(init.body).stream, true);
    return new Response(sseStream(chunks), {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
  });

  const res = await openai.react(
    {
      settings: structuredClone(defaults),
      speech: '폭탄 던짐',
      onStreamMessage: (m) => streamed.push(m.text),
    },
    new AbortController().signal,
  );
  assert.deepEqual(streamed, ['벽에 던지네 ㅋㅋ', 'ㅋㅋㅋㅋㅋ']);
  assert.equal(res.observation.messages.length, 2);
  assert.equal(res.observation.positiveMoment.positive, false);

  // Fallback when mock server replies with regular application/json
  const fallbackProvider = new OpenAIProvider({ OPENAI_API_KEY: 'test-key' }, async () => {
    return new Response(JSON.stringify({ status: 'completed', output_text: fullJson }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  const fbRes = await fallbackProvider.react(
    { settings: structuredClone(defaults), speech: '폭탄 던짐', onStreamMessage: () => {} },
    new AbortController().signal,
  );
  assert.equal(fbRes.observation.messages.length, 2);
});

test('ConfiguredApiProvider and OllamaProvider stream messages incrementally via SSE / NDJSON', async () => {
  const bodyObj = {
    messages: [
      {
        personaId: 'momo',
        text: '개웃기네 ㅋㅋ',
        kind: 'chat',
        spoiler: false,
        replyTo: null,
        advice: false,
        meme: false,
        intent: 'reaction',
        donationFollowup: false,
      },
    ],
    positiveMoment: null,
    clipPicks: [],
    viewerChanges: [],
  };
  const bodyStr = JSON.stringify(bodyObj);

  const configured = new ConfiguredApiProvider(
    {
      kind: 'openai',
      protocol: 'chat-completions',
      base: 'https://example.com/v1',
      model: 'custom-model',
      vision: false,
      webSearch: false,
    },
    async (_url, init) => {
      assert.equal(JSON.parse(init.body).stream, true);
      return new Response(
        sseStream([
          JSON.stringify({ choices: [{ delta: { content: bodyStr.slice(0, 60) } }] }),
          JSON.stringify({ choices: [{ delta: { content: bodyStr.slice(60) }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 20 } }),
          '[DONE]',
        ]),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      );
    },
  );
  configured.key = 'test-key';
  const sseSeen = [];
  const cfgRes = await configured.react(
    { settings: structuredClone(defaults), speech: '안녕', onStreamMessage: (m) => sseSeen.push(m.text) },
    new AbortController().signal,
  );
  assert.deepEqual(sseSeen, ['개웃기네 ㅋㅋ']);
  assert.equal(cfgRes.observation.messages[0].text, '개웃기네 ㅋㅋ');

  const ollama = new OllamaProvider({ OLLAMA_MODEL: 'fixture-gguf' }, async (url, init) => {
    if (String(url).endsWith('/show')) {
      return new Response(JSON.stringify({ details: { format: 'gguf' }, capabilities: ['completion'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    assert.equal(JSON.parse(init.body).stream, true);
    return new Response(
      ndjsonStream([
        { message: { content: bodyStr.slice(0, 60) }, done: false },
        { message: { content: bodyStr.slice(60) }, done: true, prompt_eval_count: 10, eval_count: 15 },
      ]),
      { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } },
    );
  });
  const ndjsonSeen = [];
  const olRes = await ollama.react(
    { settings: structuredClone(defaults), speech: '안녕', onStreamMessage: (m) => ndjsonSeen.push(m.text) },
    new AbortController().signal,
  );
  assert.deepEqual(ndjsonSeen, ['개웃기네 ㅋㅋ']);
  assert.equal(olRes.observation.messages[0].text, '개웃기네 ㅋㅋ');
});

test('Studio admits streamed messages immediately under server guards without duplicate delivery at completion', async (t) => {
  let now = 100_000;
  const s = new Studio({
    settings: {
      ...structuredClone(defaults),
      mode: 'live',
      lurkRatio: 0,
      slowModeSeconds: 0,
      chatPace: 4,
      blockedWords: ['금칙어'],
      spoilerGuard: true,
      autoHighlights: false,
    },
    audience: new Audience(undefined, () => {}, () => 0.5),
    now: () => now,
    random: () => 0.5,
    provider: {
      status: () => ({ configured: true }),
      react: async (args) => {
        now += 1500;
        args.onStreamMessage({
          personaId: 'momo',
          text: '첫 스트림 반응 ㅋㅋ',
          kind: 'chat',
          spoiler: false,
          replyTo: null,
          advice: false,
          meme: false,
          intent: 'reaction',
          donationFollowup: false,
        });
        // 스트림 중 즉시 큐 적재 및 pump 전달 가능 확인
        assert.equal(s.queue.length, 1);
        assert.equal(s.queue[0].text, '첫 스트림 반응 ㅋㅋ');
        s.pump();
        assert.ok(s.messages.some((m) => m.text === '첫 스트림 반응 ㅋㅋ'));

        // 금칙어 스트림 메시지는 서버 가드로 차단됨
        args.onStreamMessage({
          personaId: 'pop',
          text: '여기 금칙어 포함',
          kind: 'chat',
          spoiler: false,
          replyTo: null,
          advice: false,
          meme: false,
          intent: 'reaction',
          donationFollowup: false,
        });
        assert.equal(s.queue.length, 0);

        now += 1000;
        return {
          observation: {
            game: '테스트',
            scene: '',
            confidence: 0,
            excitement: 0,
            sceneObserved: false,
            messages: [
              {
                personaId: 'momo',
                text: '첫 스트림 반응 ㅋㅋ',
                kind: 'chat',
                spoiler: false,
                replyTo: null,
                advice: false,
                meme: false,
                intent: 'reaction',
                donationFollowup: false,
              },
              {
                personaId: 'pop',
                text: '여기 금칙어 포함',
                kind: 'chat',
                spoiler: false,
                replyTo: null,
                advice: false,
                meme: false,
                intent: 'reaction',
                donationFollowup: false,
              },
              {
                personaId: 'gg',
                text: '마지막 추가 반응',
                kind: 'chat',
                spoiler: false,
                replyTo: null,
                advice: false,
                meme: false,
                intent: 'reaction',
                donationFollowup: false,
              },
            ],
            positiveMoment: { positive: false, impact: 0, reason: '', signature: '', supporters: [], donations: [] },
            clipPicks: [],
            viewerChanges: [],
            transcriptCorrections: [],
            communityVotes: [],
            cultureAnalysis: null,
            arrival: null,
            post: null,
          },
        };
      },
    },
  });
  clearInterval(s.timer);
  s.start();
  t.after(() => s.close());

  await s.react({ speech: '가보자' });
  now += 2000;
  s.pump();

  const chats = s.messages.filter((m) => m.kind === 'chat').map((m) => m.text);
  assert.deepEqual(chats, ['첫 스트림 반응 ㅋㅋ', '마지막 추가 반응']);
  const diag = s.reactions.snapshot(s.queue);
  assert.equal(diag.summary.generated, 3);
  assert.equal(diag.summary.delivered, 2);
  assert.equal(diag.requests[0].admitted, 2);
  assert.equal(diag.requests[0].firstDeliveryMs, 1500);
  assert.equal(diag.summary.rejected.blocked, 1);
});
