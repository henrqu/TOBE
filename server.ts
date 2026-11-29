import http from 'node:http';
import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import { getDb } from './server/db.ts';
import { attachRealtimeServer } from './server/realtime.ts';
import { authRouter } from './server/routes/auth.ts';
import { contactsRouter } from './server/routes/contacts.ts';
import { conversationsRouter } from './server/routes/conversations.ts';
import { groupsRouter } from './server/routes/groups.ts';
import { invitationsRouter } from './server/routes/invitations.ts';
import { platformRouter } from './server/routes/platform.ts';
import { mediaRouter, profilesRouter } from './server/routes/profiles.ts';
import { statusesRouter } from './server/routes/statuses.ts';

dotenv.config();

export function createTobeApp() {
  getDb();

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '40mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'TOBE' });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/profiles', profilesRouter);
  app.use('/api/media', mediaRouter);
  app.use('/api/invitations', invitationsRouter);
  app.use('/api/contacts', contactsRouter);
  app.use('/api/conversations', conversationsRouter);
  app.use('/api/groups', groupsRouter);
  app.use('/api/statuses', statusesRouter);
  app.use('/api', platformRouter);

  return app;
}

async function startServer() {
  const app = createTobeApp();
  const server = http.createServer(app);
  attachRealtimeServer(server);

  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        watch: null,
        allowedHosts: true,
        ws: { server, path: '/__vite_ws' },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  server.listen(port, '0.0.0.0', () => {
    console.log(`TOBE server listening on http://0.0.0.0:${port}`);
  });
}

if (process.env.TOBE_NO_LISTEN !== '1') {
  startServer().catch((err) => {
    console.error('Failed to start TOBE server:', err);
    process.exit(1);
  });
}
