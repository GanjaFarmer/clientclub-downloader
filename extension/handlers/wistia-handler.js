// =================================================================================
// WISTIA HANDLER
// =================================================================================

// A Wistia media lists more than playable files: stills, storyboards, audio-description
// tracks and, for some media, HLS playlists. Only progressive video files may be offered
// and saved; a playlist or text body saved under a video name is useless to the customer
// (support 2026-10: Thinkific 4.0.11 saved a .txt instead of the lesson video).
const NON_VIDEO_ASSET_TYPES = new Set(["preview", "storyboard", "still", "still_image"]);
const NON_VIDEO_ASSET_TYPE_PATTERN = /(^|_)(image|thumbnail|caption|captions|transcript|subtitle|subtitles|audio|mp3|m4a|aac)(_|$)/i;
const VIDEO_EXTENSIONS = new Set(["mp4", "m4v", "mov", "webm", "mkv", "flv"]);
const NOT_A_VIDEO_EXTENSIONS = new Set(["bin", "m3u8", "m3u", "mpd", "ts", "txt", "json", "xml", "html", "htm", "vtt", "srt", "jpg", "jpeg", "png", "mp3", "m4a"]);
const NOT_A_VIDEO_URL_PATTERN = /\.(m3u8|m3u|mpd|txt|json|xml|html?|vtt|srt)(?:[?#]|$)/i;
const NOT_A_VIDEO_CONTENT_TYPE = /^(text\/|application\/(json|xml|xhtml\+xml|javascript|x-mpegurl|vnd\.apple\.mpegurl|dash\+xml)|audio\/(x-)?mpegurl)/i;

/**
 * Returns the file extension to save a Wistia asset under, or null when the asset is not a
 * progressive video file (playlist, manifest, image, audio or unknown type).
 */
function wistiaVideoAssetExtension(asset) {
  if (!asset || !asset.url || asset.status !== 2) return null;
  const type = String(asset.type || "").toLowerCase();
  if (NON_VIDEO_ASSET_TYPES.has(type) || NON_VIDEO_ASSET_TYPE_PATTERN.test(type)) return null;
  const ext = String(asset.ext || "").toLowerCase().replace(/^\.+/, "");
  const container = String(asset.container || "").toLowerCase().replace(/^\.+/, "");
  if (NOT_A_VIDEO_EXTENSIONS.has(ext) || NOT_A_VIDEO_EXTENSIONS.has(container)) return null;
  if (NOT_A_VIDEO_URL_PATTERN.test(String(asset.url))) return null;
  if (VIDEO_EXTENSIONS.has(ext)) return ext;
  if (VIDEO_EXTENSIONS.has(container)) return container;
  if (type === "original" || type.endsWith("_video")) return "mp4";
  return null;
}

function startsWithAscii(bytes, text) {
  if (!bytes || bytes.length < text.length) return false;
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * True when a response is a playlist, manifest or other text rather than a video file,
 * judged from its Content-Type and its first bytes.
 */
function isTextOrManifestBody(contentType, bytes) {
  if (NOT_A_VIDEO_CONTENT_TYPE.test(String(contentType || "").trim())) return true;
  if (!bytes || !bytes.length) return false;
  let start = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3; // UTF-8 BOM
  while (start < bytes.length && (bytes[start] === 0x20 || bytes[start] === 0x09 || bytes[start] === 0x0a || bytes[start] === 0x0d)) start += 1;
  const head = bytes.subarray(start);
  return (
    startsWithAscii(head, "#EXTM3U") ||
    startsWithAscii(head, "#EXT") ||
    startsWithAscii(head, "<") ||
    startsWithAscii(head, "{") ||
    startsWithAscii(head, "[")
  );
}

function notMediaError(message) {
  const error = new Error(message);
  error.notMedia = true;
  return error;
}

export class WistiaHandler {
  constructor(utils) {
    this.utils = utils;
  }

  /**
   * Ensures URL uses HTTPS protocol for security
   */
  enforceHttps(url) {
    if (!url) return url;
    return url.replace(/^http:\/\//i, 'https://');
  }

  getWistiaFetchHeaders(referer = null) {
    const headers = {
      Accept: "application/json",
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36",
    };

    if (referer && /^https?:\/\//i.test(referer)) {
      headers.Referer = referer;
      try {
        headers.Origin = new URL(referer).origin;
      } catch (_) {}
    }

    return headers;
  }

  async getActiveTabUrl() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return tab?.url || null;
    } catch (_) {
      return null;
    }
  }

  async fetchEmbedConfigFromPage(wistiaId, apiPath = "medias") {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) return null;

      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world: "MAIN",
        func: async (id, path) => {
          const jsonUrl = `https://fast.wistia.com/embed/${path}/${id}.json`;
          try {
            const res = await fetch(jsonUrl, { credentials: "include" });
            if (res.ok) {
              const data = await res.json();
              if (data?.media && !(data?.error === true || data?.error === "true")) {
                return data;
              }
            }
          } catch (_) {}

          const jsonpUrl = `https://fast.wistia.com/embed/${path}/${id}.jsonp`;
          const key = `wistiajsonp-/embed/${path}/${id}.jsonp`;

          return await new Promise((resolve) => {
            let settled = false;
            const finish = (value) => {
              if (settled) return;
              settled = true;
              resolve(value || null);
            };

            const script = document.createElement("script");
            const timer = setTimeout(() => {
              try { script.remove(); } catch (_) {}
              finish(null);
            }, 7000);

            script.async = true;
            script.src = `${jsonpUrl}${jsonpUrl.includes("?") ? "&" : "?"}cb=${Date.now()}`;
            script.onload = () => {
              clearTimeout(timer);
              const data = window[key] || null;
              try { script.remove(); } catch (_) {}
              finish(data);
            };
            script.onerror = () => {
              clearTimeout(timer);
              try { script.remove(); } catch (_) {}
              finish(null);
            };

            (document.head || document.documentElement || document.body).appendChild(script);
          });
        },
        args: [wistiaId, apiPath],
      });

      return results?.[0]?.result || null;
    } catch (error) {
      console.warn("Wistia page-context config fetch failed:", error?.message || error);
      return null;
    }
  }

  async fetchEmbedConfig(wistiaId, apiPath = "medias", referer = null) {
    const hosts = ["fast.wistia.com", "fast.wistia.net"];
    const headerCandidates = referer
      ? [this.getWistiaFetchHeaders(referer), this.getWistiaFetchHeaders(null)]
      : [this.getWistiaFetchHeaders(null)];

    let lastError = null;

    for (const host of hosts) {
      const embedUrl = `https://${host}/embed/${apiPath}/${wistiaId}.json`;
      for (const headers of headerCandidates) {
        try {
          const response = await fetch(embedUrl, { headers, cache: "no-store" });
          if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`);
          }

          const embedConfig = await response.json();
          if (embedConfig?.media && !(embedConfig?.error === true || embedConfig?.error === "true")) {
            return embedConfig;
          }

          const reason =
            embedConfig?.message ||
            embedConfig?.error_message ||
            embedConfig?.reason ||
            embedConfig?.error;
          throw new Error(`Wistia API error: ${reason || "Unknown API response"}`);
        } catch (error) {
          lastError = error;
          console.warn("Wistia embed config fetch attempt failed:", {
            host,
            wistiaId,
            referer: headers.Referer || null,
            error: error?.message || String(error),
          });
        }
      }
    }

    const pageConfig = await this.fetchEmbedConfigFromPage(wistiaId, apiPath);
    if (pageConfig?.media && !(pageConfig?.error === true || pageConfig?.error === "true")) {
      return pageConfig;
    }

    throw lastError || new Error("Unable to fetch Wistia embed config");
  }

  /**
   * Download with progress tracking similar to other handlers
   */
  async downloadWithProgressTracking(url, fileName, downloadId) {
    return new Promise((resolve, reject) => {
      // Respect immediate cancellation before starting any browser download
      try {
        if (this.utils.getGlobalState().downloadCancelled) {
          return reject(new Error("Download cancelled by user"));
        }
      } catch {}

      // Start Chrome download with save dialog (cache-busted URL)
      const bustUrl = url + (url.includes('?') ? '&' : '?') + 'cb=' + Date.now();
      chrome.downloads.download({
        url: bustUrl,
        filename: fileName,
        saveAs: true
      }, (chromeDownloadId) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }

        console.log(`📥 Wistia Chrome download started with ID: ${chromeDownloadId}`);
        try { this.utils.addActiveDownloadId?.(chromeDownloadId); } catch {}
        // Don't jump progress; let it start from 0 and increase monotonically

        // Track progress using the Chrome download
        let lastPercentage = 0;
        const progressInterval = setInterval(() => {
          // Check for cancellation
          if (this.utils.getGlobalState().downloadCancelled) {
            clearInterval(progressInterval);
            console.log("🚫 Cancelling Chrome download due to user cancellation");
            chrome.downloads.cancel(chromeDownloadId, () => {
              try { this.utils.deleteActiveDownloadId?.(chromeDownloadId); } catch {}
              reject(new Error("Download cancelled by user"));
            });
            return;
          }
          
          chrome.downloads.search({ id: chromeDownloadId }, (downloads) => {
            if (downloads.length > 0) {
              const download = downloads[0];
              const percentage = download.totalBytes > 0 
                ? Math.round((download.bytesReceived / download.totalBytes) * 100)
                : 0;
              const clamped = Math.max(percentage, lastPercentage);
              lastPercentage = clamped;

              let status = "Downloading...";
              if (download.totalBytes > 0) {
                const mbReceived = (download.bytesReceived / 1024 / 1024).toFixed(1);
                const mbTotal = (download.totalBytes / 1024 / 1024).toFixed(1);
                status = `Downloading... ${mbReceived}/${mbTotal} MB`;
              }

              // Update progress using the queue download ID
              this.utils.sendProgressToPopup(clamped, status, "", downloadId);

              if (download.state === "complete" && !isTextOrManifestBody(download.mime, null)) {
                clearInterval(progressInterval);
                try { this.utils.deleteActiveDownloadId?.(chromeDownloadId); } catch {}
                console.log(`✅ Wistia download completed: ${fileName}`);
                
                // Send final 100% progress 
                this.utils.sendProgressToPopup(100, "Download completed!", "", downloadId);
                
                // Send completion notification
                chrome.runtime.sendMessage({
                  type: "DOWNLOAD_COMPLETE_NOTIFICATION",
                  fileName: fileName,
                });
                
                resolve();
                
              } else if (download.state === "complete" && isTextOrManifestBody(download.mime, null)) {
                // Last line of defence: the browser received a playlist or text body. Do not leave
                // it on disk under a video name.
                clearInterval(progressInterval);
                try { this.utils.deleteActiveDownloadId?.(chromeDownloadId); } catch {}
                console.warn(`❌ Wistia download was not a video (${download.mime}); removing ${fileName}`);
                const fail = () => reject(notMediaError("The server sent a text or playlist file instead of the video, so it was not saved."));
                try {
                  chrome.downloads.removeFile(chromeDownloadId, () => {
                    void chrome.runtime.lastError;
                    try { chrome.downloads.erase({ id: chromeDownloadId }, () => { void chrome.runtime.lastError; fail(); }); } catch { fail(); }
                  });
                } catch { fail(); }
              } else if (download.state === "interrupted") {
                clearInterval(progressInterval);
                try { this.utils.deleteActiveDownloadId?.(chromeDownloadId); } catch {}
                console.log(`❌ Wistia download interrupted: ${fileName}`);
                reject(new Error(`Download interrupted: ${download.error || "Unknown error"}`));
              }
            }
          });
        }, 1000); // Check every second
      });
    });
  }

  /**
   * Reads the start of a delivery URL. Returns { ok: true } for a video-looking body,
   * { ok: false, reason } for a playlist/text/error body, and { ok: null, reason } when the
   * probe itself could not run (the download then proceeds and the completion check in
   * downloadWithProgressTracking still refuses a text result).
   */
  async probeDeliveryIsVideo(url) {
    let response;
    try {
      response = await fetch(this.enforceHttps(url), {
        headers: { Range: "bytes=0-63" },
        cache: "no-store",
      });
    } catch (error) {
      return { ok: null, reason: error?.message || String(error) };
    }
    const contentType = response.headers?.get?.("content-type") || "";
    if (!response.ok) {
      try { await response.body?.cancel?.(); } catch (_) {}
      return { ok: false, reason: `HTTP ${response.status}` };
    }
    let bytes = new Uint8Array(0);
    try {
      const reader = response.body?.getReader?.();
      if (reader) {
        const { value } = await reader.read();
        bytes = value ? new Uint8Array(value).subarray(0, 64) : bytes;
        try { await reader.cancel(); } catch (_) {}
      } else {
        bytes = new Uint8Array(await response.arrayBuffer()).subarray(0, 64);
      }
    } catch (_) {}
    if (isTextOrManifestBody(contentType, bytes)) {
      return { ok: false, reason: `not a video (${contentType || "unknown type"})` };
    }
    return { ok: true };
  }

  /**
   * Returns the first file, starting with the user's choice, whose URL serves a video body.
   * Throws (error.notMedia) when every listed file is a playlist, manifest or text.
   */
  async pickVerifiedVideoFile(selectedFile, files = []) {
    const candidates = [selectedFile, ...files.filter((file) => file && file !== selectedFile)]
      .filter((file) => file && file.url)
      .filter((file) => {
        const ext = String(file.ext || "").toLowerCase().replace(/^\.+/, "");
        return !NOT_A_VIDEO_EXTENSIONS.has(ext) && !NOT_A_VIDEO_URL_PATTERN.test(String(file.url));
      });
    const rejected = [];
    for (const file of candidates) {
      if (this.utils.getGlobalState?.().downloadCancelled) {
        throw new Error("Download cancelled by user");
      }
      const probe = await this.probeDeliveryIsVideo(file.url);
      if (probe.ok !== false) {
        if (file !== selectedFile) {
          console.warn(`[Wistia] ${selectedFile.quality} is not a video file; using ${file.quality} instead`);
        }
        if (probe.ok === null) {
          console.warn(`[Wistia] Could not pre-check ${file.quality} (${probe.reason}); the completed download is checked instead`);
        }
        return file;
      }
      rejected.push(`${file.quality}: ${probe.reason}`);
    }
    console.warn("[Wistia] No listed file serves a video:", rejected);
    throw notMediaError(
      "This video is only available as a stream playlist or text file, not a video file, so nothing was saved."
    );
  }

  /**
   * Progressive fetch to Blob, then Save As at the end (avoids early Save As dialog)
   */
  async #downloadProgressiveViaFetch(url, fileName, downloadId) {
    try {
      // Ensure https and probe length
      url = this.enforceHttps(url);
      let total = 0;
      try {
        const head = await fetch(url, { method: 'HEAD', cache: 'no-store' });
        if (head.ok) total = parseInt(head.headers.get('content-length') || '0');
      } catch {}

      const CHUNK = 8 * 1024 * 1024; // 8MB
      let start = 0;
      const parts = [];
      while (total === 0 || start < total) {
        // Check for cancellation before issuing next request
        if (this.utils.getGlobalState().downloadCancelled) {
          throw new Error('cancelled by user');
        }
        const end = total ? Math.min(start + CHUNK - 1, total - 1) : start + CHUNK - 1;
        const resp = await fetch(url, total ? { headers: { Range: `bytes=${start}-${end}` }, cache: 'no-store' } : { cache: 'no-store' });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const buf = new Uint8Array(await resp.arrayBuffer());
        parts.push(buf);
        start = end + 1;
        const downloaded = total ? Math.min(start, total) : start;
        const pct = total ? Math.round((downloaded / total) * 95) : 50;
        this.utils.sendProgressToPopup(Math.min(pct, 95), `Downloading ${((downloaded/1024/1024)|0)}MB...`, '', downloadId);
        if (total === 0 && buf.byteLength < CHUNK) break;
      }

      // Build blob and trigger Save As at the end
      const mime = fileName.endsWith('.mp4') ? 'video/mp4' : 'application/octet-stream';
      const blob = new Blob(parts, { type: mime });
      const blobUrl = URL.createObjectURL(blob);
      this.utils.sendProgressToPopup(98, 'Saving file...', '', downloadId);
      await new Promise((resolve) => {
        chrome.downloads.download({ url: blobUrl, filename: fileName, saveAs: true }, () => {
          setTimeout(() => { try { URL.revokeObjectURL(blobUrl); } catch {} }, 10000);
          resolve();
        });
      });
      this.utils.sendProgressToPopup(100, 'Download started in browser', '', downloadId);
    } catch (e) {
      // Re-throw to allow fallback
      throw e;
    }
  }

  async extractInfo(url, context = {}) {
    console.log("🔍 extractWistiaInfo called with URL:", url);

    const match = url.match(
      /(?:wistia:|https?:\/\/(?:\w+\.)?wistia\.(?:net|com)\/(?:embed\/)?(?:iframe|medias|playlists|channel)\/)([a-z0-9]{10})/
    );
    const wistiaId = match ? match[1] : null;

    if (!wistiaId) {
      console.error("❌ Could not extract Wistia video ID from URL:", url);
      return null;
    }

    console.log("✅ Extracted Wistia video ID:", wistiaId);

    try {
      const contentType = url.includes("/playlists/")
        ? "playlist"
        : url.includes("/channel/")
        ? "channel"
        : "video";
      const apiPath =
        contentType === "playlist"
          ? "playlists"
          : contentType === "channel"
          ? "channel"
          : "medias";

      const referer = context?.referer || context?.pageUrl || null;
      console.log("Fetching embed config for:", wistiaId, "referer:", referer || "none");
      const embedConfig = await this.fetchEmbedConfig(wistiaId, apiPath, referer);
      console.log("Got embed config for:", wistiaId);

      if (contentType === "video" && embedConfig.media) {
        const media = embedConfig.media;

        const isPasswordProtected =
          media.embed_options?.plugin?.passwordProtectedVideo?.on === "true" ||
          media.embedOptions?.plugin?.passwordProtectedVideo?.on === "true";

        if (isPasswordProtected) {
          throw new Error(
            "This Wistia video is password-protected and cannot be downloaded"
          );
        }

        let thumbnail = null;
        const files = [];

        if (media.assets) {
          for (const asset of media.assets) {
            if (asset.type === "still" || asset.type === "still_image") {
              if (asset.url) {
                let thumbUrl = asset.url.endsWith("bin")
                  ? asset.url.replace(/\.?bin$/, ".jpg")
                  : asset.url;
                thumbnail = this.enforceHttps(thumbUrl);
                break;
              }
            }
          }
        }

        if (media.assets) {
          for (const asset of media.assets) {
            const videoExt = wistiaVideoAssetExtension(asset);
            if (videoExt) {
              files.push({
                quality: asset.height ? `${asset.height}p` : asset.type,
                ext: videoExt,
                url: asset.url,
                width: asset.width || null,
                height: asset.height || null,
                filesize: asset.size || null,
                isOriginal: asset.type === "original",
              });
            }
          }
        }

        files.sort((a, b) => {
          if (a.isOriginal && !b.isOriginal) return -1;
          if (!a.isOriginal && b.isOriginal) return 1;
          return (b.height || 0) - (a.height || 0);
        });

        return {
          platform: "Wistia",
          url: url,
          id: wistiaId,
          title: media.name || `Wistia Video ${wistiaId}`,
          description: media.seoDescription || null,
          duration: media.duration || null,
          thumbnail: thumbnail,
          files: files,
          contentType: contentType,
        };
      } else {
        return {
          platform: "Wistia",
          url: url,
          id: wistiaId,
          title: `Wistia ${contentType} ${wistiaId}`,
          contentType: contentType,
          files: [],
        };
      }
    } catch (error) {
      console.error("❌ Wistia extraction failed:", error);
      return null;
    }
  }

  async downloadVideo(url, videoInfo = null, selectedQualityIndex = null) {
    console.log(`🎬 Starting WISTIA download for: ${url}`);

    const globalState = this.utils.getGlobalState();
    this.utils.setGlobalState({
      // Don't reset downloadCancelled flag here - let cancellation system manage it
      activeDownloads: globalState.activeDownloads + 1,
    });

    try {
      if (!videoInfo) {
        console.log("🔍 Extracting video info for download...");
        // Route early extraction progress to the queued download once ID is available
        const earlyId = this.utils.currentDownloadId || null;
        this.utils.sendProgressToPopup(
          5,
          "Extracting Wistia video information...",
          "",
          earlyId
        );

        const activeTabUrl = await this.getActiveTabUrl();
        videoInfo = await this.extractInfo(url, { referer: activeTabUrl, pageUrl: activeTabUrl });
        if (!videoInfo) {
          throw new Error(
            "Could not extract video information for this Wistia URL."
          );
        }
        
        // Check for cancellation after video info extraction
        if (this.utils.getGlobalState().downloadCancelled) {
          throw new Error("Download cancelled by user");
        }
      }

      console.log("✅ Using video info for download:", videoInfo);
      console.log("📋 Selected quality index:", selectedQualityIndex);

      if (
        videoInfo.contentType === "playlist" ||
        videoInfo.contentType === "channel"
      ) {
        throw new Error(
          `Cannot directly download ${videoInfo.contentType}. Please select a specific video from the ${videoInfo.contentType}.`
        );
      }

      if (!videoInfo.files || videoInfo.files.length === 0) {
        const fallbackId = videoInfo.id || videoInfo.videoId || videoInfo.mediaId;
        if (fallbackId) {
          const fallbackReferer =
            videoInfo.pageUrl ||
            videoInfo.url ||
            (await this.getActiveTabUrl()) ||
            null;
          console.log(
            "Wistia videoInfo has no files, retrying metadata fetch with referer:",
            fallbackReferer || "none"
          );
          const refreshed = await this.extractInfo(
            `https://wistia.com/medias/${fallbackId}`,
            { referer: fallbackReferer, pageUrl: fallbackReferer }
          );
          if (refreshed?.files?.length) {
            videoInfo = {
              ...videoInfo,
              ...refreshed,
              pageUrl: videoInfo.pageUrl || fallbackReferer || refreshed.pageUrl || null,
            };
          }
        }
      }

      if (!videoInfo.files || videoInfo.files.length === 0) {
        throw new Error("No downloadable formats found for this video");
      }

      let selectedFile = null;

      if (
        selectedQualityIndex !== null &&
        selectedQualityIndex !== "" &&
        videoInfo.files[selectedQualityIndex]
      ) {
        selectedFile = videoInfo.files[selectedQualityIndex];
        console.log(
          `🎯 Using user-selected quality: ${selectedFile.quality} (${selectedFile.ext})`
        );
      } else {
        selectedFile = videoInfo.files.reduce((best, file) => {
          if (file.isOriginal && !best.isOriginal) return file;
          if (!file.isOriginal && best.isOriginal) return best;
          return (file.height || 0) > (best.height || 0) ? file : best;
        });
        console.log(
          `📊 Using best quality as fallback: ${selectedFile.quality} (${selectedFile.ext})`
        );
      }

      if (!selectedFile || !selectedFile.url) {
        throw new Error("Selected video format is not available for download");
      }

      // Never hand a playlist or text body to the browser under a video name: check what the
      // chosen URL actually serves and fall back to the next listed video file if needed.
      selectedFile = await this.pickVerifiedVideoFile(selectedFile, videoInfo.files);

      // Use the download ID provided by the queue system for all progress updates
      const downloadId = this.utils.currentDownloadId;
      if (!downloadId) {
        throw new Error('No download ID available - queue system error');
      }

      const wistiaId = videoInfo.id || videoInfo.videoId || videoInfo.mediaId;
      let resolvedTitle = videoInfo.title || (wistiaId ? `Wistia Video ${wistiaId}` : 'Wistia Video');
      const looksGeneric =
        !resolvedTitle ||
        /^video from /i.test(resolvedTitle) ||
        /^wistia\b/i.test(resolvedTitle);

      if (wistiaId && looksGeneric) {
        try {
          const metaJson = await this.fetchEmbedConfig(
            wistiaId,
            "medias",
            videoInfo.pageUrl || (await this.getActiveTabUrl())
          );
          const actualTitle = metaJson?.media?.name || metaJson?.name;
          if (actualTitle && typeof actualTitle === "string") {
            resolvedTitle = actualTitle;
            videoInfo.title = actualTitle;
          }
        } catch (metaError) {
          console.warn('⚠️ Unable to refresh Wistia metadata for title correction:', metaError);
        }
      }

      if (resolvedTitle && resolvedTitle.trim()) {
        console.log(`🎯 Wistia resolved title for download ${downloadId}: ${resolvedTitle}`);
        try {
          await this.utils.updateDownloadTitle(downloadId, resolvedTitle.trim());
        } catch (titleError) {
          console.warn('⚠️ Failed to push Wistia title update to download manager:', titleError);
        }
      }

      const sanitizedTitle = this.utils.sanitizeFileName(
        resolvedTitle && resolvedTitle.trim().length > 0
          ? resolvedTitle
          : wistiaId
          ? `wistia_${wistiaId}`
          : 'wistia_video'
      );
      const extension = (selectedFile.ext || 'mp4').replace(/^\.+/, '');
      const fileName = `${sanitizedTitle}.${extension}`;
      console.log(`📁 Generated filename: ${fileName}`);

      this.utils.sendProgressToPopup(0, "Starting Wistia video download...", "", downloadId);
      
      // Check for cancellation before starting download
      if (this.utils.getGlobalState().downloadCancelled) {
        throw new Error("Download cancelled by user");
      }

      console.log(`🔽 Downloading Wistia file: ${selectedFile.url}`);
      
      console.log(`📋 Using download ID from queue: ${downloadId}`);
      
      // Start progress tracking for this download ID
      this.utils.sendProgressToPopup(0, "Starting Wistia download...", "", downloadId);
      
      // Prefer Chrome-managed download first to avoid large in-memory blobs.
      // This streams directly to disk and keeps RAM usage low.
      try {
        await this.downloadWithProgressTracking(selectedFile.url, fileName, downloadId);
      } catch (e) {
        const msg = (e && (e.message || String(e))) || '';
        // Treat various cancel signals as user cancellation; do not fallback
        const cancelled = /cancelled by user|user_canceled|user canceled|user-canceled/i.test(msg);
        if (cancelled || e?.notMedia) throw e;
        console.warn('[Wistia] Chrome download failed, falling back to safe downloadFile():', msg);
        // Use background downloadFile utility which handles data URL fallback without createObjectURL
        await this.utils.downloadFile(selectedFile.url, fileName, downloadId);
      }

      console.log("✅ Wistia download initiated successfully!");
      
      // Don't send immediate completion - let Chrome download progress tracking handle it
      // The downloadFile() function will track real progress and handle completion
    } catch (error) {
      console.error("❌ Wistia download failed:", error);
      const msg = (error && error.message) || '';
      if (msg.includes('cancelled by user')) {
        this.utils.sendDownloadCancelled('Wistia download cancelled');
      } else {
        this.utils.sendDownloadError(`Wistia Download Failed: ${msg}`);
      }
      throw error;
    } finally {
      const globalState = this.utils.getGlobalState();
      if (globalState.activeDownloads > 0) {
        this.utils.setGlobalState({
          activeDownloads: globalState.activeDownloads - 1,
        });
      }
      if (globalState.downloadCancelled) {
        this.utils.setGlobalState({ downloadCancelled: false });
        console.log("🔄 Reset downloadCancelled flag after completion");
      }
      // Don't close offscreen here - let the Chrome download completion handle it
      console.log(`📊 Wistia handler finished, activeDownloads: ${globalState.activeDownloads}, keeping offscreen open for Chrome download`);
    }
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
          console.log("🔍 Searching for Wistia embeds in page...");

          const findWistiaVideoId = () => {
            const currentUrl = window.location.href;

            const wistiaUrlMatch = currentUrl.match(
              /(?:^wistia:|https?:\/\/(?:\w+\.)?wistia\.(?:net|com)\/(?:embed\/)?(?:iframe|medias|playlists|channel)\/)([a-z0-9]{10})/
            );
            if (wistiaUrlMatch) {
              return wistiaUrlMatch[1];
            }

            const urlParams = new URLSearchParams(window.location.search);
            const mediaIdFromUrl =
              urlParams.get("wmediaid") ||
              urlParams.get("wvideo") ||
              urlParams.get("wvideoid");
            if (mediaIdFromUrl && /^[a-z0-9]{10}$/.test(mediaIdFromUrl)) {
              return mediaIdFromUrl;
            }

            const asyncEmbeds = document.querySelectorAll(
              '[class*="wistia_async_"]'
            );
            for (const embed of asyncEmbeds) {
              const match = embed.className.match(
                /wistia_async_([a-z0-9]{10})/
              );
              if (match) return match[1];
            }

            const wistiaElements = document.querySelectorAll(
              "[data-wistia-id], [data-wistia-video-id]"
            );
            for (const element of wistiaElements) {
              const id =
                element.getAttribute("data-wistia-id") ||
                element.getAttribute("data-wistia-video-id");
              if (id && /^[a-z0-9]{10}$/.test(id)) return id;
            }

            const scripts = document.querySelectorAll("script");
            for (const script of scripts) {
              const content = script.textContent || script.innerHTML;
              const embedMatch = content.match(
                /Wistia\.embed\(["']([a-z0-9]{10})["']/
              );
              if (embedMatch) return embedMatch[1];

              const idMatch = content.match(
                /(?:wmediaid|wvideo(?:id)?)['\"=\s]*([a-z0-9]{10})/
              );
              if (idMatch) return idMatch[1];
            }

            const iframes = document.querySelectorAll('iframe[src*="wistia"]');
            for (const iframe of iframes) {
              const match = iframe.src.match(
                /(?:embed\/(?:iframe|medias)\/|wmediaid=)([a-z0-9]{10})/
              );
              if (match) return match[1];
            }

            return null;
          };

          const videoId = findWistiaVideoId();
          if (videoId) {
            console.log("✅ Found Wistia video ID:", videoId);

            const getContentType = () => {
              if (window.location.href.includes("/playlists/"))
                return "playlist";
              if (window.location.href.includes("/channel/")) return "channel";
              return "video";
            };

            let title = `Wistia Video ${videoId}`;
            const titleSelectors = [
              'meta[property="og:title"]',
              'meta[name="twitter:title"]',
              "h1",
              "title",
            ];

            for (const selector of titleSelectors) {
              const element = document.querySelector(selector);
              if (element) {
                const extractedTitle = element.content || element.textContent;
                if (extractedTitle && extractedTitle.trim()) {
                  title = extractedTitle.trim();
                  break;
                }
              }
            }

            let thumbnail = null;
            const thumbnailSelectors = [
              'meta[property="og:image"]',
              'meta[name="twitter:image"]',
              "video[poster]",
            ];

            for (const selector of thumbnailSelectors) {
              const element = document.querySelector(selector);
              if (element) {
                thumbnail = element.content || element.poster || element.src;
                if (thumbnail) break;
              }
            }

            return {
              type: "embed",
              id: videoId,
              title: title,
              url: window.location.href,
              thumbnail: thumbnail,
              platform: "Wistia",
              contentType: getContentType(),
              source: "wistia_detection",
              pageUrl: window.location.href,
              pageTitle: document.title,
            };
          }

          console.log("❌ No Wistia embeds found");
          return null;
        },
      });

      if (results && results[0] && results[0].result) {
        const embedInfo = results[0].result;
        console.log("✅ Found Wistia embed:", embedInfo);

        try {
          const contentType = embedInfo.contentType || "video";
          const apiPath =
            contentType === "playlist"
              ? "playlists"
              : contentType === "channel"
              ? "channel"
              : "medias";

          const data = await this.fetchEmbedConfig(
            embedInfo.id,
            apiPath,
            embedInfo.pageUrl || tab.url || null
          );

          let videoInfo = {
            id: embedInfo.id,
            title: embedInfo.title || `Wistia Video ${embedInfo.id}`,
            thumbnail: embedInfo.thumbnail,
            url: embedInfo.url,
            platform: "wistia",
            isWistiaVideo: true,
            contentType: contentType,
            files: [],
          };

          if (data.media) {
              const media = data.media;
              videoInfo = {
                ...videoInfo,
                title: media.name || videoInfo.title,
                description: media.seoDescription,
                duration: media.duration,
              };

              if (media.assets) {
                for (const asset of media.assets) {
                  if (asset.type === "still" || asset.type === "still_image") {
                    if (asset.url) {
                      let thumbUrl = asset.url.endsWith("bin")
                        ? asset.url.replace(/\.?bin$/, ".jpg")
                        : asset.url;
                      videoInfo.thumbnail = this.enforceHttps(thumbUrl);
                      break;
                    }
                  }
                }
              }

              if (media.assets) {
                for (const asset of media.assets) {
                  const videoExt = wistiaVideoAssetExtension(asset);
                  if (videoExt) {
                    videoInfo.files.push({
                      quality: asset.height ? `${asset.height}p` : asset.type,
                      ext: videoExt,
                      url: asset.url,
                      width: asset.width,
                      height: asset.height,
                    });
                  }
                }
              }
          }

          if (sendResponse) {
            sendResponse({
              success: true,
              embedInfo: embedInfo,
              videoInfo: videoInfo,
            });
          }
        } catch (error) {
          console.error("❌ Error extracting Wistia video info:", error);
          if (sendResponse) {
            sendResponse({
              success: false,
              error: "Could not extract Wistia video information.",
            });
          }
        }
      } else {
        if (sendResponse) {
          sendResponse({
            success: false,
            error: "No Wistia embed found on this page.",
          });
        }
      }
    } catch (error) {
      console.error("❌ Error in findWistiaEmbed:", error);
      if (sendResponse) {
        sendResponse({
          success: false,
          error: "Error finding Wistia embed.",
        });
      }
    }
  }

  extractVideoInfo(request, sender, sendResponse) {

    const match = request.url.match(
      /(?:wistia:|https?:\/\/(?:\w+\.)?wistia\.(?:net|com)\/(?:embed\/)?(?:iframe|medias|playlists|channel)\/)([a-z0-9]{10})/
    );
    const wistiaId = match ? match[1] : null;

    if (!wistiaId) {
      if (sendResponse) {
        sendResponse({
          success: false,
          error: "Could not extract Wistia video ID from URL.",
        });
      }
      return;
    }

    const contentType = request.url.includes("/playlists/")
      ? "playlist"
      : request.url.includes("/channel/")
      ? "channel"
      : "video";
    const apiPath =
      contentType === "playlist"
        ? "playlists"
        : contentType === "channel"
        ? "channel"
        : "medias";

    this.fetchEmbedConfig(wistiaId, apiPath, request.pageUrl || request.referer || null)
      .then((embedConfig) => {
        let videoInfo;
        if (contentType === "video" && embedConfig.media) {
          const media = embedConfig.media;
          let thumbnail = null;

          if (media.assets) {
            for (const asset of media.assets) {
              if (asset.type === "still" || asset.type === "still_image") {
                if (asset.url) {
                  let thumbUrl = asset.url.endsWith("bin")
                    ? asset.url.replace(/\.?bin$/, ".jpg")
                    : asset.url;
                  thumbnail = this.enforceHttps(thumbUrl);
                  break;
                }
              }
            }
          }

          const formats = [];
          if (media.assets) {
            for (const asset of media.assets) {
              const videoExt = wistiaVideoAssetExtension(asset);
              if (videoExt) {
                formats.push({
                  format_id: asset.type,
                  url: asset.url,
                  ext: videoExt,
                  width: asset.width,
                  height: asset.height,
                  quality: asset.type === "original" ? 1 : 0,
                });
              }
            }
          }

          formats.sort(
            (a, b) =>
              (b.quality || 0) - (a.quality || 0) ||
              (b.height || 0) - (a.height || 0)
          );

          videoInfo = {
            id: wistiaId,
            title: media.name || `Wistia Video ${wistiaId}`,
            description: media.seoDescription,
            duration: media.duration,
            thumbnail: thumbnail,
            url: request.url,
            platform: "wistia",
            isWistiaVideo: true,
            formats: formats,
            files: formats.map((f) => ({
              quality: f.height ? `${f.height}p` : f.format_id,
              ext: f.ext,
              url: f.url,
              width: f.width,
              height: f.height,
            })),
          };
        } else {
          videoInfo = {
            id: wistiaId,
            title: `Wistia ${contentType} ${wistiaId}`,
            url: request.url,
            platform: "wistia",
            isWistiaVideo: true,
            contentType: contentType,
            formats: [],
            files: [],
          };
        }

        if (sendResponse) {
          sendResponse({
            success: true,
            videoInfo: videoInfo,
          });
        }
      })
      .catch((error) => {
        console.error("❌ Wistia API error:", error);
        const videoInfo = {
          id: wistiaId,
          title: `Wistia Video ${wistiaId}`,
          url: request.url,
          platform: "wistia",
          isWistiaVideo: true,
          formats: [],
          files: [],
        };

        if (sendResponse) {
          sendResponse({
            success: true,
            videoInfo: videoInfo,
          });
        }
      });
  }
}

