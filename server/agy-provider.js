import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OpenAIProvider } from './provider.js';
import { createMessageStreamExtractor } from './stream-messages.js';

const AGY_LOCKED_SETTINGS = JSON.stringify({
  toolPermission: 'strict',
  enableTerminalSandbox: true,
  allowNonWorkspaceAccess: false,
  enableTelemetry: false,
  showTips: false,
  permissions: {
    deny: [
      'command(*)',
      'unsandboxed(*)',
      'write_file(*)',
      'read_file(*)',
      'read_url(*)',
      'execute_url(*)',
      'mcp(*)',
    ],
  },
});

const ENV_ALLOWLIST = new Set([
  'path',
  'systemroot',
  'windir',
  'temp',
  'tmp',
  'comspec',
  'pathext',
  'os',
  'processor_architecture',
  'number_of_processors',
  'lang',
  'lc_all',
  'tz',
  'https_proxy',
  'http_proxy',
  'no_proxy',
]);

function minimalEnv(baseEnv = process.env) {
  return Object.fromEntries(
    Object.entries(baseEnv).filter(
      ([k, v]) => v !== undefined && v !== '' && ENV_ALLOWLIST.has(k.toLowerCase()),
    ),
  );
}

function sanitizeSchemaForAgy(node) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(sanitizeSchemaForAgy);
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === 'additionalProperties') continue;
    if (k === 'type' && Array.isArray(v)) {
      out.anyOf = v.map((t) => ({ type: t }));
      continue;
    }
    out[k] = sanitizeSchemaForAgy(v);
  }
  return out;
}

function restoreAt(val, originalPrompt) {
  if (!originalPrompt.includes('@') || originalPrompt.includes('\uFF20')) return val;
  const walk = (x) =>
    typeof x === 'string'
      ? x.replaceAll('\uFF20', '@')
      : Array.isArray(x)
        ? x.map(walk)
        : x && typeof x === 'object'
          ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v)]))
          : x;
  return walk(val);
}

