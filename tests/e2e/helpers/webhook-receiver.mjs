/**
 * Ephemeral local HTTP webhook receiver and independent HMAC-SHA256 signature verifier
 * for Cairn CMS opaque-box E2E tests.
 */

import http from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { getConfig } from './config.mjs';

/**
 * Normalize an headers object so all keys are lowercase strings.
 * @param {Record<string, string | string[] | undefined>} headers
 * @returns {Record<string, string>}
 */
function normalizeHeaders(headers = {}) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined) continue;
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
  }
  return out;
}

/**
 * Parse a Cairn webhook timestamp header (Unix seconds, Unix ms, or ISO string) into epoch seconds.
 * @param {string} rawTs
 * @returns {number | null}
 */
function parseTimestampSeconds(rawTs) {
  const trimmed = String(rawTs || '').trim();
  if (!trimmed) return null;

  if (/^\d+$/.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isFinite(num)) return null;
    // Heuristic: >= 1e12 is milliseconds, otherwise seconds
    return num >= 1e12 ? num / 1000 : num;
  }

  const ms = Date.parse(trimmed);
  if (!Number.isNaN(ms)) return ms / 1000;
  return null;
}

/**
 * Independently verify Cairn's `X-Cairn-Signature-256` HMAC-SHA256 webhook signature.
 * Contract (PROJECT.md § 3):
 *   `X-Cairn-Signature-256: sha256=<HMAC-SHA256(secret, "${timestamp}.${rawBody}")>`
 *   alongside `X-Cairn-Event`, `X-Cairn-Delivery`, `X-Cairn-Timestamp`.
 *
 * @param {Buffer | string} rawBody
 * @param {Record<string, string | string[] | undefined>} headers
 * @param {string} secret
 * @param {{ maxSkewSeconds?: number, throwOnFail?: boolean }} [opts]
 */
export function verifyCairnSignature(rawBody, headers, secret, opts = {}) {
  const { maxSkewSeconds = 300, throwOnFail = false } = opts;
  const h = normalizeHeaders(headers);

  const actual = h['x-cairn-signature-256'] || '';
  const event = h['x-cairn-event'] || '';
  const deliveryId = h['x-cairn-delivery'] || '';
  const timestamp = h['x-cairn-timestamp'] || '';

  const finish = (valid, reason, expected = '') => {
    const result = { valid, reason, expected, actual, event, deliveryId, timestamp };
    if (throwOnFail && !valid) {
      throw new Error(
        `Cairn webhook signature verification failed (${reason}): expected=${expected || '<n/a>'} actual=${actual || '<missing>'} event=${event || '<missing>'} delivery=${deliveryId || '<missing>'} timestamp=${timestamp || '<missing>'}`
      );
    }
    return result;
  };

  if (!actual) return finish(false, 'missing X-Cairn-Signature-256 header');
  if (!event) return finish(false, 'missing X-Cairn-Event header');
  if (!deliveryId) return finish(false, 'missing X-Cairn-Delivery header');
  if (!timestamp) return finish(false, 'missing X-Cairn-Timestamp header');
  if (!actual.startsWith('sha256=')) {
    return finish(false, 'X-Cairn-Signature-256 does not start with sha256=');
  }

  const tsSec = parseTimestampSeconds(timestamp);
  if (tsSec === null) {
    return finish(false, `unparseable X-Cairn-Timestamp '${timestamp}'`);
  }
  const skew = Math.abs(Date.now() / 1000 - tsSec);
  if (skew > maxSkewSeconds) {
    return finish(
      false,
      `timestamp skew ${Math.round(skew)}s exceeds allowed ${maxSkewSeconds}s`
    );
  }

  const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody ?? '');
  const expected =
    'sha256=' + createHmac('sha256', secret).update(`${timestamp}.${bodyStr}`).digest('hex');

  const actualBuf = Buffer.from(actual, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');

  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    return finish(false, 'HMAC-SHA256 digest mismatch', expected);
  }

  return finish(true, '', expected);
}

/**
 * Start an ephemeral local HTTP webhook receiver bound to `host:port` (`0` = free OS port).
 * Supports dynamic status codes, 302 redirect traps, artificial delays, per-path hit counts,
 * and event-driven `waitForDelivery(predicate, timeoutMs)`.
 *
 * @param {{
 *   host?: string,
 *   port?: number,
 *   path?: string,
 *   statusCode?: number,
 *   responseBody?: string,
 *   responseHeaders?: Record<string, string>,
 *   redirectTo?: string | null,
 *   delayMs?: number,
 * }} [opts]
 */
