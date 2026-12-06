import type { Message, State } from './types';

export type ChatDisplayItem =
  | { kind: 'message'; message: Message }
  | { kind: 'chant'; id: string; time: number; label: string; count: number; names: string[] };

export type ViewerMicroCue = {
  isFirstVisit: boolean;
  priorAlias?: string;
  noteWhisper?: string;
};

/**
 * Normalizes brief, repetitive single-token reactions so consecutive viewer chants can collapse.
 */
export function normalizeChantKey(rawText: string): string | null {
  const trimmed = String(rawText || '').trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (trimmed.length > 6) return null;
  if (/^ㅋ+$/u.test(trimmed)) return 'ㅋㅋ';
  if (/^ㅎ+$/u.test(trimmed)) return 'ㅎㅎ';
  if (/^ㄷ+$/u.test(trimmed)) return 'ㄷㄷ';
  if (/^[ㅠㅜ]+$/u.test(trimmed)) return 'ㅠㅠ';
  if (/^\?+$/u.test(trimmed)) return '??';
  if (/^!+$/u.test(trimmed)) return '!!';
  if (trimmed.length <= 4) return trimmed.toLowerCase();
  return null;
}

/**
 * Collapses >= 3 consecutive matching short viewer chats within `windowMs` into a compact chant item.
 * Never compresses donations, streamer messages, notices, or longer prose.
 */
export function compressChatMessages(messages: Message[], windowMs = 5000): ChatDisplayItem[] {
  const out: ChatDisplayItem[] = [];
  let i = 0;
  while (i < messages.length) {
    const start = messages[i];
    const startText = start.transcription?.correction?.text || start.text;
    const key =
      start.kind === 'chat' && !start.donation && start.personaId !== 'streamer'
        ? normalizeChantKey(startText)
        : null;
    if (!key) {
      out.push({ kind: 'message', message: start });
      i++;
      continue;
    }

    const run: Message[] = [start];
    let j = i + 1;
    while (j < messages.length) {
      const next = messages[j];
      if (next.kind !== 'chat' || next.donation || next.personaId === 'streamer') break;
      const nextText = next.transcription?.correction?.text || next.text;
      if (normalizeChantKey(nextText) !== key) break;
      if (next.time - start.time > windowMs) break;
      run.push(next);
      j++;
    }

    if (run.length >= 3) {
      const names: string[] = [];
      for (const m of run) {
        if (m.name && !names.includes(m.name)) names.push(m.name);
      }
      out.push({
        kind: 'chant',
        id: `${start.id}:chant:${run.length}`,
        time: run[run.length - 1].time,
        label: startText.trim(),
        count: run.length,
        names,
      });
    } else {
      for (const m of run) out.push({ kind: 'message', message: m });
    }
    i = j;
  }
  return out;
}

/**
 * Returns restrained micro-cues on a viewer's first message in the visible stream.
 * Strictly strips private `noteWhisper` whenever `publicMode` is active.
 */
export function viewerMicroCues(
  message: Message,
  state: Pick<State, 'audience' | 'settings'>,
  options: { publicMode: boolean; seenViewerIds: Set<string> },
): ViewerMicroCue {
  if (
    message.kind === 'streamer' ||
    !message.personaId ||
    message.personaId === 'streamer' ||
    message.personaId === 'anonymous' ||
    message.personaId === state.settings.managerId
  ) {
    return { isFirstVisit: false };
  }
  const persona = state.settings.personas.find((p) => p.id === message.personaId);
  if (persona?.system) return { isFirstVisit: false };
  if (options.seenViewerIds.has(message.personaId)) return { isFirstVisit: false };
  options.seenViewerIds.add(message.personaId);

  const member = state.audience.members?.[message.personaId];
  const isFirstVisit = !!member && (member.sessions || 0) <= 1;
  const lastAlias = member?.aliases?.at(-1)?.name;
  const priorAlias = lastAlias && lastAlias !== message.name ? lastAlias : undefined;
  const rawNote = !options.publicMode ? member?.note?.trim() : '';
  const noteWhisper = rawNote
    ? rawNote.length > 24
      ? `${rawNote.slice(0, 24)}…`
      : rawNote
    : undefined;

  return {
    isFirstVisit,
    ...(priorAlias ? { priorAlias } : {}),
    ...(noteWhisper ? { noteWhisper } : {}),
  };
}
