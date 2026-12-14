/**
 * Wistia Video Detector
 * 
 * Detects and extracts Wistia video information from:
 * - Iframe embeds
 * - Source elements
 * - Data attributes
 * - Wistia-specific elements
 */

/**
 * Extract Wistia video ID from various sources
 * @returns {string|null} Wistia video ID or null
 */
export function findWistiaVideoId() {
  const currentUrl = window.location.href;

  // Method 1: Check if this is a direct Wistia URL
  if (currentUrl.includes("wistia.com") || currentUrl.includes("wistia.net")) {
    const match = currentUrl.match(/(?:medias|embed)\/([a-z0-9]{10})/);
    if (match && match[1]) {
      console.log("✅ Found Wistia video ID from URL:", match[1]);
      return match[1];
    }
  }

  // Method 2: Check for Wistia iframe embeds
  const iframes = document.querySelectorAll('iframe[src*="wistia"]');
  for (const iframe of iframes) {
    const src = iframe.src;
    const match = src.match(
      /(?:embed\/(?:iframe|medias)\/|wmediaid=)([a-z0-9]{10})/
    );
    if (match && match[1]) {
      console.log("✅ Found Wistia video ID from iframe:", match[1]);
      return match[1];
    }
  }

  // Method 3: Check for source elements
  const sourceElements = document.querySelectorAll(
    'source[src*="wistia"], source[src*="fast.wistia"]'
  );
  for (const source of sourceElements) {
    const src = source.src;
    const match = src.match(
      /(?:https?:\/\/)?(?:fast\.)?wistia\.(?:net|com)\/embed\/medias\/([a-z0-9]{10})/
    );
    if (match && match[1]) {
      console.log("✅ Found Wistia video ID from source element:", match[1]);
      return match[1];
    }
  }

  // Method 4: Check for data attributes
  const wistiaElements = document.querySelectorAll(
    '[data-wistia-id], [data-wistia-video-id], .wistia_embed'
  );
  for (const element of wistiaElements) {
    const wistiaId = 
      element.getAttribute("data-wistia-id") ||
      element.getAttribute("data-wistia-video-id") ||
      element.className.match(/wistia_async_([a-z0-9]{10})/)?.[1];
    
    if (wistiaId && wistiaId.length === 10) {
      console.log("✅ Found Wistia video ID from data attribute:", wistiaId);
      return wistiaId;
    }
  }

  // Method 5: Check script content
  const scripts = document.querySelectorAll("script");
  for (const script of scripts) {
    const content = script.textContent || script.innerHTML;
    if (content && content.includes("wistia")) {
      const match = content.match(/(?:wistia\.com|wistia\.net).*?([a-z0-9]{10})/);
      if (match && match[1]) {
        console.log("✅ Found Wistia video ID from script:", match[1]);
        return match[1];
      }
    }
  }

  console.log("❌ No Wistia video ID found");
  return null;
}

/**
 * Find Wistia embed on the page
 * @returns {Object|null} Wistia video information or null if not found
 */
export function findWistiaEmbed() {
  console.log("🔍 Searching for Wistia embeds...");

  const videoId = findWistiaVideoId();
  if (!videoId) {
    return null;
  }

  // Try to find the associated element
  let element = null;
  let source = "unknown";

  // Check for iframe first
  const iframe = document.querySelector(`iframe[src*="${videoId}"]`);
  if (iframe) {
    element = iframe;
    source = "iframe_embed";
  } else {
    // Check for other elements with the video ID
    const dataElement = document.querySelector(
      `[data-wistia-id="${videoId}"], [data-wistia-video-id="${videoId}"], .wistia_async_${videoId}`
    );
    if (dataElement) {
      element = dataElement;
      source = "data_attribute";
    } else {
      // Check for source elements
      const sourceElement = document.querySelector(`source[src*="${videoId}"]`);
      if (sourceElement) {
        element = sourceElement;
        source = "source_element";
      }
    }
  }

  // Extract additional info
  let title = `Wistia Video ${videoId}`;
  let thumbnail = null;

  if (element) {
    title = element.title || 
            element.getAttribute("aria-label") ||
            element.getAttribute("data-wistia-title") ||
            title;
  }

  // Try to construct thumbnail URL
  thumbnail = `https://embed-ssl.wistia.com/deliveries/${videoId.slice(0, 3)}/${videoId.slice(3, 6)}/${videoId.slice(6, 10)}/thumbnail.jpg`;

  console.log("✅ Found Wistia embed:", videoId);
  return {
    id: videoId,
    title: title,
    url: `https://wistia.com/medias/${videoId}`,
    embedUrl: `https://fast.wistia.net/embed/iframe/${videoId}`,
    element: element,
    platform: "Wistia",
    source: source,
    pageUrl: window.location.href,
    pageTitle: document.title,
    thumbnail: thumbnail,
  };
}

