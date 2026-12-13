import express from 'express';
import { z } from 'zod';
const uuid = z.string().uuid();
export function soundRoutes(app, studio, subscription) {
  app.post('/api/sound/connect', async (req, res) => {
    uuid.parse(req.body?.id);
    if (!subscription?.selected()) {
      throw new Error('시스템 소리 인지는 저부하 원격 구독 음성 연결에서만 지원합니다.');
    }
    subscription.allowed();
    return res.json({ ok: true, transport: 'subscription' });
  });
  app.delete('/api/sound/:id', (req, res) => {
    studio.sound.stop(uuid.parse(req.params.id));
    studio.publish();
    res.json({ ok: true });
  });
}
