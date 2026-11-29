#!/usr/bin/env node
/**
 * Generează playlist.json pentru playerul din folderul `player/`.
 *
 * Citește tag-urile ID3 (titlu, artist, copertă) din fișierele MP3, opțional
 * durata cu ffprobe, și scrie playlist-ul folosit de Mini App.
 *
 * Folosire:
 *   node tools/make-playlist.mjs
 *   node tools/make-playlist.mjs --audio "D:\Muzica" --channel "muzz"
 *   node tools/make-playlist.mjs --no-covers --no-duration
 */

import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, open, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLAYER_DIR = path.resolve(SCRIPT_DIR, '..');

const AUDIO_EXTENSIONS = new Set(['.mp3', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.wav', '.flac']);
const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'];

const HELP = `Generează playlist.json pentru player

Folosire:
  node tools/make-playlist.mjs [opțiuni]

Opțiuni:
  --audio <folder>    Folderul cu muzică (implicit: player/audio)
  --out <fișier>      Fișierul playlist (implicit: player/playlist.json)
  --covers <folder>   Folderul pentru coperțile extrase (implicit: player/covers)
  --channel <nume>    Numele afișat sus (implicit: cel din playlist.json sau "Canalul meu de muzică")
  --base-url <url>    Prefix URL dacă fișierele audio sunt găzduite în altă parte
  --overrides <fișier>  Corecturi manuale de titlu/artist (implicit: tools/overrides.json)
  --no-covers         Nu extrage coperți din tag-uri
  --no-duration       Nu citi duratele cu ffprobe
  -h, --help          Afișează acest ajutor

Exemple:
  node tools/make-playlist.mjs
  node tools/make-playlist.mjs --channel "muzz"
  node tools/make-playlist.mjs --audio "D:\\Muzica\\canal" --base-url "https://exemplu.ro/muzica"
`;

function parseArgs(argv) {
  const options = {
    audio: path.join(PLAYER_DIR, 'audio'),
    out: path.join(PLAYER_DIR, 'playlist.json'),
    covers: path.join(PLAYER_DIR, 'covers'),
    overrides: path.join(PLAYER_DIR, 'tools', 'overrides.json'),
    channel: '',
    baseUrl: '',
    coversEnabled: true,
    duration: true,
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    if (arg === '--no-covers') {
      options.coversEnabled = false;
      continue;
    }
    if (arg === '--no-duration') {
      options.duration = false;
      continue;
    }
    if (!arg.startsWith('--')) {
      throw new Error(`Argument necunoscut: ${arg}`);
    }

    const key = arg.slice(2);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`Opțiunea --${key} are nevoie de o valoare.`);
    }
    index += 1;

    if (key === 'audio') options.audio = path.resolve(process.cwd(), value);
    else if (key === 'out') options.out = path.resolve(process.cwd(), value);
    else if (key === 'covers') options.covers = path.resolve(process.cwd(), value);
    else if (key === 'overrides') options.overrides = path.resolve(process.cwd(), value);
    else if (key === 'channel') options.channel = value;
    else if (key === 'base-url') options.baseUrl = value.replace(/\/+$/, '');
    else throw new Error(`Opțiune necunoscută: --${key}`);
  }

  return options;
}

/* ------------------------------------------------------------------ */
/* Tag-uri ID3                                                         */
/* ------------------------------------------------------------------ */

function syncSafe(buffer, offset) {
  return ((buffer[offset] & 0x7f) << 21) |
    ((buffer[offset + 1] & 0x7f) << 14) |
    ((buffer[offset + 2] & 0x7f) << 7) |
    (buffer[offset + 3] & 0x7f);
}

function swap16(buffer) {
  const copy = Buffer.from(buffer);
  for (let index = 0; index + 1 < copy.length; index += 2) {
    const byte = copy[index];
    copy[index] = copy[index + 1];
    copy[index + 1] = byte;
  }
  return copy;
}

