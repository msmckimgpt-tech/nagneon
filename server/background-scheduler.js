import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { CommunityActivityData, emptyCommunityActivity } from './community-activity-state.js';
import { clipTextSnapshot } from './clip-memory.js';

export const COMMUNITY_HOUR = 3600000;
export const COMMUNITY_COOLDOWN = 1800000;
export const COMMUNITY_HOURLY_LIMIT = 6;

const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const publicClipComments = (raw) =>
  raw.comments
    .filter((c) => !c.deleted)
    .map((c) => ({
      id: c.id,
      at: c.at,
      personaId: c.personaId,
      name: c.name,
      kind: c.kind,
      text: c.text,
      parentId: c.parentId || null,
    }));

// Own comments and votes do not create another reason for the author to visit.
export function communityRevision(kind, raw, viewerId, cache = new Map()) {
  if (kind !== 'clip') return hash({ kind, id: raw?.id || '' });
  let entry = cache.get(raw);
  if (!entry) {
    const value = clipTextSnapshot(raw);
    const { votes, updatedAt, comments = [], ...content } = value;
    const discussion = publicClipComments(raw);
    entry = {
      content: hash({ ...content, video: raw.video, audio: raw.audio, voice: raw.voice }),
      comments: discussion.map((c) => ({ personaId: c.personaId, hash: hash(c) })),
    };
    cache.set(raw, entry);
  }
  return hash({
    content: entry.content,
    comments: entry.comments.filter((c) => c.personaId !== viewerId).map((c) => c.hash),
  });
}

const validText = (s, m) =>
  typeof m.text === 'string' &&
  m.text.trim() &&
  m.text.trim().length <= 240 &&
  !(m.spoiler && s.settings.spoilerGuard) &&
  !s.settings.blockedWords.some((w) =>
    m.text.normalize('NFKC').toLocaleLowerCase().includes(w.normalize('NFKC').toLocaleLowerCase()),
  );

function readClipThumbnail(clips, raw) {
  if (!raw?.thumbnail || !clips?.dir) return [];
  try {
    const file = clips.file(raw.id, raw.thumbnail);
    if (!existsSync(file)) return [];
    const mime = raw.thumbnail === 'png' ? 'image/png' : 'image/jpeg';
    const data = readFileSync(file).toString('base64');
    return [{ image: `data:${mime};base64,${data}`, at: raw.observedAt || raw.createdAt }];
  } catch {
    return [];
  }
}

/**
 * 2-트랙 백그라운드 스케줄러:
 * (1) 에고서치 바깥 커뮤니티(`social-*`), (2) 0-CPU 핫클립 관객 피드백(`clip`).
 * 내부 갤러리(`gallery`) 및 방송 후기(`review`) 트랙은 제거되었다.
 */
