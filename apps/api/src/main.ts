import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import helmet from 'helmet';
import { json, urlencoded } from 'express';
import { AppModule } from './app.module';
import { ApiExceptionFilter } from './common/api-exception.filter';
import { PrismaService } from './database/prisma.service';
import { SingleCompanyBootstrapService } from './tenants/single-company-bootstrap.service';
import { listenAfterStartupInitialization } from './startup-initialization';
import { PrismaClient } from '@prisma/client';
import { assertPiiJournalAdmission } from './pii-erasure/pii-erasure-journal.service';

async function bootstrap() {
  if (process.env.DATABASE_AUTO_CONNECT === 'true') {
    const admissionDb = new PrismaClient();
    try { await assertPiiJournalAdmission(admissionDb); } finally { await admissionDb.$disconnect(); }
  }
  // Disable built-in body-parser so we can set a custom limit
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  const prismaService = app.get(PrismaService);
  const singleCompanyBootstrap = app.get(SingleCompanyBootstrapService);

  // Allow JSON bodies up to 512 KB (needed for base64-encoded company logos ≤ 200 KB)
  app.use(json({ limit: '512kb' }));
  app.use(urlencoded({ extended: false, limit: '64kb' }));

  // Client identity comes only from the installation-authenticated assertion.
  app.getHttpAdapter().getInstance().set('trust proxy', false);

  // Security headers
  app.use(helmet());

  const allowedOrigins = [
    process.env.APP_URL ?? 'http://localhost:3000',
    // Landing page domains (toplegen.com, www.toplegen.com) — public chatbot endpoint
    ...(process.env.LANDING_URL ? process.env.LANDING_URL.split(',').map((u) => u.trim()) : []),
  ];
  app.enableCors({
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
      // Allow requests with no origin (server-to-server, curl, etc.)
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      callback(new Error(`Origin ${origin} not allowed by CORS`));
    },
    credentials: true,
  });

  // Strip unknown properties and reject requests with unexpected fields
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }),
  );
  app.useGlobalFilters(app.get(ApiExceptionFilter));

  // BUG-166: graceful shutdown. Without this, SIGTERM (sent by `docker stop` /
  // compose recreate on every deploy) kills the process immediately — dropping
  // in-flight requests mid-write and skipping cleanup. enableShutdownHooks wires
  // SIGTERM/SIGINT into Nest's lifecycle: it stops accepting new connections,
  // waits for in-flight requests to finish, then runs onModuleDestroy across all
  // providers (disconnects Prisma and tears down scheduled jobs). No
  // cron/interval multi-instance guard is added: the single-instance
  // architecture constraint (and the
  // down-then-up deploy flow) means two instances never run concurrently.
  app.enableShutdownHooks();

  await listenAfterStartupInitialization(
    app,
    prismaService,
    singleCompanyBootstrap,
    process.env.PORT ?? 4000,
  );
}

void bootstrap();