function decodeUtf16(buffer, withBom) {
  if (withBom && buffer.length >= 2) {
    if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString('utf16le');
    if (buffer[0] === 0xfe && buffer[1] === 0xff) return swap16(buffer.subarray(2)).toString('utf16le');
  }
  return buffer.toString('utf16le');
}

function decodeText(data) {
  if (!data.length) return '';
  const encoding = data[0];
  const body = data.subarray(1);
  let text = '';

  if (encoding === 0) text = body.toString('latin1');
  else if (encoding === 3) text = body.toString('utf8');
  else if (encoding === 1) text = decodeUtf16(body, true);
  else if (encoding === 2) text = swap16(body).toString('utf16le');
  else text = body.toString('utf8');

  return text
    .split('\u0000')[0]
    .replace(/^\uFEFF/, '')
    .trim();
}

function decodeApic(data) {
  if (data.length < 4) return null;

  const encoding = data[0];
  let position = 1;
  const mimeEnd = data.indexOf(0, position);
  if (mimeEnd < 0) return null;

  const mime = data.toString('latin1', position, mimeEnd) || 'image/jpeg';
  position = mimeEnd + 1;
  if (position >= data.length) return null;

  position += 1; // tipul imaginii (3 = front cover)

  if (encoding === 0 || encoding === 3) {
    const descriptionEnd = data.indexOf(0, position);
    if (descriptionEnd < 0) return null;
    position = descriptionEnd + 1;
  } else {
    while (position + 1 < data.length) {
      if (data[position] === 0 && data[position + 1] === 0) {
        position += 2;
        break;
      }
      position += 2;
    }
  }

  if (position >= data.length) return null;
  return { mime, data: data.subarray(position) };
}

function parseId3(buffer) {
  const tags = { title: '', artist: '', album: '', picture: null };
  if (buffer.length < 10 || buffer.toString('latin1', 0, 3) !== 'ID3') return tags;

  const major = buffer[3];
  const flags = buffer[5];
  const size = syncSafe(buffer, 6);
  const end = Math.min(buffer.length, 10 + size);
  let position = 10;

  if (flags & 0x40) {
    if (major === 4) {
      const extendedSize = syncSafe(buffer, position);
      position += Math.max(extendedSize, 6);
    } else {
      const extendedSize = buffer.readUInt32BE(position);
      position += 4 + extendedSize;
    }
  }

  while (position + 10 <= end) {
    const id = buffer.toString('latin1', position, position + 4);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;

    const frameSize = major === 4
      ? syncSafe(buffer, position + 4)
      : buffer.readUInt32BE(position + 4);
    const frameFlags = buffer.readUInt16BE(position + 8);
    const dataStart = position + 10;
    const dataEnd = dataStart + frameSize;

    if (frameSize <= 0 || dataEnd > end) break;

    const formatFlags = frameFlags & 0xff;
    const compressedOrEncrypted = major === 4
      ? (formatFlags & 0x0c) !== 0
      : (formatFlags & 0xc0) !== 0;

    if (!compressedOrEncrypted) {
      const data = buffer.subarray(dataStart, dataEnd);
      if (id === 'TIT2') tags.title = decodeText(data);
      else if (id === 'TPE1') tags.artist = decodeText(data);
      else if (id === 'TALB') tags.album = decodeText(data);
      else if (id === 'APIC' && !tags.picture) tags.picture = decodeApic(data);
    }

    position = dataEnd;
  }

  return tags;
}

function parseId3v1(buffer) {
  const tags = { title: '', artist: '', album: '', picture: null };
  if (buffer.length < 128 || buffer.toString('latin1', 0, 3) !== 'TAG') return tags;

  const clean = (value) => value.replace(/\u0000+$/g, '').trim();
  tags.title = clean(buffer.toString('latin1', 3, 33));
  tags.artist = clean(buffer.toString('latin1', 33, 63));
  tags.album = clean(buffer.toString('latin1', 63, 93));
  return tags;
}

