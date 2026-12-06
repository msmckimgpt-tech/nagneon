import { z } from 'zod';

export const DEFAULT_CHRONICLE_MAX_ENTRIES = 30;
export const DEFAULT_MEME_COOLDOWN_MS = 10 * 60 * 1000;

export const BroadcastMemeSchema = z
  .object({
    handle: z.string().min(1).max(40),
    originMsgId: z.string().max(100).default(''),
    witnesses: z.array(z.string().min(1).max(40)).max(128),
    uses: z.number().int().nonnegative().default(0),
    lastUsedAt: z.number().nonnegative().default(0),
  })
  .strict();

export const BroadcastChronicleEntrySchema = z
  .object({
    sessionId: z.string().min(1).max(100),
    date: z.string().min(1).max(40),
    endedAt: z.number().nonnegative(),
    game: z.string().max(120).default(''),
    title: z.string().max(100).default(''),
    keyMoments: z.array(z.string().min(1).max(180)).max(5),
    memes: z.array(BroadcastMemeSchema).max(6).default([]),
    endingBeat: z.string().max(160).default(''),
    endingBeatWitnesses: z.array(z.string().min(1).max(40)).max(128).optional(),
    witnesses: z.array(z.string().min(1).max(40)).max(128),
    keywords: z.array(z.string().min(1).max(40)).max(20),
  })
  .strict();

export const BroadcastChronicleData = z
  .object({
    version: z.literal(1),
    entries: z.array(BroadcastChronicleEntrySchema).max(DEFAULT_CHRONICLE_MAX_ENTRIES),
  })
  .strict();

export function emptyChronicle() {
  return { version: 1, entries: [] };
}

const STOP_KEYWORDS = new Set([
  '진짜',
  '우리',
  '그냥',
  '이거',
  '저거',
  '완전',
  '대박',
  '미친',
  'ㅋㅋ',
  'ㅋㅋㅋ',
  'ㅋㅋㅋㅋ',
  'ㅎㅎ',
  '아니',
  '근데',
  '이제',
  '오늘',
  '내일',
  '사람',
  '정도',
  '관련',
  '이번',
  '여기',
  '저기',
  '하다',
  '했다',
  '하는',
  '있는',
  '없는',
  '같은',
  '에서',
  '방장',
  '방송',
  '게임',
  'ㄹㅇ',
  'ㄷㄷ',
  '자동',
  '인식',
  '그거',
  '뭐야',
  '뭔가',
  '역시',
  '아직',
  '방금',
  '지금',
  '하나',
  '계속',
  '너무',
  '많이',
  '조금',
  '일단',
  '그럼',
  'ㅠㅠ',
  'ㅜㅜ',
  'ㅇㅇ',
  'ㅇㅋ',
  'ㅂㅂ',
  'ㅎㅇ',
  '수고',
  '잘자',
  '안녕',
]);

export function extractChronicleKeywords(texts = []) {
  const joined = texts.filter(Boolean).join(' ');
  const tokens = joined.match(/[가-힣A-Za-z0-9]{2,20}/gu) ?? [];
  const freq = new Map();
  for (const raw of tokens) {
    const token = raw.replace(/(?:은|는|이|가|을|를|의|에|로|으로|와|과|도|만|까지|에서|부터)$/u, '');
    if (token.length < 2) continue;
    const key = /^[A-Za-z0-9]+$/u.test(token) ? token.toLowerCase() : token;
    if (STOP_KEYWORDS.has(key)) continue;
    freq.set(key, (freq.get(key) ?? 0) + 1);
  }
  return [...freq.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, 16)
    .map(([word]) => word);
}

function cleanHandle(raw) {
  return String(raw || '')
    .replace(/\s+/gu, ' ')
    .replace(/^[!?.,~ㅋㅎ]+|[!?.,~]+$/gu, '')
    .trim();
}

