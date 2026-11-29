#!/usr/bin/env node

import { constants, existsSync } from 'node:fs';
import { copyFile, link, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AUDIO_EXTENSIONS, readTags, splitTrackName } from './make-playlist.mjs';

const USAGE = 'Folosire: node tools/import-telegram.mjs <result.json> <folder-nou> [prefix-URL-HTTPS]';

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function originalName(message) {
  return path.win32.basename(text(message.file_name) || text(message.file));
}

function isMusic(message) {
  if (message.type !== 'message' || message.media_type === 'voice_message') return false;
  return message.media_type === 'audio_file' ||
    text(message.mime_type).toLowerCase().startsWith('audio/') ||
    AUDIO_EXTENSIONS.has(path.extname(originalName(message)).toLowerCase());
}

async function importMusic(message, sourceFolder, audioFolder, urlPrefix, overrides) {
  const reference = text(message.file);
  const source = path.resolve(sourceFolder, reference);
  const relative = path.relative(sourceFolder, source);
  const extension = path.extname(reference).toLowerCase();
  if (!reference || path.isAbsolute(reference) || !relative || relative === '..' ||
    relative.startsWith('..' + path.sep) || path.isAbsolute(relative) || !AUDIO_EXTENSIONS.has(extension)) {
    throw new Error(`Postarea ${message.id} nu are un fișier audio valid în export.`);
  }

  const info = await stat(source).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    throw new Error(`Fișierul audio al postării ${message.id} lipsește din export.`);
  });
  const expectedBytes = Number(message.file_size);
  if (!info.isFile() || !info.size || (expectedBytes > 0 && info.size !== expectedBytes)) {
    throw new Error(`Fișierul audio al postării ${message.id} este incomplet.`);
  }

  const name = originalName(message);
  const stem = path.parse(name).name;
  const readableName = stem.replace(/_[A-Za-z0-9_-]{11}$/, '').replaceAll('_', ' ');
  const inferred = splitTrackName(readableName || stem);
  const tags = await readTags(source);
  const override = Object.hasOwn(overrides, name) ? overrides[name] : overrides[stem];
  const asset = `${message.id}${extension}`;
  const destination = path.join(audioFolder, asset);

  try {
    await link(source, destination);
  } catch (error) {
    if (error.code !== 'EXDEV' && error.code !== 'ENOTSUP' && error.code !== 'EPERM') throw error;
    await copyFile(source, destination, constants.COPYFILE_EXCL);
  }

  const track = {
    title: text(override?.title) || text(message.title) || tags.title || inferred.title || stem,
    artist: typeof override?.artist === 'string'
      ? override.artist
      : text(message.performer) || tags.artist || inferred.artist,
    url: `${urlPrefix}/${asset}`,
  };
  const duration = Number(message.duration_seconds);
  if (Number.isFinite(duration) && duration > 0) track.duration = duration;
  return { track, bytes: info.size };
}

async function main() {
  const [manifestPath, outputPath, baseUrl, ...extra] = process.argv.slice(2);
  if (manifestPath === '--help' || manifestPath === '-h') {
    console.log(USAGE);
    return;
  }
  if (!manifestPath || !outputPath || extra.length) throw new Error(USAGE);

  const urlPrefix = baseUrl ? baseUrl.replace(/\/+$/, '') : 'audio';
  if (baseUrl) {
    const url = new URL(urlPrefix);
    if (url.protocol !== 'https:' || url.hash || url.search || url.username || url.password) {
      throw new Error('Prefixul pentru găzduire trebuie să fie un URL HTTPS fără parametri.');
    }
  }

  const input = path.resolve(manifestPath);
  const output = path.resolve(outputPath);
  if (existsSync(output)) throw new Error(`Folderul de destinație există deja: ${output}`);
  const source = path.dirname(input);
  const exported = JSON.parse(await readFile(input, 'utf8'));
  if (!['public_channel', 'private_channel'].includes(exported.type) ||
    !text(exported.name) || !Array.isArray(exported.messages)) {
    throw new Error('Alege fișierul result.json din exportul complet al canalului.');
  }

  const messages = exported.messages.filter(isMusic);
  if (!messages.length) throw new Error('Exportul nu conține piese audio.');
  const ids = new Set(messages.map((message) => message.id));
  if (ids.size !== messages.length || messages.some(({ id }) => !Number.isSafeInteger(id) || id <= 0)) {
    throw new Error('Exportul conține ID-uri de postări duplicate sau invalide.');
  }
  messages.sort((first, second) => second.id - first.id);

  const overrides = JSON.parse(await readFile(new URL('./overrides.json', import.meta.url), 'utf8'));
  const parent = path.dirname(output);
  await mkdir(parent, { recursive: true });
  const temporary = await mkdtemp(path.join(parent, '.import-telegram-'));
  try {
    const audioFolder = path.join(temporary, 'audio');
    await mkdir(audioFolder);
    const tracks = [];
    let bytes = 0;
    for (const message of messages) {
      const imported = await importMusic(message, source, audioFolder, urlPrefix, overrides);
      tracks.push(imported.track);
      bytes += imported.bytes;
    }
    const playlist = { channel: exported.name.trim(), tracks };
    await writeFile(path.join(temporary, 'playlist.json'), `${JSON.stringify(playlist, null, 2)}\n`, 'utf8');
    await rename(temporary, output);
    console.log(`${playlist.channel}: ${tracks.length} piese, ${(bytes / 1024 ** 2).toFixed(1)} MiB.`);
    console.log(`Playlist și fișiere audio: ${output}`);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`Eroare: ${error.message}`);
  process.exitCode = 1;
});
