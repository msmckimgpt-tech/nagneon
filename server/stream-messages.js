/**
 * 경량 증분 JSON 스트림 추출기.
 * `{ "messages": [ {...}, {...} ], ... }` 응답에서 각 메시지 객체의 닫는 `}`가 완성되는
 * 즉시 파싱해 `onMessage(obj, index)`를 호출한다.
 */
export function createMessageStreamExtractor(onMessage) {
  let buf = '';
  let pos = 0;
  let phase = 'seeking-key'; // 'seeking-key' | 'seeking-colon' | 'seeking-array' | 'in-array' | 'done'
  let depth = 0;
  let bracketDepth = 0;
  let inString = false;
  let escaped = false;
  let keyStart = -1;
  let msgStart = -1;
  let msgObjDepth = 0;
  let count = 0;

  return {
    push(chunk) {
      if (!chunk || phase === 'done') return;
      buf += chunk;
      const len = buf.length;
      while (pos < len && phase !== 'done') {
        const ch = buf[pos];
        if (inString) {
          if (escaped) {
            escaped = false;
          } else if (ch === '\\') {
            escaped = true;
          } else if (ch === '"') {
            inString = false;
            if (phase === 'seeking-key' && keyStart >= 0) {
              const key = buf.slice(keyStart, pos);
              keyStart = -1;
              if (key === 'messages') phase = 'seeking-colon';
            }
          }
          pos++;
          continue;
        }

        if (ch === '"') {
          inString = true;
          if (phase === 'seeking-key' && depth === 1 && bracketDepth === 0) {
            keyStart = pos + 1;
          }
          pos++;
          continue;
        }

        if (phase === 'in-array') {
          if (msgStart < 0) {
            if (ch === '{') {
              msgStart = pos;
              msgObjDepth = 1;
            } else if (ch === ']') {
              phase = 'done';
            }
          } else if (ch === '{') {
            msgObjDepth++;
          } else if (ch === '}') {
            msgObjDepth--;
            if (msgObjDepth === 0) {
              const raw = buf.slice(msgStart, pos + 1);
              msgStart = -1;
              try {
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === 'object') {
                  onMessage?.(parsed, count++);
                }
              } catch {
                // 손상된 조각은 최종 JSON 파싱에 위임한다.
              }
            }
          }
          pos++;
          continue;
        }

        if (phase === 'seeking-colon') {
          if (ch === ':') {
            phase = 'seeking-array';
          } else if (!/\s/u.test(ch)) {
            phase = 'seeking-key';
            // fall through to track braces
            if (ch === '{') depth++;
            else if (ch === '}') depth--;
            else if (ch === '[') bracketDepth++;
            else if (ch === ']') bracketDepth--;
          }
          pos++;
          continue;
        }

        if (phase === 'seeking-array') {
          if (ch === '[') {
            phase = 'in-array';
            msgStart = -1;
            msgObjDepth = 0;
          } else if (!/\s/u.test(ch)) {
            phase = 'seeking-key';
            if (ch === '{') depth++;
            else if (ch === '}') depth--;
            else if (ch === '[') bracketDepth++;
            else if (ch === ']') bracketDepth--;
          }
          pos++;
          continue;
        }

        if (ch === '{') depth++;
        else if (ch === '}') depth--;
        else if (ch === '[') bracketDepth++;
        else if (ch === ']') bracketDepth--;
        pos++;
      }

      // 이미 소비한 버퍼를 정리해 메모리 누적을 막는다.
      if (phase === 'done') {
        buf = '';
        pos = 0;
      } else if (phase === 'in-array' && msgStart < 0 && pos > 1024) {
        buf = buf.slice(pos);
        pos = 0;
      }
    },
    get count() {
      return count;
    },
  };
}

/**
 * Fetch 응답이 SSE(`text/event-stream`)인지 판별한다.
 * 테스트 mock 등 headers가 없거나 JSON 응답이면 false를 반환해 기존 JSON 경로를 유지한다.
 */
export function isEventStreamResponse(response) {
  const ct = response?.headers?.get?.('content-type') || '';
  return ct.toLowerCase().includes('text/event-stream');
}

export function isNdjsonResponse(response) {
  const ct = response?.headers?.get?.('content-type') || '';
  return ct.toLowerCase().includes('ndjson');
}

export async function readSseJsonStream(response, onEvent, { maxBytes = 4 * 1024 * 1024 } = {}) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) throw new Error('응답 크기 초과');
      buffer += decoder.decode(value, { stream: true });
      let sep;
      while ((sep = buffer.search(/\r?\n\r?\n/u)) >= 0) {
        const block = buffer.slice(0, sep);
        const match = buffer.slice(sep).match(/^\r?\n\r?\n/u);
        buffer = buffer.slice(sep + (match ? match[0].length : 2));
        const dataLines = [];
        for (const line of block.split(/\r?\n/u)) {
          if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
        if (!dataLines.length) continue;
        const payload = dataLines.join('\n').trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          onEvent(JSON.parse(payload));
        } catch {
          // 비JSON SSE 주석/메타 이벤트 무시
        }
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const line of buffer.split(/\r?\n/u)) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          onEvent(JSON.parse(payload));
        } catch {
          // ignore trailing noise
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock?.();
  }
}

export async function readNdjsonStream(response, onRow, { maxBytes = 4 * 1024 * 1024 } = {}) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) throw new Error('응답 크기 초과');
      buffer += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        onRow(JSON.parse(line));
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) onRow(JSON.parse(buffer.trim()));
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock?.();
  }
}