export function detectInternalMemes({
  messages = [],
  clips = [],
  donations = [],
  witnesses = [],
} = {}) {
  const memes = [];
  const seenHandles = new Set();
  const pushMeme = (handle, originMsgId, memeWitnesses) => {
    const cleaned = cleanHandle(handle).slice(0, 32);
    if (cleaned.length < 2 || STOP_KEYWORDS.has(cleaned) || seenHandles.has(cleaned)) return;
    const validWitnesses = [...new Set((memeWitnesses || []).filter(Boolean))];
    if (!validWitnesses.length) return;
    seenHandles.add(cleaned);
    memes.push({
      handle: cleaned,
      originMsgId: String(originMsgId || ''),
      witnesses: validWitnesses,
      uses: 0,
      lastUsedAt: 0,
    });
  };

  // 1. 15초 폭발 구간에서 3명 이상 다른 관객이 반응할 때 반복/가장 짧은 핵심 구절 추출
  const viewerChats = messages
    .filter((m) => m && m.kind === 'chat' && Number.isFinite(m.time) && m.personaId)
    .sort((a, b) => a.time - b.time);
  for (let i = 0; i < viewerChats.length; i++) {
    const start = viewerChats[i].time;
    const windowMsgs = [];
    const actors = new Set();
    for (let j = i; j < viewerChats.length && viewerChats[j].time - start <= 15000; j++) {
      windowMsgs.push(viewerChats[j]);
      actors.add(viewerChats[j].personaId);
    }
    if (actors.size < 3) continue;
    const phraseCounts = new Map();
    for (const m of windowMsgs) {
      const normalized = cleanHandle(m.text);
      if (
        normalized.length >= 2 &&
        normalized.length <= 14 &&
        !/^[ㅋㅎㅠㅜㅇㄴㄱㅅㅂㅈㄷㄹ!?.~,\s]+$/u.test(normalized) &&
        !STOP_KEYWORDS.has(normalized)
      ) {
        const entry = phraseCounts.get(normalized) || { count: 0, msgId: m.id, actors: new Set() };
        entry.count++;
        entry.actors.add(m.personaId);
        phraseCounts.set(normalized, entry);
      }
    }
    const repeated = [...phraseCounts.entries()]
      .filter(([, info]) => info.count >= 2)
      .sort((a, b) => b[1].count - a[1].count || a[0].length - b[0].length)[0];
    const shortestCandidate = windowMsgs
      .map((m) => ({ text: cleanHandle(m.text), id: m.id }))
      .filter(
        (c) =>
          c.text.length >= 2 &&
          c.text.length <= 14 &&
          !/^[ㅋㅎㅠㅜㅇㄴㄱㅅㅂㅈㄷㄹ!?.~,\s]+$/u.test(c.text) &&
          !STOP_KEYWORDS.has(c.text),
      )
      .sort((a, b) => a.text.length - b.text.length)[0];
    const chosen = repeated
      ? { text: repeated[0], id: repeated[1].msgId }
      : shortestCandidate;
    if (chosen) {
      pushMeme(chosen.text, chosen.id, witnesses.length ? witnesses : [...actors]);
      if (memes.length >= 4) break;
    }
  }

  // 2. 클립 제목 중 짧은 구절 보조
  for (const clip of clips.slice(0, 3)) {
    const participants = (clip.participants || []).map((p) => p.id).filter(Boolean);
    const title = cleanHandle(clip.title || '');
    if (title.length >= 2 && title.length <= 18 && participants.length) {
      pushMeme(title, clip.id || '', participants);
    }
  }

  // 3. 후원 서명 보조
  for (const d of donations.slice(0, 2)) {
    if (d.signature && witnesses.length) {
      pushMeme(d.signature, d.id || '', witnesses);
    }
  }

  return memes.slice(0, 5);
}

export class BroadcastChronicle {
  constructor(data = emptyChronicle(), save = () => {}) {
    this.data = BroadcastChronicleData.parse(data);
    this.save = save;
  }

  recordSession({
    sessionId,
    endedAt = Date.now(),
    game = '',
    title = '',
    messages = [],
    clips = [],
    donations = [],
    witnesses = [],
    endingBeatWitnesses,
  } = {}) {
    if (!sessionId) return null;
    const validWitnesses = [...new Set((witnesses || []).filter(Boolean))];
    if (!validWitnesses.length) return null;
    if (!messages.length && !clips.length && !donations.length) return null;

    const keyMoments = [];
    const pushMoment = (candidate) => {
      const clean = String(candidate || '')
        .replace(/\s+/gu, ' ')
        .trim()
        .slice(0, 170);
      if (clean.length >= 2 && !keyMoments.includes(clean) && keyMoments.length < 5) {
        keyMoments.push(clean);
      }
    };

    for (const c of clips) pushMoment(c.title || c.signature || c.scene);
    for (const d of donations) pushMoment(d.reason || d.signature);

    const memes = detectInternalMemes({
      messages,
      clips,
      donations,
      witnesses: validWitnesses,
    });
    for (const m of memes) pushMoment(m.handle);

    const streamerMsgs = messages.filter((m) => m.kind === 'streamer' && m.text?.trim());
    const isMeaningfulUtterance = (text) => {
      const clean = String(text || '').replace(/[\s\p{P}\p{S}ㅋㅎㅠㅜ]+/gu, '');
      return clean.length >= 4 && !/^[ㄱ-ㅎㅏ-ㅣ]+$/u.test(clean);
    };
    const lastStreamer =
      [...streamerMsgs].reverse().find((m) => isMeaningfulUtterance(m.text)) || streamerMsgs.at(-1);
    const endingBeat = lastStreamer
      ? String(lastStreamer.text).replace(/\s+/gu, ' ').trim().slice(0, 150)
      : '';
    if (!keyMoments.length && !endingBeat) return null;

    const NON_GAME = new Set(['자동 인식', '알 수 없음', 'unknown', 'none', '없음']);
    const date = new Date(endedAt + 9 * 3600000).toISOString().slice(5, 10).replace('-', '/');
    const normalizedGame = String(game || '').trim();
    const rawClipGame = String(clips.find((c) => c.game && !NON_GAME.has(String(c.game).trim().toLocaleLowerCase()))?.game || '').trim();
    const cleanGame =
      !normalizedGame || NON_GAME.has(normalizedGame.toLocaleLowerCase())
        ? rawClipGame.slice(0, 120)
        : normalizedGame.slice(0, 120);
    const entry = BroadcastChronicleEntrySchema.parse({
      sessionId: String(sessionId),
      date,
      endedAt,
      game: cleanGame,
      title: String(clips[0]?.title || title || cleanGame || '방송 기록').slice(0, 100),
      keyMoments,
      memes,
      endingBeat,
      ...(Array.isArray(endingBeatWitnesses) ? { endingBeatWitnesses: [...new Set(endingBeatWitnesses.filter(Boolean))] } : {}),
      witnesses: validWitnesses,
      keywords: extractChronicleKeywords([cleanGame, title, ...keyMoments, endingBeat]),
    });

    const nextEntries = [
      entry,
      ...this.data.entries.filter((e) => e.sessionId !== entry.sessionId),
    ].slice(0, DEFAULT_CHRONICLE_MAX_ENTRIES);
    const next = BroadcastChronicleData.parse({ version: 1, entries: nextEntries });
    this.save(next);
    this.data = next;
    return entry;
  }