/**
 * Check if current page is a Wistia domain
 * @returns {boolean}
 */
export function isWistiaDomain() {
  return window.location.href.includes("wistia.com") || 
         window.location.href.includes("wistia.net");
}

/**
 * Attach a Download button to a Wistia element (iframe/data/source)
 */
function attachWistiaButtonToElement(element, info) {
  if (!element || !info || !info.url) return;
  try {
    if (typeof globalThis !== 'undefined' && globalThis.__CLIENTCLUB_GATE_ALLOWED__ === false) return;
  } catch (_) {}

  // Find a stable wrapper to anchor the overlay (prevents duplicates across different selectors)
  const root = (element.closest && element.closest('.w-video-wrapper, .wistia_embed, [data-wistia-id], [data-wistia-video-id]'))
    || element.parentElement
    || document.body;

  // Global de-dupe within the wrapper
  try {
    if (root.querySelector('[data-skool-dl-btn]')) return;
  } catch (_) {}

  // Mark both the element and the wrapper to avoid re-attachment
  try { element.dataset.skoolDlBtnAttached = 'true'; } catch (_) {}
  try { root.dataset.skoolDlBtnAttached = 'true'; } catch (_) {}

  const container = document.createElement('div');
  container.setAttribute('data-skool-dl-btn', info.id || 'wistia');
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
      // Send only the URL; handler will extract full info
      chrome.runtime.sendMessage({
        action: 'downloadVideo',
        url: info.url,
        videoInfo: {
          ...info,
          platform: 'Wistia',
          pageUrl: window.location.href,
          referer: window.location.href,
        },
      });
    } catch (err) {
      console.error('❌ Failed to trigger Wistia download:', err);
    }
  });

  container.appendChild(btn);

  const containerParent = root;
  if (!containerParent) return;
  const computed = window.getComputedStyle(containerParent);
  if (computed.position === 'static') containerParent.style.position = 'relative';

  if (!element.id) { try { element.id = 'skool-wistia-el-' + Math.random().toString(36).slice(2,9); } catch (e) {} }
  const existing = containerParent.querySelector('div[data-skool-dl-btn]');
  if (!existing) {
    try { container.setAttribute('data-for-element-id', element.id); } catch (_) {}
    containerParent.appendChild(container);
  }
}

/**
 * Attach buttons to all detected Wistia embeds on the page.
 */
