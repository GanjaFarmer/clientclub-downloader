/**
 * YouTube Video Detector
 * 
 * Detects and extracts YouTube video information from:
 * - Iframe embeds
 * - Direct links
 * - Script content
 * - Direct YouTube page visits
 */

/**
 * Extract YouTube video ID from various URL formats
 * @param {string} url - URL to extract ID from
 * @returns {string|null} YouTube video ID or null
 */
function extractYouTubeId(url) {
  const patterns = [
    /(?:youtube\.com\/watch\?v=)([a-zA-Z0-9_-]{11})/,
    /(?:youtu\.be\/)([a-zA-Z0-9_-]{11})/,
    /(?:youtube\.com\/embed\/)([a-zA-Z0-9_-]{11})/,
    /(?:youtube-nocookie\.com\/embed\/)([a-zA-Z0-9_-]{11})/,
  ];

  for (const pattern of patterns) {
    const match = url.match(pattern);
    if (match && match[1]) {
      return match[1];
    }
  }

  return null;
}

/**
 * Find YouTube embed on the page
 * @returns {Object|null} YouTube video information or null if not found
 */
export function findYouTubeEmbed() {
  console.log("🔍 Searching for YouTube embeds...");

  // Priority 1: Look for YouTube iframe embeds
  const iframe = document.querySelector(
    'iframe[src*="youtube.com/embed"], iframe[src*="youtube-nocookie.com/embed"], iframe[src*="youtu.be"]'
  );
  if (iframe && iframe.src) {
    const videoId = extractYouTubeId(iframe.src);
    if (videoId) {
      console.log("✅ Found YouTube iframe embed:", videoId);

      // Try to extract thumbnail from iframe or page
      let thumbnail = null;
      const ogImage = document.querySelector('meta[property="og:image"]');
      if (ogImage && ogImage.content.includes("youtube")) {
        thumbnail = ogImage.content;
      } else {
        // Use standard YouTube thumbnail URL
        thumbnail = `https://img.youtube.com/vi/${videoId}/maxresdefault.jpg`;
      }

      return {
        id: videoId,
        title: iframe.title || `YouTube Video ${videoId}`,
        url: `https://www.youtube.com/watch?v=${videoId}`,
        iframeSrc: iframe.src,
        element: iframe,
        platform: "YouTube",
        source: "iframe_embed",
        pageUrl: window.location.href,
        pageTitle: document.title,
        thumbnail: thumbnail,
      };
    }
  }

  // Priority 2: Look for YouTube links
  const youtubeLink = document.querySelector(
    'a[href*="youtube.com/watch"], a[href*="youtu.be/"]'
  );
  if (youtubeLink && youtubeLink.href) {
    const videoId = extractYouTubeId(youtubeLink.href);
    if (videoId) {
      console.log("✅ Found YouTube link:", videoId);
      return {
        id: videoId,
        title: youtubeLink.textContent.trim() || 
               youtubeLink.getAttribute("aria-label") ||
               `YouTube Video ${videoId}`,
        url: youtubeLink.href,
        element: youtubeLink,
        platform: "YouTube",
        source: "link",
        pageUrl: window.location.href,
        pageTitle: document.title,
        thumbnail: `https://img.youtube.com/vi/${videoId}/maxresdefault.jpg`,
      };
    }
  }

  // Priority 3: Look for YouTube URLs in script tags
  const scripts = document.querySelectorAll("script");
  for (const script of scripts) {
    const content = script.textContent || script.innerHTML;
    if (content.includes("youtube.com") || content.includes("youtu.be")) {
      const match = content.match(
        /(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/
      );
      if (match && match[1]) {
        const videoId = match[1];
        console.log("✅ Found YouTube in script:", videoId);
        return {
          id: videoId,
          title: `YouTube Video ${videoId}`,
          url: `https://www.youtube.com/watch?v=${videoId}`,
          platform: "YouTube",
          source: "script",
          pageUrl: window.location.href,
          pageTitle: document.title,
          thumbnail: `https://img.youtube.com/vi/${videoId}/maxresdefault.jpg`,
        };
      }
    }
  }

  console.log("❌ No YouTube embeds found");
  return null;
}

/**
 * Extract video info from YouTube pages (for direct youtube.com visits)
 * @returns {Object|null} YouTube video info or null
 */
export function extractYouTubePageInfo() {
  if (!window.location.href.includes("youtube.com/watch")) {
    return null;
  }

  const videoId = extractYouTubeId(window.location.href);
  if (videoId) {
    console.log("✅ Found YouTube page:", videoId);
    return {
      id: videoId,
      title: document.title.replace(" - YouTube", "").trim() || `YouTube Video ${videoId}`,
      url: window.location.href,
      platform: "YouTube",
      source: "youtube_page",
      pageUrl: window.location.href,
      pageTitle: document.title,
      thumbnail: `https://img.youtube.com/vi/${videoId}/maxresdefault.jpg`,
    };
  }

  return null;
}

/**
 * Check if current page is a YouTube domain
 * @returns {boolean}
 */
export function isYouTubeDomain() {
  return window.location.href.includes("youtube.com");
}

/**
 * Attach a non-intrusive Download button to YouTube embeds/links.
 * Background YouTube handler shows informational flow (no actual download).
 */
function attachYouTubeButtonToElement(element, info) {
  if (!element || !info || !info.url) return;
  try {
    if (typeof globalThis !== 'undefined' && globalThis.__CLIENTCLUB_GATE_ALLOWED__ === false) return;
  } catch (_) {}
  if (element.dataset && element.dataset.skoolDlBtnAttached === 'true') return;
  try { element.dataset.skoolDlBtnAttached = 'true'; } catch (e) {}

  const container = document.createElement('div');
  container.setAttribute('data-skool-dl-btn', info.id || 'youtube');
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
  btn.title = info.title || 'YouTube video';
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
      // Send URL with explicit YouTube platform hint so background routes correctly
      chrome.runtime.sendMessage({
        action: 'downloadVideo',
        url: info.url,
        videoInfo: {
          platform: 'YouTube',
          title: info.title || document.title || 'YouTube Video',
          id: info.id || undefined,
          pageUrl: window.location.href,
        }
      });
    } catch (err) {
      console.error('❌ Failed to handle YouTube click:', err);
    }
  });

  container.appendChild(btn);

  const parent = element.parentElement;
  if (!parent) return;
  const computed = window.getComputedStyle(parent);
  if (computed.position === 'static') parent.style.position = 'relative';

  if (!element.id) { try { element.id = 'skool-youtube-el-' + Math.random().toString(36).slice(2,9); } catch (e) {} }
  const existing = parent.querySelector(`div[data-skool-dl-btn][data-for-element-id="${element.id}"]`);
  if (!existing) { container.setAttribute('data-for-element-id', element.id); parent.appendChild(container); }
}

