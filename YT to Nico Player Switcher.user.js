// eslint-disable-next-line userscripts/require-description
// ==UserScript==
// @name         YT to Nico Player Switcher
// @namespace    https://docs.scriptcat.org/
// @version      0.3.2
// @author       You
// @match        https://www.youtube.com/*
// @connect      snapshot.search.nicovideo.jp
// @grant        GM_xmlhttpRequest
// @noframes
// ==/UserScript==

(() => {
  'use strict';

  const LOG_PREFIX = '[YT-Nico]';
  const CACHE_KEY = 'yt_nico_lookup_cache_v1';
  const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
  const NICO_BOX_ID = 'yt-nico-switcher-box';
  const CONTEXT_NAME = 'yt-nico-switcher-lite';

  const VIDEO_MAP = {
    // 'ここにYouTubeのvideoId': 'sm...',
  };

  let isNicoActive = true;
  let currentRunId = 0;
  let lastSeenVideoId = null;
  let lastSeenTitle = '';
  let activeMountedVideoId = null;
  let pollTimer = null;
  let syncRafId = null;
  let syncStopTimer = null;

  function log(level, ...args) {
    (console[level] || console.log).call(console, LOG_PREFIX, ...args);
  }

  function stopPositionSync() {
    if (syncRafId !== null) {
      cancelAnimationFrame(syncRafId);
      syncRafId = null;
    }
    if (syncStopTimer !== null) {
      clearTimeout(syncStopTimer);
      syncStopTimer = null;
    }
  }

  function getYouTubeVideoId() {
    if (location.pathname !== '/watch') return null;
    return new URLSearchParams(location.search).get('v');
  }

  function cleanVideoTitle(rawTitle) {
    return (rawTitle || '')
      .replace(/\s*-\s*YouTube\s*$/i, '')
      .replace(/^\(\d+\)\s*/, '')
      .trim();
  }

  function getVideoTitle() {
    const h1 = document.querySelector(
      'ytd-watch-metadata #title yt-formatted-string, ytd-watch-metadata h1 yt-formatted-string, h1.title'
    );
    const text = h1?.textContent?.trim();
    return cleanVideoTitle(text || document.title);
  }

  function buildSearchQuery(rawTitle, maxLength = 45) {
    if (!rawTitle) return '';

    const cleaned = rawTitle
      .replace(/\([^)]*\)/g, ' ')
      .replace(/（[^）]*）/g, ' ')
      .replace(/「[^」]*」/g, ' ')
      .replace(/『[^』]*』/g, ' ')
      .replace(/【[^】]*】/g, ' ')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/［[^］]*］/g, ' ')
      .replace(/[\/／|｜・〜~～*＊#＃!！?？]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (cleaned.length <= maxLength) return cleaned;
    return cleaned.slice(0, maxLength).trim();
  }

  function normalizeForMatch(str) {
    return (str || '')
      .toLowerCase()
      .replace(/[\s ・/／|｜\-‐—〜~～!！?？"'「」『』【】()（）\[\]]+/g, '');
  }

  function pickBestCandidate(items, query) {
    if (!Array.isArray(items) || items.length === 0) return null;
    const normQuery = normalizeForMatch(query);
    if (!normQuery) return null;

    const keyPart = normQuery.slice(0, Math.max(2, Math.min(normQuery.length, 10)));

    for (const item of items) {
      if (!item?.contentId) continue;
      const normTitle = normalizeForMatch(item.title);
      if (normTitle.includes(normQuery) || normQuery.includes(normTitle) || normTitle.includes(keyPart)) {
        return item;
      }
    }

    return null;
  }

  function loadCache() {
    try {
      return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
    } catch {
      return {};
    }
  }

  function saveCache(cache) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
    } catch (e) {
      log('warn', 'キャッシュ保存に失敗:', e);
    }
  }

  function getCachedNicoId(videoId) {
    const cache = loadCache();
    const entry = cache[videoId];
    if (!entry) return undefined;
    if (Date.now() - entry.savedAt > CACHE_TTL_MS) return undefined;
    return entry.nicoId;
  }

  function setCachedNicoId(videoId, nicoId) {
    const cache = loadCache();
    cache[videoId] = { nicoId, savedAt: Date.now() };
    saveCache(cache);
  }

  function searchNicoByTitle(query) {
    return new Promise((resolve) => {
      if (!query) return resolve({ nicoId: null, cacheable: false });

      const url =
        'https://snapshot.search.nicovideo.jp/api/v2/snapshot/video/contents/search' +
        `?q=${encodeURIComponent(query)}` +
        '&targets=title' +
        '&fields=contentId,title' +
        '&_sort=-viewCounter' +
        '&_limit=5' +
        `&_context=${encodeURIComponent(CONTEXT_NAME)}`;

      GM_xmlhttpRequest({
        method: 'GET',
        url,
        timeout: 5000,
        onload(res) {
          try {
            if (res.status !== 200) {
              log('warn', 'ニコニコ検索ステータス異常:', res.status, { query });
              return resolve({ nicoId: null, cacheable: false });
            }
            const json = JSON.parse(res.responseText);
            const picked = pickBestCandidate(json?.data || [], query);
            log('info', '検索候補判定:', {
              query,
              candidates: (json?.data || []).map((d) => `${d.contentId}:${d.title}`),
              picked: picked ? `${picked.contentId}:${picked.title}` : null,
            });
            resolve({ nicoId: picked?.contentId || null, cacheable: true });
          } catch (e) {
            log('warn', 'ニコニコ検索レスポンス解析失敗:', e);
            resolve({ nicoId: null, cacheable: false });
          }
        },
        onerror() {
          log('warn', 'ニコニコ検索通信エラー');
          resolve({ nicoId: null, cacheable: false });
        },
        ontimeout() {
          log('warn', 'ニコニコ検索タイムアウト');
          resolve({ nicoId: null, cacheable: false });
        },
      });
    });
  }

  function cleanup(reason = 'unknown') {
    const hadBox = Boolean(document.getElementById(NICO_BOX_ID));
    currentRunId += 1;
    stopPositionSync();
    activeMountedVideoId = null;
    document.querySelectorAll(`#${NICO_BOX_ID}`).forEach((el) => el.remove());

    const ytPlayer = document.querySelector('#movie_player');
    if (ytPlayer) {
      ytPlayer.style.visibility = '';
    }

    const ytVideo = document.querySelector('video.html5-main-video');
    if (ytVideo && !ytVideo.paused) {
      ytVideo.pause();
    }

    if (hadBox) {
      log('warn', 'cleanup でニコニコ枠を削除:', { reason, runId: currentRunId, videoId: getYouTubeVideoId() });
    }
  }

  function getTargetRectElement() {
    return (
      document.querySelector('#player-container-inner') ||
      document.querySelector('#player-theater-container') ||
      document.querySelector('#player-container') ||
      document.querySelector('#movie_player')
    );
  }

  function syncBoxGeometry(box) {
    if (!box || getYouTubeVideoId() === null) return;

    const target = getTargetRectElement();
    const ytPlayer = document.querySelector('#movie_player');
    const ytVideo = document.querySelector('video.html5-main-video');

    if (isNicoActive) {
      if (ytPlayer && ytPlayer.style.visibility !== 'hidden') {
        ytPlayer.style.visibility = 'hidden';
      }
      if (ytVideo && !ytVideo.paused) {
        ytVideo.pause();
      }
    } else if (ytPlayer && ytPlayer.style.visibility === 'hidden') {
      ytPlayer.style.visibility = '';
    }

    const toggleBtn = box.querySelector('button[data-role="toggle"]');
    if (toggleBtn) {
      toggleBtn.textContent = isNicoActive ? 'YouTubeプレイヤーに戻す' : 'ニコニコプレイヤーに切替';
    }

    if (!isNicoActive) {
      box.style.display = 'none';
      return;
    }

    if (!target) return;
    const rect = target.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    if (rect.bottom <= 0 || rect.top >= window.innerHeight) {
      box.style.display = 'none';
      return;
    }

    box.style.display = 'block';
    box.style.position = 'fixed';
    box.style.top = `${Math.round(rect.top)}px`;
    box.style.left = `${Math.round(rect.left)}px`;
    box.style.width = `${Math.round(rect.width)}px`;
    box.style.height = `${Math.round(rect.height)}px`;
    box.style.zIndex = '2000';
  }

  function startBurstSync(box, durationMs = 4000) {
    stopPositionSync();
    const start = performance.now();

    const step = (now) => {
      const currentBox = document.getElementById(NICO_BOX_ID) || box;
      if (!currentBox) return;
      syncBoxGeometry(currentBox);
      if (now - start < durationMs) {
        syncRafId = requestAnimationFrame(step);
      } else {
        syncRafId = null;
      }
    };

    syncRafId = requestAnimationFrame(step);
    syncStopTimer = setTimeout(stopPositionSync, durationMs + 100);
  }

  function mountNicoPlayer(nicoId, targetVideoId, runId) {
    if (runId !== currentRunId || getYouTubeVideoId() !== targetVideoId) return;

    let box = document.getElementById(NICO_BOX_ID);
    if (!box) {
      box = document.createElement('div');
      box.id = NICO_BOX_ID;
      box.style.cssText =
        'position:fixed;z-index:2000;background:#000;overflow:hidden;border-radius:12px;';

      const iframe = document.createElement('iframe');
      iframe.src = `https://embed.nicovideo.jp/watch/${encodeURIComponent(nicoId)}`;
      iframe.allowFullscreen = true;
      iframe.allow = 'autoplay; fullscreen';
      iframe.style.cssText = 'width:100%;height:100%;border:0;display:block;';

      const bar = document.createElement('div');
      bar.style.cssText =
        'position:absolute;top:8px;right:8px;z-index:2010;display:flex;gap:6px;';

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.dataset.role = 'toggle';
      toggleBtn.style.cssText =
        'padding:4px 8px;font-size:12px;cursor:pointer;background:rgba(0,0,0,0.78);color:#fff;border:1px solid rgba(255,255,255,0.3);border-radius:4px;';
      toggleBtn.addEventListener('click', () => {
        isNicoActive = !isNicoActive;
        const currentBox = document.getElementById(NICO_BOX_ID) || box;
        syncBoxGeometry(currentBox);
        startBurstSync(currentBox, 1000);
      });

      const extLink = document.createElement('a');
      extLink.href = `https://www.nicovideo.jp/watch/${encodeURIComponent(nicoId)}`;
      extLink.target = '_blank';
      extLink.rel = 'noopener noreferrer';
      extLink.textContent = 'ニコニコで開く';
      extLink.style.cssText =
        'padding:4px 8px;font-size:12px;color:#fff;text-decoration:none;background:rgba(0,0,0,0.78);border:1px solid rgba(255,255,255,0.3);border-radius:4px;';

      bar.append(toggleBtn, extLink);
      box.append(iframe, bar);
      document.body.appendChild(box);
    }

    activeMountedVideoId = targetVideoId;
    syncBoxGeometry(box);
    startBurstSync(box, 4000);
  }

  async function handleRouteChange(trigger, opts = {}) {
    const {
      retriesLeft = 15,
      previousTitle = '',
      isVideoChanged = false,
      allowKeepExisting = false,
    } = opts;

    const videoId = getYouTubeVideoId();
    if (!videoId) {
      cleanup(`leave-watch:${trigger}`);
      lastSeenVideoId = null;
      return;
    }

    const existingBox = document.getElementById(NICO_BOX_ID);
    if (allowKeepExisting && existingBox && activeMountedVideoId === videoId) {
      log('info', '同一 videoId の遅延イベントのため既存ニコニコ枠を維持:', { trigger, videoId });
      syncBoxGeometry(existingBox);
      startBurstSync(existingBox, 2000);
      return;
    }

    cleanup(`handleRouteChange:${trigger}`);
    const runId = currentRunId;
    lastSeenVideoId = videoId;

    const target = getTargetRectElement();
    const rawTitle = getVideoTitle();
    const isTitleBasicReady = Boolean(rawTitle) && rawTitle.toLowerCase() !== 'youtube';
    const isTitleUpdated = !isVideoChanged || (rawTitle && rawTitle !== previousTitle);

    if (!target || !isTitleBasicReady || !isTitleUpdated) {
      if (retriesLeft > 0 && runId === currentRunId && getYouTubeVideoId() === videoId) {
        setTimeout(
          () =>
            handleRouteChange(`${trigger}:retry`, {
              retriesLeft: retriesLeft - 1,
              previousTitle,
              isVideoChanged,
              allowKeepExisting: false,
            }),
          250
        );
      }
      return;
    }

    lastSeenTitle = rawTitle;
    let nicoId = VIDEO_MAP[videoId];

    if (!nicoId) {
      const cached = getCachedNicoId(videoId);
      if (cached !== undefined) {
        nicoId = cached;
        log('info', 'キャッシュから判定:', { videoId, rawTitle, nicoId });
      } else {
        const query = buildSearchQuery(rawTitle);
        log('info', 'ニコニコ検索を実行:', { videoId, rawTitle, query });
        const result = await searchNicoByTitle(query);
        if (runId !== currentRunId || getYouTubeVideoId() !== videoId) return;
        nicoId = result.nicoId;
        if (result.cacheable) {
          setCachedNicoId(videoId, nicoId);
          log('info', '検索結果をキャッシュ保存:', { videoId, nicoId });
        } else {
          log('info', '検索エラーのためキャッシュはスキップ:', { videoId });
        }
      }
    }

    if (runId !== currentRunId || getYouTubeVideoId() !== videoId) return;

    if (!nicoId) {
      log('info', 'ニコニコに該当なし -> YouTubeのまま維持', { videoId, rawTitle });
      return;
    }

    isNicoActive = true;
    mountNicoPlayer(nicoId, videoId, runId);
    log('info', 'ニコニコに切替完了:', { videoId, rawTitle, nicoId });
  }

  function startUrlWatcher() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      const currentId = getYouTubeVideoId();
      if (currentId !== lastSeenVideoId) {
        const prevTitle = lastSeenTitle;
        log('info', 'URLの videoId 変化を検知:', { from: lastSeenVideoId, to: currentId, prevTitle });
        handleRouteChange('url-watch', {
          retriesLeft: 15,
          previousTitle: prevTitle,
          isVideoChanged: Boolean(currentId && currentId !== lastSeenVideoId),
          allowKeepExisting: false,
        });
      }
    }, 500);
  }

  window.addEventListener('scroll', () => {
    const box = document.getElementById(NICO_BOX_ID);
    if (box) syncBoxGeometry(box);
  }, { passive: true });

  window.addEventListener('resize', () => {
    const box = document.getElementById(NICO_BOX_ID);
    if (box) syncBoxGeometry(box);
  });

  log('info', 'スクリプト初期化完了');
  window.addEventListener('yt-navigate-finish', () =>
    handleRouteChange('yt-navigate-finish', {
      retriesLeft: 15,
      previousTitle: lastSeenTitle,
      isVideoChanged: false,
      allowKeepExisting: true,
    })
  );
  startUrlWatcher();
  handleRouteChange('initial', {
    retriesLeft: 15,
    previousTitle: '',
    isVideoChanged: false,
    allowKeepExisting: false,
  });
})();