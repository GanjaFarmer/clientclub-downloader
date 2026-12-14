/**
 * Loom Video Detector
 * 
 * Detects and extracts Loom video information from various sources:
 * - Iframe embeds
 * - Video elements with data attributes
 * - Video elements with Loom classes/IDs
 * - Direct links
 * - Script tags
 */

/**
 * Find the primary Loom embed on the page
 * @returns {Object|null} Loom video information or null if not found
 */
export function findLoomEmbed() {
  console.log("🔍 Searching for Loom embeds...");

  // Priority 1: Look for Loom iframes (most reliable for embeds)
  const iframe = document.querySelector(
    'iframe[src*="loom.com/embed"], iframe[src*="loom.com/share"]'
  );
  if (iframe && iframe.src) {
    const videoId = iframe.src.match(/(?:embed|share)\/([a-f0-9]{32})/)?.[1];
    if (videoId) {
      console.log("✅ Found Loom iframe embed:", videoId);

      // Find Loom thumbnail by checking all script tags (most reliable method)
      let thumbnail = null;

      console.log(
        "🔍 Searching for Loom thumbnail in scripts for video ID:",
        videoId
      );

      const scripts = document.querySelectorAll("script");
      for (const script of scripts) {
        const content = script.textContent || script.innerHTML;
        if (content) {
          // Look for any Loom thumbnail URLs in script content
          const thumbnailRegex =
            /https?:\/\/[^"'\s]*loom[^"'\s]*thumbnail[^"'\s]*\.(gif|jpg|jpeg|png|webp)/gi;
          const thumbnailMatches = content.match(thumbnailRegex);
          if (thumbnailMatches && thumbnailMatches.length > 0) {
            // Prefer thumbnail with our video ID, otherwise use first found
            const matchWithVideoId = thumbnailMatches.find((url) =>
              url.includes(videoId)
            );
            thumbnail = matchWithVideoId || thumbnailMatches[0];
            console.log("✅ Found Loom thumbnail in script:", thumbnail);
            break;
          }

          // Also check for any Loom CDN URLs that might be images
          const cdnRegex =
            /https?:\/\/cdn\.loom\.com\/[^"'\s]+\.(gif|jpg|jpeg|png|webp)/gi;
          const cdnMatches = content.match(cdnRegex);
          if (cdnMatches && cdnMatches.length > 0) {
            const matchWithVideoId = cdnMatches.find((url) =>
              url.includes(videoId)
            );
            thumbnail = matchWithVideoId || cdnMatches[0];
            console.log("✅ Found Loom CDN image in script:", thumbnail);
            break;
          }

          // Check for video ID in content that might have associated thumbnails
          if (content.includes(videoId) && content.includes("loom.com")) {
            // Extract any image URLs from this script
            const imageRegex =
              /https?:\/\/[^"'\s]*\.(gif|jpg|jpeg|png|webp)/gi;
            const imageMatches = content.match(imageRegex);
            if (imageMatches) {
              const loomImage = imageMatches.find((url) =>
                url.includes("loom.com")
              );
              if (loomImage) {
                thumbnail = loomImage;
                console.log(
                  "✅ Found Loom image URL in script with video ID:",
                  thumbnail
                );
                break;
              }
            }
          }
        }
      }

      // Fallback: Look for images in DOM
      if (!thumbnail) {
        const allImages = document.querySelectorAll("img");
        for (const img of allImages) {
          if (
            img.src &&
            img.src.includes("loom.com") &&
            img.src.includes(videoId)
          ) {
            thumbnail = img.src;
            console.log(
              "✅ Found Loom thumbnail in DOM fallback:",
              thumbnail
            );
            break;
          }
        }
      }

      console.log("🔍 Loom iframe detection result:", {
        videoId,
        thumbnail: thumbnail
          ? thumbnail.substring(0, 80) + "..."
          : "not found",
      });

      return {
        id: videoId,
        title:
          iframe.title ||
          iframe.getAttribute("aria-label") ||
          `Loom Video ${videoId}`,
        url: `https://www.loom.com/share/${videoId}`,
        embedSrc: iframe.src,
        element: iframe,
        platform: "Loom",
        source: "iframe_embed",
        pageUrl: window.location.href,
        pageTitle: document.title,
        thumbnail: thumbnail,
      };
    }
  }

  // Priority 2: Look for video elements with Loom data attributes
  const videoElement = document.querySelector("video[data-loom-video-id]");
  if (videoElement) {
    const videoId = videoElement.getAttribute("data-loom-video-id");
    if (videoId && videoId.length === 32) {
      console.log("✅ Found Loom video element:", videoId);
      return {
        id: videoId,
        title:
          videoElement.getAttribute("title") ||
          videoElement.getAttribute("aria-label") ||
          `Loom Video ${videoId}`,
        url: `https://www.loom.com/share/${videoId}`,
        element: videoElement,
        platform: "Loom",
        source: "video_element",
        pageUrl: window.location.href,
        pageTitle: document.title,
        thumbnail: videoElement.poster || null,
      };
    }
  }

  // Priority 3: Look for video elements with Loom-related classes or IDs
  const loomVideoElements = document.querySelectorAll(
    'video[id*="Loom"], video[class*="loom"], video[class*="Loom"]'
  );
  for (const video of loomVideoElements) {
    const src = video.src || video.getAttribute("src");
    if (src && src.includes("loom.com")) {
      const videoId = src.match(/([a-f0-9]{32})/)?.[1];
      if (videoId) {
        console.log("✅ Found Loom video by class/ID:", videoId);
        return {
          id: videoId,
          title:
            video.getAttribute("title") ||
            video.getAttribute("aria-label") ||
            `Loom Video ${videoId}`,
          url: `https://www.loom.com/share/${videoId}`,
          element: video,
          platform: "Loom",
          source: "video_src",
          pageUrl: window.location.href,
          pageTitle: document.title,
          thumbnail: video.poster || null,
        };
      }
    }
  }

  // Priority 4: Look for Loom links
  const loomLink = document.querySelector('a[href*="loom.com/share/"]');
  if (loomLink && loomLink.href) {
    const videoId = loomLink.href.match(
      /loom\.com\/share\/([a-f0-9]{32})/
    )?.[1];
    if (videoId) {
      console.log("✅ Found Loom link:", videoId);
      return {
        id: videoId,
        title:
          loomLink.textContent.trim() ||
          loomLink.getAttribute("aria-label") ||
          `Loom Video ${videoId}`,
        url: loomLink.href,
        element: loomLink,
        platform: "Loom",
        source: "link",
        pageUrl: window.location.href,
        pageTitle: document.title,
      };
    }
  }

  // Priority 5: Look for Loom embeds in script tags
  const scripts = document.querySelectorAll("script");
  for (const script of scripts) {
    const content = script.textContent || script.innerHTML;
    if (content.includes("loom.com")) {
      const match = content.match(
        /loom\.com\/(?:embed|share)\/([a-f0-9]{32})/
      );
      if (match && match[1]) {
        const videoId = match[1];
        console.log("✅ Found Loom in script:", videoId);
        return {
          id: videoId,
          title: `Loom Video ${videoId}`,
          url: `https://www.loom.com/share/${videoId}`,
          platform: "Loom",
          source: "script",
          pageUrl: window.location.href,
          pageTitle: document.title,
        };
      }
    }
  }

  console.log("❌ No Loom embeds found");
  return null;
}

/**
 * Finds all Loom embeds on the page
 * @returns {Array} Array of all Loom embeds found
 */
export function findAllLoomEmbeds() {
  const allEmbeds = [];
  const foundIds = new Set();

  // Check all iframe embeds
  document
    .querySelectorAll(
      'iframe[src*="loom.com/embed"], iframe[src*="loom.com/share"]'
    )
    .forEach((iframe) => {
      const videoId = iframe.src.match(
        /(?:embed|share)\/([a-f0-9]{32})/
      )?.[1];
      if (videoId && !foundIds.has(videoId)) {
        allEmbeds.push({
          id: videoId,
          title:
            iframe.title ||
            iframe.getAttribute("aria-label") ||
            `Loom Video ${videoId}`,
          url: `https://www.loom.com/share/${videoId}`,
          embedSrc: iframe.src,
          element: iframe,
          platform: "Loom",
          source: "iframe_embed",
          pageUrl: window.location.href,
          pageTitle: document.title,
        });
        foundIds.add(videoId);
      }
    });

  // Check video elements with data attributes
  document.querySelectorAll("video[data-loom-video-id]").forEach((video) => {
    const videoId = video.getAttribute("data-loom-video-id");
    if (videoId && videoId.length === 32 && !foundIds.has(videoId)) {
      allEmbeds.push({
        id: videoId,
        title:
          video.getAttribute("title") ||
          video.getAttribute("aria-label") ||
          `Loom Video ${videoId}`,
        url: `https://www.loom.com/share/${videoId}`,
        element: video,
        platform: "Loom",
        source: "video_element",
        pageUrl: window.location.href,
        pageTitle: document.title,
        thumbnail: video.poster || null,
      });
      foundIds.add(videoId);
    }
  });

  // Check links
  document.querySelectorAll('a[href*="loom.com/share/"]').forEach((link) => {
    const videoId = link.href.match(/loom\.com\/share\/([a-f0-9]{32})/)?.[1];
    if (videoId && !foundIds.has(videoId)) {
      allEmbeds.push({
        id: videoId,
        title:
          link.textContent.trim() ||
          link.getAttribute("aria-label") ||
          `Loom Video ${videoId}`,
        url: link.href,
        element: link,
        platform: "Loom",
        source: "link",
        pageUrl: window.location.href,
        pageTitle: document.title,
      });
      foundIds.add(videoId);
    }
  });

  console.log(`✅ Found ${allEmbeds.length} Loom embeds total`);
  return allEmbeds;
}

/**
 * Check if current page is a Loom domain
 * @returns {boolean}
 */
export function isLoomDomain() {
  return window.location.href.includes("loom.com");
}

/**
 * Check if current page is within skool.com
 * Used to restrict overlay logic to Skool pages only.
 */
function isSkoolPage() {
  try {
    const host = window.location.hostname || "";
    return host.endsWith("skool.com");
  } catch (_) {
    return false;
  }
}

/**
 * Attach a download button overlay to a specific element
 * Ensures idempotency (no duplicates) and minimal layout impact
 * @param {HTMLElement} element - The element to attach the button to (iframe, video, or link)
 * @param {Object} info - The Loom video info ({ id, url, title, ... })
 */
function attachButtonToElement(element, info) {
  if (!element || !info || !info.url) return;
  try {
    if (typeof globalThis !== 'undefined' && globalThis.__CLIENTCLUB_GATE_ALLOWED__ === false) {
      return;
    }
  } catch (_) {}

  // Avoid duplicates on the same element
  if (element.dataset && element.dataset.skoolDlBtnAttached === 'true') return;

  // Mark as attached as early as possible to avoid race conditions
  try { element.dataset.skoolDlBtnAttached = 'true'; } catch (e) {}

  // Create a container to hold the button (overlay)
  const container = document.createElement('div');
  container.setAttribute('data-skool-dl-btn', info.id || 'loom');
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
      // Route through background – include videoInfo so the UI has a proper title immediately
      chrome.runtime.sendMessage({ action: 'downloadVideo', url: info.url, videoInfo: info });
    } catch (err) {
      console.error('❌ Failed to trigger download:', err);
    }
  });

  container.appendChild(btn);

  // Ensure element is within a positioned container to anchor the overlay
  const parent = element.parentElement;
  if (!parent) return; // no safe place to attach

  const computed = window.getComputedStyle(parent);
  const needsPositioning = computed.position === 'static';
  if (needsPositioning) {
    // Minimize layout impact: only set positioning if needed
    parent.style.position = 'relative';
  }

  // Avoid duplicate container on the same parent for this element
  // Ensure a stable identifier for this element
  if (!element.id) {
    try {
      // Generate a lightweight unique id for elements without an id
      const uid = 'skool-loom-el-' + Math.random().toString(36).slice(2, 9);
      element.id = uid;
    } catch (e) {}
  }

  const existing = parent.querySelector(
    `div[data-skool-dl-btn][data-for-element-id="${element.id}"]`
  );
  if (!existing) {
    // Tag the container with a reference to the element
    container.setAttribute('data-for-element-id', element.id);
    parent.appendChild(container);
  }
}

