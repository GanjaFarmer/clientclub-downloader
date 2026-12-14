// =================================================================================
// YOUTUBE HANDLER (Client-only downloads)
// =================================================================================

import { SimpleYouTubeClient } from '../modules/youtube/client.js';
import { cleanDownloadUrl, sanitizeFilename } from '../modules/youtube/utils.js';
import '../modules/youtube/failure-code.js';
import { YouTubeSignatureDecryptor } from '../modules/youtube/signature.js';
import { SABRDownloadManager } from '../modules/youtube/sabr.js';

export class YouTubeHandler {
  constructor(utils) {
    this.utils = utils;
    this.client = new SimpleYouTubeClient();
    this.pendingChunkKeys = new Set();
  }

  // [YT-CANCEL-20261110] Cancel stops the download. The background flips this download's
  // getGlobalState().downloadCancelled when its AbortController fires: every media request checks it
  // before it starts and is aborted while in flight, and the chunks this download stored are deleted
  // (they used to keep downloading and filling storage after Cancel).
  static CANCEL_POLL_MS = 250;

  isCancelled() {
    try { if (this.utils?.abortSignal?.aborted) return true; } catch {}
    try { return this.utils?.getGlobalState?.()?.downloadCancelled === true; } catch { return false; }
  }

  throwIfCancelled() {
    if (this.isCancelled()) throw YouTubeHandler.cancelledError();
  }

  static cancelledError() {
    const error = new Error('Download cancelled');
    error.name = 'DownloadCancelledError';
    error.code = 'cancelled';
    return error;
  }

  static isCancelledError(error) {
    return error?.name === 'DownloadCancelledError';
  }

  // fetch() aborted when the download is cancelled; with `read` the body is read under the same abort.
  async fetchCancellable(url, init = {}, read = false) {
    this.throwIfCancelled();
    const controller = new AbortController();
    const timer = setInterval(() => { if (this.isCancelled()) controller.abort(); }, YouTubeHandler.CANCEL_POLL_MS);
    try {
      const resp = await fetch(url, { ...init, signal: controller.signal });
      if (!read || !resp.ok) return { resp, buf: null };
      return { resp, buf: new Uint8Array(await resp.arrayBuffer()) };
    } catch (error) {
      if (controller.signal.aborted || this.isCancelled()) throw YouTubeHandler.cancelledError();
      throw error;
    } finally {
      clearInterval(timer);
    }
  }

  // Chunks waiting for the offscreen merge/save (it deletes them as it reads them).
  async storeChunk(key, value) {
    this.throwIfCancelled();
    this.pendingChunkKeys.add(key);
    return this.utils.set(key, value);
  }

  // Deletes the chunks of a failed or cancelled attempt so they do not stay in storage.
  async discardStoredChunks() {
    const keys = [...this.pendingChunkKeys];
    this.pendingChunkKeys.clear();
    if (typeof this.utils?.remove !== 'function') return;
    for (const key of keys) {
      try { await this.utils.remove(key); } catch {}
    }
  }