function attachWistiaDownloadButtons() {
  try {
    // Iframes
    document.querySelectorAll('iframe[src*="wistia"]').forEach((iframe) => {
      const match = iframe.src.match(/(?:embed\/(?:iframe|medias)\/|wmediaid=)([a-z0-9]{10})/);
      const id = match?.[1];
      if (id) {
        const info = {
          id,
          title: iframe.title || `Wistia Video ${id}`,
          url: `https://wistia.com/medias/${id}`,
          element: iframe,
          platform: 'Wistia',
          source: 'iframe_embed',
        };
        attachWistiaButtonToElement(iframe, info);
      }
    });

    // Data attributes
    document.querySelectorAll('[data-wistia-id], [data-wistia-video-id], .wistia_embed').forEach((el) => {
      const wistiaId = el.getAttribute('data-wistia-id') || el.getAttribute('data-wistia-video-id') || el.className.match(/wistia_async_([a-z0-9]{10})/)?.[1];
      if (wistiaId && wistiaId.length === 10) {
        const info = {
          id: wistiaId,
          title: el.getAttribute('title') || el.getAttribute('aria-label') || `Wistia Video ${wistiaId}`,
          url: `https://wistia.com/medias/${wistiaId}`,
          element: el,
          platform: 'Wistia',
          source: 'data_attribute',
        };
        attachWistiaButtonToElement(el, info);
      }
    });

    // Inline video wrappers used by Kajabi/Wistia smart player
    const wrappers = new Set([
      ...document.querySelectorAll('.w-video-wrapper.w-css-reset'),
      ...document.querySelectorAll('.w-video-wrapper')
    ]);
    wrappers.forEach((wrapper) => {
      const videoEl = wrapper.querySelector('video');
      if (!videoEl) return;

      // Avoid duplicate buttons if one is already attached
      if (videoEl.dataset && videoEl.dataset.skoolDlBtnAttached === 'true') return;

      // Attempt to extract Wistia ID from nested source elements
      let wistiaId = null;
      const sourceEl = wrapper.querySelector('source[src*="wistia.com/embed/medias/"]');
      if (sourceEl?.src) {
        const match = sourceEl.src.match(/medias\/([a-z0-9]{10})/i);
        if (match) wistiaId = match[1];
      }

      // Fallback: try to parse from video element sources
      if (!wistiaId) {
        const candidateSrc = videoEl.getAttribute('src') || videoEl.currentSrc || '';
        const match = candidateSrc.match(/medias\/([a-z0-9]{10})/i);
        if (match) wistiaId = match[1];
      }

      // Use global detector as final fallback
      if (!wistiaId) {
        try {
          wistiaId = findWistiaVideoId();
        } catch (_) {}
      }

      const downloadUrl = wistiaId
        ? `https://wistia.com/medias/${wistiaId}`
        : (sourceEl?.src || videoEl.currentSrc || videoEl.src || window.location.href);

      const info = {
        id: wistiaId || (videoEl.id || 'wistia'),
        title:
          videoEl.getAttribute('aria-label') ||
          videoEl.getAttribute('title') ||
          wrapper.getAttribute('data-title') ||
          (wistiaId ? `Wistia Video ${wistiaId}` : 'Wistia Video'),
        url: downloadUrl,
        element: videoEl,
        platform: 'Wistia',
        source: 'kajabi_inline_video',
      };

      try { console.log('🟠 Attaching Wistia button (Kajabi wrapper) to', info.id, info.url); } catch (_) {}
      attachWistiaButtonToElement(videoEl, info);
    });

    // Fallback: attach to inline videos that likely block downloads (e.g., controlslist="nodownload" or blob: sources)
    document.querySelectorAll('video[controlslist*="nodownload"], video[src^="blob:"]').forEach((videoEl) => {
      try {
        if (videoEl.dataset && videoEl.dataset.skoolDlBtnAttached === 'true') return;

        // Prefer nearest wrapper for placement
        const wrapper = videoEl.closest('.w-video-wrapper') || videoEl.parentElement;
        if (!wrapper) return;

        let wistiaId = null;
        const sourceEl = wrapper.querySelector('source[src*="wistia.com/embed/medias/"]') || videoEl.querySelector('source[src*="wistia.com/embed/medias/"]');
        if (sourceEl?.src) {
          const match = sourceEl.src.match(/medias\/([a-z0-9]{10})/i);
          if (match) wistiaId = match[1];
        }

        const candidateSrc = videoEl.getAttribute('src') || videoEl.currentSrc || '';
        if (!wistiaId) {
          const m2 = candidateSrc.match(/medias\/([a-z0-9]{10})/i);
          if (m2) wistiaId = m2[1];
        }

        const downloadUrl = wistiaId
          ? `https://wistia.com/medias/${wistiaId}`
          : (sourceEl?.src || videoEl.currentSrc || videoEl.src || window.location.href);

        const info = {
          id: wistiaId || (videoEl.id || 'wistia'),
          title:
            videoEl.getAttribute('aria-label') ||
            videoEl.getAttribute('title') ||
            wrapper.getAttribute('data-title') ||
            (wistiaId ? `Wistia Video ${wistiaId}` : 'Wistia Video'),
          url: downloadUrl,
          element: videoEl,
          platform: 'Wistia',
          source: 'kajabi_inline_video_fallback',
        };

        try { console.log('🟠 Attaching Wistia button (fallback) to', info.id, info.url); } catch (_) {}
        attachWistiaButtonToElement(videoEl, info);
      } catch (_) {}
    });
  } catch (e) {
    console.warn('⚠️ Failed to attach Wistia buttons:', e);
  }
}

// Auto-init
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  try {
    if (!window.__wistiaButtonsObserverAttached) {
      window.__wistiaButtonsObserverAttached = true;
      const init = () => { try { attachWistiaDownloadButtons(); } catch (e) {} };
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
                  el.matches?.('iframe[src*="wistia"], [data-wistia-id], [data-wistia-video-id], .wistia_embed') ||
                  el.querySelector?.('iframe[src*="wistia"], [data-wistia-id], [data-wistia-video-id], .wistia_embed')
                ) { shouldAttach = true; break; }
              }
            }
          }
          if (shouldAttach) break;
        }
        if (shouldAttach) setTimeout(() => { try { attachWistiaDownloadButtons(); } catch (e) {} }, 200);
      });
      try { obs.observe(document.body, { childList: true, subtree: true }); } catch (e) {
        document.addEventListener('DOMContentLoaded', () => { try { obs.observe(document.body, { childList: true, subtree: true }); } catch (_) {} }, { once: true });
      }
    }
  } catch (e) {}
}