async function readTags(file) {
  const handle = await open(file, 'r');

  try {
    const stats = await handle.stat();
    const header = Buffer.alloc(10);
    const headerRead = await handle.read(header, 0, 10, 0);

    if (headerRead.bytesRead === 10 && header.toString('latin1', 0, 3) === 'ID3') {
      const size = syncSafe(header, 6);
      const length = Math.min(10 + size, 4 * 1024 * 1024);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, 0);
      const tags = parseId3(buffer);

      if (!tags.title || !tags.artist) {
        const fallback = Buffer.alloc(128);
        if (stats.size >= 128) {
          await handle.read(fallback, 0, 128, stats.size - 128);
          const v1 = parseId3v1(fallback);
          if (!tags.title) tags.title = v1.title;
          if (!tags.artist) tags.artist = v1.artist;
          if (!tags.album) tags.album = v1.album;
        }
      }

      return tags;
    }

    if (stats.size >= 128) {
      const fallback = Buffer.alloc(128);
      await handle.read(fallback, 0, 128, stats.size - 128);
      return parseId3v1(fallback);
    }

    return { title: '', artist: '', album: '', picture: null };
  } finally {
    await handle.close();
  }
}

/* ------------------------------------------------------------------ */
/* Utilitare                                                           */
/* ------------------------------------------------------------------ */

function safeName(value) {
  return String(value)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
    .slice(0, 70) || 'cover';
}

function mimeToExtension(mime) {
  const normalized = String(mime || '').toLowerCase();
  if (normalized.includes('png')) return '.png';
  if (normalized.includes('webp')) return '.webp';
  if (normalized.includes('gif')) return '.gif';
  return '.jpg';
}

function encodeRelative(relative) {
  return relative
    .split(/[\\/]/)
    .filter(Boolean)
    .map(encodeURIComponent)
    .join('/');
}

async function collectAudioFiles(directory) {
  const files = [];
  const entries = await readdir(directory, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const fullPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      files.push(...await collectAudioFiles(fullPath));
    } else if (entry.isFile() && AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      files.push(fullPath);
    }
  }

  return files;
}

/* ------------------------------------------------------------------ */
/* Curățarea numelor de fișiere (YouTube & co.)                        */
/* ------------------------------------------------------------------ */

function normalizePunctuation(value) {
  return String(value ?? '')
    .normalize('NFC')
    .replace(/[｜]/g, '|')
    .replace(/[？]/g, '?')
    .replace(/[！]/g, '!')
    .replace(/[：]/g, ':')
    .replace(/[，]/g, ',')
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')')
    .replace(/\u00a0/g, ' ');
}

function isNoiseSegment(value) {
  const text = normalizePunctuation(value).trim().toLowerCase();
  if (!text) return true;
  if (/^[a-z0-9_-]{11}$/i.test(text)) return true;
  return /^(?:official(?:\s+music)?(?:\s+video|\s+audio)?|music\s+video|video|audio|lyrics?|lyric\s+video|visualizer|premiere|premieră|премьера(?:\s+клипа)?|клип|mood\s+video|new|nou|19\d{2}|20\d{2}|album.*|альбом.*)$/i.test(text);
}

function stripNameNoise(value) {
  let text = normalizePunctuation(value);

  text = text.replace(/\[[A-Za-z0-9_-]{11}\]/g, ' ');
  text = text.replace(/\[([^\]]*)\]/g, (match, inner) => (isNoiseSegment(inner) ? ' ' : match));
  text = text.replace(/\(([^)]*)\)/g, (match, inner) => (isNoiseSegment(inner) ? ' ' : match));
  text = text.replace(
    /\b(?:official\s*(?:music\s*)?(?:video|audio)|lyrics?|lyric\s*video|visualizer|mood\s*video|премьера(?:\s*клипа)?|клип|текст\s*песни)\b/gi,
    ' ',
  );

  // Elimină ani și etichete "new" de la final, de mai multe ori la rând.
  for (let pass = 0; pass < 3; pass += 1) {
    const before = text;
    text = text.replace(/(?:\s*[-–—|]\s*)?(?:\b(?:19|20)\d{2}\b|\bnew\b)\s*$/gi, ' ');
    if (text === before) break;
  }

  text = text
    .split('|')
    .map((part) => part.trim())
    .filter((part) => part && !isNoiseSegment(part))
    .join(' | ');

  return text
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s\-–—|,]+|[\s\-–—|,]+$/g, '')
    .trim();
}

