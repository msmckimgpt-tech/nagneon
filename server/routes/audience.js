import { z } from 'zod';

export function registerAudienceRoutes(app, { studio, economy, knowledge, journal }) {
  app.get('/api/donations', (_req, res) =>
    res.json({
      entries: economy.donationHistory(studio.settings.personas),
      recap: studio.lastRecap ? { ...studio.lastRecap, ...(studio.lastRecapPrivate || {}) } : null,
    }),
  );
  app.post('/api/audience/:id/unlock', (req, res) => {
    if (!studio.world) throw new Error('관객 열람 기능을 사용할 수 없습니다.');
    const id = z.string().max(40).parse(req.params.id);
    const { kind, requestId } = z
      .object({
        kind: z.enum(['profile', 'relations']),
        requestId: z.string().uuid(),
      })
      .strict()
      .parse(req.body);
    const receipt = studio.world.unlockViewer(id, kind, requestId);
    studio.publish();
    res.json({ ...receipt, state: studio.state() });
  });
  app.post('/api/economy/lounge/buy', (req, res) => {
    const { requestId, itemKind, itemId } = z
      .object({
        requestId: z.string().uuid(),
        itemKind: z.enum(['theme', 'chime']),
        itemId: z.string().min(1).max(40),
      })
      .strict()
      .parse(req.body);
    const result = studio.world
      ? studio.world.change((d) => economy.applyLoungeBuy(d.economy, requestId, itemKind, itemId))
      : economy.buyLoungeItem(requestId, itemKind, itemId);
    studio.publish();
    res.json({ ...result, state: studio.state() });
  });
  app.post('/api/economy/lounge/equip', (req, res) => {
    const patch = z
      .object({
        activeTheme: z.string().min(1).max(40).optional(),
        activeChime: z.string().min(1).max(40).optional(),
        chimeMuted: z.boolean().optional(),
        sessionGoal: z.number().int().min(50).max(5000).optional(),
      })
      .strict()
      .parse(req.body);
    const lounge = studio.world
      ? studio.world.change((d) => economy.applyLoungeEquip(d.economy, patch))
      : economy.equipLounge(patch);
    studio.publish();
    res.json({ lounge, state: studio.state() });
  });
  app.post('/api/economy/lounge/badge', (req, res) => {
    const { requestId, personaId, label } = z
      .object({
        requestId: z.string().uuid(),
        personaId: z.string().min(1).max(40),
        label: z.string().trim().min(1).max(24),
      })
      .strict()
      .parse(req.body);
    const ctx = { settings: studio.settings, audience: studio.audience };
    const result = studio.world
      ? studio.world.change((d) =>
          economy.applyViewerBadge(d.economy, requestId, personaId, label, ctx),
        )
      : economy.awardViewerBadge(requestId, personaId, label, ctx);
    studio.publish();
    res.json({ ...result, state: studio.state() });
  });
  app.post('/api/economy/lounge/stamp', (req, res) => {
    const { requestId, targetKind, targetId, label } = z
      .object({
        requestId: z.string().uuid(),
        targetKind: z.enum(['clip', 'thread']),
        targetId: z.string().uuid(),
        label: z.string().trim().min(1).max(24),
      })
      .strict()
      .parse(req.body);
    const exists =
      targetKind === 'clip'
        ? studio.clips.data.some((c) => c.id === targetId)
        : Boolean(studio.social?.data()?.threads?.some((t) => t.id === targetId));
    const ctx = { exists, blockedWords: studio.settings.blockedWords };
    const result = studio.world
      ? studio.world.change((d) =>
          economy.applyStamp(d.economy, requestId, targetKind, targetId, label, ctx),
        )
      : economy.stampContent(requestId, targetKind, targetId, label, ctx);
    studio.publish();
    res.json({ ...result, state: studio.state() });
  });
  app.post('/api/audience/arrive', async (req, res) => {
    const { requestId } = z.object({ requestId: z.string().uuid() }).strict().parse(req.body);
    const { source, ...receipt } = await studio.autonomy.requestArrival(requestId);
    res.json(receipt);
  });
  app.put('/api/audience/:id/note', (req, res) =>
    res.json(
      studio.autonomy.note(
        z.string().max(40).parse(req.params.id),
        z
          .object({ text: z.string().max(2000) })
          .strict()
          .parse(req.body).text,
      ),
    ),
  );
  app.delete('/api/audience/:id', (req, res) =>
    res.json(studio.autonomy.remove(z.string().max(40).parse(req.params.id))),
  );
  app.post('/api/knowledge', (req, res) => {
    const { name, text } = z
      .object({ name: z.string().trim().min(1).max(120), text: z.string().trim().min(1).max(3000) })
      .parse(req.body);
    knowledge.teach(name, text);
    studio.publish();
    res.json(studio.state());
  });
  app.delete('/api/knowledge', (req, res) => {
    const { name } = z.object({ name: z.string().min(1).max(120) }).parse(req.body);
    knowledge.forget(name);
    studio.publish();
    res.json(studio.state());
  });
  app.get('/api/journal', (req, res) =>
    res.json(
      journal.list(
        z
          .object({
            viewerId: z.string().max(80).optional(),
            query: z.string().max(300).optional(),
            pinned: z
              .enum(['true', 'false'])
              .optional()
              .transform((v) => v === 'true'),
            offset: z.coerce.number().int().min(0).max(4000).default(0),
            limit: z.coerce.number().int().min(1).max(40).default(30),
          })
          .parse(req.query),
      ),
    ),
  );
  app.post('/api/journal/:id/pin', (req, res) => {
    const id = z.string().uuid().parse(req.params.id);
    const { pinned } = z.object({ pinned: z.boolean() }).parse(req.body);
    journal.pin(id, pinned);
    studio.publish();
    res.json({ ok: true });
  });
  app.delete('/api/journal/:id', (req, res) => {
    if (studio.busy) throw new Error('관객 응답이 끝난 뒤 기억을 지울 수 있습니다.');
    studio.moderate('delete', z.string().uuid().parse(req.params.id));
    studio.queue = [];
    studio.publish();
    res.json({ ok: true });
  });
}
