import {
  ArgumentsHost,
  BadRequestException,
  Body,
  Catch,
  Controller,
  HttpCode,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  Post,
  Req,
} from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import type { Request } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

// Only fixed diagnostic codes cross the trust boundary. No raw message, stack, URL or headers.
const base = {
  path: z.enum(['home', 'login', 'upg', 'qr', 'other']),
  version: z.string().regex(/^\d{1,3}\.\d{1,3}\.\d{1,3}$/),
  online: z.boolean().optional(),
};
const schema = z.union([
  z.strictObject({
    ...base,
    app: z.enum(['employee', 'store', 'admin']),
    kind: z.literal('web'),
    code: z.enum(['CHUNK', 'RUNTIME', 'TYPE', 'RANGE']),
  }),
  z.strictObject({
    ...base,
    app: z.enum(['employee', 'store']),
    kind: z.literal('native'),
    code: z.enum([
      'FLUTTER',
      'ASYNC',
      'INIT',
      'NETWORK',
      'TIMEOUT',
      'HTTP',
      'TLS',
      'NAV',
      'CAMERA',
      'BROWSER',
      'WEBVIEW',
    ]),
  }),
]);
type Report =
  | z.infer<typeof schema>
  | { app: 'api'; kind: 'server'; code: string; path: string };
export function destination(value: string) {
  const dsn = new URL(value);
  if (
    dsn.origin !== 'https://glitch.sanpai.ir' ||
    !/^\/[1-9]\d*\/?$/.test(dsn.pathname) ||
    !/^\w{8,128}$/.test(dsn.username) ||
    dsn.search ||
    dsn.hash
  )
    throw new Error('Invalid DSN');
  return {
    url: dsn.origin + '/api/' + dsn.pathname.split('/')[1] + '/store/',
    auth: 'Sentry sentry_version=7, sentry_key=' + dsn.username,
  };
}
@Injectable()
export class Reports {
  private readonly log = new Logger('Monitor');
  private pending = 0;
  private until = 0;
  private count = 0;
  async send(report: Report) {
    const now = Date.now();
    if (now >= this.until) {
      this.count = 0;
      this.until = now + 60000;
    }
    if (++this.count > 180 || this.pending >= 6) return;
    const dsn = process.env.GLITCHTIP_DSN;
    if (!dsn) {
      this.log.warn(report.app + ' ' + report.code + ' ' + report.path);
      return;
    }
    this.pending++;
    try {
      const { url, auth } = destination(dsn);
      const { app, kind, code, path } = report;
      const response = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(2500),
        headers: { 'Content-Type': 'application/json', 'X-Sentry-Auth': auth },
        body: JSON.stringify({
          event_id: randomUUID().replace(/-/g, ''),
          timestamp: new Date().toISOString(),
          level: 'error',
          platform:
            kind === 'native'
              ? 'other'
              : kind === 'server'
                ? 'node'
                : 'javascript',
          message: kind + ' ' + code,
          fingerprint: [app, kind, code, path],
          tags: {
            app,
            kind,
            path,
            ...('online' in report ? { online: String(report.online) } : {}),
          },
          ...('version' in report
            ? { release: app + '@' + report.version }
            : {}),
        }),
      });
      await response.body?.cancel();
      if (!response.ok) this.log.warn('Event rejected');
    } catch {
      this.log.warn('Event unavailable');
    } finally {
      this.pending--;
    }
  }
}

@Controller('monitor')
export class MonitorController {
  private until = 0;
  private readonly clients = new Map<string, number>();
  private count = 0;
  constructor(private readonly reports: Reports) {}
  @Post('errors')
  @HttpCode(202)
  ingest(@Req() req: Request, @Body() body: unknown) {
    const now = Date.now();
    if (now >= this.until) {
      this.until = now + 60000;
      this.clients.clear();
      this.count = 0;
    }
    // The API is behind proxies. Do not trust client-supplied forwarding headers.
    const key = req.ip || 'unknown';
    const hits = this.clients.get(key) || 0;
    if (++this.count > 120 || hits >= 30)
      throw new HttpException('Rate limit', HttpStatus.TOO_MANY_REQUESTS);
    this.clients.set(key, hits + 1);
    const result = schema.safeParse(body);
    if (!result.success) throw new BadRequestException('Invalid diagnostic');
    void this.reports.send(result.data);
    return { accepted: true };
  }
}

@Catch()
@Injectable()
export class MonitorFilter extends BaseExceptionFilter {
  constructor(
    adapter: HttpAdapterHost,
    private readonly reports: Reports,
  ) {
    super(adapter.httpAdapter);
  }
  override catch(error: unknown, host: ArgumentsHost) {
    const status =
      error instanceof HttpException
        ? error.getStatus()
        : this.isHttpError(error)
          ? error.statusCode
          : 500;
    if (status >= 500 && status <= 599 && Number.isInteger(status)) {
      const pattern = host.switchToHttp().getRequest<Request>().route?.path;
      const path =
        typeof pattern === 'string'
          ? pattern.match(
              /^\/api\/(auth|wallets|payments|upg|store|tourism|admin|profile|settlements)(?:\/|$)/,
            )?.[1]
          : '';
      void this.reports.send({
        app: 'api',
        kind: 'server',
        code: 'HTTP_' + status,
        path: path || 'other',
      });
    }
    super.catch(error, host);
  }
}
