import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { check, RequestError } from './errors.mjs';
import { isId } from './service.mjs';

const digest = value => createHash('sha256').update(value).digest();
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && timingSafeEqual(digest(a), digest(b));
const json = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)); };
const strict = (body, keys) => check(body && !Array.isArray(body) && typeof body === 'object'
  && Object.keys(body).every(key => keys.includes(key)) && keys.every(key => key in body), 400, 'Unexpected request fields');

async function readBody(req) {
  check(req.headers['content-type']?.split(';')[0] === 'application/json', 415, 'Use application/json');
  const data = await new Promise((resolve, reject) => {
    let text = ''; let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > 8192) { reject(new RequestError(413, 'Request body too large')); return; }
      text += chunk;
    });
    req.on('end', () => resolve(text)); req.on('error', () => reject(new RequestError(400, 'Request interrupted')));
  });
  try { return JSON.parse(data); } catch { throw new RequestError(400, 'Invalid JSON'); }
}

export function createApp({ service, accessToken, origin, allowedLoBs = [1, 2, 3], publicDirectory, now = Date.now }) {
  check(typeof accessToken === 'string' && accessToken.length >= 24, 500, 'Demo access token must have at least 24 characters');
  const sessions = new Map(); const limits = new Map(); const secure = origin.startsWith('https:');
  const cookie = id => `tusd_session=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800${secure ? '; Secure' : ''}`;
  const files = new Map([['/', ['index.html', 'text/html; charset=utf-8']], ['/app.js', ['app.js', 'text/javascript; charset=utf-8']], ['/styles.css', ['styles.css', 'text/css; charset=utf-8']]]);
  function rate(key, max) {
    for (const [id, value] of limits) if (value.reset <= now()) limits.delete(id);
    const value = limits.get(key) || { count: 0, reset: now() + 60_000 };
    value.count++; limits.set(key, value);
    check(value.count <= max, 429, 'Too many requests; try again in a minute');
  }
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    try {
      const url = new URL(req.url, origin);
      if (req.method === 'GET' && url.pathname === '/healthz') return json(res, 200, { status: 'ok' });
      if (req.method === 'GET' && files.has(url.pathname)) {
        const [file, type] = files.get(url.pathname);
        res.writeHead(200, { 'Content-Type': type }); return res.end(readFileSync(`${publicDirectory}/${file}`));
      }
      check(url.pathname.startsWith('/api/'), 404, 'Not found');
      check(['GET', 'POST'].includes(req.method), 405, 'Method not allowed');
      if (req.method === 'POST') check(req.headers.origin === origin, 403, 'Request origin is not allowed');
      for (const [id, session] of sessions) if (session.expiresAt <= now()) sessions.delete(id);
      if (req.method === 'POST' && url.pathname === '/api/login') {
        rate(`login:${req.socket.remoteAddress}`, 10);
        const body = await readBody(req); strict(body, ['accessToken']);
        check(equal(body.accessToken, accessToken), 401, 'Invalid demo access code');
        check(sessions.size < 100, 429, 'Too many sessions');
        const id = randomBytes(32).toString('hex');
        const session = { id, csrf: randomBytes(32).toString('hex'), lobs: [...allowedLoBs], expiresAt: now() + 28_800_000 };
        sessions.set(id, session); res.setHeader('Set-Cookie', cookie(id));
        return json(res, 200, { csrf: session.csrf, allowedLoBs: session.lobs });
      }
      const id = /(?:^|;\s*)tusd_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
      const session = sessions.get(id);
      check(session, 401, 'Demo session required');
      rate(`session:${id}`, 120);
      if (req.method === 'POST') {
        check(equal(req.headers['x-csrf-token'], session.csrf), 403, 'CSRF token is invalid');
        rate(`write:${id}`, 20);
      }
      if (req.method === 'GET' && url.pathname === '/api/session') return json(res, 200, { csrf: session.csrf, allowedLoBs: session.lobs });
      if (req.method === 'POST' && url.pathname === '/api/logout') {
        sessions.delete(id); res.setHeader('Set-Cookie', `tusd_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure ? '; Secure' : ''}`);
        return json(res, 200, { ok: true });
      }
      if (req.method === 'GET' && url.pathname === '/api/config') return json(res, 200, { ...service.network.config(), allowedLoBs: session.lobs, maxTUSD: service.maxTUSD });
      if (req.method === 'GET' && url.pathname === '/api/balances') return json(res, 200, await service.network.balances());
      if (req.method === 'GET' && url.pathname === '/api/transfers') return json(res, 200, { transfers: service.list(session) });
      if (req.method === 'GET' && url.pathname.startsWith('/api/transfers/')) {
        const transferId = url.pathname.slice('/api/transfers/'.length);
        check(isId(transferId), 400, 'Invalid transfer ID'); return json(res, 200, service.get(session, transferId));
      }
      if (req.method === 'POST' && url.pathname === '/api/quotes') {
        const body = await readBody(req); strict(body, ['lobId', 'amount']);
        return json(res, 200, await service.quote(session, body.lobId, body.amount));
      }
      if (req.method === 'POST' && url.pathname === '/api/transfers') {
        const body = await readBody(req); strict(body, ['quoteId', 'requestId']);
        return json(res, 202, service.submit(session, body));
      }
      throw new RequestError(404, 'Not found');
    } catch (error) {
      // RPC errors can contain credentials, raw payloads or provider bodies.
      if (!res.headersSent) json(res, error instanceof RequestError ? error.status : 503,
        { error: error instanceof RequestError ? error.message : 'Chain data is temporarily unavailable. Try again shortly.' });
      else res.end();
    }
  };
}