  // [FAILURE-CODES-20261110] A failed download carries a telemetry code (modules/youtube/failure-code.js);
  // a cancelled one always surfaces as the cancel error.
  async #withChunkCleanup(run) {
    try {
      const result = await run();
      this.pendingChunkKeys.clear();
      return result;
    } catch (error) {
      await this.discardStoredChunks();
      if (YouTubeHandler.isCancelledError(error) || this.isCancelled()) throw YouTubeHandler.cancelledError();
      if (error && typeof error === 'object' && !error.errorCode) {
        try { error.errorCode = globalThis.SerpFailureCode?.classifyDownloadFailure(error) || undefined; } catch {}
      }
      throw error;
    }
  }

  extractYouTubeId(url) {
    const patterns = [
      /(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/,
      /youtube\.com\/embed\/([a-zA-Z0-9_-]{11})/,
      /youtube\.com\/shorts\/([a-zA-Z0-9_-]{11})/,
      /m\.youtube\.com\/watch\?v=([a-zA-Z0-9_-]{11})/,
      /youtube-nocookie\.com\/embed\/([a-zA-Z0-9_-]{11})/,
    ];
    for (const pattern of patterns) {
      const match = url.match(pattern);
      if (match) return match[1];
    }
    return null;
  }

  async downloadVideo(url, videoInfo = null, selectedQualityIndex = null) {
    return this.#withChunkCleanup(() => this.#downloadVideoImpl(url, videoInfo, selectedQualityIndex));
  }

  async #downloadVideoImpl(url, videoInfo = null, selectedQualityIndex = null) {
    const downloadId = this.utils.currentDownloadId || `youtube_${Date.now()}`;
    console.log('[YT-FIX-20260522] YouTube download path active', { url, selectedQualityIndex });
    this.utils.sendProgressToPopup(5, 'Preparing YouTube download...', '', downloadId);
    let info = videoInfo;
    const hasUsableFormatMetadata = Array.isArray(info?.formats) && info.formats.some((f) =>
      Object.prototype.hasOwnProperty.call(f || {}, 'sourceClient') ||
      Object.prototype.hasOwnProperty.call(f || {}, 'nTransformFailed')
    );
    if (!info || !Array.isArray(info.formats) || !hasUsableFormatMetadata) {
      if (Array.isArray(info?.formats)) {
        console.log('[YT-FIX-20260522] Re-extracting YouTube formats because supplied videoInfo lacks source/n metadata');
      }
      this.utils.sendProgressToPopup(8, 'Extracting formats...', '', downloadId);
      info = await this.client.extract(url);
    }
    console.log('[YT] Handler: formats available:', Array.isArray(info.formats) ? info.formats.length : 0);
    if (Array.isArray(info.formats)) {
      const counts = info.formats.reduce((acc, f) => {
        if (f.hasVideo && f.hasAudio) acc.av++;
        else if (f.hasVideo) acc.v++;
        else if (f.hasAudio) acc.a++;
        return acc;
      }, { av:0, v:0, a:0 });
      console.log('[YT] Handler: format counts', counts);
    }
    const formats = Array.isArray(info.formats) ? info.formats : [];
    const preferredFormats = this.#preferPlayableFormats(formats);

    // Pick format. Try the user-selected entry first, then retry equivalent/direct
    // alternatives. YouTube now often returns duplicate WEB URLs with an
    // untransformed throttling n-token; those return googlevideo 403.
    let selectedFormat = null;
    if (selectedQualityIndex != null && formats[selectedQualityIndex]) {
      selectedFormat = formats[selectedQualityIndex];
      console.log('[YT] Handler: selected quality index', selectedQualityIndex, {
        itag: selectedFormat?.itag,
        av: `${selectedFormat?.hasVideo?'V':''}${selectedFormat?.hasAudio?'A':''}`,
        c: selectedFormat?.container,
        q: selectedFormat?.qualityLabel,
        nFailed: !!selectedFormat?.nTransformFailed,
        source: selectedFormat?.sourceClient
      });
    }

    const baseName = sanitizeFilename(info.title);
    let lastDirectError = null;

    const selectedIsSeparateStream = selectedFormat && (selectedFormat.hasVideo !== selectedFormat.hasAudio);
    const combinedCandidates = selectedIsSeparateStream ? [] : this.#uniqueFormats([
      ...(selectedFormat?.hasVideo && selectedFormat?.hasAudio ? [selectedFormat] : []),
      ...preferredFormats.filter(f => f.hasVideo && f.hasAudio)
    ]).slice(0, 8);

    const tryProgressive = async () => {
      for (const candidate of combinedCandidates) {
        const dlUrl = cleanDownloadUrl(candidate.url);
        try {
          console.log('[YT] Trying progressive candidate', {
            itag: candidate.itag,
            q: candidate.qualityLabel,
            c: candidate.container,
            nFailed: !!candidate.nTransformFailed,
            source: candidate.sourceClient
          });
          await this.#downloadProgressiveViaFetch(dlUrl, `${baseName}.${candidate.container || 'mp4'}`, downloadId);
          return true;
        } catch (e) {
          if (YouTubeHandler.isCancelledError(e)) throw e;
          await this.discardStoredChunks();
          lastDirectError = e;
          console.warn('[YT] Progressive candidate failed', {
            itag: candidate.itag,
            q: candidate.qualityLabel,
            nFailed: !!candidate.nTransformFailed,
            source: candidate.sourceClient,
            error: e?.message
          });
        }
      }
      return false;
    };

    const videoPool = this.#preferPlayableFormats(this.#uniqueFormats([
      ...(selectedFormat?.hasVideo && !selectedFormat?.hasAudio ? [selectedFormat] : []),
      ...preferredFormats.filter(f => f.hasVideo && !f.hasAudio && (f.container||'').includes('mp4')),
      ...preferredFormats.filter(f => f.hasVideo && !f.hasAudio && !(f.container||'').includes('mp4'))
    ]));
    // [YT-HD-AVMUX-20261108] Separate video is H.264 whenever YouTube offers it (the client caps video-only
    // streams at 1080p); modules/youtube/av-mux.js copies it and the audio into one MP4.
    const isAvcVideo = (f) => /avc1|avc3/i.test(String(f?.codecs || f?.mimeType || ''));
    const videoCandidates = (videoPool.some(isAvcVideo) ? videoPool.filter((f) => isAvcVideo(f) || f === selectedFormat) : videoPool).slice(0, 6);
    const audioCandidates = this.#preferPlayableFormats(this.#uniqueFormats([
      ...(selectedFormat && !selectedFormat.hasVideo && selectedFormat.hasAudio ? [selectedFormat] : []),
      ...preferredFormats.filter(f => !f.hasVideo && f.hasAudio && ((f.container||'').includes('m4a') || (f.mimeType||'').includes('audio/mp4'))),
      ...preferredFormats.filter(f => !f.hasVideo && f.hasAudio && !((f.container||'').includes('m4a') || (f.mimeType||'').includes('audio/mp4')))
    ])).slice(0, 6);

    console.log('[YT] Handler: V/A candidates', {
      video: videoCandidates.slice(0, 4).map(f => ({ itag: f.itag, q: f.qualityLabel, c: f.container, nFailed: !!f.nTransformFailed, source: f.sourceClient })),
      audio: audioCandidates.slice(0, 4).map(f => ({ itag: f.itag, c: f.container, nFailed: !!f.nTransformFailed, source: f.sourceClient }))
    });

    const tryAdaptive = async () => {
      if (!videoCandidates.length || !audioCandidates.length) return false;
      for (const pickVideo of videoCandidates) {
        for (const pickAudio of audioCandidates) {
          try {
            await this.#probeFirstChunk(pickVideo, 'video');
            await this.#probeFirstChunk(pickAudio, 'audio');
            await this.#downloadAndMergeAV(downloadId, baseName, pickVideo, pickAudio, info);
            return true;
          } catch (e) {
            if (YouTubeHandler.isCancelledError(e)) throw e;
            await this.discardStoredChunks();
            lastDirectError = e;
            console.warn('[YT] V/A candidate pair failed', {
              v: { itag: pickVideo.itag, q: pickVideo.qualityLabel, nFailed: !!pickVideo.nTransformFailed, source: pickVideo.sourceClient },
              a: { itag: pickAudio.itag, nFailed: !!pickAudio.nTransformFailed, source: pickAudio.sourceClient },
              error: e?.message
            });
            if (!this.#isRetryableMediaHttpError(e)) throw e;
          }
        }
      }
      return false;
    };

    // No quality chosen ("Best"): take the best available. YouTube's
    // combined (progressive) stream tops out at 360p, so a taller separate video+audio pair goes
    // first and the progressive file stays the fallback.
    if (YouTubeHandler.prefersAdaptiveByDefault(selectedFormat, combinedCandidates, videoCandidates, audioCandidates)) {
      try {
        if (await tryAdaptive()) return;
      } catch (e) {
        if (YouTubeHandler.isCancelledError(e)) throw e;
        lastDirectError = e;
        console.warn('[YT] Best-quality V/A download failed; trying the combined stream', e?.message);
      }
      if (await tryProgressive()) return;
    } else {
      if (await tryProgressive()) return;
      if (await tryAdaptive()) return;
    }

    // Fallback: Prefer HLS if available. Keep SABR as last resort only; the
    // lightweight SABR request path is increasingly rejected with 403 without
    // current YouTube attestation/PO-token state.
    if (info.hlsManifestUrl) {
      console.log('[YT] Handler: Falling back to HLS manifest');
      try {
        await this.#downloadViaHls(info, downloadId, baseName);
      } catch (e) {
        // [FAILURE-CODES-20261110b] The HLS fallback's own cause, else the direct download's (a 403 that sent us
        // here), so the failure is not reported as a generic download_failed.
        if (!YouTubeHandler.isCancelledError(e) && !this.isCancelled() && e && typeof e === 'object' && !e.errorCode) {
          try {
            const classify = globalThis.SerpFailureCode?.classifyDownloadFailure;
            e.errorCode = classify?.(e) || (lastDirectError ? lastDirectError.errorCode || classify?.(lastDirectError) : null) || undefined;
          } catch {}
        }
        throw e;
      }
      return;
    }
    if (info.sabrStreamingUrl) {
      console.log('[YT] Handler: Last-resort SABR UMP pipeline');
      try {
        const sabr = new SABRDownloadManager(this.utils);
        await sabr.download(info.id, info.sabrStreamingUrl, baseName, { visitorData: info.visitorData }, downloadId);
        return;
      } catch (e) {
        console.warn('[YT] SABR UMP pipeline failed', e?.message);
        if (lastDirectError) throw lastDirectError;
        throw e;
      }
    }

    console.error('[YT] Handler: No suitable playable formats. Formats sample:', (formats||[]).slice(0,5));
    throw lastDirectError || new Error('Could not find suitable playable YouTube formats');
  }

  // Without a chosen format, prefer the separate video+audio pair when it is taller than the
  // best combined stream (YouTube's combined stream is 360p).
  static prefersAdaptiveByDefault(selectedFormat, combinedCandidates, videoCandidates, audioCandidates) {
    if (selectedFormat) return false;
    if (!videoCandidates?.length || !audioCandidates?.length) return false;
    const tallest = (list) => Math.max(0, ...(list || []).map((f) => Number(f?.height) || 0));
    return tallest(videoCandidates) > tallest(combinedCandidates);
  }

  #preferPlayableFormats(formats) {
    return [...formats].sort((a, b) => {
      const nA = a.nTransformFailed ? 1 : 0;
      const nB = b.nTransformFailed ? 1 : 0;
      if (nA !== nB) return nA - nB;
      const sourceA = this.#sourceClientRank(a.sourceClient);
      const sourceB = this.#sourceClientRank(b.sourceClient);
      if (sourceA !== sourceB) return sourceA - sourceB;
      const avA = (a.hasVideo ? 1 : 0) + (a.hasAudio ? 1 : 0);
      const avB = (b.hasVideo ? 1 : 0) + (b.hasAudio ? 1 : 0);
      if (avA !== avB) return avB - avA;
      const hA = a.height || 0, hB = b.height || 0;
      if (hA !== hB) return hB - hA;
      const fpsA = a.fps || 0, fpsB = b.fps || 0;
      if (fpsA !== fpsB) return fpsB - fpsA;
      const prefA = YouTubeHandler.streamPreferenceRank(a), prefB = YouTubeHandler.streamPreferenceRank(b);
      if (prefA !== prefB) return prefA - prefB;
      return (b.bitrate || 0) - (a.bitrate || 0);
    });
  }

  // [YT-HD-VISIONOS-20261108] Tie-break at equal height and frame rate (lower is better): the saved file
  // is an MP4, so SDR before HDR, H.264 before VP9 before AV1, AAC before Opus, the original audio track
  // before dubbed ones and normal audio before the DRC duplicate.
  static streamPreferenceRank(f) {
    const codecs = String(f?.codecs || f?.mimeType || '').toLowerCase();
    let rank = 0;
    if (f?.audioIsDefault === false) rank += 400;
    if (f?.isHdr) rank += 200;
    if (f?.isDrc) rank += 100;
    if (f?.hasVideo) rank += /avc1|avc3/.test(codecs) ? 0 : (/vp0?9/.test(codecs) ? 1 : (/av01/.test(codecs) ? 2 : 3));
    else if (f?.hasAudio) rank += /mp4a/.test(codecs) ? 0 : (/opus/.test(codecs) ? 1 : 2);
    return rank;
  }

  #sourceClientRank(sourceClient) {
    const source = String(sourceClient || '').toLowerCase();
    if (source === 'visionos') return -1;
    if (source === 'android_vr') return 0;
    if (source === 'android') return 1;
    if (source === 'ios') return 2;
    if (source === 'web_embedded' || source === 'tv_embedded') return 3;
    if (source === 'mweb') return 4;
    if (source === 'web' || source === 'webpage') return 5;
    return 9;
  }

  #uniqueFormats(formats) {
    const seen = new Set();
    const out = [];
    for (const f of formats) {
      if (!f?.url) continue;
      const key = `${f.itag || ''}|${f.qualityLabel || ''}|${f.container || ''}|${f.url}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(f);
    }
    return out;
  }

  #isRetryableMediaHttpError(error) {
    return /(?:chunk HTTP|preflight HTTP|HTTP|seg HTTP)\s*(403|410|416|429|5\d\d)/i.test(String(error?.message || error));
  }

  async #probeFirstChunk(format, segmentType) {
    const range = 'bytes=0-8388607';
    const { resp } = await this.fetchCancellable(format.url, { headers: { Range: range }, cache: 'no-store' });
    try { await resp.body?.cancel?.(); } catch {}
    if (!resp.ok) {
      let host = 'unknown';
      try { host = new URL(format.url).host; } catch {}
      throw new Error(`${segmentType} preflight HTTP ${resp.status} itag=${format?.itag || 'unknown'} source=${format?.sourceClient || 'unknown'} nFailed=${!!format?.nTransformFailed} host=${host} range=${range}`);
    }
  }

  async #downloadAndMergeAV(downloadId, baseName, videoFmt, audioFmt, info) {
    const segmentsKey = `${downloadId}_segments`;
    const CHUNK = 8 * 1024 * 1024; // 8MB
    this.utils.sendProgressToPopup(20, `Fetching video stream (${videoFmt.qualityLabel||videoFmt.height||''})...`, '', downloadId);

    const videoMeta = await this.#downloadStreamAsChunks(videoFmt.url, segmentsKey, 0, 'video', videoFmt.mimeType || 'video/mp4', CHUNK, downloadId, 20, 55, videoFmt, true);
    this.utils.sendProgressToPopup(60, `Fetching audio stream...`, '', downloadId);
    const audioMeta = await this.#downloadStreamAsChunks(audioFmt.url, segmentsKey, videoMeta.count, 'audio', audioFmt.mimeType || 'audio/mp4', CHUNK, downloadId, 60, 90, audioFmt, true);

    // Merge via offscreen FastStream
    const totalSegments = videoMeta.count + audioMeta.count;
    const requestId = `${downloadId}_merge`;
    this.throwIfCancelled();
    const fileName = `${baseName}.mp4`;
    await this.utils.queueOffscreenProcessing(async () => {
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => { cleanup(); reject(new Error('Offscreen timeout')); }, 300000);
        const cancelWatch = setInterval(() => {
          if (!this.isCancelled()) return;
          cleanup();
          try { chrome.runtime.sendMessage({ type: 'YT_MERGE_CANCEL', requestId }).catch(() => {}); } catch {}
          reject(YouTubeHandler.cancelledError());
        }, YouTubeHandler.CANCEL_POLL_MS);
        const cleanup = () => {
          clearTimeout(timeout);
          clearInterval(cancelWatch);
          try { chrome.runtime.onMessage.removeListener(listener); } catch {}
        };
        const listener = (msg) => {
          if (msg?.type === 'MERGE_SEGMENTS_RESPONSE' && msg.requestId === requestId) {
            cleanup();
            if (msg.success) resolve(msg); else reject(new Error(msg.error?.message||'merge failed'));
          }
        };
        chrome.runtime.onMessage.addListener(listener);
        chrome.runtime.sendMessage({
          type: 'MERGE_SEPARATE_AV_FASTSTREAM',
          requestId,
          segmentsKey,
          fileName,
          totalSegments,
          videoCount: videoMeta.count,
          audioCount: audioMeta.count,
          totalDuration: info.duration,
          // [YT-HD-AVMUX-20261108] The chunks are contiguous byte ranges of each stream; the offscreen
          // document muxes them with modules/youtube/av-mux.js (BlobSource -> OPFS), not the DASH path.
          youtubeAvMux: true,
          isDashStream: false,
          streamFormat: 'fmp4',
          sourceUrl: videoFmt.url,
          manifestContent: null,
        }).catch(() => {});
      });
    });
    this.utils.sendProgressToPopup(95, 'Finalizing...', '', downloadId);
    this.utils.sendProgressToPopup(100, 'Download ready in browser', '', downloadId);
  }

  async #downloadProgressiveViaFetch(url, fileName, downloadId) {
    // Transform n param just in case
    try {
      const sig = new YouTubeSignatureDecryptor();
      url = await sig.transformNUrl(url, this.client?.lastJsUrl || '');
    } catch {}

    // Probe length
    let total = 0;
    try {
      const head = await fetch(url, { method: 'HEAD', cache: 'no-store' });
      if (head.ok) total = parseInt(head.headers.get('content-length') || '0');
    } catch {}

    const CHUNK = 8 * 1024 * 1024;
    const canCreateBlobUrl = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
    const segmentsKey = `youtube_progressive_${downloadId}_${Date.now()}`;
    let start = 0;
    let segmentCount = 0;
    const parts = [];
    while (total === 0 || start < total) {
      const end = total ? Math.min(start + CHUNK - 1, total - 1) : start + CHUNK - 1;
      const { resp, buf } = await this.fetchCancellable(url, { headers: { Range: `bytes=${start}-${end}` }, cache: 'no-store' }, true);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      if (canCreateBlobUrl) {
        parts.push(buf);
      } else {
        await this.storeChunk(`${segmentsKey}_${segmentCount}`, {
          data: buf,
          segmentType: 'video',
          segmentIndex: segmentCount,
          mimeType: 'video/mp4'
        });
      }
      segmentCount += 1;
      start = end + 1;
      const downloaded = total ? Math.min(start, total) : start;
      const pct = total ? Math.round((downloaded / total) * 80) + 15 : 50;
      this.utils.sendProgressToPopup(Math.min(pct, 95), `Downloading ${((downloaded/1024/1024)|0)}MB...`, '', downloadId);
      if (total === 0 && buf.byteLength < CHUNK) break;
    }

    this.throwIfCancelled();
    this.utils.sendProgressToPopup(98, 'Saving file...', '', downloadId);
    if (!canCreateBlobUrl) {
      console.log('[YT] Service worker has no URL.createObjectURL; saving progressive file via offscreen document', { segmentCount, fileName });
      await this.#saveRawSegmentsViaOffscreen(segmentsKey, segmentCount, fileName, downloadId, 'video/mp4');
      this.utils.sendProgressToPopup(100, 'Download ready in browser', '', downloadId);
      return;
    }

    const blob = new Blob(parts, { type: 'video/mp4' });
    const blobUrl = URL.createObjectURL(blob);
    await new Promise((resolve, reject) => {
      chrome.downloads.download({ url: blobUrl, filename: fileName, saveAs: true }, (id) => {
        const err = chrome.runtime?.lastError;
        setTimeout(() => { try { URL.revokeObjectURL(blobUrl); } catch {} }, 10000);
        if (err) reject(new Error(err.message));
        else resolve(id);
      });
    });
    this.utils.sendProgressToPopup(100, 'Download started in browser', '', downloadId);
  }

  async #saveRawSegmentsViaOffscreen(segmentsKey, totalSegments, fileName, downloadId, mimeType) {
    const requestId = `${downloadId}_save_progressive`;
    await this.utils.queueOffscreenProcessing(async () => new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { cleanup(); reject(new Error('Offscreen save timeout')); }, 300000);
      const cleanup = () => {
        clearTimeout(timeout);
        try { chrome.runtime.onMessage.removeListener(listener); } catch {}
      };
      const listener = (msg) => {
        if (msg?.type === 'MERGE_SEGMENTS_RESPONSE' && msg.requestId === requestId) {
          cleanup();
          if (msg.success) resolve(msg);
          else reject(new Error(msg.error?.message || 'offscreen save failed'));
        }
      };
      chrome.runtime.onMessage.addListener(listener);
      chrome.runtime.sendMessage({
        type: 'SAVE_RAW_SEGMENTS_FASTSTREAM',
        requestId,
        segmentsKey,
        fileName,
        totalSegments,
        mimeType
      }).catch((error) => {
        cleanup();
        reject(error);
      });
    }));
  }

  async #downloadViaHls(info, downloadId, baseName) {
    try {
      this.utils.sendProgressToPopup(20, 'Fetching HLS manifest...', '', downloadId);
      const masterUrl = info.hlsManifestUrl;

      // Prepare n-parameter transformer (fixes intermittent 403s on googlevideo segments)
      const nTransformer = new YouTubeSignatureDecryptor();
      const playerJsUrl = this.client?.lastJsUrl || info.playerUrl || '';
      const nCache = new Map();
      const fixN = async (url) => {
        try {
          const u = new URL(url);
          const n = u.searchParams.get('n');
          if (!n) return u.toString();
          if (nCache.has(n)) {
            u.searchParams.set('n', nCache.get(n));
            return u.toString();
          }
          const t = await nTransformer.decryptNParam(n, playerJsUrl);
          if (t) {
            nCache.set(n, t);
            u.searchParams.set('n', t);
          }
          return u.toString();
        } catch {
          return url;
        }
      };

      // Fetch master (no special headers required in extension context)
      const masterRes = await fetch(await fixN(masterUrl));
      // [FAILURE-CODES-20261110b] A refused playlist used to parse as empty ("No HLS video segments found").
      if (!masterRes.ok) throw new Error(`HLS manifest HTTP ${masterRes.status}`);
      const master = await masterRes.text();
      // Parse master playlist variants and audio renditions
      const lines = master.split(/\r?\n/);
      const variants = [];
      const audioGroups = new Map();
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (l.startsWith('#EXT-X-MEDIA')) {
          const typeMatch = l.match(/TYPE=([^,]+)/);
          const groupMatch = l.match(/GROUP-ID="([^"]+)"/);
          const uriMatch = l.match(/URI="([^"]+)"/);
          if (typeMatch && typeMatch[1] === 'AUDIO' && groupMatch && uriMatch) {
            const gid = groupMatch[1];
            audioGroups.set(gid, new URL(uriMatch[1], masterUrl).toString());
          }
        }
        if (l.startsWith('#EXT-X-STREAM-INF')) {
          const bw = parseInt((l.match(/BANDWIDTH=(\d+)/) || [])[1] || '0');
          const codecs = (l.match(/CODECS="([^"]+)"/) || [])[1] || '';
          const audioGroup = (l.match(/AUDIO="([^"]+)"/) || [])[1] || null;
          const hasVideoCodec = /avc1|vp9|h264|av01/i.test(codecs);
          const hasAudioCodec = /mp4a|opus|vorbis|ec-3|ac-3/i.test(codecs);
          const uri = (i + 1 < lines.length && !lines[i+1].startsWith('#')) ? new URL(lines[i+1], masterUrl).toString() : null;
          if (uri) variants.push({ uri, bw, codecs, audioGroup, hasVideoCodec, hasAudioCodec });
        }
      }
      console.log('[HLS] variants parsed:', variants.length, 'audioGroups:', Array.from(audioGroups.keys()));
      // Pick best variant: prefer AV combined; else best video with audio group
      let selected = variants.filter(v => v.hasVideoCodec && v.hasAudioCodec).sort((a,b)=>b.bw-a.bw)[0];
      let selectedAudioUri = null;
      if (!selected) {
        selected = variants.filter(v => v.hasVideoCodec).sort((a,b)=>b.bw-a.bw)[0] || variants.sort((a,b)=>b.bw-a.bw)[0];
      }
      // Always prefer explicit audio group if present (YouTube often separates audio even if CODECS lists audio)
      if (!selectedAudioUri && selected?.audioGroup && audioGroups.has(selected.audioGroup)) {
        selectedAudioUri = audioGroups.get(selected.audioGroup);
      }
      console.log('[HLS] selected variant details:', selected ? { bw: selected.bw, codecs: selected.codecs, audioGroup: selected.audioGroup, hasV: selected.hasVideoCodec, hasA: selected.hasAudioCodec } : null);
      console.log('[HLS] selected audio URI:', selectedAudioUri || 'none');
      let variantUrl = selected ? selected.uri : masterUrl;
      variantUrl = await fixN(variantUrl);

      const fetchPlaylist = async (url) => {
        const fixed = await fixN(url);
        const res = await fetch(fixed);
        if (!res.ok) throw new Error(`HLS playlist HTTP ${res.status}`);
        return await res.text();
      };
      const media = await fetchPlaylist(variantUrl);
      const mapLine = media.match(/#EXT-X-MAP:.*URI/);
      console.log('[HLS] video playlist EXT-X-MAP present:', !!mapLine);
      const extractSegs = async (playlistText, base) => {
        const raw = [];
        const arr = playlistText.split(/\r?\n/);
        for (let i = 0; i < arr.length; i++) {
          const t = arr[i].trim();
          if (!t || t.startsWith('#')) continue;
          raw.push(new URL(t, base).toString());
        }
        const fixed = [];
        for (const u of raw) fixed.push(await fixN(u));
        return fixed;
      };
      const videoSegUrls = await extractSegs(media, variantUrl);
      console.log('[HLS] video seg count:', videoSegUrls.length);
      if (!videoSegUrls.length) throw new Error('No HLS video segments found');
      let audioSegUrls = [];
      if (selectedAudioUri) {
        const aPl = await fetchPlaylist(selectedAudioUri);
        const aMapLine = aPl.match(/#EXT-X-MAP:.*URI/);
        console.log('[HLS] audio playlist EXT-X-MAP present:', !!aMapLine);
        audioSegUrls = await extractSegs(aPl, await fixN(selectedAudioUri));
        // Heuristic: if variant claims combined A/V but an audio group is provided, prefer separate A/V path
        if (audioSegUrls.length === 0) {
          console.log('[HLS] audio group provided but no audio segments found; will proceed with video-only stream');
        }
        console.log('[HLS] audio seg count:', audioSegUrls.length);
      }
      const segmentsKey = `${downloadId}_segments`;
      const CONC = 6;
      const fetchSegs = async (urls, type, offset = 0) => {
        let done = 0; const total = urls.length; let cursor = 0;
        const worker = async () => {
          while (cursor < total) {
            const i = cursor++;
            const { resp, buf } = await this.fetchCancellable(urls[i], {}, true);
            if (!resp.ok) throw new Error(`HLS ${type} seg HTTP ${resp.status}`);
            const mtype = type==='audio' ? 'audio/mp4' : (mapLine ? 'video/mp4' : 'video/mp2t');
            await this.storeChunk(`${segmentsKey}_${offset + i}`, { data: buf, segmentType: type, segmentIndex: i, mimeType: mtype });
            done++;
            const totalAll = videoSegUrls.length + audioSegUrls.length;
            const curAll = type==='video' ? done : (videoSegUrls.length + done);
            const pct = 20 + Math.round((curAll/Math.max(1,totalAll))*60);
            this.utils.sendProgressToPopup(Math.min(pct, 84), `Downloading HLS ${type} ${done}/${total}...`, '', downloadId);
          }
        };
        await Promise.all(new Array(Math.min(CONC, total)).fill(0).map(worker));
        return total;
      };
      const vCount = await fetchSegs(videoSegUrls, 'video', 0);
      let aCount = 0; if (audioSegUrls.length) aCount = await fetchSegs(audioSegUrls, 'audio', vCount);
      this.utils.sendProgressToPopup(85, 'Merging HLS segments...', '', downloadId);
      const requestId = `${downloadId}_merge_hls`; const fileName = `${baseName}.mp4`;
      await this.utils.queueOffscreenProcessing(async () => new Promise((resolve, reject) => {
        const timeout = setTimeout(() => { cleanup(); reject(new Error('Offscreen timeout')); }, 300000);
        const cleanup = () => { clearTimeout(timeout); try { chrome.runtime.onMessage.removeListener(listener); } catch {} };
        const listener = (msg) => { if (msg?.type === 'MERGE_SEGMENTS_RESPONSE' && msg.requestId === requestId) { cleanup(); return msg.success ? resolve(msg) : reject(new Error(msg.error?.message||'merge failed')); } };
        chrome.runtime.onMessage.addListener(listener);
        const totalSegs = vCount + aCount;
        console.log('[HLS] sending merge message:', { totalSegs, vCount, aCount, requestId, fileName });
        const streamFormat = mapLine ? 'hls_fmp4' : 'hls_ts';
        chrome.runtime.sendMessage({ type: audioSegUrls.length ? 'MERGE_SEPARATE_AV_FASTSTREAM' : 'MERGE_SEGMENTS_FASTSTREAM', requestId, segmentsKey, fileName, totalSegments: totalSegs, videoCount: vCount, audioCount: aCount, totalDuration: info.duration, isDashStream: false, streamFormat, sourceUrl: variantUrl, manifestContent: media }).catch(() => {});
      }));
      this.utils.sendProgressToPopup(100, 'Download ready in browser', '', downloadId);
    } catch (e) {
      if (!YouTubeHandler.isCancelledError(e)) this.utils.sendDownloadError(`HLS fallback failed: ${e?.message}`);
      throw e;
    }
  }

  #normalizeByteRange(range) {
    if (!range) return null;
    const start = Number(range.start ?? range.from ?? 0);
    const end = Number(range.end ?? range.to ?? range.last);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start) return null;
    return { start, end };
  }

  async #downloadStreamAsChunks(url, segmentsKey, startIndex, segmentType, mimeType, chunkSize, downloadId, pStart, pEnd, format = null, storeAsBlob = false) {
    // [YT-HD-AVMUX-20261108] storeAsBlob keeps chunk bytes out of the extension's memory: IndexedDB keeps
    // Blob values on disk and the offscreen muxer reads them lazily.
    const asStored = (buf) => (storeAsBlob ? new Blob([buf]) : buf);
    let total = 0;
    try {
      const head = await fetch(url, { method: 'HEAD' });
      if (head.ok) {
        total = parseInt(head.headers.get('content-length') || '0');
      } else {
        console.warn('[YT] HEAD not ok for', segmentType, head.status);
      }
      if (!total) {
        // Fallback: GET 0-0 to read content-range
        const probe = await fetch(url, { headers: { Range: 'bytes=0-0' } });
        const cr = probe.headers.get('content-range');
        const m = cr && cr.match(/\/(\d+)$/);
        if (m) total = parseInt(m[1]);
      }
    } catch (e) {
      console.warn('[YT] HEAD/Range probe failed for', segmentType, e?.message);
    }
    if (!total && format?.contentLength) {
      const parsedContentLength = Number(format.contentLength);
      if (Number.isFinite(parsedContentLength) && parsedContentLength > 0) {
        total = parsedContentLength;
      }
    }
    console.log('[YT] Range meta', { segmentType, total });
    let start = 0, idx = startIndex, bytes = 0, mediaSegmentIndex = 0;

    const initRange = this.#normalizeByteRange(format?.initRange);
    if (initRange) {
      const range = `bytes=${initRange.start}-${initRange.end}`;
      const { resp, buf } = await this.fetchCancellable(url, { headers: { Range: range } }, true);
      if (!resp.ok) {
        let host = 'unknown';
        try { host = new URL(url).hostname; } catch {}
        throw new Error(`${segmentType} init HTTP ${resp.status} itag=${format?.itag || 'unknown'} source=${format?.sourceClient || 'unknown'} nFailed=${!!format?.nTransformFailed} host=${host} range=${range}`);
      }
      await this.storeChunk(`${segmentsKey}_${idx}`, {
        data: asStored(buf),
        segmentType,
        segmentIndex: -1,
        isInitSegment: true,
        range,
        mimeType,
        itag: format?.itag,
        sourceClient: format?.sourceClient,
      });
      idx++;
      if (initRange.start === 0) {
        start = initRange.end + 1;
        bytes = start;
      }
      console.log('[YT] Stored DASH init segment', { segmentType, itag: format?.itag, source: format?.sourceClient, range, bytes: buf.byteLength });
    }
    const update = () => {
      const pct = pStart + Math.round(((bytes / Math.max(1,total)) * (pEnd - pStart)));
      this.utils.sendProgressToPopup(pct, `Downloading ${segmentType}...`, '', downloadId);
    };
    update();
    while (total === 0 || start < total) {
      const end = total ? Math.min(start + chunkSize - 1, total - 1) : start + chunkSize - 1;
      const range = `bytes=${start}-${end}`;
      const { resp, buf } = await this.fetchCancellable(url, { headers: { Range: range } }, true);
      if (!resp.ok) {
        let host = 'unknown';
        try { host = new URL(url).hostname; } catch {}
        throw new Error(`${segmentType} chunk HTTP ${resp.status} itag=${format?.itag || 'unknown'} source=${format?.sourceClient || 'unknown'} nFailed=${!!format?.nTransformFailed} host=${host} range=${range}`);
      }
      await this.storeChunk(`${segmentsKey}_${idx}`, { data: asStored(buf), segmentType, segmentIndex: mediaSegmentIndex++, mimeType, range, itag: format?.itag, sourceClient: format?.sourceClient });
      bytes += buf.byteLength;
      start = end + 1;
      idx++;
      update();
      if (total === 0 && buf.byteLength < chunkSize) break; // unknown length but stream ended
    }
    return { count: idx - startIndex };
  }

  async findEmbed(request, sender, sendResponse) {
    try {
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });

      if (!tab) {
        console.error("No active tab found");
        if (sendResponse) {
          sendResponse({
            success: false,
            error: "No active tab found",
          });
        }
        return;
      }

      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          console.log("🔍 Searching for YouTube embeds in page...");

          const extractYouTubeId = (url) => {
            const patterns = [
              /(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/,
              /youtube\.com\/embed\/([a-zA-Z0-9_-]{11})/,
              /youtube\.com\/shorts\/([a-zA-Z0-9_-]{11})/,
              /m\.youtube\.com\/watch\?v=([a-zA-Z0-9_-]{11})/,
              /youtube-nocookie\.com\/embed\/([a-zA-Z0-9_-]{11})/,
            ];

            for (const pattern of patterns) {
              const match = url.match(pattern);
              if (match) {
                return match[1];
              }
            }
            return null;
          };

          // Look for YouTube iframes
          const iframe = document.querySelector(
            'iframe[src*="youtube.com/embed"], iframe[src*="youtube-nocookie.com/embed"], iframe[src*="youtu.be"]'
          );
          if (iframe && iframe.src) {
            const videoId = extractYouTubeId(iframe.src);
            if (videoId) {
              console.log("✅ Found YouTube iframe embed:", videoId);
              return {
                type: "iframe",
                src: iframe.src,
                videoId: videoId,
                id: videoId,
                title:
                  iframe.title ||
                  iframe.getAttribute("aria-label") ||
                  `YouTube Video ${videoId}`,
                url: `https://www.youtube.com/watch?v=${videoId}`,
                iframeSrc: iframe.src,
                element: iframe,
                platform: "YouTube",
                source: "iframe_embed",
                pageUrl: window.location.href,
                pageTitle: document.title,
              };
            }
          }

          // Look for YouTube links
          const youtubeLink = document.querySelector(
            'a[href*="youtube.com/watch"], a[href*="youtu.be/"]'
          );
          if (youtubeLink && youtubeLink.href) {
            const videoId = extractYouTubeId(youtubeLink.href);
            if (videoId) {
              console.log("✅ Found YouTube link:", videoId);
              return {
                type: "link",
                src: youtubeLink.href,
                videoId: videoId,
                id: videoId,
                title:
                  youtubeLink.textContent.trim() ||
                  youtubeLink.getAttribute("aria-label") ||
                  `YouTube Video ${videoId}`,
                url: youtubeLink.href,
                element: youtubeLink,
                platform: "YouTube",
                source: "link",
                pageUrl: window.location.href,
                pageTitle: document.title,
              };
            }
          }

          // Check if we're on a YouTube page directly
          if (window.location.href.includes("youtube.com/watch")) {
            const videoId = extractYouTubeId(window.location.href);
            if (videoId) {
              console.log("✅ Found YouTube page:", videoId);
              return {
                type: "page",
                src: window.location.href,
                videoId: videoId,
                id: videoId,
                title:
                  document.title.replace(" - YouTube", "") ||
                  `YouTube Video ${videoId}`,
                url: window.location.href,
                platform: "YouTube",
                source: "direct_page",
                pageUrl: window.location.href,
                pageTitle: document.title,
              };
            }
          }

          console.log("❌ No YouTube embeds found");
          return null;
        },
      });

      if (results && results[0] && results[0].result) {
        const embedInfo = results[0].result;
        console.log("✅ Found YouTube embed:", embedInfo);

        try {
          const videoId = embedInfo.videoId || embedInfo.id;
          const oembedUrl = `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`;
          const response = await fetch(oembedUrl);

          let videoInfo = {
            id: videoId,
            title: embedInfo.title || `YouTube Video ${videoId}`,
            thumbnail: `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`,
            url: `https://www.youtube.com/watch?v=${videoId}`,
            platform: "youtube",
            isYouTubeVideo: true,
            files: [],
            message:
              "YouTube videos are displayed for reference only. Use the original YouTube URL to access the video.",
          };

          if (response.ok) {
            const data = await response.json();
            videoInfo = {
              ...videoInfo,
              title: data.title || videoInfo.title,
              author: data.author_name || "Unknown Channel",
              width: data.width,
              height: data.height,
            };
          }

          if (sendResponse) {
            sendResponse({
              success: true,
              embedInfo: embedInfo,
              videoInfo: videoInfo,
            });
          }
        } catch (error) {
          console.error("❌ Error extracting YouTube video info:", error);
          if (sendResponse) {
            sendResponse({
              success: false,
              error: "Could not extract YouTube video information.",
            });
          }
        }
      } else {
        if (sendResponse) {
          sendResponse({
            success: false,
            error: "No YouTube embed found on this page.",
          });
        }
      }
    } catch (error) {
      console.error("❌ Error in findYouTubeEmbed:", error);
      if (sendResponse) {
        sendResponse({ success: false, error: error.message });
      }
    }
  }

  async extractVideoInfo(request, sender, sendResponse) {
    try {
      const info = await this.client.extract(request.url);
      if (sendResponse) sendResponse({ success: true, videoInfo: { ...info, platform: 'YouTube', isYouTubeVideo: true } });
    } catch (e) {
      if (sendResponse) sendResponse({ success: false, error: e.message });
    }
  }
}