export async function startWebhookReceiver(opts = {}) {
  const cfg = getConfig();
  const host = opts.host ?? cfg.webhookHost;
  const requestedPort = opts.port ?? cfg.webhookPort;
  const defaultPath = opts.path || '/webhook';

  const behavior = {
    statusCode: opts.statusCode ?? (opts.redirectTo ? 302 : 200),
    responseBody: opts.responseBody ?? '{"ok":true}',
    responseHeaders: { ...(opts.responseHeaders || {}) },
    redirectTo: opts.redirectTo ?? null,
    delayMs: opts.delayMs ?? 0,
  };

  /** @type {Array<object>} */
  const deliveries = [];
  /** @type {Record<string, number>} */
  const hitsByPath = {};
  const emitter = new EventEmitter();

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', async () => {
      const rawBodyBuffer = Buffer.concat(chunks);
      const rawBody = rawBodyBuffer.toString('utf8');
      const parsedUrl = new URL(req.url || '/', `http://${host}`);
      const pathname = parsedUrl.pathname;

      hitsByPath[pathname] = (hitsByPath[pathname] || 0) + 1;

      let jsonBody = null;
      if (rawBody.trim().length > 0) {
        try {
          jsonBody = JSON.parse(rawBody);
        } catch {
          jsonBody = null;
        }
      }

      const normHeaders = normalizeHeaders(req.headers);
      const delivery = {
        receivedAt: new Date().toISOString(),
        method: req.method || 'POST',
        path: pathname,
        url: req.url || '/',
        headers: normHeaders,
        rawBodyBuffer,
        rawBody,
        jsonBody,
        signature: normHeaders['x-cairn-signature-256'] || '',
        event: normHeaders['x-cairn-event'] || '',
        deliveryId: normHeaders['x-cairn-delivery'] || '',
        timestamp: normHeaders['x-cairn-timestamp'] || '',
      };

      let recorded = false;
      const emitDeliveryOnce = () => {
        if (recorded) return;
        recorded = true;
        deliveries.push(delivery);
        emitter.emit('delivery', delivery);
      };
      res.once('close', emitDeliveryOnce);

      if (behavior.delayMs > 0) {
        await new Promise((r) => setTimeout(r, behavior.delayMs));
      }

      const outHeaders = {
        'Content-Type': 'application/json',
        ...behavior.responseHeaders,
      };

      if (behavior.redirectTo && pathname !== new URL(behavior.redirectTo, `http://${host}`).pathname) {
        const redirectStatus =
          behavior.statusCode >= 300 && behavior.statusCode < 400 ? behavior.statusCode : 302;
        outHeaders.Location = behavior.redirectTo;
        res.writeHead(redirectStatus, outHeaders);
        res.end('', emitDeliveryOnce);
        return;
      }

      res.writeHead(behavior.statusCode, outHeaders);
      res.end(behavior.responseBody, emitDeliveryOnce);
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
  const baseUrl = `http://${host}:${actualPort}`;
  const url = `${baseUrl}${defaultPath.startsWith('/') ? defaultPath : `/${defaultPath}`}`;

  /**
   * Wait until a delivery matching `predicate` arrives (checks already-received deliveries first).
   * @param {(delivery: any) => boolean} [predicate]
   * @param {number} [timeoutMs=10000]
   */
  function waitForDelivery(predicate = () => true, timeoutMs = 10000) {
    const existing = deliveries.find((d) => predicate(d));
    if (existing) {
      return Promise.resolve(existing);
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        emitter.off('delivery', onDelivery);
        const summary = deliveries.map((d) => ({
          path: d.path,
          event: d.event,
          deliveryId: d.deliveryId,
          receivedAt: d.receivedAt,
        }));
        reject(
          new Error(
            `Timed out after ${timeoutMs}ms waiting for matching webhook delivery at ${url}. Received ${deliveries.length} delivery(ies): ${JSON.stringify(summary)}`
          )
        );
      }, timeoutMs);

      function onDelivery(delivery) {
        try {
          if (predicate(delivery)) {
            clearTimeout(timer);
            emitter.off('delivery', onDelivery);
            resolve(delivery);
          }
        } catch (err) {
          clearTimeout(timer);
          emitter.off('delivery', onDelivery);
          reject(err);
        }
      }

      emitter.on('delivery', onDelivery);
    });
  }

  /**
   * Dynamically change response status, body, redirect target, or latency.
   */
  function setBehavior(next = {}) {
    if ('redirectTo' in next) {
      behavior.redirectTo = next.redirectTo ?? null;
      if (!('statusCode' in next)) {
        behavior.statusCode = behavior.redirectTo ? 302 : 200;
      }
    }
    if ('statusCode' in next && next.statusCode !== undefined) {
      behavior.statusCode = next.statusCode;
    }
    if ('responseBody' in next && next.responseBody !== undefined) {
      behavior.responseBody = next.responseBody;
    }
    if ('responseHeaders' in next && next.responseHeaders !== undefined) {
      behavior.responseHeaders = { ...next.responseHeaders };
    }
    if ('delayMs' in next && next.delayMs !== undefined) {
      behavior.delayMs = next.delayMs;
    }
  }

  function clear() {
    deliveries.length = 0;
    for (const key of Object.keys(hitsByPath)) {
      delete hitsByPath[key];
    }
  }

  function getPathHits(pathname) {
    return hitsByPath[pathname] || 0;
  }

  async function close() {
    emitter.removeAllListeners();
    await new Promise((resolve) => {
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      server.close(() => resolve());
    });
  }

  return {
    url,
    baseUrl,
    host,
    port: actualPort,
    deliveries,
    hitsByPath,
    getPathHits,
    waitForDelivery,
    setBehavior,
    clear,
    close,
  };
}