/**
 * Ensure a download button is shown on every detected Loom embed on the page.
 * Safe to call multiple times; uses duplicate guards.
 */
export function attachLoomDownloadButtons() {
  // Only attach overlay/buttons on Skool pages
  if (!isSkoolPage()) {
    return;
  }
  try {
    const all = findAllLoomEmbeds();
    for (const info of all) {
      // Prefer attaching to a visible element if available
      const el = info.element || null;
      if (el instanceof HTMLElement) {
        attachButtonToElement(el, info);
      } else {
        // If no element (e.g., found via script/link), try to locate a nearby iframe/link
        const fallbackIframe = document.querySelector(
          'iframe[src*="loom.com/embed"], iframe[src*="loom.com/share"]'
        );
        if (fallbackIframe) {
          attachButtonToElement(fallbackIframe, info);
        }
      }
    }
  } catch (err) {
    console.warn('⚠️ Failed to attach Loom buttons:', err);
  }
}

// Lightweight auto-initializer: observe DOM for Loom embeds and attach buttons.
// Kept inside detector to avoid path/import changes elsewhere.
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  try {
    // Only initialize observers on Skool pages
    if (!isSkoolPage()) {
      // Do nothing on non-Skool domains
    } else if (!window.__loomButtonsObserverAttached) {
      window.__loomButtonsObserverAttached = true;

      // Initial pass after load (handles SSR/dynamic pages)
      const init = () => {
        try { attachLoomDownloadButtons(); } catch (e) {}
      };
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
      } else {
        setTimeout(init, 300);
      }

      // Observe for newly added Loom embeds
      const obs = new MutationObserver((mutations) => {
        let shouldAttach = false;
        for (const m of mutations) {
          if (m.type === 'childList' && m.addedNodes.length) {
            for (const node of m.addedNodes) {
              if (node.nodeType === Node.ELEMENT_NODE) {
                const el = node;
                if (
                  el.matches?.('iframe[src*="loom.com/embed"], iframe[src*="loom.com/share"], video[data-loom-video-id]') ||
                  el.querySelector?.('iframe[src*="loom.com/embed"], iframe[src*="loom.com/share"], video[data-loom-video-id]')
                ) {
                  shouldAttach = true;
                  break;
                }
              }
            }
          }
          if (shouldAttach) break;
        }
        if (shouldAttach) {
          // Debounce slightly
          setTimeout(() => {
            try { attachLoomDownloadButtons(); } catch (e) {}
          }, 200);
        }
      });

      try {
        obs.observe(document.body, { childList: true, subtree: true });
      } catch (e) {
        // In rare cases body may not exist yet
        document.addEventListener('DOMContentLoaded', () => {
          try { obs.observe(document.body, { childList: true, subtree: true }); } catch (_) {}
        }, { once: true });
      }
    }
  } catch (e) {
    // Non-fatal
  }
}
