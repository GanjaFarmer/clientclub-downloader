import { logDebug } from '../log.js';

// Picks the HLS playlist of the lesson that is actually playing on a GoHighLevel/ClientClub page.
//
// Course pages (GoKollab and other GHL portals) preload the master playlist of many lessons, and
// lesson posters often carry no asset id. "Last .m3u8 seen" is then a preloaded playlist of another
// lesson (live: a 579 s playlist was saved while a 1076 s lesson was playing). The player itself only
// fetches the variant (media) playlists of the lesson it plays, so a master whose variant URL was
// requested is linked to the playing video. Duration is a second check against the <video> element.
// When the evidence does not single out one playlist we fail with a clear error instead of guessing.

const GHL_DURATION_TOLERANCE_SECONDS = 3;
const GHL_DURATION_TOLERANCE_RATIO = 0.02;

const GHL_AMBIGUOUS_PLAYLIST_MESSAGE =
  "This page has loaded several videos and the downloader couldn't tell which one is playing. Play the lesson video for a few seconds, then try again.";
const GHL_MISMATCHED_PLAYLIST_MESSAGE =
  "The video found on this page doesn't match the lesson that's playing. Reload the page, play the lesson for a few seconds, then try again.";
const GHL_LOADING_PLAYLIST_MESSAGE =
  'Current lesson video is still loading. Play the video for a few seconds and try again. If this keeps happening, reload the page.';

// How long a download waits for the playing video's duration after a lesson navigation (SPA "Next
// lesson", new <video>, new src) before it gives up on the previous lesson's playlists.
const GHL_LESSON_LOAD_WAIT_MS = 10000;
const GHL_LESSON_LOAD_POLL_MS = 500;

// Every tab message and manifest fetch gets an answer or an error in bounded time. A frame that keeps
// the message channel open without answering (or a stalled request) otherwise held the download, and
// the one-at-a-time download queue behind it, with no file and no message (live: >150 s after a click
// right after a lesson switch).
const GHL_TAB_TIMEOUT_MS = {
  getVideoInfo: 2500,
  getM3U8Candidates: 4000,
  getGoHighLevelLessonContext: 3000,
  proxyAuthenticatedRequest: 60000,
  ghlDownloadResult: 2000,
};
const GHL_TAB_TIMEOUT_DEFAULT_MS = 8000;
const GHL_MANIFEST_FETCH_TIMEOUT_MS = 20000;
const GHL_SEGMENT_FETCH_TIMEOUT_MS = 90000;
// Whole "which playlist is the playing lesson" step (includes the lesson-load wait above).
const GHL_RESOLVE_DEADLINE_MS = 45000;
// Total effort for ONE segment across every retry and the page-proxy fallback. Before, 7 outer tries x
// 5 background tries x 90 s plus the proxy could keep a single segment that never answers silent for
// about an hour (live: 99 % then nothing for 340 s, no file, no error). A healthy slow download is not
// affected: its segments each arrive in seconds (live: a 2480 s lesson in 199 s).
const GHL_SEGMENT_BUDGET_MS = 180000;
// Part of the segment budget kept for the page-proxy fallback after the background tries.
const GHL_SEGMENT_PROXY_RESERVE_MS = 45000;
// Fastest the on-page status is refreshed while segments download.
const GHL_PAGE_PROGRESS_MIN_MS = 1000;

const GHL_SERVER_UNREACHABLE_MESSAGE = "Couldn't reach the video server — check your connection and try again.";

// What a person can act on, instead of a raw transport detail ("HTTP n/a", "Failed to fetch").
export function ghlReadableError(error) {
  const message = String(error?.message || error || '').trim();
  if (!message) return 'The download failed. Try again.';
  if (/^HTTP n\/a$|failed to fetch|networkerror|network error|load failed|no receiver for proxy fetch|GHL_FETCH_TIMEOUT|^Proxy fetch failed:\s*$|Receiving end does not exist|Could not establish connection/i.test(message)) {
    return GHL_SERVER_UNREACHABLE_MESSAGE;
  }
  const http = message.match(/^(?:HTTP|Proxy fetch failed:)\s*(\d{3})\b/i);
  if (http) {
    const status = Number(http[1]);
    if (status === 401) return 'The video server refused the download (HTTP 401). Reload the page to refresh your login, then try again.';
    // A 403 on a segment is usually the CDN or a firewall (expired link token, bot check), not a missing
    // login, so it does not tell the person to sign in again.
    if (status === 403) return 'The video server refused the download (HTTP 403). Reload the page and try again; if it keeps happening, contact support.';
    if (status === 404 || status === 410) return `The video server no longer has this video (HTTP ${status}). Reload the page and try again.`;
    if (status === 429) return 'The video server is limiting downloads right now (HTTP 429). Wait a minute, then try again.';
    return `The video server returned an error (HTTP ${status}). Try again in a moment.`;
  }
  return message;
}

