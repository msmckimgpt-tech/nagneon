import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { existsSync } from 'node:fs';
import { AgyProvider } from '../server/agy-provider.js';
import { startServer } from '../server/index.js';
import { Settings } from '../server/schema.js';
import { defaults } from '../shared/defaults.js';

const clone = (v) => structuredClone(v);

function createMockAgySpawner({ onSpawn, onUserTurn } = {}) {
  let spawnCount = 0;
  return {
    get spawnCount() {
      return spawnCount;
    },
    spawn: (_bin, args, options) => {
      spawnCount++;
      const child = new EventEmitter();
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      let closed = false;
      child.kill = () => {
        if (!closed) {
          closed = true;
          setImmediate(() => child.emit('close', 0));
        }
        return true;
      };
      let inBuf = '';
      child.stdin.setEncoding('utf8');
      child.stdin.on('data', (chunk) => {
        inBuf += chunk;
        let nl;
        while ((nl = inBuf.indexOf('\n')) >= 0) {
          const line = inBuf.slice(0, nl).trim();
          inBuf = inBuf.slice(nl + 1);
          if (!line) continue;
          const msg = JSON.parse(line);
          if (msg.event === 'user') {
            onUserTurn?.({ child, args, options, content: msg.message.content, spawnCount });
          }
        }
      });
      child.stdin.on('end', () => child.kill());
      onSpawn?.({ child, args, options, spawnCount });
      setImmediate(() => {
        child.stdout.write(
          JSON.stringify({ event: 'init', conversation_id: `conv-${spawnCount}` }) + '\n',
        );
      });
      return child;
    },
  };
}

test('AgyProvider keeps one persistent worker across live turns, reuses compact prompts, and streams step_update deltas early', async () => {
  const prompts = [];
  const cwds = [];
  let resultReleased = false;
  const mock = createMockAgySpawner({
    onSpawn: ({ options }) => cwds.push(options.cwd),
    onUserTurn: ({ child, content }) => {
      prompts.push(content);
      const turnIdx = prompts.length;
      const json = JSON.stringify({
        messages: [
          {
            personaId: 'momo',
            text: `따뜻한 세션 ${turnIdx}번 반응 ㅋ`,
            kind: 'chat',
            spoiler: false,
            replyTo: null,
            advice: false,
            meme: false,
            intent: 'reaction',
            donationFollowup: false,
          },
        ],
        scene: turnIdx === 3 ? '화면 관측' : undefined,
        confidence: turnIdx === 3 ? 0.8 : undefined,
        excitement: 0.2,
        positiveMoment: null,
        clipPicks: [],
        viewerChanges: [],
      });
      const split = json.indexOf('"excitement"');
      setTimeout(() => {
        child.stdout.write(
          JSON.stringify({
            event: 'step_update',
            step_update: { step_type: 'agent_response', text_delta: json.slice(0, split) },
          }) + '\n',
        );
      }, 10);
      setTimeout(() => {
        resultReleased = true;
        child.stdout.write(
          JSON.stringify({
            event: 'result',
            result: {
              conversation_id: 'conv-1',
              status: 'SUCCESS',
              response: json,
              usage: { input_tokens: 100, output_tokens: 20, cache_read_tokens: 50 },
            },
          }) + '\n',
        );
      }, 45);
    },
  });

  const provider = new AgyProvider({ AGY_MODEL: 'gemini-4-hydrogen-low' }, mock.spawn);
  assert.equal(await provider.warmup(), true);
  assert.equal(mock.spawnCount, 1);
  assert.equal(provider.status().warm, true);

  const settings = Settings.parse(clone(defaults));
  const streamed = [];
  let sawBeforeResult = false;
  await provider.react(
    {
      settings,
      history: [],
      speech: '안녕 1턴',
      onStreamMessage: (m) => {
        if (!resultReleased) sawBeforeResult = true;
        streamed.push(m.text);
      },
    },
    new AbortController().signal,
  );
  assert.equal(sawBeforeResult, true);
  assert.deepEqual(streamed, ['따뜻한 세션 1번 반응 ㅋ']);

  // Turn 2 with same live_text signature reuses compact delta prompt on same process
  await provider.react({ settings, history: [], speech: '안녕 2턴' }, new AbortController().signal);
  assert.equal(mock.spawnCount, 1);
  assert.ok(prompts[0].includes('[SYSTEM INSTRUCTIONS]'));
  assert.ok(prompts[1].includes('[NEXT TURN — SAME SYSTEM INSTRUCTIONS'));
  assert.ok(prompts[1].length < prompts[0].length);

  // Turn 3 switches schema to live_vision -> automatically sends refreshed schema on same process
  await provider.react(
    { settings, history: [], speech: '화면 봐', image: 'data:image/jpeg;base64,YQ==' },
    new AbortController().signal,
  );
  assert.equal(mock.spawnCount, 1);
  assert.ok(prompts[2].includes('[OUTPUT JSON SCHEMA (live_vision)]'));

  await provider.close();
  assert.equal(existsSync(cwds[0]), false);
});

test('AgyProvider rotates after maxTurns, resets cleanly between sessions, and shuts down on startServer.close()', async () => {
  const cwds = [];
  const mock = createMockAgySpawner({
    onSpawn: ({ options }) => cwds.push(options.cwd),
    onUserTurn: ({ child }) => {
      const json = JSON.stringify({
        messages: [
          {
            personaId: 'momo',
            text: '응답',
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
      setImmediate(() => {
        child.stdout.write(
          JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: json, usage: {} } }) +
            '\n',
        );
      });
    },
  });

  const provider = new AgyProvider({ AGY_MAX_TURNS: '2' }, mock.spawn);
  const settings = Settings.parse(clone(defaults));
  await provider.react({ settings, history: [], speech: '첫번째' }, new AbortController().signal);
  await provider.react({ settings, history: [], speech: '두번째' }, new AbortController().signal);
  // maxTurns=2 rotated after turn 2
  assert.equal(existsSync(cwds[0]), false);

  await provider.react({ settings, history: [], speech: '세번째' }, new AbortController().signal);
  assert.equal(mock.spawnCount, 2);

  await provider.resetSession();
  assert.equal(existsSync(cwds[1]), false);

  const service = await startServer({ port: 0, persist: false, localSpeech: false, provider });
  await provider.react({ settings, history: [], speech: '서버종료' }, new AbortController().signal);
  assert.equal(mock.spawnCount, 3);
  await service.close();
  assert.equal(existsSync(cwds[2]), false);
});
