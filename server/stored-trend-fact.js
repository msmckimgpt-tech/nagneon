import { z } from 'zod';

const time = z.number().int().nonnegative().max(8.64e15);
const httpsUrl = z
  .string()
  .max(2000)
  .refine((value) => {
    if (!/^https:\/\/[^/]/i.test(value) || /[\s\\\u0000-\u001f\u007f]/.test(value)) return false;
    try {
      const url = new URL(value);
      return !url.username && !url.password && !url.hash;
    } catch {
      return false;
    }
  }, '올바른 출처 주소가 필요합니다.');

const publicUrl = httpsUrl.refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  if (url.port) return false;
  if (url.hostname === 'store.steampowered.com')
    return /^\/news\/app\/\d+\/view\/\d+\/?$/.test(url.pathname) && !url.search;
  return (
    url.hostname === 'api.steampowered.com' &&
    /^\/(?:ISteamNews\/GetNewsForApp\/v2|ISteamUserStats\/GetNumberOfCurrentPlayers\/v1)\/$/.test(
      url.pathname,
    ) &&
    [...url.searchParams].every(
      ([key, v]) =>
        ['appid', 'count', 'maxlength', 'feeds'].includes(key) && /^[a-zA-Z0-9_]{1,60}$/.test(v),
    )
  );
}, '허용된 공식 공개 출처 주소가 필요합니다.');

// Validate without trimming the stored record on unrelated saves.
const text = (min, max) =>
  z
    .string()
    .max(max)
    .refine((s) => s.trim().length >= min);
const metric = z
  .object({
    kind: z.enum(['views', 'comments', 'reactions', 'concurrent-players']),
    scope: z.enum(['topic', 'game']),
    value: z.number().int().nonnegative().max(1e12),
    sourceUrl: publicUrl,
    observedAt: time,
  })
  .strict();
const fact = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9:_-]{1,100}$/),
    evidenceKind: z.enum(['official-api', 'synthetic']),
    sourceUrl: publicUrl,
    headline: text(1, 200),
    publishedAt: time,
    observedAt: time,
    expiresAt: time,
    tags: z.array(text(2, 60)).min(1).max(8),
    metrics: z.array(metric).max(4),
  })
  .strict()
  .refine(
    (f) =>
      f.publishedAt <= f.observedAt &&
      f.observedAt < f.expiresAt &&
      f.expiresAt - f.observedAt <= 86_400_000 &&
      f.metrics.every(
        (m) =>
          m.observedAt <= f.observedAt &&
          f.observedAt - m.observedAt <= 3_600_000 &&
          (m.kind === 'concurrent-players') === (m.scope === 'game'),
      ),
    '출처의 관측 시각 또는 지표 범위가 잘못되었습니다.',
  );

// The older two-field record is private. Never downgrade a broken reader 4
// record by silently stripping fields to fit the legacy shape.
const legacy = z.object({ sourceUrl: httpsUrl, observedAt: time }).strict();
export const StoredTrendFact = z.union([fact, legacy]);

export function projectStoredFact(value, now) {
  const parsed = fact.safeParse(value);
  if (!parsed.success) return {};
  const externalFact = parsed.data;
  const current =
    Number.isSafeInteger(now) && externalFact.observedAt <= now && now < externalFact.expiresAt;
  return {
    externalFact,
    externalFactStatus: current
      ? externalFact.evidenceKind === 'synthetic'
        ? 'synthetic'
        : 'observed'
      : 'expired',
    reactionKind: 'fictional-personal-reaction',
  };
}
