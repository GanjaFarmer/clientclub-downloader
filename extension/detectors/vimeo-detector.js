/**
 * Vimeo Video Detector
 * 
 * Detects and extracts Vimeo video information from various sources:
 * - Player config (embedded players)
 * - Iframe embeds
 * - Data attributes
 * - Direct Vimeo page visits
 */

/**
 * Find Vimeo embed on the page
 * @returns {Object|null} Vimeo video information or null if not found
 */
export function findVimeoEmbed() {
  console.log("🔍 Searching for Vimeo embeds...");

  // Priority 1: Check for window.playerConfig (embedded Vimeo player)
  if (
    window.playerConfig &&
    window.playerConfig.video &&
    window.playerConfig.video.id
  ) {
    const playerConfig = window.playerConfig;
    console.log("✅ Found Vimeo playerConfig:", playerConfig.video.id);

    return {
      id: String(playerConfig.video.id),
      title:
        playerConfig.video.title || `Vimeo Video ${playerConfig.video.id}`,
      url: `https://vimeo.com/${playerConfig.video.id}`,
      duration: playerConfig.video.duration || null,
      thumbnail:
        playerConfig.video.thumbnail_url ||
        playerConfig.request?.thumb_preview?.url ||
        null,
      thumbPreview: playerConfig.request?.thumb_preview
        ? {
            url: playerConfig.request.thumb_preview.url,
            height: playerConfig.request.thumb_preview.height,
            width: playerConfig.request.thumb_preview.width,
            frameHeight: playerConfig.request.thumb_preview.frame_height,
            frameWidth: playerConfig.request.thumb_preview.frame_width,
            columns: playerConfig.request.thumb_preview.columns,
            frames: playerConfig.request.thumb_preview.frames,
          }
        : null,
      owner: playerConfig.video.owner?.name || null,
      platform: "Vimeo",
      source: "player_config",
      pageUrl: window.location.href,
      pageTitle: document.title,
    };
  }

  // Priority 2: Look for Vimeo player iframes
  const iframe = document.querySelector(
    'iframe[src*="player.vimeo.com"], iframe[src*="vimeo.com"]'
  );
  if (iframe && iframe.src) {
    const videoId = iframe.src.match(/video\/(\d+)/)?.[1];
    if (videoId) {
      console.log("✅ Found Vimeo iframe embed:", videoId);

      // Try to extract thumbnail from page meta tags
      let thumbnail = null;
      const ogImage = document.querySelector('meta[property="og:image"]');
      if (ogImage) thumbnail = ogImage.content;

      return {
        id: videoId,
        title: iframe.title || `Vimeo Video ${videoId}`,
        url: `https://vimeo.com/${videoId}`,
        embedSrc: iframe.src,
        element: iframe,
        thumbnail: thumbnail,
        platform: "Vimeo",
        source: "iframe_embed",
        pageUrl: window.location.href,
        pageTitle: document.title,
      };
    }
  }

  // Priority 3: Look for Vimeo video elements or data attributes
  const vimeoElements = document.querySelectorAll(
    '[data-vimeo-id], [data-video-id*="vimeo"], .vimeo-player'
  );
  for (const element of vimeoElements) {
    const vimeoId = element.dataset.vimeoId || element.dataset.videoId;
    if (vimeoId && /^\d+$/.test(vimeoId)) {
      console.log("✅ Found Vimeo data attribute:", vimeoId);
      return {
        id: vimeoId,
        title:
          element.getAttribute("title") ||
          element.getAttribute("aria-label") ||
          `Vimeo Video ${vimeoId}`,
        url: `https://vimeo.com/${vimeoId}`,
        element: element,
        platform: "Vimeo",
        source: "data_attribute",
        pageUrl: window.location.href,
        pageTitle: document.title,
      };
    }
  }

  console.log("❌ No Vimeo embeds found");
  return null;
}

/**
 * Extract video info from Vimeo pages (for direct vimeo.com visits)
 * @returns {Object|null} Vimeo video info or null
 */