function splitTrackName(baseName) {
  const cleaned = stripNameNoise(baseName) || baseName.trim();
  const match = cleaned.match(/^(.+?)\s+[-–—]\s+(.+)$/);

  if (!match) return { artist: '', title: cleaned };

  let artist = stripNameNoise(match[1]);
  let title = stripNameNoise(match[2]);

  if (!title) return { artist: '', title: cleaned };

  if (/^(?:original|оригинал)$/i.test(title)) {
    title = `${artist} (original)`.trim();
    artist = '';
  }

  return { artist, title };
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(HELP);
    return;
  }

  const audioDir = options.audio;
  const outFile = options.out;
  const siteDir = path.dirname(outFile);
  const coversDir = options.covers;

  if (!existsSync(audioDir)) {
    await mkdir(audioDir, { recursive: true });
    console.log(`Am creat folderul:\n  ${audioDir}\n\nPune fișierele MP3 acolo și rulează din nou comanda.`);
    process.exitCode = 1;
    return;
  }

  const files = (await collectAudioFiles(audioDir)).sort((first, second) =>
    path.basename(first).localeCompare(path.basename(second), 'ro', { numeric: true, sensitivity: 'base' }),
  );

  if (!files.length) {
    console.log(`Nu am găsit fișiere audio în:\n  ${audioDir}\n\nFormate acceptate: ${[...AUDIO_EXTENSIONS].join(', ')}`);
    process.exitCode = 1;
    return;
  }

  let channel = options.channel.trim();
  if (!channel) {
    try {
      const existing = JSON.parse(await readFile(outFile, 'utf8'));
      if (existing && !Array.isArray(existing) && existing.channel) channel = String(existing.channel);
    } catch (error) {}
  }
  if (!channel) channel = 'Canalul meu de muzică';

  let overrides = {};
  if (existsSync(options.overrides)) {
    try {
      overrides = JSON.parse(await readFile(options.overrides, 'utf8'));
    } catch (error) {
      throw new Error(`Fișierul de corecturi ${options.overrides} nu este JSON valid.`);
    }
    if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) {
      throw new Error(`Fișierul de corecturi ${options.overrides} trebuie să conțină un obiect JSON.`);
    }
  }

  const usedCoverNames = new Set();
  let ffprobeAvailable = options.duration;
  let durationDisabled = false;

  const probeDuration = (file) => {
    if (!ffprobeAvailable) return 0;
    const result = spawnSync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=nw=1:nk=1',
      file,
    ], { encoding: 'utf8', windowsHide: true });

    if (result.error) {
      ffprobeAvailable = false;
      return 0;
    }

    const value = Number((result.stdout || '').trim());
    return Number.isFinite(value) && value > 0 ? Math.round(value * 10) / 10 : 0;
  };

  const fileUrl = (file) => {
    const relative = path.relative(siteDir, file);
    if (!relative.startsWith('..') && !path.isAbsolute(relative)) {
      return encodeRelative(relative);
    }

    if (options.baseUrl) {
      const audioRelative = path.relative(audioDir, file);
      if (!audioRelative.startsWith('..') && !path.isAbsolute(audioRelative)) {
        return `${options.baseUrl}/${encodeRelative(audioRelative)}`;
      }
    }

    throw new Error(
      `Fișierul "${file}" este în afara folderului player.\n` +
      'Copiază fișierele în player/audio sau folosește --base-url pentru găzduire externă.',
    );
  };

  const findSidecarCover = (audioFile, baseName) => {
    const directories = [path.dirname(audioFile), coversDir];
    for (const directory of directories) {
      for (const extension of IMAGE_EXTENSIONS) {
        const candidate = path.join(directory, baseName + extension);
        if (existsSync(candidate)) return candidate;
      }
    }
    return '';
  };

  const writeEmbeddedCover = async (picture, baseName) => {
    if (!picture || !picture.data || picture.data.length < 100) return '';
    await mkdir(coversDir, { recursive: true });

    const extension = mimeToExtension(picture.mime);
    let name = safeName(baseName) + extension;

    if (usedCoverNames.has(name)) {
      const hash = createHash('sha1').update(picture.data).digest('hex').slice(0, 6);
      name = `${safeName(baseName).slice(0, 60)}-${hash}${extension}`;
    }

    usedCoverNames.add(name);
    const target = path.join(coversDir, name);
    await writeFile(target, picture.data);
    return target;
  };

  const tracks = [];
  let covers = 0;
  let totalDuration = 0;

  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    process.stdout.write(`\rProcesez ${index + 1}/${files.length}…`);

    const tags = await readTags(file);
    const baseName = path.basename(file, path.extname(file));
    const fileName = path.basename(file);
    const parsedName = splitTrackName(baseName);

    let title = tags.title || parsedName.title || baseName;
    let artist = tags.artist || parsedName.artist || '';
    if (!title) title = baseName;

    const override = Object.hasOwn(overrides, fileName)
      ? overrides[fileName]
      : (Object.hasOwn(overrides, baseName) ? overrides[baseName] : null);

    if (override && typeof override === 'object') {
      if (override.skip === true) continue;
      if (override.title) title = String(override.title);
      if (override.artist !== undefined) artist = String(override.artist);
    }

    const duration = probeDuration(file);
    if (duration) totalDuration += duration;
    else if (options.duration) durationDisabled = true;

    let cover = '';
    if (options.coversEnabled) {
      let coverPath = tags.picture
        ? await writeEmbeddedCover(tags.picture, baseName)
        : findSidecarCover(file, baseName);

      if (!coverPath) {
        const sidecar = findSidecarCover(file, baseName);
        if (sidecar) coverPath = sidecar;
      }

      if (coverPath) {
        cover = fileUrl(coverPath);
        covers += 1;
      }
    }

    const track = { title, artist, url: fileUrl(file) };
    if (cover) track.cover = cover;
    if (duration) track.duration = duration;
    tracks.push(track);
  }

  process.stdout.write('\n');

  await mkdir(siteDir, { recursive: true });
  const playlist = { channel, tracks };
  await writeFile(outFile, `${JSON.stringify(playlist, null, 2)}\n`, 'utf8');

  console.log(`\nPlayer: ${channel}`);
  console.log(`Piese: ${tracks.length}`);
  if (options.coversEnabled) console.log(`Coperți: ${covers}`);
  if (totalDuration > 0) {
    const minutes = Math.floor(totalDuration / 60);
    const seconds = Math.round(totalDuration % 60);
    console.log(`Durată totală: ${minutes}:${String(seconds).padStart(2, '0')}`);
  }
  if (options.duration && !ffprobeAvailable && durationDisabled) {
    console.log('Notă: ffprobe nu este disponibil — duratele vor apărea pe măsură ce piesele sunt redate.');
  }

  const audioOutside = path.relative(siteDir, audioDir).startsWith('..');
  if (audioOutside) {
    console.log('\nAtenție: folderul audio este în afara folderului player.');
    console.log('Asigură-te că fișierele sunt accesibile la URL-urile din playlist (ex. cu --base-url).');
  }

  console.log(`\nPlaylist scris în:\n  ${outFile}`);
  console.log('\nUrmătorii pași:');
  console.log('  1. Testează local:  npx serve player');
  console.log('  2. Publică folderul player/ (Netlify Drop, Cloudflare Pages sau orice hosting static HTTPS).');
  console.log('  3. În @BotFather: Configure Mini App cu URL-ul primit.');
  console.log('  4. Postează butonul în canal:  node telegram.mjs player --app player --pin');
}

export { AUDIO_EXTENSIONS, readTags, splitTrackName };

const entryPoint = process.argv[1];
if (entryPoint && existsSync(entryPoint) && realpathSync(entryPoint) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`\nEroare: ${error.message}`);
    process.exitCode = 1;
  });
}
