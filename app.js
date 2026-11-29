(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);

  const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;

  const els = {
    channel: $('#channelName'),
    sleep: $('#sleepBtn'),
    sleepLabel: $('#sleepLabel'),
    glow: $('#glow'),
    coverWrap: $('#coverWrap'),
    cover: $('#coverImg'),
    coverFallback: $('#coverFallback'),
    title: $('#title'),
    artist: $('#artist'),
    eyebrow: $('#eyebrow'),
    seek: $('#seek'),
    cur: $('#cur'),
    dur: $('#dur'),
    play: $('#playBtn'),
    prev: $('#prevBtn'),
    next: $('#nextBtn'),
    shuffle: $('#shuffleBtn'),
    repeat: $('#repeatBtn'),
    volume: $('#volume'),
    mute: $('#muteBtn'),
    queue: $('#queueBadge'),
    list: $('#trackList'),
    search: $('#search'),
    meta: $('#playlistMeta'),
    empty: $('#emptyState'),
    toast: $('#toast'),
    audio: $('#audio'),
  };

  const audio = els.audio;
  const STORAGE_KEY = 'muzz.player.state.v1';
  const DURATIONS_KEY = 'muzz.player.durations.v1';
  const SLEEP_STEPS = [0, 15, 30, 60];

  const state = {
    channel: 'Muzică',
    tracks: [],
    queue: [],
    qi: 0,
    currentIndex: -1,
    shuffle: false,
    repeat: 'off',
    dragging: false,
    durations: {},
    restoreTime: 0,
    sleepTotal: 0,
    sleepUntil: 0,
    toastTimer: 0,
    lastSaveAt: 0,
    lastPosUpdate: 0,
  };

  /* ------------------------------------------------------------------ */
  /* Utilitare                                                           */
  /* ------------------------------------------------------------------ */

  function fmt(seconds) {
    const total = Number(seconds);
    if (!Number.isFinite(total) || total < 0) return '0:00';
    const value = Math.floor(total);
    const hours = Math.floor(value / 3600);
    const minutes = Math.floor((value % 3600) / 60);
    const secs = value % 60;
    return hours > 0
      ? `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
      : `${minutes}:${String(secs).padStart(2, '0')}`;
  }

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (character) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    })[character]);
  }

  function normalize(value) {
    return String(value ?? '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f\u0326\u0327]/g, '');
  }

  function initials(text) {
    const words = String(text || '').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return '♪';
    const first = Array.from(words[0])[0] || '';
    const second = words[1] ? Array.from(words[1])[0] || '' : '';
    return (first + second).toUpperCase() || '♪';
  }

  function hueFor(index) {
    return (index * 47 + 210) % 360;
  }

  function coverMime(url) {
    const extension = String(url).split('?')[0].split('.').pop().toLowerCase();
    if (extension === 'png') return 'image/png';
    if (extension === 'webp') return 'image/webp';
    if (extension === 'gif') return 'image/gif';
    return 'image/jpeg';
  }

  function shuffleArray(items) {
    for (let index = items.length - 1; index > 0; index -= 1) {
      const random = Math.floor(Math.random() * (index + 1));
      const temp = items[index];
      items[index] = items[random];
      items[random] = temp;
    }
    return items;
  }

  function toast(message) {
    els.toast.textContent = message;
    els.toast.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2600);
  }

  function haptic(style = 'light') {
    if (!tg || !tg.HapticFeedback) return;
    try {
      if (style === 'selection') tg.HapticFeedback.selectionChanged();
      else tg.HapticFeedback.impactOccurred(style);
    } catch (error) {}
  }

  function setRangeFill(input, value) {
    const min = Number(input.min) || 0;
    const max = Number(input.max) || 1;
    const percent = max > min ? ((value - min) / (max - min)) * 100 : 0;
    input.style.setProperty('--p', `${Math.max(0, Math.min(100, percent)).toFixed(2)}%`);
  }

  /* ------------------------------------------------------------------ */
  /* Tema Telegram                                                       */
  /* ------------------------------------------------------------------ */

  function applyTheme() {
    const isMiniApp = tg && tg.platform && tg.platform !== 'unknown';
    const telegramScheme = isMiniApp && (tg.colorScheme === 'light' || tg.colorScheme === 'dark')
      ? tg.colorScheme
      : '';
    const scheme = telegramScheme ||
      (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
    document.documentElement.dataset.theme = scheme;

    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      const color = (tg && tg.themeParams && tg.themeParams.bg_color) ||
        (scheme === 'light' ? '#f4f6fb' : '#0a0c11');
      meta.setAttribute('content', color);
    }
  }

  function initTelegram() {
    if (!tg) return;
    try {
      tg.ready();
      tg.expand();
      if (tg.setHeaderColor) tg.setHeaderColor('secondary_bg_color');
      if (tg.setBackgroundColor) tg.setBackgroundColor('bg_color');
      if (tg.isVersionAtLeast && tg.isVersionAtLeast('7.7') && tg.disableVerticalSwipes) {
        tg.disableVerticalSwipes();
      }
    } catch (error) {}

    if (tg.onEvent) tg.onEvent('themeChanged', applyTheme);
    applyTheme();

    if (window.matchMedia) {
      const query = window.matchMedia('(prefers-color-scheme: light)');
      if (query.addEventListener) query.addEventListener('change', applyTheme);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Playlist                                                            */
  /* ------------------------------------------------------------------ */

  async function loadPlaylist() {
    const response = await fetch('playlist.json', { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const data = await response.json();
    const list = Array.isArray(data)
      ? data
      : (data && Array.isArray(data.tracks) ? data.tracks : []);

    state.channel = (data && !Array.isArray(data) && data.channel) ? String(data.channel) : 'Muzică';
    state.tracks = list
      .filter((track) => track && track.url)
      .map((track, index) => ({
        title: String(track.title || `Piesă ${index + 1}`),
        artist: String(track.artist || ''),
        url: String(track.url),
        cover: track.cover ? String(track.cover) : '',
        duration: Number(track.duration) > 0 ? Number(track.duration) : 0,
      }));

    els.channel.textContent = state.channel;
    document.title = state.channel;
  }

  function emptyPlaylistHTML() {
    return '<strong>Playlist-ul este gol.</strong><br>' +
      'Pune fișierele MP3 în folderul <code>audio/</code>, rulează ' +
      '<code>node tools/make-playlist.mjs</code>, apoi reîncarcă playerul.';
  }

  function playlistErrorHTML(message) {
    return '<strong>Nu am putut încărca playlist.json.</strong><br>' +
      `${esc(message)}<br>Verifică fișierul sau rulează <code>node tools/make-playlist.mjs</code>.`;
  }

  function renderList() {
    const query = normalize(els.search.value.trim());
    const visible = [];

    state.tracks.forEach((track, index) => {
      if (!query || normalize(`${track.title} ${track.artist}`).includes(query)) {
        visible.push(index);
      }
    });

    els.list.innerHTML = visible
      .map((index) => rowHTML(state.tracks[index], index))
      .join('');

    els.list.querySelectorAll('.track-art img').forEach((image) => {
      image.addEventListener('error', () => image.remove(), { once: true });
    });

    const total = state.tracks.length;
    els.meta.textContent = total === 0
      ? 'Nicio piesă'
      : (query
        ? `${visible.length} din ${total} piese`
        : `${total} ${total === 1 ? 'piesă' : 'piese'}`);

    if (total === 0) {
      els.empty.hidden = false;
      els.empty.innerHTML = emptyPlaylistHTML();
    } else if (visible.length === 0) {
      els.empty.hidden = false;
      els.empty.innerHTML = 'Nicio piesă nu se potrivește căutării.';
    } else {
      els.empty.hidden = true;
      els.empty.innerHTML = '';
    }

    updateActiveRow();
  }

  function rowHTML(track, index) {
    const duration = state.durations[track.url] || track.duration || 0;
    const cover = track.cover
      ? `<img src="${esc(track.cover)}" alt="" loading="lazy" decoding="async">`
      : '';

    return '<li class="track" data-index="' + index + '">' +
      '<button class="track-btn" type="button" data-action="play" data-index="' + index + '" ' +
      'aria-label="Redă ' + esc(track.title) + '">' +
        '<span class="track-num">' + (index + 1) + '</span>' +
        '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>' +
        '<span class="track-art" style="--h:' + hueFor(index) + '">' +
          cover +
          '<span class="track-art-fallback">' + esc(initials(track.title)) + '</span>' +
        '</span>' +
        '<span class="track-body">' +
          '<span class="track-title">' + esc(track.title) + '</span>' +
          '<span class="track-artist">' + esc(track.artist || 'Artist necunoscut') + '</span>' +
        '</span>' +
        '<span class="track-dur">' + (duration ? fmt(duration) : '–:––') + '</span>' +
      '</button>' +
    '</li>';
  }

  function updateActiveRow() {
    els.list.querySelectorAll('.track').forEach((row) => {
      row.classList.toggle('is-active', Number(row.dataset.index) === state.currentIndex);
    });
  }

  function updateRowDuration(index, duration) {
    const element = els.list.querySelector(`.track[data-index="${index}"] .track-dur`);
    if (element) element.textContent = fmt(duration);
  }

  function scrollActiveIntoView() {
    const active = els.list.querySelector('.track.is-active');
    if (active && active.scrollIntoView) {
      active.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  /* ------------------------------------------------------------------ */
  /* Coadă, shuffle, repeat                                              */
  /* ------------------------------------------------------------------ */

  function buildQueue(keepIndex = state.currentIndex) {
    const all = state.tracks.map((_, index) => index);
    if (!all.length) {
      state.queue = [];
      state.qi = 0;
      updateQueueBadge();
      return;
    }

    if (state.shuffle) {
      const rest = all.filter((index) => index !== keepIndex);
      shuffleArray(rest);
      state.queue = keepIndex >= 0 ? [keepIndex, ...rest] : rest;
      state.qi = 0;
    } else {
      state.queue = all;
      state.qi = keepIndex >= 0 ? keepIndex : 0;
    }

    updateQueueBadge();
  }

  function updateQueueBadge() {
    const total = state.queue.length;
    els.queue.textContent = `${total ? state.qi + 1 : 0} / ${total}`;
  }

  function updateModeUI() {
    els.shuffle.classList.toggle('is-on', state.shuffle);
    els.shuffle.setAttribute('aria-pressed', String(state.shuffle));
    els.shuffle.title = state.shuffle ? 'Shuffle: pornit' : 'Shuffle: oprit';

    const label = state.repeat === 'off'
      ? 'Repetă: oprit'
      : (state.repeat === 'all' ? 'Repetă: toate' : 'Repetă: piesa curentă');

    els.repeat.classList.toggle('is-on', state.repeat !== 'off');
    els.repeat.classList.toggle('is-one', state.repeat === 'one');
    els.repeat.setAttribute('aria-label', label);
    els.repeat.title = label;
  }

  function toggleShuffle() {
    state.shuffle = !state.shuffle;
    buildQueue(state.currentIndex);
    updateModeUI();
    save();
    toast(state.shuffle ? 'Shuffle pornit' : 'Shuffle oprit');
  }

  function cycleRepeat() {
    state.repeat = state.repeat === 'off'
      ? 'all'
      : (state.repeat === 'all' ? 'one' : 'off');
    updateModeUI();
    save();
    toast(
      state.repeat === 'off'
        ? 'Repetă: oprit'
        : (state.repeat === 'all' ? 'Repetă: toate piesele' : 'Repetă: piesa curentă'),
    );
  }

  /* ------------------------------------------------------------------ */
  /* Redare                                                              */
  /* ------------------------------------------------------------------ */

  function updatePlayUI() {
    const playing = !audio.paused && !audio.ended && Boolean(audio.currentSrc);
    document.body.classList.toggle('is-playing', playing);
    els.play.setAttribute('aria-label', playing ? 'Pauză' : 'Redă');
    els.play.title = playing ? 'Pauză' : 'Redă';

    if (els.eyebrow) {
      if (!state.tracks.length || state.currentIndex < 0) {
        els.eyebrow.textContent = 'Alege o piesă';
      } else if (playing) {
        els.eyebrow.textContent = 'Acum redă';
      } else {
        els.eyebrow.textContent = audio.currentTime > 0 ? 'În pauză' : 'Pregătit';
      }
    }

    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
      } catch (error) {}
    }

    const track = state.tracks[state.currentIndex];
    document.title = playing && track
      ? `▶ ${track.title} · ${state.channel}`
      : (track ? `${track.title} · ${state.channel}` : state.channel);
  }

  function updateVolumeUI() {
    const muted = audio.muted || audio.volume === 0;
    els.mute.classList.toggle('is-muted', muted);
    els.mute.setAttribute('aria-label', muted ? 'Activează sunetul' : 'Oprește sunetul');
    els.mute.title = muted ? 'Activează sunetul' : 'Oprește sunetul';

    const value = muted ? 0 : audio.volume;
    els.volume.value = String(value);
    setRangeFill(els.volume, value);
  }

  function syncSeekUI(currentTime, duration) {
    const total = Number.isFinite(duration) && duration > 0 ? duration : 0;
    const position = Math.max(0, Math.min(currentTime || 0, total || 0));
    els.cur.textContent = fmt(position);
    els.dur.textContent = total ? fmt(total) : '0:00';

    if (!state.dragging) {
      const value = total > 0 ? Math.round((position / total) * 1000) : 0;
      els.seek.value = String(value);
      setRangeFill(els.seek, value);
    }
  }

  function updateControlsEnabled() {
    const disabled = state.tracks.length === 0;
    [els.play, els.prev, els.next, els.shuffle, els.repeat].forEach((button) => {
      button.disabled = disabled;
    });
    els.seek.disabled = disabled;
  }

  function setNowPlaying(track, index) {
    els.title.textContent = track.title;
    els.artist.textContent = track.artist || 'Artist necunoscut';
    els.coverWrap.style.setProperty('--h', String(hueFor(index)));
    els.coverFallback.textContent = initials(track.title);

    els.cover.classList.remove('is-loaded');
    els.glow.classList.remove('has-image');
    els.glow.style.backgroundImage = '';

    if (track.cover) {
      const cover = track.cover;
      els.cover.onload = () => {
        els.cover.classList.add('is-loaded');
        els.glow.style.backgroundImage = `url("${cover.replace(/"/g, '%22')}")`;
        els.glow.classList.add('has-image');
      };
      els.cover.onerror = () => {
        els.cover.classList.remove('is-loaded');
        els.glow.classList.remove('has-image');
        els.glow.style.backgroundImage = '';
      };
      els.cover.alt = `Coperta pentru ${track.title}`;
      els.cover.src = cover;
    } else {
      els.cover.onload = null;
      els.cover.onerror = null;
      els.cover.removeAttribute('src');
      els.cover.alt = '';
    }

    updateMediaMetadata(track);
    document.title = `${track.title} · ${state.channel}`;
  }

  function playIndex(index, autoplay = true, scroll = false, rebuildQueue = false) {
    const track = state.tracks[index];
    if (!track) return;

    if (rebuildQueue) buildQueue(index);

    state.currentIndex = index;
    const queueIndex = state.queue.indexOf(index);
    state.qi = queueIndex >= 0 ? queueIndex : 0;
    state.restoreTime = 0;
    state.lastSaveAt = 0;

    audio.src = track.url;

    setNowPlaying(track, index);
    updateActiveRow();
    updateQueueBadge();

    if (autoplay) {
      audio.play().catch((error) => {
        if (error && error.name === 'AbortError') return;
        toast('Nu am putut porni redarea. Apasă din nou pe play.');
      });
    }

    if (scroll) scrollActiveIntoView();
  }

  function togglePlay() {
    if (!state.tracks.length) return;

    if (!audio.currentSrc) {
      playIndex(state.currentIndex >= 0 ? state.currentIndex : (state.queue[0] ?? 0));
      return;
    }

    if (audio.paused) {
      if (audio.ended || (Number.isFinite(audio.duration) && audio.currentTime >= audio.duration - 0.05)) {
        audio.currentTime = 0;
      }
      audio.play().catch(() => toast('Nu am putut porni redarea.'));
    } else {
      audio.pause();
    }
  }

  function next(auto = false) {
    if (!state.tracks.length) return;

    if (state.currentIndex < 0) {
      playIndex(state.queue[0] ?? 0);
      return;
    }

    if (auto && state.repeat === 'one') {
      audio.currentTime = 0;
      audio.play().catch(() => {});
      return;
    }

    const isLast = state.qi >= state.queue.length - 1;
    if (!isLast) {
      playIndex(state.queue[state.qi + 1]);
      return;
    }

    if (state.repeat === 'all') {
      if (state.shuffle) buildQueue(-1);
      playIndex(state.queue[0]);
      return;
    }

    audio.pause();
    if (Number.isFinite(audio.duration)) audio.currentTime = 0;
    updatePlayUI();
    save();
  }

  function prev() {
    if (!state.tracks.length) return;

    if (audio.currentTime > 3) {
      audio.currentTime = 0;
      return;
    }

    if (state.qi > 0) {
      playIndex(state.queue[state.qi - 1]);
      return;
    }

    if (state.repeat === 'all') {
      if (state.shuffle) buildQueue(-1);
      playIndex(state.queue[state.queue.length - 1]);
      return;
    }

    audio.currentTime = 0;
  }

  /* ------------------------------------------------------------------ */
  /* Temporizator                                                        */
  /* ------------------------------------------------------------------ */

  function updateSleepUI() {
    const active = state.sleepUntil > Date.now();
    els.sleep.classList.toggle('is-on', active);

    if (active) {
      const left = Math.max(0, Math.ceil((state.sleepUntil - Date.now()) / 1000));
      els.sleepLabel.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
      return;
    }

    els.sleepLabel.textContent = 'Somn';
    if (state.sleepUntil) {
      state.sleepUntil = 0;
      state.sleepTotal = 0;
    }
  }

  function tickSleep() {
    if (!state.sleepUntil || Date.now() < state.sleepUntil) {
      updateSleepUI();
      return;
    }

    state.sleepUntil = 0;
    state.sleepTotal = 0;
    updateSleepUI();
    if (!audio.paused) audio.pause();
    toast('Temporizatorul s-a încheiat. Muzica a fost oprită.');
  }

  function cycleSleep() {
    const currentIndex = SLEEP_STEPS.indexOf(state.sleepTotal);
    const nextValue = SLEEP_STEPS[(currentIndex + 1) % SLEEP_STEPS.length];

    if (nextValue === 0) {
      state.sleepTotal = 0;
      state.sleepUntil = 0;
      toast('Temporizator oprit.');
    } else {
      state.sleepTotal = nextValue;
      state.sleepUntil = Date.now() + nextValue * 60 * 1000;
      toast(`Temporizator: ${nextValue} minute.`);
    }

    updateSleepUI();
  }

  /* ------------------------------------------------------------------ */
  /* Media Session                                                       */
  /* ------------------------------------------------------------------ */

  function updateMediaMetadata(track) {
    if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;

    const artwork = track.cover
      ? [{
        src: new URL(track.cover, window.location.href).href,
        sizes: '512x512',
        type: coverMime(track.cover),
      }]
      : [];

    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist || '',
        album: state.channel,
        artwork,
      });
    } catch (error) {}
  }

  function updatePositionState() {
    if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
    const duration = audio.duration;
    if (!Number.isFinite(duration) || duration <= 0) return;

    const now = Date.now();
    if (now - state.lastPosUpdate < 1000) return;
    state.lastPosUpdate = now;

    try {
      navigator.mediaSession.setPositionState({
        duration,
        playbackRate: audio.playbackRate || 1,
        position: Math.min(Math.max(0, audio.currentTime), duration),
      });
    } catch (error) {}
  }

  function setupMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const session = navigator.mediaSession;
    const set = (action, handler) => {
      try {
        session.setActionHandler(action, handler);
      } catch (error) {}
    };

    set('play', () => {
      if (audio.paused) togglePlay();
    });
    set('pause', () => {
      if (!audio.paused) audio.pause();
    });
    set('previoustrack', () => prev());
    set('nexttrack', () => next());
    set('seekbackward', (details) => {
      audio.currentTime = Math.max(0, audio.currentTime - (details.seekOffset || 10));
    });
    set('seekforward', (details) => {
      audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + (details.seekOffset || 10));
    });
    set('seekto', (details) => {
      if (Number.isFinite(details.seekTime)) {
        audio.currentTime = Math.min(details.seekTime, audio.duration || details.seekTime);
      }
    });
    set('stop', () => {
      audio.pause();
      audio.currentTime = 0;
    });
  }

  /* ------------------------------------------------------------------ */
  /* Persistență                                                         */
  /* ------------------------------------------------------------------ */

  function loadDurations() {
    try {
      const stored = JSON.parse(localStorage.getItem(DURATIONS_KEY) || '{}');
      if (!stored || typeof stored !== 'object') return;
      Object.entries(stored).forEach(([url, value]) => {
        const duration = Number(value);
        if (Number.isFinite(duration) && duration > 0) state.durations[url] = duration;
      });
    } catch (error) {}
  }

  function saveDurations() {
    try {
      localStorage.setItem(DURATIONS_KEY, JSON.stringify(state.durations));
    } catch (error) {}
  }

  function save() {
    if (!state.tracks.length) return;
    const track = state.tracks[state.currentIndex];
    if (!track) return;

    state.lastSaveAt = Date.now();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        url: track.url,
        time: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
        shuffle: state.shuffle,
        repeat: state.repeat,
        volume: audio.volume,
        muted: audio.muted,
      }));
    } catch (error) {}
  }

  function restore() {
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    } catch (error) {}

    state.shuffle = Boolean(saved.shuffle);
    state.repeat = ['off', 'all', 'one'].includes(saved.repeat) ? saved.repeat : 'off';
    audio.volume = typeof saved.volume === 'number'
      ? Math.min(1, Math.max(0, saved.volume))
      : 1;
    audio.muted = Boolean(saved.muted);

    let index = 0;
    let restoreTime = 0;
    if (saved.url) {
      const found = state.tracks.findIndex((track) => track.url === saved.url);
      if (found >= 0) {
        index = found;
        restoreTime = Number(saved.time) > 0 ? Number(saved.time) : 0;
      }
    }

    state.currentIndex = index;
    state.restoreTime = restoreTime;
    buildQueue(index);
    updateModeUI();
    updateVolumeUI();

    const track = state.tracks[index];
    audio.src = track.url;
    setNowPlaying(track, index);
    updateActiveRow();
    updateQueueBadge();

    const knownDuration = state.durations[track.url] || track.duration || 0;
    els.dur.textContent = knownDuration ? fmt(knownDuration) : '0:00';
    syncSeekUI(0, knownDuration);
    audio.load();
  }

  /* ------------------------------------------------------------------ */
  /* Evenimente                                                          */
  /* ------------------------------------------------------------------ */

  function bindEvents() {
    els.play.addEventListener('click', () => {
      haptic();
      togglePlay();
    });

    els.prev.addEventListener('click', () => {
      haptic();
      prev();
    });

    els.next.addEventListener('click', () => {
      haptic();
      next();
    });

    els.shuffle.addEventListener('click', () => {
      haptic('selection');
      toggleShuffle();
    });

    els.repeat.addEventListener('click', () => {
      haptic('selection');
      cycleRepeat();
    });

    els.sleep.addEventListener('click', () => {
      haptic('selection');
      cycleSleep();
    });

    els.mute.addEventListener('click', () => {
      haptic('selection');
      audio.muted = !audio.muted;
      if (!audio.muted && audio.volume === 0) audio.volume = 0.7;
      updateVolumeUI();
      save();
    });

    els.volume.addEventListener('input', () => {
      audio.volume = Math.min(1, Math.max(0, Number(els.volume.value)));
      audio.muted = false;
      updateVolumeUI();
      save();
    });

    els.seek.addEventListener('pointerdown', () => {
      state.dragging = true;
    });

    els.seek.addEventListener('input', () => {
      const duration = audio.duration;
      if (!Number.isFinite(duration) || duration <= 0) return;
      const value = Number(els.seek.value);
      const time = (value / 1000) * duration;
      els.cur.textContent = fmt(time);
      setRangeFill(els.seek, value);
      try {
        audio.currentTime = time;
      } catch (error) {}
    });

    els.seek.addEventListener('change', () => {
      state.dragging = false;
      syncSeekUI(audio.currentTime, audio.duration);
      updatePlayUI();
      updatePositionState();
      save();
    });

    window.addEventListener('pointerup', () => {
      if (!state.dragging) return;
      state.dragging = false;
      syncSeekUI(audio.currentTime, audio.duration);
    });

    els.list.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-action="play"]');
      if (!button) return;

      const index = Number(button.dataset.index);
      haptic();

      if (index === state.currentIndex) {
        togglePlay();
      } else {
        playIndex(index, true, true, true);
      }
    });

    els.search.addEventListener('input', renderList);
    els.search.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      els.search.value = '';
      renderList();
      els.search.blur();
    });

    audio.addEventListener('loadedmetadata', () => {
      const duration = audio.duration;
      const track = state.tracks[state.currentIndex];

      if (track && Number.isFinite(duration) && duration > 0) {
        state.durations[track.url] = duration;
        saveDurations();
        updateRowDuration(state.currentIndex, duration);
      }

      if (state.restoreTime > 0 && Number.isFinite(duration) && duration > 0) {
        const time = Math.min(state.restoreTime, Math.max(0, duration - 1));
        state.restoreTime = 0;
        try {
          audio.currentTime = time;
        } catch (error) {}
      }

      syncSeekUI(audio.currentTime || 0, duration);
      updatePlayUI();
      updatePositionState();
    });

    audio.addEventListener('timeupdate', () => {
      if (!state.dragging) syncSeekUI(audio.currentTime, audio.duration);
      updatePositionState();
      if (Date.now() - state.lastSaveAt > 4000) save();
    });

    audio.addEventListener('play', () => {
      updatePlayUI();
      save();
    });

    audio.addEventListener('pause', () => {
      updatePlayUI();
      save();
    });

    audio.addEventListener('ended', () => {
      next(true);
    });

    audio.addEventListener('error', () => {
      if (!audio.currentSrc || !state.tracks.length) return;
      updatePlayUI();
      toast('Nu pot reda piesa. Verifică fișierul din playlist.json.');
    });

    document.addEventListener('keydown', (event) => {
      const target = event.target;
      const tag = target && target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (target && target.isContentEditable)) return;
      if (target && target.closest && target.closest('button') && (event.key === ' ' || event.key === 'Enter')) return;
      if (event.altKey || event.ctrlKey || event.metaKey) return;

      switch (event.key) {
        case ' ':
        case 'k':
          event.preventDefault();
          togglePlay();
          break;
        case 'ArrowRight':
          if (Number.isFinite(audio.duration)) {
            event.preventDefault();
            audio.currentTime = Math.min(audio.duration, audio.currentTime + 5);
          }
          break;
        case 'ArrowLeft':
          if (Number.isFinite(audio.duration)) {
            event.preventDefault();
            audio.currentTime = Math.max(0, audio.currentTime - 5);
          }
          break;
        case 'ArrowUp':
          event.preventDefault();
          audio.volume = Math.min(1, audio.volume + 0.05);
          audio.muted = false;
          updateVolumeUI();
          save();
          break;
        case 'ArrowDown':
          event.preventDefault();
          audio.volume = Math.max(0, audio.volume - 0.05);
          updateVolumeUI();
          save();
          break;
        case 'm':
          audio.muted = !audio.muted;
          if (!audio.muted && audio.volume === 0) audio.volume = 0.7;
          updateVolumeUI();
          save();
          break;
        case 's':
          toggleShuffle();
          break;
        case 'r':
          cycleRepeat();
          break;
        case '/':
          event.preventDefault();
          els.search.focus();
          break;
        default:
          return;
      }

      haptic();
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) save();
      else tickSleep();
    });

    window.addEventListener('pagehide', save);
  }

  /* ------------------------------------------------------------------ */
  /* Pornire                                                             */
  /* ------------------------------------------------------------------ */

  async function init() {
    initTelegram();
    loadDurations();
    setupMediaSession();
    bindEvents();
    tickSleep();
    setInterval(tickSleep, 1000);

    try {
      await loadPlaylist();
    } catch (error) {
      state.tracks = [];
      els.channel.textContent = 'Muzică';
      els.meta.textContent = 'Playlist indisponibil';
      els.title.textContent = 'Playlist indisponibil';
      els.artist.textContent = 'Verifică fișierul playlist.json';
      els.empty.hidden = false;
      els.empty.innerHTML = playlistErrorHTML(error && error.message ? error.message : 'eroare necunoscută');
      updateControlsEnabled();
      updatePlayUI();
      return;
    }

    if (!state.tracks.length) {
      els.title.textContent = 'Playlist gol';
      els.artist.textContent = 'Adaugă melodii în folderul audio';
      renderList();
      updateControlsEnabled();
      updatePlayUI();
      updateQueueBadge();
      return;
    }

    restore();
    renderList();
    updateControlsEnabled();
    updatePlayUI();
    updateSleepUI();
  }

  init().catch((error) => {
    console.error(error);
    toast('Eroare la inițializare. Reîncarcă pagina.');
  });
})();