function ghlWithTimeout(promise, ms, code) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`${code} after ${ms} ms`);
      error.code = code;
      reject(error);
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function ghlPlaylistError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function ghlPlaylistKey(url) {
  const text = String(url || '').trim();
  try {
    const parsed = new URL(text);
    return `${parsed.origin}${parsed.pathname}`;
  } catch (_) {
    return text.split(/[?#]/)[0];
  }
}

function ghlResolveUri(uri, baseUrl) {
  try { return new URL(uri, baseUrl).toString(); } catch (_) { return String(uri || ''); }
}

function ghlParsePlaylist(text, baseUrl) {
  const body = String(text || '');
  if (!/#EXTM3U/.test(body)) return null;
  const lines = body.split(/\r?\n/).map((line) => line.trim());
  if (lines.some((line) => line.startsWith('#EXT-X-STREAM-INF'))) {
    const variants = [];
    const renditions = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('#EXT-X-STREAM-INF')) {
        for (let j = i + 1; j < lines.length; j++) {
          if (!lines[j] || lines[j].startsWith('#')) continue;
          variants.push(ghlResolveUri(lines[j], baseUrl));
          break;
        }
      } else if (line.startsWith('#EXT-X-MEDIA')) {
        const match = line.match(/URI="([^"]+)"/);
        if (match) renditions.push(ghlResolveUri(match[1], baseUrl));
      }
    }
    return { kind: 'master', variants, renditions };
  }
  let duration = 0;
  let segments = 0;
  for (const line of lines) {
    const match = line.match(/^#EXTINF:\s*([0-9.]+)/);
    if (match) { duration += Number(match[1]) || 0; segments += 1; }
  }
  return { kind: 'media', duration: segments > 0 ? duration : null };
}

function ghlDurationMatches(playlistDuration, videoDuration) {
  if (!(playlistDuration > 0) || !(videoDuration > 0)) return false;
  const tolerance = Math.max(GHL_DURATION_TOLERANCE_SECONDS, videoDuration * GHL_DURATION_TOLERANCE_RATIO);
  return Math.abs(playlistDuration - videoDuration) <= tolerance;
}

async function ghlMapLimited(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      try { results[index] = await fn(items[index], index); } catch (_) { results[index] = null; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * @param {object} options
 * @param {string[]} options.candidates .m3u8 URLs the page requested (any order)
 * @param {number|null} options.videoDuration duration of the playing <video>, seconds
 * @param {(url: string) => Promise<string>} options.fetchText
 * @param {Object<string, number>|null} [options.seenAt] page time (performance.now) each URL was first requested
 * @param {number|null} [options.navigatedAt] page time of the most recent lesson navigation
 * @returns {Promise<{url: string, reason: string, duration: number|null}|null>}
 */
export async function selectLessonPlaylist({ candidates, videoDuration = null, fetchText, seenAt = null, navigatedAt = null, maxCandidates = 64, concurrency = 6 }) {
  let unique = [];
  const seen = new Set();
  for (const value of Array.isArray(candidates) ? candidates : []) {
    const url = String(value || '').trim();
    if (!url.includes('.m3u8') || seen.has(url)) continue;
    seen.add(url);
    unique.push(url);
  }
  if (!unique.length) return null;
  const duration = Number(videoDuration);
  const knownDuration = Number.isFinite(duration) && duration > 0 ? duration : null;

  // Right after a lesson navigation the new <video> has no duration yet and the new lesson's
  // playlists may not have been requested; what is on the page then is the previous lesson's (live:
  // the previous lesson's video was saved while the next one was on screen). Without a duration to
  // check against, a playlist first requested before the navigation is never used.
  const navAt = navigatedAt === null || navigatedAt === undefined ? NaN : Number(navigatedAt);
  if (!knownDuration && Number.isFinite(navAt) && seenAt && typeof seenAt === 'object') {
    const fresh = unique.filter((url) => {
      const at = Number(seenAt[url]);
      return Number.isFinite(at) && at >= navAt;
    });
    if (!fresh.length) throw ghlPlaylistError('GHL_PLAYLIST_LOADING', GHL_LOADING_PLAYLIST_MESSAGE);
    unique = fresh;
  }
  const list = unique.slice(0, maxCandidates);

  const parsed = await ghlMapLimited(list, concurrency, async (url) => ghlParsePlaylist(await fetchText(url), url));
  const entries = list.map((url, index) => ({ url, playlist: parsed[index] }));
  const masters = entries.filter((entry) => entry.playlist?.kind === 'master');
  const medias = entries.filter((entry) => entry.playlist?.kind === 'media');

  if (!masters.length && !medias.length) {
    // Nothing could be read; keep the old behaviour for a single candidate and let the download
    // path report the fetch error. Several unreadable candidates cannot be told apart.
    if (list.length === 1) return { url: list[0], reason: 'single_unverified', duration: null };
    throw ghlPlaylistError('GHL_PLAYLIST_AMBIGUOUS', GHL_AMBIGUOUS_PLAYLIST_MESSAGE);
  }

  const mediaByKey = new Map(medias.map((entry) => [ghlPlaylistKey(entry.url), entry]));
  const linked = [];
  for (const master of masters) {
    const videoLinks = master.playlist.variants.map((uri) => mediaByKey.get(ghlPlaylistKey(uri))).filter(Boolean);
    const audioLinks = master.playlist.renditions.map((uri) => mediaByKey.get(ghlPlaylistKey(uri))).filter(Boolean);
    if (!videoLinks.length && !audioLinks.length) continue;
    const durations = (videoLinks.length ? videoLinks : audioLinks).map((entry) => entry.playlist.duration).filter((d) => d > 0);
    linked.push({ url: master.url, duration: durations.length ? Math.max(...durations) : null, reason: 'linked_master' });
  }

  let pool;
  if (linked.length) {
    pool = linked;
  } else if (medias.length) {
    pool = medias.map((entry) => ({ url: entry.url, duration: entry.playlist.duration, reason: 'media_playlist' }));
  } else {
    pool = masters.map((entry) => ({ url: entry.url, duration: null, reason: 'unlinked_master', master: entry.playlist }));
    if (knownDuration && pool.length) {
      // No variant was requested yet: measure each master's first variant.
      await ghlMapLimited(pool, concurrency, async (item) => {
        const variant = item.master.variants[0] || item.master.renditions[0];
        if (!variant) return;
        const media = ghlParsePlaylist(await fetchText(variant), variant);
        if (media?.kind === 'media') item.duration = media.duration;
      });
    }
  }

  const pick = (item) => ({ url: item.url, reason: item.reason, duration: item.duration ?? null });
  if (pool.length === 1) {
    const only = pool[0];
    if (knownDuration && only.duration > 0 && !ghlDurationMatches(only.duration, knownDuration)) {
      throw ghlPlaylistError('GHL_PLAYLIST_MISMATCH', GHL_MISMATCHED_PLAYLIST_MESSAGE);
    }
    return pick(only);
  }
  if (knownDuration) {
    const matches = pool.filter((item) => ghlDurationMatches(item.duration, knownDuration));
    if (matches.length === 1) return pick(matches[0]);
    if (matches.length > 1) {
      // Long lessons of similar length all fall inside the 2% tolerance (live: 3338.6 s and 3277 s
      // lessons on one course page). A playlist of the playing video matches it within seconds.
      const close = matches.filter((item) => Math.abs(item.duration - knownDuration) <= GHL_DURATION_TOLERANCE_SECONDS);
      if (close.length === 1) return pick(close[0]);
    }
    if (!matches.length && pool.every((item) => item.duration > 0)) {
      throw ghlPlaylistError('GHL_PLAYLIST_MISMATCH', GHL_MISMATCHED_PLAYLIST_MESSAGE);
    }
  }
  throw ghlPlaylistError('GHL_PLAYLIST_AMBIGUOUS', GHL_AMBIGUOUS_PLAYLIST_MESSAGE);
}

// =================================================================================
// GOHIGHLEVEL HANDLER (Communities/Plyr/HLS)
// =================================================================================

export class GoHighLevelHandler {
  // tabId -> sendMessage options. The content script runs in every frame (all_frames), and
  // chrome.tabs.sendMessage without a frameId resolves with whichever frame answers first; an
  // iframe without the lesson (chat widget, analytics) answers getM3U8Candidates with an empty
  // list. When the lesson page is the tab's top document, messages go to frame 0.
  #frameTargets = new Map();

  // Bounded wait for the playing video's duration after a lesson navigation (tests shorten it).
  static lessonLoadWaitMs = GHL_LESSON_LOAD_WAIT_MS;
  // Upper bound for picking the playing lesson's playlist (tests shorten it).
  static resolveDeadlineMs = GHL_RESOLVE_DEADLINE_MS;
  // Per-segment limits (tests shorten them).
  static segmentBudgetMs = GHL_SEGMENT_BUDGET_MS;
  static segmentFetchTimeoutMs = GHL_SEGMENT_FETCH_TIMEOUT_MS;
  static segmentProxyReserveMs = GHL_SEGMENT_PROXY_RESERVE_MS;
  static pageProgressMinMs = GHL_PAGE_PROGRESS_MIN_MS;

  // Where live progress for the on-page button goes (tab + click request id).
  #pageProgress = null;

  constructor(utils) {
    this.utils = utils;
  }

  async #sendToTab(tabId, message, timeoutMs = null) {
    const options = this.#frameTargets.get(tabId);
    const sent = options ? chrome.tabs.sendMessage(tabId, message, options) : chrome.tabs.sendMessage(tabId, message);
    const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : (GHL_TAB_TIMEOUT_MS[message?.action] || GHL_TAB_TIMEOUT_DEFAULT_MS);
    return ghlWithTimeout(Promise.resolve(sent), ms, 'GHL_TAB_TIMEOUT');
  }

  // Live stage/percent next to the on-page button for the whole job (the button's status line no
  // longer clears after 15 s while the download is still running).
  #reportProgress(percent, stage, { force = false } = {}) {
    const target = this.#pageProgress;
    if (!target) return;
    const now = Date.now();
    const pct = Number.isFinite(percent) ? Math.max(0, Math.min(100, Math.round(percent))) : null;
    const minMs = Number.isFinite(GoHighLevelHandler.pageProgressMinMs) ? GoHighLevelHandler.pageProgressMinMs : GHL_PAGE_PROGRESS_MIN_MS;
    if (!force && now - target.lastAt < minMs) return;
    target.lastStage = stage;
    target.lastAt = now;
    try {
      Promise.resolve(chrome.tabs.sendMessage(target.tabId, {
        action: 'ghlDownloadProgress',
        requestId: target.requestId,
        percent: pct,
        stage,
      })).catch(() => {});
    } catch (_) {}
  }

  async #rememberFrameTarget(tabId, pageUrl) {
    try {
      const tab = await chrome.tabs.get(tabId);
      const strip = (value) => String(value || '').split('#')[0];
      if (!pageUrl || (tab?.url && strip(tab.url) === strip(pageUrl))) {
        this.#frameTargets.set(tabId, { frameId: 0 });
        return;
      }
    } catch (_) {}
    this.#frameTargets.delete(tabId);
  }

  // A refreshed detection only fills in what it actually knows; empty values never erase the
  // manifest or asset id the click already carried.
  #mergeVideoInfo(base, refreshed) {
    const merged = { ...base };
    for (const [key, value] of Object.entries(refreshed || {})) {
      if (value === null || value === undefined || value === '') continue;
      merged[key] = value;
    }
    return merged;
  }

  // Only real http(s) media can be saved directly. The player's blob: URL (Media Source) and the
  // lesson page itself are not the video; saving them produced save prompts for the wrong thing.
  #isDirectMediaCandidate(url, pageUrl) {
    const value = String(url || '').trim();
    if (!/^https?:/i.test(value) || value.includes('.m3u8')) return false;
    const strip = (v) => String(v || '').split('#')[0];
    return !pageUrl || strip(value) !== strip(pageUrl);
  }

  #cleanTitle(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  #isWeakLessonTitle(value) {
    const title = this.#cleanTitle(value).toLowerCase();
    if (!title) return true;
    return [
      'ghl video',
      'video',
      'session recording',
      'recording',
      'replay',
      'lesson recording',
    ].includes(title);
  }

  #chooseLessonTitle(...candidates) {
    let fallback = '';
    for (const candidate of candidates.flat()) {
      const title = this.#cleanTitle(candidate);
      if (!title) continue;
      if (!fallback) fallback = title;
      if (!this.#isWeakLessonTitle(title)) return title;
    }
    return fallback;
  }

  #inferDirectExtension(url, declaredType = '') {
    try {
      const pathname = String(url || '').split('?')[0].toLowerCase();
      const extMatch = pathname.match(/\.([a-z0-9]{2,4})$/i);
      const ext = extMatch ? extMatch[1] : '';
      if (ext) return ext;
      return String(declaredType || '').toLowerCase() === 'audio' ? 'mp3' : 'mp4';
    } catch (_) {
      return String(declaredType || '').toLowerCase() === 'audio' ? 'mp3' : 'mp4';
    }
  }

  #isLikelyVideoDirectUrl(url) {
    const value = String(url || '').toLowerCase();
    return /\.(mp4|m4v|mov|webm|mkv)(\?|$)/i.test(value);
  }

  #extractAssetIdFromValue(value) {
    const text = String(value || '').trim();
    if (!text) return '';

    const patterns = [
      /\/videos\/(?:cts-)?([a-f0-9]{8,})[^/?#]*\.m3u8/i,
      /\/videos\/(?:cts-)?([a-f0-9]{8,})[^/?#]*\.(?:mp4|m4v|mov|webm|mkv)/i,
      /\/videos\/([a-f0-9]{8,})\.(?:jpg|jpeg|png|webp)/i,
    ];

    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (match && match[1]) return match[1];
    }

    return '';
  }

  // Asset id of the video that is PLAYING: only from what belongs to the <video> itself (poster, real
  // media src). Never from the request's .m3u8 URL: that is "the newest playlist on the page", which
  // on a course that preloads every lesson is another lesson's (live: 3451 s / 3528 s lessons saved
  // while a 3338 s lesson was playing). Reading the id from it made the download skip the
  // playing-lesson selection and save that playlist as is.
  #getPlayingAssetId(videoInfo) {
    const direct = (value) => {
      const text = String(value || '').trim();
      return text && !text.includes('.m3u8') ? this.#extractAssetIdFromValue(text) : '';
    };
    return (
      String(videoInfo?.assetId || '').trim() ||
      this.#extractAssetIdFromValue(videoInfo?.thumbnail) ||
      direct(videoInfo?.directUrl) ||
      direct(videoInfo?.url)
    );
  }

  // Playlist of the playing asset: the request's own playlist when it is that asset's, else that
  // asset's master (or newest playlist) among the page's candidates.
  async #resolveM3u8ForAsset(tabId, assetId, requestM3u8Url) {
    if (!assetId) return null;
    if (requestM3u8Url && this.#extractAssetIdFromValue(requestM3u8Url) === assetId) return requestM3u8Url;
    if (!tabId) return null;
    try {
      const response = await this.#sendToTab(tabId, { action: 'getM3U8Candidates' });
      const candidates = Array.isArray(response?.candidates) ? response.candidates : [];
      const matches = candidates.filter((candidate) => this.#extractAssetIdFromValue(candidate) === assetId);
      if (!matches.length) return null;
      const master = matches.find((url) => /[\/_]master\.m3u8(?:[?#]|$)/i.test(url));
      return master || matches[0] || null;
    } catch (error) {
      console.warn('[GHL] Could not resolve current manifest candidates:', error?.message || error);
      return null;
    }
  }

  async #refreshVideoInfoFromTab(tabId, videoInfo) {
    const base = videoInfo && typeof videoInfo === 'object' ? { ...videoInfo } : {};
    if (!tabId) return base;

    const expectedAssetId = this.#getPlayingAssetId(base);
    const expectedPageUrl = String(base.pageUrl || '').trim();

    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        const response = await this.#sendToTab(tabId, { action: 'getVideoInfo' });
        const refreshed = response?.videoInfo || response?.data || null;
        if (response?.success && refreshed && String(refreshed.platform || '').toLowerCase() === 'gohighlevel') {
          const merged = this.#mergeVideoInfo(base, refreshed);
          const refreshedAssetId = this.#getPlayingAssetId(merged);
          const pageMatches = !expectedPageUrl || !merged.pageUrl || merged.pageUrl === expectedPageUrl;
          const assetMatches = !expectedAssetId || !refreshedAssetId || refreshedAssetId === expectedAssetId;

          if (pageMatches && assetMatches) {
            return merged;
          }
        }
      } catch (error) {
        // A frame that does not answer will not answer the next attempt either.
        if (error?.code === 'GHL_TAB_TIMEOUT') return base;
      }

      if (attempt < 7) {
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    }

    return base;
  }

  async #resolveLessonTitle(videoInfo, tabId) {
    const fallback = this.#chooseLessonTitle(
      videoInfo?.title,
      videoInfo?.lessonContextTitle,
      videoInfo?.lessonPageTitle,
      videoInfo?.pageTitle,
      videoInfo?.lessonCandidates
    ) || 'GHL Video';
    if (!tabId) return fallback;

    try {
      const response = await this.#sendToTab(tabId, {
        action: 'getGoHighLevelLessonContext',
        pageUrl: videoInfo?.pageUrl || '',
      });

      const candidate = String(response?.title || '').trim();
      const resolved = this.#chooseLessonTitle(candidate, response?.pageTitle, response?.candidates, fallback);
      if (response?.success && resolved && !/^(memberships?|products?|courses?|lessons?)$/i.test(resolved)) {
        logDebug('[GHL] Resolved lesson title from DOM:', resolved);
        return resolved;
      }

      if (candidate) {
        logDebug('[GHL] Lesson title candidate from DOM was generic, using fallback:', candidate);
      }
    } catch (error) {
      console.warn('[GHL] Could not resolve lesson title from tab context:', error?.message || error);
    }

    return fallback;
  }

  getCurrentDownloadId() {
    return this.utils && this.utils.currentDownloadId ? this.utils.currentDownloadId : null;
  }

  async downloadVideo(videoInfo, downloadId = null) {
    const report = { tabId: Number.isInteger(videoInfo?.sourceTabId) ? videoInfo.sourceTabId : null };
    const requestId = String(videoInfo?.ghlRequestId || '').trim();
    this.#pageProgress = requestId && Number.isInteger(report.tabId)
      ? { tabId: report.tabId, requestId, lastStage: '', lastAt: 0 }
      : null;
    this.#reportProgress(null, 'Finding the lesson video…', { force: true });
    try {
      await this.#downloadVideoChecked(videoInfo, downloadId, report);
      this.#pageProgress = null;
      this.#reportResult(report.tabId, videoInfo, null);
    } catch (error) {
      this.#pageProgress = null;
      const raw = String(error?.message || error || '');
      const readable = /cancel/i.test(raw) ? raw : ghlReadableError(error);
      let reported = error;
      if (readable !== raw) {
        reported = new Error(readable);
        reported.code = error?.code;
        reported.cause = error;
      }
      this.#reportResult(report.tabId, videoInfo, reported);
      throw reported;
    }
  }

  // The outcome goes back to where the click came from: the on-page button (request id) shows it next
  // to the button, the popup gets DOWNLOAD_ERROR. Before, a failure only reached the side panel.
  #reportResult(tabId, videoInfo, error) {
    const raw = error ? String(error?.message || error) : '';
    const cancelled = /cancel/i.test(raw);
    const message = error && !cancelled ? ghlReadableError(raw) : raw;
    const requestId = String(videoInfo?.ghlRequestId || '').trim();
    if (requestId && Number.isInteger(tabId)) {
      try {
        Promise.resolve(chrome.tabs.sendMessage(tabId, {
          action: 'ghlDownloadResult',
          requestId,
          ok: !error,
          cancelled,
          error: message || null,
        })).catch(() => {});
      } catch (_) {}
    }
    if (error && !cancelled) {
      try { Promise.resolve(chrome.runtime.sendMessage({ type: 'DOWNLOAD_ERROR', error: message })).catch(() => {}); } catch (_) {}
    }
  }

  // Which playlist is the playing lesson's: bounded as a whole, so a stalled step ends in a clear
  // message instead of a download that never finishes.
  async #resolvePlayingPlaylist(tabId, videoInfo) {
    const ms = Number.isFinite(GoHighLevelHandler.resolveDeadlineMs) ? GoHighLevelHandler.resolveDeadlineMs : GHL_RESOLVE_DEADLINE_MS;
    try {
      return await ghlWithTimeout(this.#resolvePlayingPlaylistUnbounded(tabId, videoInfo), ms, 'GHL_RESOLVE_TIMEOUT');
    } catch (error) {
      if (error?.code === 'GHL_RESOLVE_TIMEOUT') throw ghlPlaylistError('GHL_PLAYLIST_LOADING', GHL_LOADING_PLAYLIST_MESSAGE);
      throw error;
    }
  }

  async #resolvePlayingPlaylistUnbounded(tabId, videoInfo) {
    const liveVideoInfo = await this.#refreshVideoInfoFromTab(tabId, videoInfo);
    const playingAssetId = this.#getPlayingAssetId(liveVideoInfo);
    const requestM3u8Url = String(liveVideoInfo?.m3u8Url || '').includes('.m3u8') ? liveVideoInfo.m3u8Url : null;
    const pageUrl = liveVideoInfo?.pageUrl || videoInfo?.pageUrl || '';

    // The poster / media src names the playing asset: use that asset's playlist.
    const byAsset = await this.#resolveM3u8ForAsset(tabId, playingAssetId, requestM3u8Url);
    if (byAsset) return { liveVideoInfo, playingAssetId, m3u8Url: byAsset, strictPlaylist: true, pageUrl };

    // Otherwise the request's playlist is only "the newest on the page" (course pages preload the
    // playlists of many lessons): pick the playlist linked to the playing video, or fail clearly.
    try {
      const selected = await this.#selectPlayingPlaylist(tabId, liveVideoInfo, requestM3u8Url);
      return { liveVideoInfo, playingAssetId, m3u8Url: selected || requestM3u8Url, strictPlaylist: Boolean(selected), pageUrl };
    } catch (error) {
      const direct = [liveVideoInfo?.directUrl, liveVideoInfo?.url, videoInfo?.url]
        .map((value) => String(value || '').trim())
        .find((value) => this.#isDirectMediaCandidate(value, pageUrl));
      if (!direct || !/^GHL_PLAYLIST_/.test(String(error?.code || ''))) throw error;
      liveVideoInfo.url = direct;
      return { liveVideoInfo, playingAssetId, m3u8Url: null, strictPlaylist: false, pageUrl };
    }
  }

  async #downloadVideoChecked(videoInfo, downloadId, report) {
    const actualDownloadId = downloadId || this.getCurrentDownloadId();
    if (!actualDownloadId) throw new Error('No download ID available');

    const tabId = await this.#findTabIdForUrl(videoInfo?.pageUrl, videoInfo?.sourceTabId);
    if (!tabId) throw new Error('No suitable tab found for proxy requests');
    report.tabId = tabId;
    await this.#rememberFrameTarget(tabId, videoInfo?.pageUrl);

    const resolved = await this.#resolvePlayingPlaylist(tabId, videoInfo);
    const { liveVideoInfo, pageUrl, strictPlaylist } = resolved;
    const expectedAssetId = resolved.playingAssetId;
    const resolvedM3u8Url = resolved.m3u8Url;
    const usableUrl = (value) => {
      const text = String(value || '').trim();
      return text.includes('.m3u8') || this.#isDirectMediaCandidate(text, pageUrl) ? text : '';
    };
    const effectiveVideoInfo = {
      ...liveVideoInfo,
      assetId: expectedAssetId || null,
      m3u8Url: resolvedM3u8Url || liveVideoInfo?.m3u8Url || null,
      url: (
        resolvedM3u8Url ||
        usableUrl(liveVideoInfo?.url) ||
        usableUrl(videoInfo?.url) ||
        ''
      ),
    };

    const resolvedTitle = await this.#resolveLessonTitle(effectiveVideoInfo, tabId);
    try {
      if (resolvedTitle && typeof this.utils?.updateDownloadTitle === 'function') {
        await this.utils.updateDownloadTitle(actualDownloadId, resolvedTitle);
      }
    } catch (_) {}

    if (this.#isDirectMediaCandidate(effectiveVideoInfo?.url, pageUrl)) {
      const url = effectiveVideoInfo.url;
      const isAudio = String(effectiveVideoInfo.type || '').toLowerCase() === 'audio' && !this.#isLikelyVideoDirectUrl(url);
      const ext = this.#inferDirectExtension(url, isAudio ? 'audio' : 'video');
      const fileName = this.utils.sanitizeFileName(resolvedTitle || (isAudio ? 'GHL Audio' : 'GHL Video')) + '.' + ext;
      this.utils.sendProgressToPopup(10, isAudio ? 'Starting audio download...' : 'Starting direct video download...', '', actualDownloadId);
      this.#reportProgress(null, isAudio ? 'Downloading the audio file…' : 'Downloading the video file…', { force: true });
      await this.utils.downloadFile(url, fileName, actualDownloadId);
      this.utils.sendProgressToPopup(100, 'Download complete! Check your downloads folder.', '', actualDownloadId);
      return;
    }

    const fileName = this.utils.sanitizeFileName(resolvedTitle || 'GHL Video') + '.mp4';

    const m3u8Url = effectiveVideoInfo.m3u8Url || effectiveVideoInfo.url;
    if (!m3u8Url || !m3u8Url.includes('.m3u8')) {
      throw new Error('Current lesson video is still loading. Play the video for a few seconds and try again. If this keeps happening, reload the page.');
    }

    await this.#downloadFromHls(m3u8Url, fileName, tabId, actualDownloadId, { allowCandidateFallback: !strictPlaylist });
  }

  async #fetchManifestText(tabId, url) {
    const backgroundOnly = this.#requiresBackgroundOnly(url);
    let text = '';
    try { text = await this.#backgroundFetchText(url, backgroundOnly ? 5 : 3); } catch (_) { text = ''; }
    if ((!text || text.length < 10) && !backgroundOnly) text = await this.#proxyFetchText(tabId, url);
    return text || '';
  }

  // Candidates plus the page's lesson state (navigation time, first-request time of each playlist,
  // live <video> duration) from the content script.
  async #readLessonCandidates(tabId) {
    try {
      const resp = await this.#sendToTab(tabId, { action: 'getM3U8Candidates' });
      if (resp && resp.success && Array.isArray(resp.candidates)) {
        const lesson = resp.lesson && typeof resp.lesson === 'object' ? resp.lesson : null;
        return { candidates: resp.candidates, lesson };
      }
    } catch (error) {
      // The page did not answer: nothing tells which playlist is playing. Saying so beats saving
      // the newest playlist, which can be another lesson's.
      if (error?.code === 'GHL_TAB_TIMEOUT') throw ghlPlaylistError('GHL_PLAYLIST_LOADING', GHL_LOADING_PLAYLIST_MESSAGE);
    }
    return { candidates: [], lesson: null };
  }

  async #selectPlayingPlaylist(tabId, videoInfo, currentUrl) {
    const waitMs = Number.isFinite(GoHighLevelHandler.lessonLoadWaitMs) ? GoHighLevelHandler.lessonLoadWaitMs : GHL_LESSON_LOAD_WAIT_MS;
    const deadline = Date.now() + waitMs;
    for (;;) {
      const { candidates: pageCandidates, lesson } = await this.#readLessonCandidates(tabId);
      const candidates = [];
      if (String(currentUrl || '').includes('.m3u8')) candidates.push(currentUrl);
      candidates.push(...pageCandidates);
      const navigatedAt = Number.isFinite(lesson?.navigatedAt) ? lesson.navigatedAt : null;
      const seenAt = lesson?.seenAt && typeof lesson.seenAt === 'object' ? lesson.seenAt : null;
      // The page's live duration wins; a duration carried by the request (popup) is only trusted
      // while no lesson navigation has happened on the page.
      const liveDuration = Number(lesson?.duration);
      const videoDuration = Number.isFinite(liveDuration) && liveDuration > 0
        ? liveDuration
        : (navigatedAt === null ? (videoInfo?.duration ?? null) : null);
      const known = Number.isFinite(Number(videoDuration)) && Number(videoDuration) > 0;
      const hasStale = navigatedAt !== null && seenAt !== null && candidates.some((url) => {
        const at = Number(seenAt[String(url || '').trim()]);
        return !(Number.isFinite(at) && at >= navigatedAt);
      });
      // Just after a lesson navigation: wait (bounded) for the new video's duration so the previous
      // lesson's playlists can be told apart by length, instead of guessing.
      if (!known && hasStale && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, GHL_LESSON_LOAD_POLL_MS));
        continue;
      }
      const selected = await selectLessonPlaylist({
        candidates,
        videoDuration,
        seenAt,
        navigatedAt,
        fetchText: (url) => this.#fetchManifestText(tabId, url),
      });
      if (selected) {
        try { logDebug('[GHL] Selected lesson playlist:', selected.reason, selected.duration, this.#sanitizeUrl(selected.url)); } catch (_) {}
      }
      return selected?.url || null;
    }
  }

  async #findTabIdForUrl(pageUrl, preferredTabId = null) {
    try {
      if (Number.isInteger(preferredTabId)) {
        try {
          const preferredTab = await chrome.tabs.get(preferredTabId);
          if (preferredTab?.id && preferredTab.url && (!pageUrl || preferredTab.url === pageUrl || preferredTab.url.startsWith(String(pageUrl).split('#')[0]))) {
            return preferredTab.id;
          }
        } catch (_) {}
      }
      const tabs = await chrome.tabs.query({});
      if (pageUrl) {
        const normalizedPageUrl = String(pageUrl).split('#')[0];
        const exactMatch = tabs.find((t) => t.url && String(t.url).split('#')[0] === normalizedPageUrl);
        if (exactMatch) return exactMatch.id;
        const host = new URL(pageUrl).hostname;
        const match = tabs.find(t => t.url && new URL(t.url).hostname === host);
        if (match) return match.id;
      }
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
      return active ? active.id : null;
    } catch (_) { return null; }
  }

  async #downloadFromHls(m3u8Url, fileName, tabId, downloadId, { allowCandidateFallback = true } = {}) {
    // Try background fetch first (DNR will set Origin/Referer); fall back to proxy
    let manifestText = '';
    try {
      manifestText = await this.#backgroundFetchText(m3u8Url, this.#requiresBackgroundOnly(m3u8Url) ? 5 : 3);
      logDebug('[GHL] BG master/media fetch length:', (manifestText||'').length);
    } catch (e) {
      console.warn('[GHL] BG master/media fetch failed:', e?.message || e);
    }
    if ((!manifestText || manifestText.length < 10) && !this.#requiresBackgroundOnly(m3u8Url)) {
      manifestText = await this.#proxyFetchText(tabId, m3u8Url);
      logDebug('[GHL] Proxy master/media fetch length:', (manifestText||'').length);
    }
    try { this.#logManifest('master_or_media', m3u8Url, manifestText); } catch {}
    let segments = [], audioSegments = [], totalDuration = 0, mediaText = manifestText, mediaUrl = m3u8Url;

    try {
      const parsed = this.#parseM3U8Manifest(manifestText, m3u8Url);
      segments = parsed.segments; audioSegments = parsed.audioSegments; totalDuration = parsed.totalDuration;
    } catch (err) {
      if (String(err?.message).includes('MASTER_PLAYLIST_DETECTED')) {
        const { videoUrl, audioUrl } = this.#extractBestStreamFromMaster(manifestText, m3u8Url);
        mediaUrl = videoUrl;
        // Try BG then proxy for variant
        try { mediaText = await this.#backgroundFetchText(videoUrl, this.#requiresBackgroundOnly(videoUrl) ? 5 : 3); } catch { mediaText = ''; }
        if ((!mediaText || mediaText.length < 10) && !this.#requiresBackgroundOnly(videoUrl)) mediaText = await this.#proxyFetchText(tabId, videoUrl);
        try { logDebug('[GHL] Variant manifest length:', (mediaText||'').length); this.#logManifest('variant', videoUrl, mediaText); } catch {}
        const vParsed = this.#parseM3U8Manifest(mediaText, videoUrl);
        segments = vParsed.segments; totalDuration = vParsed.totalDuration; audioSegments = [];
        if (audioUrl) {
            let aText = '';
            try { aText = await this.#backgroundFetchText(audioUrl, this.#requiresBackgroundOnly(audioUrl) ? 5 : 3); } catch { aText = ''; }
            if ((!aText || aText.length < 10) && !this.#requiresBackgroundOnly(audioUrl)) aText = await this.#proxyFetchText(tabId, audioUrl);
            try { logDebug('[GHL] Audio manifest length:', (aText||'').length); this.#logManifest('audio', audioUrl, aText); } catch {}
            const aParsed = this.#parseM3U8Manifest(aText, audioUrl, { forceAudio: true });
            audioSegments = aParsed.audioSegments;
          }
      } else {
        console.warn('[GHL] Initial parse failed and not master. Trying candidate .m3u8 URLs from page performance entries...');
        // Trying "any candidate that parses" can save another lesson; not after a strict selection.
        const alt = allowCandidateFallback ? await this.#tryCandidateManifests(tabId, m3u8Url) : null;
        if (!alt) throw err;
        ({ mediaUrl, mediaText, segments, audioSegments, totalDuration } = alt);
      }
    }

    if ((segments.length + audioSegments.length) === 0) {
      console.warn('[GHL] Parsed manifest but found zero segments - trying candidate list');
      const alt = allowCandidateFallback ? await this.#tryCandidateManifests(tabId, mediaUrl || m3u8Url) : null;
      if (!alt) throw new Error('No segments found (empty manifest)');
      ({ mediaUrl, mediaText, segments, audioSegments, totalDuration } = alt);
    }

    // Download all segments via proxy and process in offscreen
    const processingOptions = {
      manifestContent: mediaText,
      streamFormat: /#EXT-X-MAP:/.test(mediaText) ? 'fmp4' : 'ts',
      sourceUrl: mediaUrl,
    };
    try { logDebug('[GHL] Parsed segments:', segments.length, 'audio:', audioSegments.length, 'totalDuration:', totalDuration); } catch {}
    await this.#downloadAllSegmentsViaProxy(downloadId, segments, audioSegments, fileName, totalDuration, tabId, processingOptions);
  }

  async #getM3U8Candidates(tabId) {
    try {
      const resp = await this.#sendToTab(tabId, { action: 'getM3U8Candidates' });
      if (resp && resp.success && Array.isArray(resp.candidates)) return resp.candidates;
    } catch (_) {}
    return [];
  }

  async #tryCandidateManifests(tabId, baseUrl) {
    const candidates = await this.#getM3U8Candidates(tabId);
    if (!candidates.length) return null;
    try { console.log('[GHL] Candidate m3u8 URLs:', candidates.map((u)=>this.#sanitizeUrl(u))); } catch {}
    for (const cand of candidates) {
      try {
        const candText = await this.#proxyFetchText(tabId, cand);
        if ((candText||'').length < 10) continue;
        this.#logManifest('candidate', cand, candText);
        try {
          const parsed2 = this.#parseM3U8Manifest(candText, cand);
          if ((parsed2.segments?.length || 0) > 0 || (parsed2.audioSegments?.length || 0) > 0) {
            return {
              mediaUrl: cand,
              mediaText: candText,
              segments: parsed2.segments,
              audioSegments: parsed2.audioSegments,
              totalDuration: parsed2.totalDuration,
            };
          }
        } catch (parseErr) {
          if (String(parseErr?.message).includes('MASTER_PLAYLIST_DETECTED')) {
            const { videoUrl, audioUrl } = this.#extractBestStreamFromMaster(candText, cand);
            let mediaText = await this.#proxyFetchText(tabId, videoUrl);
            this.#logManifest('candidate_variant', videoUrl, mediaText);
            let parsedVideo = this.#parseM3U8Manifest(mediaText, videoUrl);
            let segments = parsedVideo.segments;
            let audioSegments = [];
            let totalDuration = parsedVideo.totalDuration;
            if (audioUrl) {
              const audioText = await this.#proxyFetchText(tabId, audioUrl);
              this.#logManifest('candidate_audio', audioUrl, audioText);
              const parsedAudio = this.#parseM3U8Manifest(audioText, audioUrl, { forceAudio: true });
              audioSegments = parsedAudio.audioSegments;
            }
            if ((segments.length + audioSegments.length) > 0) {
              return {
                mediaUrl: videoUrl,
                mediaText,
                segments,
                audioSegments,
                totalDuration,
              };
            }
          }
        }
      } catch (err) {
        console.warn('[GHL] Candidate fetch/parse failed:', err?.message || err);
      }
    }
    return null;
  }

  async #proxyFetchText(tabId, url) {
    const resp = await this.#sendToTab(tabId, {
      action: 'proxyAuthenticatedRequest',
      url,
      options: {
        headers: {
          'Accept': 'application/vnd.apple.mpegurl,application/x-mpegURL,application/octet-stream,*/*'
        }
      }
    });
    if (!resp || !resp.success) {
      console.warn('[GHL] Proxy fetch failed for', this.#sanitizeUrl(url), 'status:', resp?.status, resp?.statusText, 'contentType:', resp?.contentType, 'finalUrl:', resp?.finalUrl);
      throw new Error(`Proxy fetch failed: ${resp?.status || ''} ${resp?.error || resp?.statusText || ''}`);
    }
    if (resp.dataType === 'arrayBuffer' && resp.data) {
      try {
        const text = new TextDecoder().decode(new Uint8Array(resp.data));
        logDebug(`[GHL] Proxy fetch OK status:${resp.status} contentType:${resp.contentType || ''} finalUrl:${this.#sanitizeUrl(resp.finalUrl || url)} length:${text.length}`);
        return text;
      } catch (_) { return ''; }
    }
    if (resp.dataType === 'base64' && typeof resp.data === 'string') {
      const binary = atob(resp.data);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return new TextDecoder().decode(bytes);
    }
    const text = resp.data || '';
    logDebug(`[GHL] Proxy fetch OK (text) status:${resp.status} contentType:${resp.contentType || ''} finalUrl:${this.#sanitizeUrl(resp.finalUrl || url)} length:${text.length}`);
    return text;
  }

  #requiresBackgroundOnly(url) {
    try {
      return new URL(url).hostname === 'content.apisystem.tech';
    } catch (_) {
      return false;
    }
  }

  async #backgroundFetch(url, responseType, maxAttempts = 3, { deadline = null } = {}) {
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      // A stalled request ends as a failed attempt instead of holding the download forever.
      const perAttemptMs = responseType === 'arrayBuffer'
        ? (Number.isFinite(GoHighLevelHandler.segmentFetchTimeoutMs) ? GoHighLevelHandler.segmentFetchTimeoutMs : GHL_SEGMENT_FETCH_TIMEOUT_MS)
        : GHL_MANIFEST_FETCH_TIMEOUT_MS;
      // Never past the caller's deadline (the segment budget).
      const remainingMs = Number.isFinite(deadline) ? deadline - Date.now() : Infinity;
      if (remainingMs <= 0) {
        if (!lastError) {
          lastError = new Error(`GHL_FETCH_TIMEOUT: no time left in the segment budget`);
          lastError.code = 'GHL_FETCH_TIMEOUT';
        }
        break;
      }
      const timeoutMs = Math.max(1, Math.min(perAttemptMs, remainingMs));
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      try {
        const request = (async () => {
          const resp = await fetch(url, {
            method: 'GET',
            credentials: 'omit',
            mode: 'cors',
            cache: 'no-store',
            redirect: 'follow',
            signal: controller?.signal,
            headers: {
              'Accept': responseType === 'arrayBuffer'
                ? 'video/mp2t,application/octet-stream,*/*'
                : 'application/vnd.apple.mpegurl,application/x-mpegURL,application/octet-stream,*/*'
            }
          });
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          return responseType === 'arrayBuffer' ? await resp.arrayBuffer() : await resp.text();
        })();
        request.catch(() => {});
        return await ghlWithTimeout(request, timeoutMs, 'GHL_FETCH_TIMEOUT');
      } catch (error) {
        try { if (error?.code === 'GHL_FETCH_TIMEOUT') controller?.abort(); } catch (_) {}
        lastError = error;
        if (attempt >= maxAttempts) break;
        if (Number.isFinite(deadline) && Date.now() + 150 * attempt >= deadline) break;
        await new Promise((resolve) => setTimeout(resolve, 150 * attempt));
      }
    }
    throw lastError || new Error('Background fetch failed');
  }

  async #backgroundFetchText(url, maxAttempts = 3) {
    return await this.#backgroundFetch(url, 'text', maxAttempts);
  }

  async #backgroundFetchArrayBuffer(url, maxAttempts = 3, options = {}) {
    return await this.#backgroundFetch(url, 'arrayBuffer', maxAttempts, options);
  }

  #extractBestStreamFromMaster(manifestText, baseUrl) {
    const lines = (manifestText || '').split('\n').map(l => l.trim()).filter(Boolean);
    let bestBandwidth = 0; let bestUrl = null; let audioUrl = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('#EXT-X-STREAM-INF')) {
        const bwMatch = line.match(/BANDWIDTH=(\d+)/);
        const bw = bwMatch ? parseInt(bwMatch[1], 10) : 0;
        const next = lines[i + 1];
        if (next && !next.startsWith('#')) {
          const abs = next.startsWith('http') ? next : new URL(next, baseUrl).toString();
          if (bw >= bestBandwidth) { bestBandwidth = bw; bestUrl = abs; }
        }
      } else if (line.startsWith('#EXT-X-MEDIA') && line.includes('TYPE=AUDIO')) {
        const m = line.match(/URI="([^"]+)"/);
        if (m && m[1]) { audioUrl = m[1].startsWith('http') ? m[1] : new URL(m[1], baseUrl).toString(); }
      }
    }
    try {
      logDebug('[GHL] Best stream selected:', (bestUrl||baseUrl), 'audio:', (audioUrl||'none'));
    } catch {}
    return { videoUrl: bestUrl || baseUrl, audioUrl };
  }

  #sanitizeUrl(u) {
    try {
      if (!u) return '';
      const url = new URL(u, location.href);
      ['token','signature','expires','cdn','policy','key','sig','exp'].forEach((p) => {
        if (url.searchParams.has(p)) url.searchParams.set(p, '***');
      });
      return url.toString();
    } catch (_) { return String(u||''); }
  }

  #logManifest(label, url, text) {
    const safeUrl = this.#sanitizeUrl(url);
    const content = String(text || '');
    const lines = content.split('\n');
    const head = lines.slice(0, 15).join('\n');
    const isMaster = /#EXT-X-STREAM-INF/.test(content);
    const hasMap = /#EXT-X-MAP:/.test(content);
    const extinfCount = (content.match(/#EXTINF:/g) || []).length;
    const mediaUris = [];
    for (let i = 0; i < lines.length && mediaUris.length < 3; i++) {
      const l = lines[i].trim();
      if (l && !l.startsWith('#')) {
        const abs = l.startsWith('http') ? l : (()=>{ try { return new URL(l, url).toString(); } catch(_) { return l; } })();
        mediaUris.push(this.#sanitizeUrl(abs));
      }
    }
    logDebug(`[GHL] Manifest [${label}] url:`, safeUrl);
    logDebug(`[GHL] Manifest [${label}] isMaster:${isMaster} hasMap:${hasMap} extinfCount:${extinfCount}`);
    if (mediaUris.length) logDebug(`[GHL] Manifest [${label}] sample media URIs:`, mediaUris);
    logDebug(`[GHL] Manifest [${label}] head:\n${head}`);
  }

  #parseM3U8Manifest(manifestText, baseUrl, options = {}) {
    const { forceAudio = false } = options;
    const lines = (manifestText || '').split('\n').map(l => l.trim());
    let isMaster = false; let segments = []; let audioSegments = []; let totalDuration = 0; let currentDuration = 0; let initSegmentUrl = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      if (line.startsWith('#EXT-X-STREAM-INF')) { isMaster = true; break; }
    }
    if (isMaster) { const e = new Error('MASTER_PLAYLIST_DETECTED'); e.code = 'MASTER'; throw e; }
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]; if (!line) continue;
      if (line.startsWith('#EXT-X-MAP:')) {
        const m = line.match(/URI="([^"]+)"/); if (m && m[1]) { const u = m[1]; initSegmentUrl = u.startsWith('http') ? u : new URL(u, baseUrl).toString(); }
        continue;
      }
      if (line.startsWith('#EXTINF:')) { const m = line.match(/#EXTINF:([0-9.]+)/); if (m) currentDuration = parseFloat(m[1]); continue; }
      if (line && !line.startsWith('#')) {
        const url = line.startsWith('http') ? line : new URL(line, baseUrl).toString();
        const seg = { url, duration: currentDuration || 10 };
        if (forceAudio) audioSegments.push(seg); else segments.push(seg);
        totalDuration += currentDuration || 10; currentDuration = 0;
      }
    }
    if (initSegmentUrl) {
      const initSeg = { url: initSegmentUrl, duration: 0, isInit: true };
      if (forceAudio) audioSegments.unshift(initSeg); else segments.unshift(initSeg);
    }
    return { segments, totalDuration, audioSegments };
  }

  async #downloadAllSegmentsViaProxy(downloadId, segments, audioSegments, fileName, totalDuration, tabId, processingOptions = {}) {
    const allSegments = [
      ...segments.map((s, i) => ({ ...s, index: i, type: 'video' })),
      ...audioSegments.map((s, i) => ({ ...s, index: segments.length + i, type: 'audio' })),
    ];
    const MAX_CONCURRENCY = 2;
    let completed = 0; let cursor = 0;
    const start = Date.now();
    const segmentsKey = `ghl_segments_${downloadId}`;
    let fatalError = null;

    const getRetryDelay = (error, attempt) => {
      const message = String(error?.message || error || '');
      if (message.includes('429')) {
        return Math.min(1500 * attempt, 8000);
      }
      return Math.min(250 * attempt, 1500);
    };

    const totalParts = allSegments.length;
    const budgetMs = Number.isFinite(GoHighLevelHandler.segmentBudgetMs) ? GoHighLevelHandler.segmentBudgetMs : GHL_SEGMENT_BUDGET_MS;
    const proxyReserveMs = Math.min(
      Number.isFinite(GoHighLevelHandler.segmentProxyReserveMs) ? GoHighLevelHandler.segmentProxyReserveMs : GHL_SEGMENT_PROXY_RESERVE_MS,
      Math.floor(budgetMs / 2),
    );
    const budgetLabel = budgetMs >= 60000
      ? `${Math.round(budgetMs / 60000)} minute${Math.round(budgetMs / 60000) === 1 ? '' : 's'}`
      : `${Math.max(1, Math.round(budgetMs / 1000))} seconds`;
    const stalledError = (jobIdx, lastErr) => {
      const error = new Error(
        `The download stalled: part ${jobIdx + 1} of ${totalParts} didn't arrive within ${budgetLabel}. ` +
        'Check your connection and try again.',
      );
      error.code = 'GHL_SEGMENT_STALLED';
      if (lastErr) error.cause = lastErr;
      return error;
    };
    this.#reportProgress(0, `Downloading video\u2026 0/${totalParts} parts`, { force: true });

    // One segment: background fetch (bounded tries), then the page proxy, retried while the segment's
    // total budget lasts. Every wait inside is cut to what is left of the budget.
    const fetchSegment = async (seg, jobIdx, deadline) => {
      const MAX_RETRIES = 7;
      let lastErr = null;
      for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        if (Date.now() >= deadline) throw stalledError(jobIdx, lastErr);
        try {
          let buf;
          try {
            buf = await this.#backgroundFetchArrayBuffer(
              seg.url,
              this.#requiresBackgroundOnly(seg.url) ? 5 : 3,
              { deadline: deadline - proxyReserveMs },
            );
          } catch (bgErr) {
            if (this.#requiresBackgroundOnly(seg.url)) {
              console.warn('[GHL] Background segment fetch failed; trying page proxy fallback', {
                index: jobIdx,
                attempt,
                url: this.#sanitizeUrl(seg.url),
                error: bgErr?.message || String(bgErr),
              });
            }
            const proxyMs = Math.min(GHL_TAB_TIMEOUT_MS.proxyAuthenticatedRequest, deadline - Date.now());
            if (proxyMs <= 0) throw stalledError(jobIdx, bgErr);
            // Background failed — try proxy via content script
            let resp;
            try {
              resp = await this.#sendToTab(tabId, {
                action: 'proxyAuthenticatedRequest',
                url: seg.url,
                options: {
                  headers: {
                    'Accept': 'video/mp2t,application/octet-stream,*/*'
                  }
                }
              }, proxyMs);
            } catch (proxyErr) {
              if (proxyErr?.code === 'GHL_TAB_TIMEOUT' && Date.now() >= deadline - 50) throw stalledError(jobIdx, proxyErr);
              throw proxyErr;
            }
            if (!resp || !resp.success) {
              const st = resp?.status !== undefined && resp?.status !== null && resp?.status !== 0 ? resp.status : null;
              const ct = resp?.contentType || '';
              const reason = resp?.error || resp?.statusText || '';
              // If no receiving end, let retries try BG again
              const isNoReceiver = typeof reason === 'string' && reason.includes('Receiving end does not exist');
              if (isNoReceiver) {
                throw new Error('No receiver for proxy fetch');
              }
              console.error('[GHL] Segment fetch failed', { index: jobIdx, status: st ?? 'n/a', contentType: ct, url: this.#sanitizeUrl(seg.url) });
              // No status means the request never got an answer; say so instead of "HTTP n/a".
              throw st === null ? new Error(GHL_SERVER_UNREACHABLE_MESSAGE) : new Error(`HTTP ${st}`);
            }
            if (resp.dataType === 'arrayBuffer' && resp.data) buf = resp.data;
            else if (typeof resp.data === 'string') {
              const bstr = atob(resp.data); const len = bstr.length; const bytes = new Uint8Array(len); for (let i=0;i<len;i++) bytes[i]=bstr.charCodeAt(i); buf = bytes.buffer;
            } else {
              throw new Error('Invalid proxy response');
            }
          }
          await this.utils.set(`${segmentsKey}_${jobIdx}`, { data: buf, segmentType: seg.type, segmentIndex: seg.index, mimeType: seg.isInit ? 'video/mp4' : undefined });
          return;
        } catch (innerErr) {
          if (innerErr?.code === 'GHL_SEGMENT_STALLED') throw innerErr;
          lastErr = innerErr;
          if (attempt >= MAX_RETRIES) break;
          const delay = getRetryDelay(innerErr, attempt);
          if (Date.now() + delay >= deadline) throw stalledError(jobIdx, innerErr);
          await new Promise((r) => setTimeout(r, delay));
        }
      }
      throw lastErr || stalledError(jobIdx, null);
    };

    const worker = async () => {
      while (true) {
        if (fatalError) throw fatalError;
        if (this.utils.getGlobalState().downloadCancelled) {
          throw new Error('Download cancelled');
        }
        if (cursor >= allSegments.length) return;
        const jobIdx = cursor++;
        const seg = allSegments[jobIdx];
        try {
          const deadline = Date.now() + budgetMs;
          // Backstop: whatever happens inside (a storage write that never settles...), this segment
          // ends within its budget plus a small margin.
          try {
            await ghlWithTimeout(fetchSegment(seg, jobIdx, deadline), budgetMs + 15000, 'GHL_SEGMENT_BACKSTOP');
          } catch (error) {
            throw error?.code === 'GHL_SEGMENT_BACKSTOP' ? stalledError(jobIdx, error) : error;
          }
        } catch (err) {
          let readable = err;
          if (err?.code !== 'GHL_SEGMENT_STALLED' && !/cancel/i.test(String(err?.message || ''))) {
            readable = new Error(ghlReadableError(err));
            readable.code = err?.code;
            readable.cause = err;
          }
          fatalError = fatalError || readable;
          console.error(`❌ Segment ${jobIdx} failed:`, err?.message || err);
          throw fatalError;
        }
        completed++;
        const pct = Math.round((completed / allSegments.length) * 100);
        // On-page status: every completed part (throttled), so a slow download never looks like a hang.
        this.#reportProgress(Math.round(pct * 0.88), `Downloading video\u2026 ${completed}/${totalParts} parts`);
        if (jobIdx % 10 === 0) {
          const elapsed = (Date.now() - start) / 1000;
          const rate = (completed / Math.max(elapsed, 0.5)).toFixed(1);
          this.utils.sendProgressToPopup(pct, `Downloading HLS ${completed}/${allSegments.length}... (${rate}/s)`);
        }
      }
    };

    const workers = Array.from({ length: Math.min(MAX_CONCURRENCY, allSegments.length) }, () => worker());
    await Promise.all(workers);

    // Notify merging step before offscreen
    this.utils.sendProgressToPopup(88, 'Merging video segments...', '', downloadId);
    this.#reportProgress(90, 'Merging video and audio, then saving the file\u2026', { force: true });
    // Kick off offscreen merging
    await this.#processSegmentsInOffscreen(downloadId, fileName, allSegments.length, totalDuration, segments.length, audioSegments.length, processingOptions, segmentsKey);
  }

  async #processSegmentsInOffscreen(downloadId, fileName, totalSegments, totalDuration, videoCount, audioCount, options = {}, segmentsKey) {
    const requestId = downloadId;
    const msg = audioCount > 0 ? 'MERGE_SEPARATE_AV_FASTSTREAM' : 'MERGE_SEGMENTS_FASTSTREAM';

    await this.utils.queueOffscreenProcessing(async () => {
      // Wait for response from offscreen with timeout + cancel checks
      const response = await new Promise((resolve, reject) => {
        const TIMEOUT_MS = 300000; // 5m
        const timeout = setTimeout(() => {
          chrome.runtime.onMessage.removeListener(listener);
          clearInterval(cancelInterval);
          reject(new Error('Offscreen processing timeout'));
        }, TIMEOUT_MS);

        const cancelInterval = setInterval(() => {
          try {
            if (this.utils.getGlobalState().downloadCancelled) {
              clearTimeout(timeout);
              clearInterval(cancelInterval);
              chrome.runtime.onMessage.removeListener(listener);
              reject(new Error('Download cancelled by user'));
            }
          } catch (_) {}
        }, 500);

        const listener = (message) => {
          if (message && message.requestId === requestId && (message.type === 'MERGE_SEGMENTS_RESPONSE' || message.type === 'MERGE_SEPARATE_AV_RESPONSE')) {
            clearTimeout(timeout);
            clearInterval(cancelInterval);
            chrome.runtime.onMessage.removeListener(listener);
            resolve(message);
          }
        };

        chrome.runtime.onMessage.addListener(listener);

        try {
          logDebug('[GHL] Sending offscreen merge request:', msg, 'segments:', totalSegments, 'video:', videoCount, 'audio:', audioCount);
        } catch (_) {}

        chrome.runtime.sendMessage({
          type: msg,
          requestId,
          segmentsKey,
          fileName,
          totalSegments,
          videoCount,
          audioCount,
          totalDuration,
          isDashStream: false,
          streamFormat: options.streamFormat || 'ts',
          sourceUrl: options.sourceUrl || '',
          manifestContent: options.manifestContent || '',
        }).catch((e) => {
          try { console.error('[GHL] Failed to post merge request to offscreen:', e?.message || e); } catch (_) {}
        });
      });

      if (!response || !response.success) {
        const err = response?.error?.message || 'Offscreen processing failed';
        try { console.error('[GHL] Offscreen merge failed:', err); } catch (_) {}
        throw new Error(err);
      }

      try { logDebug('[GHL] Offscreen merge response: success', response.success, 'downloadInitiated:', response.downloadInitiated); } catch (_) {}
      if (!response.downloadInitiated) {
        throw new Error('Download was not initiated by offscreen');
      }
      // Final progress + UI notifications to keep panel visible until 100%
      try {
        this.utils.sendProgressToPopup(100, 'Download complete! Check your downloads folder.', '', downloadId);
        chrome.runtime.sendMessage({ type: 'DOWNLOAD_COMPLETE_NOTIFICATION', fileName, requestId });
        this.utils.sendDownloadComplete(`GHL video download completed: ${fileName}`);
      } catch (_) {}
    });
  }
}
