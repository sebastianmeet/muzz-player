#!/usr/bin/env node
/**
 * Server local minimal pentru player (fără dependențe).
 *
 * Folosire:
 *   node tools/serve.mjs
 *   node tools/serve.mjs --port 8080
 *
 * Suportă Range requests, ca să poți derula muzica în browser.
 */

import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, '..');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function parsePort(argv) {
  const index = argv.indexOf('--port');
  const value = index >= 0 ? Number(argv[index + 1]) : Number(process.env.PORT || 4173);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error('Port invalid. Folosește --port 4173.');
  }
  return value;
}

function sendError(response, status, message) {
  response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  response.end(message);
}

const server = createServer((request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD');
    sendError(response, 405, 'Metodă nepermisă.');
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  } catch {
    sendError(response, 400, 'URL invalid.');
    return;
  }

  let target = path.resolve(ROOT, `.${pathname}`);
  if (target !== ROOT && !target.startsWith(ROOT + path.sep)) {
    sendError(response, 403, 'Acces interzis.');
    return;
  }

  if (existsSync(target) && statSync(target).isDirectory()) {
    target = path.join(target, 'index.html');
  }

  if (!existsSync(target) || !statSync(target).isFile()) {
    sendError(response, 404, 'Fișierul nu există.');
    return;
  }

  const stats = statSync(target);
  const type = MIME[path.extname(target).toLowerCase()] || 'application/octet-stream';
  const range = request.headers.range;

  response.setHeader('Accept-Ranges', 'bytes');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Type', type);

  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match) {
      response.setHeader('Content-Range', `bytes */${stats.size}`);
      sendError(response, 416, 'Range invalid.');
      return;
    }

    let start = match[1] ? Number(match[1]) : 0;
    let end = match[2] ? Number(match[2]) : stats.size - 1;

    if (!match[1] && match[2]) {
      start = Math.max(0, stats.size - Number(match[2]));
      end = stats.size - 1;
    }

    if (start >= stats.size || start > end) {
      response.setHeader('Content-Range', `bytes */${stats.size}`);
      sendError(response, 416, 'Range în afara fișierului.');
      return;
    }

    end = Math.min(end, stats.size - 1);
    response.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${stats.size}`,
      'Content-Length': end - start + 1,
    });

    if (request.method === 'HEAD') {
      response.end();
      return;
    }

    createReadStream(target, { start, end }).pipe(response);
    return;
  }

  response.writeHead(200, { 'Content-Length': stats.size });
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  createReadStream(target).pipe(response);
});

const port = parsePort(process.argv.slice(2));
server.listen(port, '127.0.0.1', () => {
  console.log(`Player local: http://localhost:${port}/`);
  console.log('Oprește serverul cu Ctrl+C.');
});
