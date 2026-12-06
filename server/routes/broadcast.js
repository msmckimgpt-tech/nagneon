import express from 'express';
import { z } from 'zod';
import { decodeFrameWire } from '../frame-wire.js';
import { FRAME_WIRE_TYPE, FRAME_JSON_LIMIT } from '../../shared/frame-wire.js';
import { SpeechCapture } from '../speech-screen.js';
import { Frame } from '../schema.js';
import { clipRecordingRoutes } from '../clip-recording-routes.js';
import { MicrophoneConfig } from '../../shared/microphone-config.js';

export function registerBroadcastRoutes(
  app,
  {
    studio,
    clips,
    obsInput,
    probe,
    nativeAudio,
    localSpeech,
    speech,
    speechRecovery,
    appendSpeechRaw,
    microphoneStore,
    journal,
  },
) {
  app.post('/api/obs/connect', async (req, res) => {
    const settings = z
      .object({ port: z.number().int().min(1).max(65535), password: z.string().max(1024) })
      .strict()
      .parse(req.body);
    if (res.destroyed) return;
    const pending = obsInput.connect(settings);
    const client = obsInput.client;
    const cancel = () => {
      if (!res.writableEnded && obsInput.client === client) obsInput.disconnect();
    };
    res.on('close', cancel);
    try {
      const result = await pending;
      if (!res.destroyed) res.json(result);
    } finally {
      res.off('close', cancel);
    }
  });
  app.post('/api/obs/select', (req, res) =>
    res.json(
      obsInput.select(
        z
          .object({ scene: z.string().min(1).max(240) })
          .strict()
          .parse(req.body).scene,
      ),
    ),
  );
  app.post('/api/obs/frame', async (req, res) =>
    res.json(
      await obsInput.frame(
        z.object({ sourceId: z.string().uuid() }).strict().parse(req.body).sourceId,
      ),
    ),
  );
  app.post('/api/obs/disconnect', (_req, res) => {
    obsInput.disconnect();
    res.json(obsInput.snapshot());
  });

  app.post('/api/start', (_req, res) => {
    if (probe.controller) throw new Error('연결 응답 확인을 마친 뒤 방송을 시작하세요.');
    studio.start();
    res.json(studio.state());
  });
  app.post('/api/stop', (_req, res) => {
    if (probe.controller) probe.cancel();
    else studio.stop();
    res.json(studio.state());
  });
  app.post('/api/speech', (req, res) =>
    res.json(
      studio.receiveSpeech(
        z
          .object({
            id: z.string().uuid(),
            sessionId: z.string().uuid(),
            text: z.string().trim().min(1).max(3000),
            source: z.enum(['keyboard', 'microphone']).default('keyboard'),
            capture: SpeechCapture.optional(),
          })
          .strict()
          .parse(req.body),
      ),
    ),
  );
  app.post('/api/chat/display', (req, res) =>
    res.json(
      studio.setChatDisplay(
        z.object({ showStreamerMessages: z.boolean() }).strict().parse(req.body)
          .showStreamerMessages,
      ),
    ),
  );
  app.get('/api/chat/history', (req, res) => {
    const query = z
      .object({
        sessionId: z.string().uuid(),
        revision: z.coerce.number().int().min(0),
        before: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(100),
      })
      .strict()
      .parse(req.query);
    res.set('Cache-Control', 'no-store').json(studio.chatHistory.page(query));
  });
  app.post(
    '/api/react',
    express.raw({ type: FRAME_WIRE_TYPE, limit: FRAME_JSON_LIMIT }),
    async (req, res) => {
      const input = Frame.parse(req.is(FRAME_WIRE_TYPE) ? decodeFrameWire(req.body) : req.body);
      if (input.obsSourceId) {
        const sessionId = studio.sessionId;
        if (!studio.running || studio.settings.mode !== 'live')
          throw Error('실제 AI 방송을 시작한 뒤 OBS 화면을 전달할 수 있습니다.');
        const frame = await obsInput.frame(input.obsSourceId);
        if (sessionId !== studio.sessionId || !studio.running)
          throw Error('OBS 화면을 받은 방송이 끝났습니다.');
        input.video = {
          sessionId,
          sourceId: frame.sourceId,
          frames: [{ image: frame.image, at: frame.at }],
        };
        delete input.obsSourceId;
      }
      res.json(await studio.react(input));
    },
  );
  app.post('/api/viewing-end', (req, res) =>
    res.json(
      studio.endVideo(
        z.object({ sessionId: z.string().uuid(), sourceId: z.string().uuid() }).parse(req.body),
      ),
    ),
  );

  // Hotclips routes (720p/24fps recording + 0-CPU spectator feedback)
  app.post('/api/clips', (_req, res) =>
    res.status(409).json({ error: '핫클립은 관객이 마음에 든 순간을 직접 골라 만듭니다.' }),
  );
  app.get('/api/clips/:id', (req, res) =>
    res.json(clips.get(z.string().uuid().parse(req.params.id))),
  );
  app.delete('/api/clips/:id', (req, res) => {
    clips.remove(z.string().uuid().parse(req.params.id));
    studio.publish();
    res.json({ ok: true });
  });
  app.get('/api/clips/:id/media/:kind', (req, res) => {
    const c = clips.get(z.string().uuid().parse(req.params.id));
    const kind = req.params.kind;
    const ext =
      (kind === 'video' && c.video) || (kind === 'audio' && c.audio)
        ? 'webm'
        : kind === 'voice' && c.voice
          ? 'voice.webm'
          : kind === 'thumbnail'
            ? c.thumbnail
            : null;
    if (!ext) throw new Error('클립 미디어가 없습니다.');
    if (kind === 'audio' || kind === 'voice') res.type('audio/webm');
    res.sendFile(clips.file(c.id, ext));
  });
  clipRecordingRoutes(app, { studio, clips });
  app.post('/api/clips/:id/comments', (req, res) => {
    const body = z
      .object({
        text: z.string().trim().min(1).max(1000),
        parentId: z.string().uuid().nullable().optional(),
      })
      .parse(req.body);
    const comment = clips.comment(z.string().uuid().parse(req.params.id), {
      ...body,
      name: studio.settings.streamer,
    });
    studio.publish();
    res.json(comment);
  });
  app.delete('/api/clips/:id/comments/:commentId', (req, res) => {
    clips.removeComment(
      z.string().uuid().parse(req.params.id),
      z.string().uuid().parse(req.params.commentId),
    );
    studio.publish();
    res.json({ ok: true });
  });
  app.post('/api/clips/:id/react', (_req, res) =>
    res.status(410).json({
      error:
        '관객은 앱이 켜져 있는 동안 스스로 방문하고 댓글과 추천을 결정합니다. 방송 응답이 먼저 진행됩니다.',
    }),
  );

  // Audio & microphone routes
  app.post('/api/audio/prepare', async (_req, res) => {
    if (nativeAudio.config.mode === 'remote') {
      nativeAudio.allowed();
      return res.json({ ok: true, local: false, nativeAudio: true });
    }
    if (!localSpeech) return res.json({ ok: true, local: false });
    const controller = new AbortController();
    const disconnect = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', disconnect);
    try {
      await speech.prepare(controller.signal, studio.settings.speechDevice);
      if (!controller.signal.aborted) res.json({ ok: true, local: true });
    } finally {
      res.off('close', disconnect);
      studio.publish();
    }
  });
  app.post(
    '/api/audio',
    express.raw({ type: ['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/wav'], limit: '8mb' }),
    async (req, res) => {
      if (!Buffer.isBuffer(req.body) || !req.body.length)
        throw new Error('음성 데이터가 비어 있습니다.');
      if (nativeAudio.config.mode === 'remote')
        throw new Error('원격 원음 모드에서는 로컬 전사 경로를 실행하지 않습니다.');
      const controller = new AbortController();
      const disconnect = () => {
        if (!res.writableEnded) controller.abort();
      };
      res.on('close', disconnect);
      try {
        const result = await studio.transcribe(
          req.body,
          req.headers['content-type'].split(';')[0],
          controller.signal,
        );
        if (!controller.signal.aborted) res.json(result);
      } catch (error) {
        if (localSpeech && !speech.ready) {
          if (!controller.signal.aborted)
            res.status(409).json({ error: error.message, needsPreparation: true });
        } else throw error;
      } finally {
        res.off('close', disconnect);
      }
    },
  );
  app.post(
    '/api/audio/raw',
    express.raw({ type: 'application/octet-stream', limit: '64kb' }),
    async (req, res) => {
      if (!speechRecovery)
        return res.status(503).json({ error: '로컬 원음 보존을 사용할 수 없습니다.' });
      const result = await appendSpeechRaw({
        sessionId: req.headers['x-speech-session'],
        inputEpoch: req.headers['x-speech-epoch'],
        sequence: Number(req.headers['x-speech-sequence']),
        startFrame: Number(req.headers['x-speech-frame']),
        frameCount: Number(req.headers['x-speech-count']),
        data: req.body,
      });
      res.json({ ok: true, ...result });
    },
  );
  app.get('/api/audio/raw/:sessionId/:inputEpoch', async (req, res) => {
    if (!speechRecovery)
      return res.status(503).json({ error: '로컬 원음 보존을 사용할 수 없습니다.' });
    const audio = await speechRecovery.readRange(
      req.params.sessionId,
      req.params.inputEpoch,
      Number(req.query.start),
      Number(req.query.end),
    );
    res.type('audio/wav').send(audio);
  });
  app.get('/api/microphone/config', (_req, res) => {
    res.set('Cache-Control', 'no-store').json(microphoneStore.data);
  });
  app.post('/api/microphone/config', (req, res) => {
    const config = MicrophoneConfig.parse(req.body);
    if (!config.deviceId) throw new Error('사용할 마이크를 선택해주세요.');
    microphoneStore.save(config);
    microphoneStore.data = config;
    studio.publish();
    res.json(config);
  });

  app.post('/api/moderate', (req, res) => {
    const { action, id } = z
      .object({ action: z.enum(['delete', 'ban', 'unban', 'clear']), id: z.string().default('') })
      .parse(req.body);
    studio.moderate(action, id);
    res.json(studio.state());
  });
  app.get('/api/diagnostics/reactions', (req, res) => {
    if (req.query.download === 'true') res.attachment('nagneon-reaction-diagnostics.json');
    res.set('Cache-Control', 'no-store').json({
      ...studio.reactions.snapshot(studio.queue),
      trace: studio.trace.status(),
    });
  });
  app.get('/api/diagnostics/input-latency', (req, res) => {
    if (req.query.download === 'true') res.attachment('nagneon-input-latency.json');
    res.set('Cache-Control', 'no-store').json(studio.inputLatency.snapshot());
  });
  app.get('/api/diagnostics/broadcast-trace', (req, res) => {
    if (req.query.download === 'true') res.attachment('nagneon-broadcast-trace.json');
    res.set('Cache-Control', 'no-store').json(studio.trace.snapshot());
  });
  app.post('/api/diagnostics/input-latency/rendered', (req, res) => {
    const value = z
      .object({
        sessionId: z.string().uuid(),
        ids: z.array(z.string().min(1).max(100)).max(100),
        at: z.number().finite(),
      })
      .strict()
      .parse(req.body);
    if (value.sessionId !== studio.sessionId) throw new Error('이미 끝난 방송의 표시 기록입니다.');
    studio.inputLatency.rendered(value.ids, value.at);
    studio.trace.rendered(value.sessionId, value.ids, value.at);
    res.json({ ok: true });
  });
  app.get('/api/export', (_req, res) => {
    res.attachment(`nagneon-${studio.sessionId || 'session'}.json`).json({
      exportedAt: new Date().toISOString(),
      ...studio.state(),
      conversationJournal: journal.data,
    });
  });
}