  /**
   * 반드시 해당 관객이 직접 목격한(`witnesses.includes(personaId)`) 회차와 밈만 선택한다.
   */
  selectForViewer(
    personaId,
    { game = '', speech = '', now = Date.now(), cooldownMs = DEFAULT_MEME_COOLDOWN_MS } = {},
  ) {
    if (!personaId || !this.data.entries.length) return null;
    const witnessedEntries = this.data.entries.filter(
      (e) => Array.isArray(e.witnesses) && e.witnesses.includes(personaId),
    );
    if (!witnessedEntries.length) return null;

    const currentKeywords = new Set(extractChronicleKeywords([game, speech]));
    const selected = [witnessedEntries[0]];
    const seenIds = new Set([witnessedEntries[0].sessionId]);

    let bestRelated = null;
    for (const candidate of witnessedEntries.slice(1)) {
      if (seenIds.has(candidate.sessionId)) continue;
      const overlap = candidate.keywords.filter((k) => currentKeywords.has(k)).length;
      if (overlap >= 1 && (!bestRelated || overlap > bestRelated.score)) {
        bestRelated = { entry: candidate, score: overlap };
      }
    }
    if (bestRelated) selected.push(bestRelated.entry);

    const availableMemes = [];
    const lines = [];
    for (const entry of selected) {
      const viewerMemes = (entry.memes || [])
        .filter(
          (m) =>
            Array.isArray(m.witnesses) &&
            m.witnesses.includes(personaId) &&
            (!m.uses || now - (m.lastUsedAt || 0) >= cooldownMs),
        )
        .map((m) => m.handle);
      for (const h of viewerMemes) if (!availableMemes.includes(h)) availableMemes.push(h);
      const moments = entry.keyMoments.slice(0, 3).join(' / ');
      const memeText = viewerMemes.length ? ` | 밈: '${viewerMemes.join("', '")}'` : '';
      const canSeeEnding =
        Boolean(entry.endingBeat) &&
        (!Array.isArray(entry.endingBeatWitnesses) || entry.endingBeatWitnesses.includes(personaId));
      const endText = canSeeEnding ? ` | 끝: "${entry.endingBeat}"` : '';
      if (!moments && !memeText && !endText) continue;
      lines.push(`${entry.date} ${entry.game || entry.title} | ${moments}${memeText}${endText}`);
    }
    if (!lines.length) return null;

    return {
      entries: lines,
      memes: availableMemes,
      note: '본인이 직접 본 지난 방송만. 연결 계기 없으면 꺼내지 않음.',
    };
  }

  markMemeUsed(text = '', personaId, now = Date.now()) {
    if (!text || !personaId) return false;
    let changed = false;
    const next = structuredClone(this.data);
    for (const entry of next.entries) {
      for (const meme of entry.memes || []) {
        if (
          meme.witnesses.includes(personaId) &&
          text.includes(meme.handle)
        ) {
          meme.uses = (meme.uses || 0) + 1;
          meme.lastUsedAt = now;
          changed = true;
        }
      }
    }
    if (changed) {
      this.save(next);
      this.data = next;
    }
    return changed;
  }
}