export class BackgroundActivityScheduler {
  constructor(studio) {
    this.s = studio;
    this.active = null;
    this.closed = false;
    this.lastInput = studio.now();
    this.wakeAt = studio.now() + 60000;
    this.lastError = '';
  }
  data() {
    return this.s.audience.data.communityActivity || emptyCommunityActivity();
  }
  snapshot() {
    return {
      enabled: this.s.settings.communityActivityEnabled,
      status: this.active ? 'reading' : this.s.running ? 'waiting-for-stream' : 'waiting',
      nextAt: Math.max(this.wakeAt, this.data().nextAt),
      lastError: this.lastError,
    };
  }
  change(edit) {
    const a = this.s.audience;
    const next = structuredClone(a.data);
    next.communityActivity = structuredClone(this.data());
    edit(next.communityActivity, next);
    next.communityActivity = CommunityActivityData.parse(next.communityActivity);
    a.save(next);
    a.data = next;
  }
  interrupt() {
    this.lastInput = this.s.now();
    this.active?.controller.abort();
  }
  async yield() {
    this.interrupt();
    await this.active?.promise;
  }
  close() {
    this.closed = true;
    this.interrupt();
  }
  available() {
    const s = this.s;
    return (
      !this.closed &&
      !this.active &&
      !s.busy &&
      !s.audioBusy &&
      !s.liveReaction &&
      !s.autonomy?.waiting &&
      !s.queue.length &&
      !s.speechInbox.pending.length &&
      s.settings.mode === 'live' &&
      (s.settings.communityActivityEnabled || s.social?.enabled()) &&
      s.ai.allowed('community') &&
      s.provider.status().configured &&
      s.now() - Math.max(this.lastInput, s.lastRequest) >= 30000
    );
  }
  candidates(now) {
    const s = this.s;
    const data = this.data();
    const people = s.settings.personas.filter(
      (p) =>
        p.enabled &&
        !p.system &&
        p.id !== s.settings.managerId &&
        s.audience.data.members[p.id]?.sessions > 0,
    );
    const candidates = [];
    const revisions = new Map();
    for (const viewer of people) {
      for (const raw of s.clips.data) {
        if (raw.createdAt > now) continue;
        const revision = communityRevision('clip', raw, viewer.id, revisions);
        if (raw.activityReads?.some((r) => r.viewerId === viewer.id && r.revision === revision))
          continue;
        const attempts = data.attempts.filter(
          (a) => a.kind === 'clip' && a.id === raw.id && a.viewerId === viewer.id,
        );
        if (
          attempts.some((a) => now - a.at < COMMUNITY_COOLDOWN) ||
          attempts.filter((a) => a.revision === revision).length >= 3
        )
          continue;
        const member = s.audience.data.members[viewer.id];
        const familiar = raw.participants?.some((p) => p.id === viewer.id);
        const weight =
          (0.25 +
            (viewer.sociability || 0) * 0.5 +
            (member.affinity || 0) * 0.2 +
            (familiar ? 0.2 : 0)) *
          (1 / (1 + Math.max(0, now - raw.createdAt) / 604800000));
        candidates.push({ kind: 'clip', id: raw.id, viewer, raw, revision, weight });
      }
    }
    return candidates;
  }
  tick() {
    const s = this.s;
    const now = s.now();
    const data = this.data();
    if (
      !this.available() ||
      now < Math.max(this.wakeAt, data.nextAt, data.clock) ||
      data.attempts.filter((a) => now - a.at < COMMUNITY_HOUR).length >= COMMUNITY_HOURLY_LIMIT
    )
      return;
    this.wakeAt = now + 30000;
    const candidates = [
      ...(s.settings.communityActivityEnabled ? this.candidates(now) : []),
      ...(s.social?.candidates(now) || []),
    ];
    if (!candidates.length) return;
    let pick = s.random() * candidates.reduce((n, c) => n + c.weight, 0);
    let target = candidates.at(-1);
    for (const c of candidates) {
      pick -= c.weight;
      if (pick < 0) {
        target = c;
        break;
      }
    }
    const operation = {
      controller: new AbortController(),
      epoch: s.epoch,
      promise: null,
      social: target.kind.startsWith('social-'),
    };
    this.active = operation;
    operation.promise = this.run(target, operation)
      .catch((error) => {
        if (!operation.controller.signal.aborted) {
          this.lastError = error.message;
          s.log('관객의 커뮤니티 방문을 미뤘습니다. ' + error.message);
        }
      })
      .finally(() => {
        if (this.active === operation) {
          this.active = null;
          if (s.epoch === operation.epoch) s.busy = false;
          s.publish();
        }
      });
  }
  async run(target, operation) {
    const s = this.s;
    const { kind, id, viewer, revision } = target;
    const signal = operation.controller.signal;
    const now = s.now();
    // Save before spending; interruption consumes the attempt but creates no read.
    this.change((data) => {
      data.clock = Math.max(data.clock, now);
      data.nextAt = now + 240000 + s.random() * 240000;
      data.attempts = data.attempts.filter((a) => now - a.at < 604800000).slice(-299);
      data.attempts.push({ kind, id, viewerId: viewer.id, revision, at: now });
    });
    s.busy = true;
    this.lastError = '';
    s.publish();
    if (operation.social) return s.social.run(target, operation);

    // Track 2: 0-CPU 핫클립 관객 피드백 (메타데이터·대화·썸네일 기반)
    const raw = structuredClone(target.raw);
    const reading = clipTextSnapshot(raw);
    const commentingAllowed = (raw.comments || []).length < 150;
    const frames = readClipThumbnail(s.clips, raw);
    if (signal.aborted || s.epoch !== operation.epoch || this.closed) return;
    s.reserveCall();
    const comments = reading.comments || [];
    const member = s.audience.data.members[viewer.id];
    const history = reading.messages || [];
    const special = {
      kind: 'clip-comment',
      automatic: true,
      clip: reading,
      commentingAllowed,
      instruction:
        '관객이 스스로 들른 핫클립이다. 제목·장면 설명·남은 채팅과 선택적 썸네일을 보고 본인 취향에 따라 아무것도 쓰지 않거나 짧은 댓글 하나만 남긴다. 침묵도 정상이며 억지 칭찬이나 질문으로 끝내지 않는다. communityVotes는 클립 추천 여부이며 댓글과 독립적으로 판단한다. 답글이면 messages의 replyTo에 제공된 댓글 id를 지정하고 새 댓글은 null이다. 클립은 저장된 캡션·대화·썸네일을 읽으며 영상이나 소리를 직접 재생했다고 주장하지 않는다. 외부 웹사이트에 글을 썼다고 말하지 않는다.',
    };
    if (!commentingAllowed) {
      special.instruction +=
        ' 현재 댓글 공간이 가득 찼으므로 새 댓글과 대댓글을 쓰지 않고 messages=[]로 답한다. 감상과 communityVotes 추천 여부는 댓글과 별도로 판단한다.';
    }
    const result = await s.provider.react(
      {
        aiFeature: 'community',
        settings: { ...s.settings, personas: [viewer], chatPace: 1, webSearch: false },
        history: history.map(({ at, ...m }) => ({ ...m, time: at })),
        previous: { game: reading.game, scene: reading.scene },
        frames,
        speech: '',
        offStream: true,
        special,
        audience: {
          members: [
            {
              ...member,
              id: viewer.id,
              name: viewer.name,
              attended: !!raw.participants?.some((p) => p.id === viewer.id),
            },
          ],
        },
      },
      signal,
    );
    if (signal.aborted || s.epoch !== operation.epoch || this.closed) return;
    s.tokens += Number(result.usage?.total_tokens) || 0;
    s.ai.assertCurrent(result);
    const current = s.settings.personas.find((p) => p.id === viewer.id && p.enabled && !p.system);
    if (!current || !s.audience.data.members[viewer.id]?.sessions) return;
    const currentItem = s.clips.data.find((c) => c.id === id);
    let m =
      commentingAllowed && (currentItem?.comments || []).length < 150
        ? result.observation.messages.find(
            (msg) => msg.personaId === viewer.id && validText(s, msg),
          )
        : undefined;
    let parentId = m?.replyTo || null;
    if (parentId) {
      const parent = comments.find((c) => c.id === parentId && !c.deleted);
      if (!parent) m = undefined;
      else {
        let depth = 1;
        let p = parent;
        while (p.parentId) {
          p = comments.find((c) => c.id === p.parentId);
          if (!p || ++depth >= 4) {
            m = undefined;
            break;
          }
        }
      }
    }
    if (m && comments.some((c) => c.personaId === viewer.id && c.text.trim() === m.text.trim()))
      m = undefined;
    const vote = result.observation.communityVotes?.find((v) => v.personaId === viewer.id);
    const read = { viewerId: viewer.id, revision, at: s.now() };
    this.s.clips.commentBatch(
      id,
      m ? [{ text: m.text, name: current.name, personaId: viewer.id, parentId, kind: 'ai' }] : [],
      { reading, readers: [viewer.id], activityRead: read, votes: vote ? [vote] : [] },
    );
    s.ai.accepted(result, m ? 'comment-created' : 'read-only');
    s.publish();
  }
}