/**
 * Attach buttons to all detected YouTube embeds/links on the page.
 */
function attachYouTubeDownloadButtons() {
  try {
    // Iframes
    document.querySelectorAll('iframe[src*="youtube.com/embed"], iframe[src*="youtube-nocookie.com/embed"], iframe[src*="youtu.be"]').forEach((iframe) => {
      const id = (function(u){
        try { return (u && (u.match(/(?:youtube\.com\/watch\?v=)([a-zA-Z0-9_-]{11})/)||u.match(/(?:youtu\.be\/)([a-zA-Z0-9_-]{11})/)||u.match(/(?:youtube\.com\/embed\/)([a-zA-Z0-9_-]{11})/)||u.match(/(?:youtube-nocookie\.com\/embed\/)([a-zA-Z0-9_-]{11})/))||[])[1]||null; } catch(e){ return null; }
      })(iframe.src);
      if (id) {
        const info = {
          id,
          title: iframe.title || `YouTube Video ${id}`,
          url: `https://www.youtube.com/watch?v=${id}`,
          element: iframe,
          platform: 'YouTube',
          source: 'iframe_embed',
        };
        attachYouTubeButtonToElement(iframe, info);
      }
    });

    // Links
    document.querySelectorAll('a[href*="youtube.com/watch"], a[href*="youtu.be/"]').forEach((link) => {
      const id = (function(u){
        try { return (u && (u.match(/(?:youtube\.com\/watch\?v=)([a-zA-Z0-9_-]{11})/)||u.match(/(?:youtu\.be\/)([a-zA-Z0-9_-]{11})/)))?.[1]||null; } catch(e){ return null; }
      })(link.href);
      if (id) {
        const info = {
          id,
          title: link.textContent.trim() || link.getAttribute('aria-label') || `YouTube Video ${id}`,
          url: link.href,
          element: link,
          platform: 'YouTube',
          source: 'link',
        };
        attachYouTubeButtonToElement(link, info);
      }
    });
  } catch (e) {
    console.warn('⚠️ Failed to attach YouTube buttons:', e);
  }
}

// Auto-init
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  try {
    if (!window.__youtubeButtonsObserverAttached) {
      window.__youtubeButtonsObserverAttached = true;
      const init = () => { try { attachYouTubeDownloadButtons(); } catch (e) {} };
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
                  el.matches?.('iframe[src*="youtube.com/embed"], iframe[src*="youtube-nocookie.com/embed"], iframe[src*="youtu.be"], a[href*="youtube.com/watch"], a[href*="youtu.be/"]') ||
                  el.querySelector?.('iframe[src*="youtube.com/embed"], iframe[src*="youtube-nocookie.com/embed"], iframe[src*="youtu.be"], a[href*="youtube.com/watch"], a[href*="youtu.be/"]')
                ) { shouldAttach = true; break; }
              }
            }
          }
          if (shouldAttach) break;
        }
        if (shouldAttach) setTimeout(() => { try { attachYouTubeDownloadButtons(); } catch (e) {} }, 200);
      });
      try { obs.observe(document.body, { childList: true, subtree: true }); } catch (e) {
        document.addEventListener('DOMContentLoaded', () => { try { obs.observe(document.body, { childList: true, subtree: true }); } catch (_) {} }, { once: true });
      }
    }
  } catch (e) {}
}