export function extractAgyJson(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('agy 응답에 JSON 본문이 없습니다.');
  }
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?\s*/iu, '')
    .replace(/\s*```$/u, '')
    .trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error('agy JSON 응답을 해석하지 못했습니다.');
  }
}

// Persistent multi-turn Antigravity CLI (`stream-json`) backend.
// Keeps one warm sandboxed CLI process alive across broadcast turns so only
// the first turn pays CLI boot overhead, while streaming mid-turn text deltas.
export class AgyProvider extends OpenAIProvider {
  constructor(env = process.env, spawner = spawn) {
    super({
      ...env,
      BACKSEAT_SHARED_VIEWER_CONTEXT: env.BACKSEAT_SHARED_VIEWER_CONTEXT ?? '1',
    });
    this.spawn = spawner;
    this.baseEnv = { ...process.env, ...env };
    this.bin = env.AGY_BIN || (process.platform === 'win32' ? 'agy.exe' : 'agy');
    this.model = env.AGY_MODEL || 'gemini-4-hydrogen-low';
    this.maxTurns = Math.max(1, Number(env.AGY_MAX_TURNS || 16));
    this.turnTimeoutMs = Math.max(5000, Number(env.AGY_TIMEOUT_MS || 90000));
    this.available = env.AGY_DISABLED !== '1';
    this.closed = false;
    this.worker = null;
    this.startingWorker = null;
    this.disposing = new Set();
    this.queue = Promise.resolve();
  }

  status() {
    return {
      ...super.status(),
      kind: 'agy',
      configured: this.available && !this.closed,
      model: this.model,
      effort: this.effort,
      persistent: true,
      warm: Boolean(this.worker && !this.worker.closed),
    };
  }

  async ensureWorker() {
    if (this.closed) throw new Error('방송 연결이 종료되었습니다.');
    if (this.worker && !this.worker.closed) return this.worker;
    if (this.startingWorker) return this.startingWorker;

    this.startingWorker = (async () => {
      const root = await mkdtemp(join(tmpdir(), 'backseat-agy-'));
      const agyHome = join(root, 'home');
      const settingsDir = join(agyHome, '.gemini', 'antigravity-cli');
      await mkdir(settingsDir, { recursive: true });
      await writeFile(join(settingsDir, 'settings.json'), AGY_LOCKED_SETTINGS, 'utf8');

      const cliArgs = [
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--model',
        this.model,
        '--disable-slash-commands',
        '--print-timeout',
        `${Math.ceil(this.turnTimeoutMs / 1000)}s`,
      ];

      const worker = {
        root,
        agyHome,
        settingsDir,
        child: null,
        conversationId: null,
        turns: 0,
        lastSignature: '',
        closed: false,
        stderrTail: '',
        activeTurn: null,
        closePromise: null,
      };

      const child = this.spawn(this.bin, cliArgs, {
        cwd: root,
        env: {
          ...minimalEnv(this.baseEnv),
          USERPROFILE: agyHome,
          HOME: agyHome,
        },
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      worker.child = child;

      let buffer = '';
      worker.closePromise = new Promise((resolveClose) => {
        child.on('error', (error) => {
          worker.closed = true;
          const active = worker.activeTurn;
          if (active) {
            worker.activeTurn = null;
            active.reject(
              Object.assign(new Error(`agy 실행 실패: ${error?.message || 'binary error'}`), {
                code: 'network',
              }),
            );
          }
          resolveClose();
        });
        child.on('close', (code) => {
          worker.closed = true;
          if (this.worker === worker) this.worker = null;
          const active = worker.activeTurn;
          if (active) {
            worker.activeTurn = null;
            active.reject(
              Object.assign(
                new Error(`agy 세션이 예기치 않게 종료되었습니다 (${code ?? 'terminated'}).`),
                { code: 'network' },
              ),
            );
          }
          resolveClose();
        });
      });

      child.stdout.setEncoding?.('utf8');
      child.stdout.on('data', (chunk) => {
        buffer += String(chunk);
        let nl;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          try {
            const ev = JSON.parse(line);
            const convId = ev.conversation_id || ev.result?.conversation_id;
            if (convId && !worker.conversationId) worker.conversationId = convId;
            if (
              ev.event === 'step_update' &&
              ev.step_update?.step_type === 'agent_response' &&
              typeof ev.step_update.text_delta === 'string' &&
              worker.activeTurn?.extractor
            ) {
              worker.activeTurn.extractor.push(ev.step_update.text_delta);
            } else if (ev.event === 'result' || ev.type === 'result') {
              const res = ev.result || ev;
              if (res?.conversation_id) worker.conversationId = res.conversation_id;
              const active = worker.activeTurn;
              if (active) {
                worker.activeTurn = null;
                active.resolve(res);
              }
            }
          } catch {
            // Ignore non-JSON preamble/diagnostic lines on stdout
          }
        }
        if (buffer.length > 1_000_000) buffer = '';
      });

      child.stderr.setEncoding?.('utf8');
      child.stderr.on('data', (chunk) => {
        worker.stderrTail = (worker.stderrTail + String(chunk)).slice(-4096);
      });

      this.worker = worker;
      return worker;
    })();

    try {
      return await this.startingWorker;
    } finally {
      this.startingWorker = null;
    }
  }

  async disposeWorker(worker) {
    if (!worker) return;
    if (worker.disposePromise) return worker.disposePromise;
    const job = (async () => {
      if (this.worker === worker) this.worker = null;
      if (!worker.closed) {
        worker.closed = true;
        try {
          worker.child?.stdin?.end?.();
        } catch {}
        try {
          worker.child?.kill?.();
        } catch {}
        await Promise.race([
          worker.closePromise,
          new Promise((r) => {
            const t = setTimeout(r, 2000);
            t.unref?.();
          }),
        ]);
      }
      await rm(worker.root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(
        () => {},
      );
    })();
    worker.disposePromise = job;
    this.disposing.add(job);
    try {
      await job;
    } finally {
      this.disposing.delete(job);
    }
  }

  async warmup() {
    if (!this.available || this.closed) return false;
    try {
      await this.ensureWorker();
      return true;
    } catch {
      return false;
    }
  }

  async resetSession() {
    const active = this.worker;
    if (active) await this.disposeWorker(active);
    if (this.disposing.size) await Promise.allSettled([...this.disposing]);
  }

  async close() {
    this.closed = true;
    await this.resetSession();
  }

  async react(args, signal) {
    if (!this.available || this.closed) {
      throw new Error('agy 연결이 비활성화되었거나 종료되었습니다.');
    }
    const run = async () => {
      if (signal?.aborted) throw new Error('관객 응답을 취소했습니다.');
      const payload = this.payload(args);
      const isReplace = Boolean(args?.debugPrompt?.enabled && args.debugPrompt.mode === 'replace');
      const isolatedTurn = Boolean(args?.special || args?.offStream || args?.cultureSource);

      if (
        this.worker &&
        (this.worker.closed || this.worker.turns >= this.maxTurns || isolatedTurn)
      ) {
        await this.disposeWorker(this.worker);
      }

      const worker = await this.ensureWorker();
      const inputText = payload.input[0].content.map((c) => c.text || '').join('\n');
      const schemaName = payload.text?.format?.name || 'audience_reaction';
      const signature = `${schemaName}\0${payload.instructions}`;
      const reuseContext = !isolatedTurn && worker.turns > 0 && worker.lastSignature === signature;

      const rawPrompt = reuseContext
        ? `[NEXT TURN — SAME SYSTEM INSTRUCTIONS & OUTPUT JSON SCHEMA (${schemaName})]\n[INPUT JSON]\n${inputText}\n\n이전 턴과 동일한 JSON 스키마 형식으로만 한국어로 응답하라. 마크다운 코드블록 없이 순수 JSON만 반환하라.`
        : `[SYSTEM INSTRUCTIONS]\n${payload.instructions}\n\n[OUTPUT JSON SCHEMA (${schemaName})]\n${JSON.stringify(sanitizeSchemaForAgy(payload.text.format.schema))}\n\n[INPUT JSON]\n${inputText}\n\n반드시 위 JSON 스키마 형식으로만 한국어로 응답하라. 마크다운 코드블록 없이 순수 JSON만 반환하라.`;

      const safePrompt = rawPrompt.replace(/@/gu, '\uFF20');
      const extractor =
        typeof args?.onStreamMessage === 'function' && this.pipelineMode === 'ultralight' && !isReplace
          ? createMessageStreamExtractor(args.onStreamMessage)
          : null;

      let res;
      try {
        res = await new Promise((resolve, reject) => {
          let settled = false;
          let timer;
          const finish = (err, val) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            if (worker.activeTurn === turnHandle) worker.activeTurn = null;
            err ? reject(err) : resolve(val);
          };
          const onAbort = () => finish(new Error('관객 응답을 취소했습니다.'));
          timer = setTimeout(
            () => finish(new Error('agy 모델 응답이 제한 시간을 초과했습니다.')),
            this.turnTimeoutMs,
          );
          timer.unref?.();
          const turnHandle = {
            extractor,
            resolve: (val) => finish(null, val),
            reject: (err) => finish(err),
          };
          worker.activeTurn = turnHandle;
          signal?.addEventListener('abort', onAbort, { once: true });
          if (signal?.aborted) {
            onAbort();
            return;
          }
          try {
            worker.child.stdin.write(
              JSON.stringify({ event: 'user', message: { content: safePrompt } }) + '\n',
            );
          } catch (err) {
            finish(err);
          }
        });
      } catch (error) {
        await this.disposeWorker(worker);
        throw error;
      }

      if (String(res?.status || '').toUpperCase() !== 'SUCCESS') {
        await this.disposeWorker(worker);
        throw new Error(`agy 오류 (${res?.status || 'UNKNOWN'}): ${res?.error || worker.stderrTail}`);
      }

      let parsedRaw = res.structured_output ?? extractAgyJson(res.response);
      parsedRaw = restoreAt(parsedRaw, rawPrompt);
      let observation;
      try {
        observation = this.parseObservation(parsedRaw, args);
      } catch {
        await this.disposeWorker(worker);
        throw new Error('agy 응답 형식이 올바르지 않아 채팅을 표시하지 않았습니다.');
      }

      const rawUsage = res.usage || {};
      const usage = {
        input_tokens: rawUsage.input_tokens || 0,
        output_tokens: (rawUsage.output_tokens || 0) + (rawUsage.thinking_tokens || 0),
        cached_input_tokens: rawUsage.cache_read_tokens || 0,
      };
      args.onAiUsage?.(usage);

      worker.turns++;
      worker.lastSignature = signature;
      if (isolatedTurn || worker.turns >= this.maxTurns) {
        await this.disposeWorker(worker);
      }

      return { observation, usage };
    };

    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }
}
