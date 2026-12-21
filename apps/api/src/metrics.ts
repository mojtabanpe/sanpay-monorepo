import { createServer } from 'node:http';
import type { RequestHandler } from 'express';
import { Histogram, Registry } from 'prom-client';

export function createMetrics() {
  const registry = new Registry();
  const duration = new Histogram({
    name: 'sanpay_http_request_duration_seconds',
    help: 'Completed API requests by registered route, method and HTTP status.',
    registers: [registry],
    labelNames: ['route', 'method', 'status'] as const,
    buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  });

  const observe: RequestHandler = (req, res, next) => {
    const start = performance.now();
    res.once('finish', () => {
      // Express assigns the route after middleware. Never fall back to request URLs.
      const pattern: unknown = req.route?.path;
      duration.observe(
        {
          route: typeof pattern === 'string' ? pattern : 'unmatched',
          method: /^(GET|HEAD|POST|DELETE|PUT|PATCH|OPTIONS)$/.test(req.method)
            ? req.method
            : 'OTHER',
          status: String(res.statusCode),
        },
        (performance.now() - start) / 1000,
      );
    });
    next();
  };

  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/metrics') {
      res.writeHead(404).end();
      return;
    }
    registry.metrics().then(
      (body) =>
        res.writeHead(200, { 'Content-Type': registry.contentType }).end(body),
      () => res.writeHead(500).end(),
    );
  });
  return { observe, server };
}