export function extractVimeoPageInfo() {
  const url = window.location.href;

  // Only run on actual Vimeo pages
  if (!url.includes("vimeo.com")) {
    return null;
  }

  console.log("🔍 Extracting Vimeo page info...");

  let videoInfo = {
    id: null,
    title: null,
    url: url,
    platform: "Vimeo",
    source: "vimeo_page",
    pageUrl: window.location.href,
    pageTitle: document.title,
  };

  // Priority 1: Use window.playerConfig if available
  if (window.playerConfig && window.playerConfig.video) {
    const playerConfig = window.playerConfig;
    videoInfo.id = String(playerConfig.video.id);
    videoInfo.title = playerConfig.video.title || "Vimeo Video";
    videoInfo.duration = playerConfig.video.duration;
    videoInfo.thumbnail =
      playerConfig.video.thumbnail_url ||
      playerConfig.request?.thumb_preview?.url;
    videoInfo.owner = playerConfig.video.owner?.name;
    videoInfo.source = "player_config";
    console.log("✅ Extracted from playerConfig:", videoInfo.id);
    return videoInfo;
  }

  // Priority 2: Extract from URL
  const videoId = url.match(/(?:video\/)?(\d+)/)?.[1];
  if (!videoId) {
    console.log("❌ No video ID found in URL");
    return null;
  }

  videoInfo.id = videoId;
  videoInfo.title =
    document.title.replace(" on Vimeo", "").trim() ||
    `Vimeo Video ${videoId}`;

  // Try to extract additional info from meta tags
  const ogTitle = document.querySelector('meta[property="og:title"]');
  if (ogTitle) videoInfo.title = ogTitle.content || videoInfo.title;

  const ogDescription = document.querySelector(
    'meta[property="og:description"]'
  );
  if (ogDescription) videoInfo.description = ogDescription.content;

  const ogImage = document.querySelector('meta[property="og:image"]');
  if (ogImage) videoInfo.thumbnail = ogImage.content;

  // Try to extract duration from video element
  const videoElement = document.querySelector("video");
  if (videoElement && videoElement.duration) {
    videoInfo.duration = Math.floor(videoElement.duration);
  }

  console.log("✅ Extracted from page:", videoInfo.id);
  return videoInfo;
}

/**
 * Check if current page is a Vimeo domain
 * @returns {boolean}
 */
export function isVimeoDomain() {
  return window.location.href.includes("vimeo.com");
}

/**
 * Extract enhanced Vimeo embed information with additional details
 * @param {Object} embedInfo - Basic embed info
 * @returns {Promise<Object>} Enhanced embed info
 */
export async function extractVimeoEmbedInfo(embedInfo) {
  if (!embedInfo || embedInfo.platform !== "Vimeo") {
    return embedInfo;
  }

  try {
    // Try to get additional info from Vimeo's oEmbed API
    const response = await fetch(
      `https://vimeo.com/api/oembed.json?url=https://vimeo.com/${embedInfo.id}`
    );
    
    if (response.ok) {
      const data = await response.json();
      return {
        ...embedInfo,
        title: data.title || embedInfo.title,
        description: data.description || embedInfo.description,
        thumbnail: data.thumbnail_url || embedInfo.thumbnail,
        duration: data.duration || embedInfo.duration,
        width: data.width,
        height: data.height,
        author_name: data.author_name,
        author_url: data.author_url,
      };
    }
  } catch (error) {
    console.warn("Failed to fetch Vimeo oEmbed info:", error);
  }

  return embedInfo;
}

/**
 * Lightweight util to attach a Download button to a given element (iframe/data element)
 * Idempotent via dataset flag. Sends standard download message to background.
 */
function attachVimeoButtonToElement(element, info) {
  if (!element || !info || !info.url) return;
  try {
    if (typeof globalThis !== 'undefined' && globalThis.__CLIENTCLUB_GATE_ALLOWED__ === false) return;
  } catch (_) {}
  if (element.dataset && element.dataset.skoolDlBtnAttached === 'true') return;
  try { element.dataset.skoolDlBtnAttached = 'true'; } catch (e) {}

  const container = document.createElement('div');
  container.setAttribute('data-skool-dl-btn', info.id || 'vimeo');
  container.setAttribute('data-clientclub-overlay', 'true');
  container.style.setProperty('position', 'absolute', 'important');
  container.style.setProperty('top', '8px', 'important');
  container.style.setProperty('right', '8px', 'important');
  container.style.setProperty('left', 'auto', 'important');
  container.style.setProperty('bottom', 'auto', 'important');
  container.style.setProperty('z-index', '2147483647', 'important');
  container.style.setProperty('pointer-events', 'none', 'important');
  container.style.setProperty('display', 'block', 'important');
  container.style.setProperty('width', 'max-content', 'important');

  const btn = document.createElement('button');
  btn.textContent = 'Download';
  btn.title = info.title || 'Download video';
  btn.style.setProperty('pointer-events', 'auto', 'important');
  btn.style.setProperty('position', 'relative', 'important');
  btn.style.setProperty('display', 'inline-block', 'important');
  btn.style.setProperty('margin', '0', 'important');
  btn.style.padding = '6px 10px';
  btn.style.border = 'none';
  btn.style.borderRadius = '6px';
  // Brand colors from CSS vars or fallback
  const cs = getComputedStyle(document.documentElement);
  const brandAccent = (cs.getPropertyValue('--brand-accent') || '').trim() || '#FA402B';
  const brandAccentHover = (cs.getPropertyValue('--brand-accent-hover') || '').trim() || '#EE5F65';
  btn.style.background = brandAccent;
  btn.style.color = '#fff';
  btn.style.fontSize = '12px';
  btn.style.setProperty('white-space', 'nowrap', 'important');
  btn.style.cursor = 'pointer';
  btn.style.boxShadow = '0 2px 6px rgba(0,0,0,0.3)';
  btn.style.backdropFilter = 'blur(2px)';

  btn.addEventListener('mouseenter', () => { btn.style.background = brandAccentHover; });
  btn.addEventListener('mouseleave', () => { btn.style.background = brandAccent; });
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      // Prefer the robust embed-aware flow used by the popup:
      // 1) Ask background to find the Vimeo embed and extract info with referer
      // 2) If found, download with that videoInfo; else fall back to URL-only
      chrome.runtime.sendMessage({ action: 'findVimeoEmbed' }, (response) => {
        if (chrome.runtime.lastError) {
          console.warn('⚠️ findVimeoEmbed failed, falling back:', chrome.runtime.lastError.message);
          chrome.runtime.sendMessage({ action: 'downloadVideo', url: info.url });
          return;
        }

        if (response && response.success && (response.videoInfo || response.embedInfo)) {
          const url = response.embedInfo?.iframeSrc || info.url;
          chrome.runtime.sendMessage({
            action: 'downloadVideo',
            url,
            videoInfo: response.videoInfo || undefined,
            embedInfo: response.embedInfo || undefined,
          });
        } else {
          chrome.runtime.sendMessage({ action: 'downloadVideo', url: info.url });
        }
      });
    } catch (err) {
      console.error('❌ Failed to trigger Vimeo download:', err);
    }
  });

  container.appendChild(btn);

  const parent = element.parentElement;
  if (!parent) return;
  const computed = window.getComputedStyle(parent);
  if (computed.position === 'static') parent.style.position = 'relative';

  if (!element.id) {
    try { element.id = 'skool-vimeo-el-' + Math.random().toString(36).slice(2, 9); } catch (e) {}
  }
  const existing = parent.querySelector(`div[data-skool-dl-btn][data-for-element-id="${element.id}"]`);
  if (!existing) {
    container.setAttribute('data-for-element-id', element.id);
    parent.appendChild(container);
  }
}

