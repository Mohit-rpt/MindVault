import express, { Express, Request, Response } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { env, parseTrustProxy, parseCorsOrigins, isOriginAllowed } from './config/env.js';
import { requestLogger } from './middleware/requestLogger.js';
import { errorHandler } from './middleware/errorHandler.js';
import { healthRouter } from './routes/health.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { workspaceRouter } from './modules/workspace/workspace.routes.js';
import { documentRouter } from './modules/document/document.routes.js';
import { retrievalRoutes } from './modules/retrieval/retrieval.routes.js';
import { createGenerationRouter } from './modules/generation/generation.routes.js';
import { createConversationRouter } from './modules/conversations/conversation.routes.js';
import { createGraphRouter } from './modules/graph/routes/graph.routes.js';
import { companionRouter } from './modules/companion/companion.routes.js';

export function createApp(): Express {
  const app = express();

  // 0. Trusted Proxy Configuration (§FIND-S37-06)
  // Ensures accurate client IP extraction behind Cloudflare CDN and Render reverse proxies
  app.set('trust proxy', parseTrustProxy(env.TRUST_PROXY));

  // 1. HTTP Security Headers (§SEC-08, §FIND-S37-06)
  app.use(
    helmet({
      contentSecurityPolicy: false, // REST & SSE API serving JSON/events; CSP enforced at frontend CDN/Pages host
      crossOriginResourcePolicy: { policy: 'cross-origin' }, // Allows cross-origin SPA requests
      frameguard: { action: 'deny' }, // Anti-clickjacking (X-Frame-Options: DENY)
      xContentTypeOptions: true, // MIME sniffing protection (X-Content-Type-Options: nosniff)
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      hsts:
        env.NODE_ENV === 'production' || env.NODE_ENV === 'staging'
          ? { maxAge: 15552000, includeSubDomains: true, preload: true }
          : false,
    }),
  );

  // 2. Cross-Origin Resource Sharing (§FIND-S37-06)
  const allowedOrigins = (env as any).CORS_ORIGINS || parseCorsOrigins(env.CORS_ORIGIN);
  app.use(
    cors({
      origin: (origin, callback) => {
        // If request has no Origin header (same-origin, curl, server-to-server health probes),
        // supply the primary configured origin for headers while allowing the request
        if (!origin) {
          return callback(null, allowedOrigins[0] || true);
        }
        if (isOriginAllowed(origin, allowedOrigins)) {
          return callback(null, origin);
        }
        return callback(null, false);
      },
      credentials: true,
      methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'X-Workspace-ID',
        'X-Diagnostics-Token',
        'X-Requested-With',
        'X-CSRF-Token',
        'Accept',
      ],
      exposedHeaders: [
        'Content-Disposition',
        'X-RateLimit-Limit',
        'X-RateLimit-Remaining',
        'X-RateLimit-Reset',
      ],
    }),
  );
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser(env.COOKIE_SECRET));

  // Logging
  app.use(requestLogger);

  // Health probe
  app.use('/api/health', healthRouter);

  // Authentication & Workspace management routes
  app.use('/api/auth', authRouter);
  app.use('/api/workspaces', workspaceRouter);
  app.use('/api/documents', documentRouter);
  app.use('/api/retrieval', retrievalRoutes);
  app.use('/api/rag', createGenerationRouter());
  app.use('/api/conversations', createConversationRouter());
  app.use('/api/graph', createGraphRouter());
  app.use('/api/companion', companionRouter);

  // 404 Handler
  app.use((req: Request, res: Response) => {
    res.status(404).json({
      success: false,
      error: {
        code: 'NOT_FOUND',
        message: `Route ${req.method} ${req.originalUrl} not found`,
      },
      meta: {
        timestamp: new Date().toISOString(),
      },
    });
  });

  // Centralized Error Handler
  app.use(errorHandler);

  return app;
}