/**
 * Attach buttons to all detected Vimeo embeds on the page. Safe to call multiple times.
 */
function attachVimeoDownloadButtons() {
  try {
    // Collect iframes first
    document.querySelectorAll('iframe[src*="player.vimeo.com"], iframe[src*="vimeo.com"]').forEach((iframe) => {
      const id = iframe.src.match(/video\/(\d+)/)?.[1];
      if (id) {
        const info = {
          id,
          title: iframe.title || `Vimeo Video ${id}`,
          url: `https://vimeo.com/${id}`,
          element: iframe,
          platform: 'Vimeo',
          source: 'iframe_embed',
        };
        attachVimeoButtonToElement(iframe, info);
      }
    });

    // Data attributes
    document.querySelectorAll('[data-vimeo-id], [data-video-id*="vimeo"], .vimeo-player').forEach((el) => {
      const vimeoId = el.dataset.vimeoId || el.dataset.videoId;
      if (vimeoId && /^\d+$/.test(vimeoId)) {
        const info = {
          id: String(vimeoId),
          title: el.getAttribute('title') || el.getAttribute('aria-label') || `Vimeo Video ${vimeoId}`,
          url: `https://vimeo.com/${vimeoId}`,
          element: el,
          platform: 'Vimeo',
          source: 'data_attribute',
        };
        attachVimeoButtonToElement(el, info);
      }
    });
  } catch (e) {
    console.warn('⚠️ Failed to attach Vimeo buttons:', e);
  }
}

// Auto-init for dynamic pages
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  try {
    if (!window.__vimeoButtonsObserverAttached) {
      window.__vimeoButtonsObserverAttached = true;
      const init = () => { try { attachVimeoDownloadButtons(); } catch (e) {} };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
      else setTimeout(init, 300);

      const obs = new MutationObserver((mutations) => {
        let shouldAttach = false;
        for (const m of mutations) {
          if (m.type === 'childList' && m.addedNodes.length) {
            for (const node of m.addedNodes) {
              if (node.nodeType === Node.ELEMENT_NODE) {
                const el = node;
                if (
                  el.matches?.('iframe[src*="player.vimeo.com"], iframe[src*="vimeo.com"], [data-vimeo-id], [data-video-id*="vimeo"], .vimeo-player') ||
                  el.querySelector?.('iframe[src*="player.vimeo.com"], iframe[src*="vimeo.com"], [data-vimeo-id], [data-video-id*="vimeo"], .vimeo-player')
                ) { shouldAttach = true; break; }
              }
            }
          }
          if (shouldAttach) break;
        }
        if (shouldAttach) setTimeout(() => { try { attachVimeoDownloadButtons(); } catch (e) {} }, 200);
      });
      try { obs.observe(document.body, { childList: true, subtree: true }); } catch (e) {
        document.addEventListener('DOMContentLoaded', () => { try { obs.observe(document.body, { childList: true, subtree: true }); } catch (_) {} }, { once: true });
      }
    }
  } catch (e) {}
}
