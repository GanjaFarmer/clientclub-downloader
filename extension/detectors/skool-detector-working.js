/**
 * Skool Video Detector - WORKING VERSION FROM content-enhanced.js
 * 
 * This is an exact copy of the working findSkoolNativeVideo function
 */

import { extractSkoolPagePropsData, parseSkoolPropsForVideo, findAllSkoolNativeVideos } from './skool-detector.js';

export function findSkoolNativeVideo() {
  console.log("🔍 FINAL FIX: Searching for Skool native videos (all patterns)...");
  console.log("🔍 FINAL FIX: This should show if the Loom fix took effect");
  console.log("🔍 DEBUG: Current URL is:", window.location.href);
  console.log("🔍 DEBUG: Time loaded:", new Date().toISOString());

  const hostname = window.location.hostname || '';
  const onSkoolDomain = hostname.includes('skool.com');
  if (!onSkoolDomain) {
    console.log('🔍 Not on skool.com, continuing detection in case this is a white-label Skool domain');
  }

  // EARLY EXIT: If the page clearly contains a Wistia embed/player, defer to Wistia detector
  try {
    const hasWistiaClass = !!document.querySelector('.wistia_embed, [class*="wistia_async_"]');
    const hasWistiaIframe = !!document.querySelector('iframe[src*="wistia.com"], iframe[src*="wistia.net"]');
    const hasWistiaSource = !!document.querySelector('video source[src*="wistia.com"], video[src*="wistia.com"], source[src*="wistia.com"]');
    if (hasWistiaClass || hasWistiaIframe || hasWistiaSource) {
      console.log('🎬 Wistia embed detected on Skool page — deferring to Wistia detector');
      return null;
    }
  } catch (_) {}

  // PRIORITY -1: Check for Loom video elements specifically (highest priority)
  console.log("🔍 PRIORITY -1: Checking for Loom video elements...");
  const loomVideoElements = document.querySelectorAll(
    'video[id*="Loom"], video[data-loom-video-id]'
  );

  if (loomVideoElements.length > 0) {
    console.log(`✅ Found ${loomVideoElements.length} Loom video element(s)`);

    const loomElement = loomVideoElements[0];
    const loomVideoId = loomElement.getAttribute("data-loom-video-id");

    if (loomVideoId) {
      // Extract the full video ID from the page or construct the Loom URL
      const pagePropsInfo = extractSkoolPagePropsData();

      // Try to get video info from page props if available
      if (
        pagePropsInfo &&
        pagePropsInfo.videoLink &&
        pagePropsInfo.videoLink.includes("loom.com")
      ) {
        console.log(
          "🎬 Found Loom video with page props data:",
          pagePropsInfo.videoLink
        );
        return {
          id: pagePropsInfo.id,
          playbackId: pagePropsInfo.id,
          title: pagePropsInfo.title,
          url: pagePropsInfo.videoLink, // Use the Loom URL directly
          m3u8Url: pagePropsInfo.videoStream,
          thumbnail: pagePropsInfo.thumbnail,
          videoLink: pagePropsInfo.videoLink,
          element: loomElement,
          platform: "Loom", // Force Loom platform
          source: "loom_video_element",
          pageUrl: window.location.href,
          pageTitle: document.title,
          isSkoolNative: false,
          duration: pagePropsInfo.duration,
        };
      } else {
        // Fallback: construct Loom URL from the data-loom-video-id if it's a full ID
        console.log(
          "🎬 Found Loom video element without page props, using video ID:",
          loomVideoId
        );
        // Note: The data-loom-video-id might be truncated, so we'll try to get the full ID from page props
      }
    }
  }

  // PRIORITY 0: Check for native video elements with blob sources
  console.log("🔍 PRIORITY 0: Checking for native video elements with blob sources...");
  const videoElements = document.querySelectorAll('video[src^="blob:"]');

  if (videoElements.length > 0) {
    console.log(`✅ Found ${videoElements.length} native video element(s) with blob source`);

    // Try to extract video info from page props data
    const pagePropsInfo = extractSkoolPagePropsData();

    if (pagePropsInfo) {
      console.log("✅ Found video info in page props data");
      console.log("🔍 DEBUG: pagePropsInfo.videoLink =", pagePropsInfo.videoLink);

      // If props indicate Wistia explicitly, let Wistia detector handle it
      try {
        const linkIsWistia = pagePropsInfo.videoLink && /wistia\.(com|net)/.test(pagePropsInfo.videoLink);
        const streamIsWistia = pagePropsInfo.videoStream && /wistia\.(com|net)/.test(pagePropsInfo.videoStream);
        if (linkIsWistia || streamIsWistia) {
          console.log('🎬 Wistia URL found in Skool props — deferring to Wistia detector');
          return null;
        }
      } catch (_) {}

      // Check if this is actually a different platform's video embedded in Skool
      let platform = null;
      let isSkoolNative = false;

      // RESILIENT PLATFORM DETECTION: Check what's actually being served by the player
      // Don't trust metadata URLs blindly - prioritize actual video player sources
      
      let actualPlayerSource = null;
      let isSkoolNativePlayer = false;
      
      // Check actual video element sources (blob URLs indicate native serving)
      if (videoElements.length > 0) {
        const videoElement = videoElements[0];
        if (videoElement.src && videoElement.src.startsWith("blob:")) {
          console.log("🔍 PLAYER CHECK: Found blob video source - indicates native serving");
          actualPlayerSource = "blob";
          isSkoolNativePlayer = true;
        }
      }
      
      // Check mux-player elements (Skool's native video infrastructure)
      const muxPlayerElements = document.querySelectorAll("mux-player");
      if (muxPlayerElements.length > 0) {
        console.log("🔍 PLAYER CHECK: Found mux-player elements - indicates Skool native infrastructure");
        isSkoolNativePlayer = true;
        
        // Check for playback-id which indicates native Skool video
        for (const muxPlayer of muxPlayerElements) {
          const playbackId = muxPlayer.getAttribute("playback-id");
          if (playbackId) {
            console.log("🔍 PLAYER CHECK: Found mux-player with playback-id:", playbackId);
            actualPlayerSource = "mux-native";
            break;
          }
        }
      }
      
      // Check videoStream for actual streaming URLs (these are what's actually served)
      let actualStreamingSource = null;
      if (typeof pagePropsInfo.videoStream === 'string') {
        const stream = pagePropsInfo.videoStream.toLowerCase();
        if (stream.includes('.m3u8') || stream.includes('.mpd') || stream.includes('mux') || stream.includes('cdn') || stream.includes('video')) {
          console.log("🔍 STREAM CHECK: videoStream looks like a native streaming manifest:", pagePropsInfo.videoStream);
          actualStreamingSource = "skool-native";
        }
      }
      
      // DECISION LOGIC: Player evidence trumps metadata URLs
      if (isSkoolNativePlayer || actualStreamingSource === "skool-native") {
        platform = "Skool";
        isSkoolNative = true;
        console.log("🎓 CONFIRMED SKOOL NATIVE VIDEO based on player evidence:");
        console.log("  - Native player detected:", isSkoolNativePlayer);
        console.log("  - Native streaming source:", actualStreamingSource === "skool-native");
        console.log("  - Metadata videoLink (may be original source):", pagePropsInfo.videoLink);
        
        // The videoLink in metadata might be the original source (e.g., Loom)
        // but the actual video is being served natively by Skool
        if (pagePropsInfo.videoLink && !pagePropsInfo.videoLink.includes("skool.com")) {
          console.log("🔍 NOTE: Metadata shows original source was:", pagePropsInfo.videoLink);
          console.log("🔍 NOTE: But video is being served natively by Skool infrastructure");
        }
      } else if (pagePropsInfo.videoLink) {
        // Only trust metadata URLs if we don't have native player evidence
        console.log("🔍 FALLBACK: No native player evidence, checking metadata videoLink:", pagePropsInfo.videoLink);

        if (pagePropsInfo.videoLink.includes("loom.com")) {
          console.log("🎬 DETECTED LOOM VIDEO EMBEDDED IN SKOOL:", pagePropsInfo.videoLink);
          console.log("🔍 DEBUG: Returning null - this should be handled by Loom detection");
          return null;
        } else if (pagePropsInfo.videoLink.includes("vimeo.com")) {
          console.log("🎬 DETECTED VIMEO VIDEO EMBEDDED IN SKOOL:", pagePropsInfo.videoLink);
          console.log("🔍 DEBUG: Returning null - this should be handled by Vimeo detection");
          return null;
        } else if (
          pagePropsInfo.videoLink.includes("youtube.com") ||
          pagePropsInfo.videoLink.includes("youtu.be")
        ) {
          console.log("🎬 DETECTED YOUTUBE VIDEO EMBEDDED IN SKOOL:", pagePropsInfo.videoLink);
          console.log("🔍 DEBUG: Returning null - this should be handled by YouTube detection");
          return null;
        } else if (pagePropsInfo.videoLink.includes("wistia.com")) {
          console.log("🎬 DETECTED WISTIA VIDEO EMBEDDED IN SKOOL:", pagePropsInfo.videoLink);
          console.log("🔍 DEBUG: Returning null - this should be handled by Wistia detection");
          return null;
        } else if (
          pagePropsInfo.videoLink.includes('.m3u8') ||
          pagePropsInfo.videoLink.includes('.mpd') ||
          pagePropsInfo.videoLink.includes('mux') ||
          pagePropsInfo.videoLink.includes('cdn') ||
          pagePropsInfo.videoLink.includes('video')
        ) {
          platform = "Skool";
          isSkoolNative = true;
          console.log("🎓 DETECTED GENUINE SKOOL NATIVE VIDEO:", pagePropsInfo.videoLink);
        } else {
          console.log("🔍 DEBUG: videoLink doesn't match any known platforms, checking for native evidence");
          // Continue to native video checks below
        }
      } else {
        console.log("🔍 DEBUG: No videoLink found in pagePropsInfo, checking if this is truly a Skool native video");

        // Only consider it a Skool native video if we have clear evidence:
        // 1. We can see a native video element on the page
        // 2. We have a videoStream that looks like an actual streaming manifest/URL
        const hasNativeVideoElement =
          videoElements.length > 0 &&
          Array.from(videoElements).some(
            (v) => v.src && (v.src.startsWith("blob:") || v.src.includes(".m3u8") || v.src.includes(".mpd"))
          );
        const hasValidVideoStream =
          typeof pagePropsInfo.videoStream === 'string' &&
          (
            pagePropsInfo.videoStream.includes('.m3u8') ||
            pagePropsInfo.videoStream.includes('.mpd') ||
            pagePropsInfo.videoStream.includes('mux') ||
            pagePropsInfo.videoStream.includes('cdn') ||
            pagePropsInfo.videoStream.includes('video')
          );

      if (
        hasNativeVideoElement &&
        hasValidVideoStream
      ) {
          platform = "Skool";
          isSkoolNative = true;
          console.log("🎓 DETECTED SKOOL NATIVE VIDEO with proper native video sources");
        } else {
          console.log("🔍 DEBUG: No clear evidence this is a Skool native video");
          console.log("🔍 DEBUG: hasNativeVideoElement:", hasNativeVideoElement);
          console.log("🔍 DEBUG: hasValidVideoStream:", hasValidVideoStream);
          console.log("🔍 DEBUG: Returning null - insufficient evidence of Skool native video");
          return null; // Let other detection methods run
        }
      }

      console.log("🔍 DEBUG: Final platform detection result:", {
        platform: platform,
        isSkoolNative: isSkoolNative,
        videoLink: pagePropsInfo.videoLink,
      });

      // Prefer the actual streaming URL for native Skool videos to avoid
      // misrouting by URL sniffing elsewhere. For non-native (embeds), the
      // detector returns null earlier to let the specific platform handle it.
      const effectiveUrl = isSkoolNative
        ? (pagePropsInfo.videoStream || pagePropsInfo.videoLink)
        : (pagePropsInfo.videoLink || pagePropsInfo.videoStream);

      return {
        id: pagePropsInfo.id,
        playbackId: pagePropsInfo.id,
        title: pagePropsInfo.title,
        url: effectiveUrl,
        m3u8Url: pagePropsInfo.videoStream,
        thumbnail: pagePropsInfo.thumbnail,
        videoLink: pagePropsInfo.videoLink,
        element: videoElements[0],
        platform: platform,
        source: "native_video_props",
        pageUrl: window.location.href,
        pageTitle: document.title,
        isSkoolNative: isSkoolNative,
        duration: pagePropsInfo.duration,
        authContext: {
          origin: location.origin,
          referrer: document.referrer || location.href,
          cookies: typeof document !== 'undefined' ? (document.cookie || '').length > 0 : false,
        },
      };
    }

    // Fallback if no props data found but we have video elements on Skool domain
    console.log("⚠️ No page props data found, extracting from DOM as fallback");
    const videoElement = videoElements[0];
    const title = document.title || "Skool Video";

    // Basic thumbnail extraction attempt
    let thumbnail = null;
    const possibleThumbnails = document.querySelectorAll('img[src*="thumbnail"], img[src*="preview"]');
    if (possibleThumbnails.length > 0) {
      thumbnail = possibleThumbnails[0].src;
    }

    console.log("✅ Using fallback Skool native video detection");
    console.log("🔍 VideoElement src:", videoElement.src);

    return {
      id: "skool-native-video",
      playbackId: "skool-native-video", 
      title: title,
      url: videoElement.src,
      m3u8Url: null,
      thumbnail: thumbnail,
      element: videoElement,
      platform: "Skool",
      source: "native_video_blob",
      pageUrl: window.location.href,
      pageTitle: document.title,
      isSkoolNative: true,
      authContext: {
        origin: location.origin,
        referrer: document.referrer || location.href,
        cookies: typeof document !== 'undefined' ? (document.cookie || '').length > 0 : false,
      },
    };
  }

  // PRIORITY 2: Look for mux-player elements in the DOM (existing logic)
  console.log("🔍 PRIORITY 2: Searching for Skool native videos (mux-player)...");
  const muxPlayerElements = document.querySelectorAll("mux-player");

  if (muxPlayerElements.length === 0) {
    console.log("❌ No mux-player elements found");
    return null;
  }

  for (const muxPlayer of muxPlayerElements) {
    try {
      // Extract playback ID from playback-id attribute (this is the key!)
      const playbackId = muxPlayer.getAttribute("playback-id");
      if (!playbackId) {
        continue;
      }

      console.log("✅ Found Skool native video with playback ID:", playbackId);

      // PRIORITY 1: Look for authenticated URLs directly in active DOM elements FIRST
      let m3u8Url = null;
      let thumbnail = null;

      console.log("🔍 PRIORITY 1: Scanning active DOM for authenticated URLs...");

      // Check mux-video elements inside the current muxPlayer's Shadow DOM
      let muxVideoElements = [];

      // Try to access Shadow DOM first
      if (muxPlayer.shadowRoot) {
        muxVideoElements = muxPlayer.shadowRoot.querySelectorAll("mux-video");
        console.log(`🔍 Found ${muxVideoElements.length} mux-video elements in Shadow DOM`);
      } else {
        // Fallback to regular DOM (in case shadow DOM is not used)
        muxVideoElements = muxPlayer.querySelectorAll("mux-video");
        console.log(`🔍 Found ${muxVideoElements.length} mux-video elements in regular DOM (no shadow root)`);
      }

      for (const muxVideo of muxVideoElements) {
        const videoSrc = muxVideo.getAttribute("src") || muxVideo.src;
        const castSrc = muxVideo.getAttribute("cast-src");

        console.log("🔍 Checking mux-video element from Shadow DOM:");
        console.log("🔍 All mux-video attributes:");
        Array.from(muxVideo.attributes).forEach((attr) => {
          const value = attr.value.length > 150 ? attr.value.substring(0, 150) + "..." : attr.value;
          console.log(`   ${attr.name}: ${value}`);
        });

        // Check both src and cast-src attributes for authenticated URLs
        if (videoSrc && videoSrc.includes("token=") && videoSrc.includes(playbackId)) {
          m3u8Url = videoSrc;
          console.log("✅ FOUND AUTHENTICATED M3U8 URL in Shadow DOM mux-video src:", m3u8Url);
          break;
        } else if (castSrc && castSrc.includes("token=") && castSrc.includes(playbackId)) {
          m3u8Url = castSrc;
          console.log("✅ FOUND AUTHENTICATED M3U8 URL in Shadow DOM mux-video cast-src:", m3u8Url);
          break;
        }
      }

      // If not found in current player, check all other mux-player elements on page
      if (!m3u8Url) {
        console.log("🔍 M3U8 URL not found in current player, checking other mux-player elements...");
        
        // Check all mux-player elements on page and search their Shadow DOM if not found in current player
        const allMuxPlayers = document.querySelectorAll("mux-player");
        console.log(`🔍 Scanning all ${allMuxPlayers.length} mux-player elements on page for Shadow DOM content`);
        
        for (const otherPlayer of allMuxPlayers) {
          if (otherPlayer === muxPlayer) continue; // Skip the current one we already checked

          let otherVideoElements = [];
          if (otherPlayer.shadowRoot) {
            otherVideoElements = otherPlayer.shadowRoot.querySelectorAll("mux-video");
          } else {
            otherVideoElements = otherPlayer.querySelectorAll("mux-video");
          }

          for (const otherVideo of otherVideoElements) {
            const otherVideoSrc = otherVideo.getAttribute("src") || otherVideo.src;
            const otherCastSrc = otherVideo.getAttribute("cast-src");

            if (otherVideoSrc && otherVideoSrc.includes("token=") && otherVideoSrc.includes(playbackId)) {
              m3u8Url = otherVideoSrc;
              console.log("✅ FOUND AUTHENTICATED M3U8 URL in other mux-player Shadow DOM src:", m3u8Url);
              break;
            } else if (otherCastSrc && otherCastSrc.includes("token=") && otherCastSrc.includes(playbackId)) {
              m3u8Url = otherCastSrc;
              console.log("✅ FOUND AUTHENTICATED M3U8 URL in other mux-player Shadow DOM cast-src:", m3u8Url);
              break;
            }
          }

          if (m3u8Url) break; // Found it, exit outer loop
        }
      }

      // Try to extract video info from page props data
      const pagePropsInfo = extractSkoolPagePropsData();

      // Try to extract thumbnail using comprehensive approach from working version
      console.log("🖼️ DEBUG: pagePropsInfo for thumbnail:", pagePropsInfo?.thumbnail);
      if (pagePropsInfo?.thumbnail) {
        thumbnail = pagePropsInfo.thumbnail;
        console.log("✅ Found thumbnail in pagePropsInfo:", thumbnail);
      } else {
        console.log("🔍 PRIORITY 2: Searching for thumbnail in DOM media-poster-image elements...");
        
        // First check in the current muxPlayer's shadow DOM for media-poster-image
        let posterElements = [];
        if (muxPlayer.shadowRoot) {
          posterElements = muxPlayer.shadowRoot.querySelectorAll("media-poster-image[src]");
          console.log(`🔍 Found ${posterElements.length} media-poster-image elements in Shadow DOM`);
        } else {
          posterElements = muxPlayer.querySelectorAll("media-poster-image[src]");
          console.log(`🔍 Found ${posterElements.length} media-poster-image elements in regular DOM (no shadow root)`);
        }

        for (const posterElement of posterElements) {
          const posterSrc = posterElement.getAttribute("src") || posterElement.src;
          console.log(`🔍 Checking media-poster-image src: ${posterSrc ? posterSrc.substring(0, 100) + "..." : "null"}`);

          if (posterSrc && posterSrc.includes("thumbnail.webp")) {
            thumbnail = posterSrc;
            console.log("✅ FOUND THUMBNAIL URL in Shadow DOM media-poster-image:", thumbnail.substring(0, 150) + "...");
            break;
          }
        }

        // If not found in current player, check all mux-players on the page
        if (!thumbnail) {
          const allMuxPlayers = document.querySelectorAll("mux-player");
          console.log(`🔍 Searching all ${allMuxPlayers.length} mux-player elements for media-poster-image`);

          for (const otherPlayer of allMuxPlayers) {
            let otherPosterElements = [];
            if (otherPlayer.shadowRoot) {
              otherPosterElements = otherPlayer.shadowRoot.querySelectorAll("media-poster-image[src]");
            } else {
              otherPosterElements = otherPlayer.querySelectorAll("media-poster-image[src]");
            }

            for (const posterElement of otherPosterElements) {
              const posterSrc = posterElement.getAttribute("src") || posterElement.src;
              if (posterSrc && posterSrc.includes("thumbnail.webp") && posterSrc.includes(playbackId)) {
                thumbnail = posterSrc;
                console.log("✅ FOUND THUMBNAIL URL in other mux-player media-poster-image:", thumbnail.substring(0, 150) + "...");
                break;
              }
            }

            if (thumbnail) break;
          }
        }

        // Final fallback: Try to extract from mux-player poster attribute
        if (!thumbnail) {
          const muxPlayerPoster = muxPlayer.getAttribute("poster");
          if (muxPlayerPoster) {
            thumbnail = muxPlayerPoster;
            console.log("✅ Found thumbnail from mux-player poster:", thumbnail);
          } else {
            console.log("❌ No thumbnail found in any method");
          }
        }
      }

      let videoInfo = {
        id: playbackId,
        playbackId: playbackId,
        title: pagePropsInfo?.title || document.title || "Skool Video",
        url: m3u8Url || (pagePropsInfo?.videoStream),
        m3u8Url: m3u8Url || (pagePropsInfo?.videoStream),
        thumbnail: thumbnail,
        element: muxPlayer,
        platform: "Skool",
        source: "mux_player_shadow_dom",
        pageUrl: window.location.href,
        pageTitle: document.title,
        isSkoolNative: true,
        duration: pagePropsInfo?.duration,
      };

      if (videoInfo.url) {
        console.log("✅ Successfully extracted Skool native video with authenticated URL");
        return videoInfo;
      } else {
        console.log("❌ No authenticated URL found for this mux-player");
        console.log("❌ This means the mux-video elements don't have the expected authenticated URLs");
        console.log("❌ playbackId:", playbackId);
        console.log("❌ Available mux-video elements:", document.querySelectorAll("mux-video").length);
      }
    } catch (error) {
      console.error("❌ Error processing mux-player:", error);
    }
  }

  console.log("❌ No Skool native videos found");
  return null;
}

// Export all other functions from the original file
export { extractSkoolPagePropsData, parseSkoolPropsForVideo, findAllSkoolNativeVideos, isSkoolDomain } from './skool-detector.js';

// ---------------------------------------------------------------------------------
// Overlay Download Buttons for Skool Native Videos
// ---------------------------------------------------------------------------------

function attachSkoolButtonToElement(element, info) {
  if (!element || !info) return;
  try {
    if (typeof globalThis !== 'undefined' && globalThis.__CLIENTCLUB_GATE_ALLOWED__ === false) return;
  } catch (_) {}
  if (element.dataset && element.dataset.skoolDlBtnAttached === 'true') return;
  try { element.dataset.skoolDlBtnAttached = 'true'; } catch (e) {}

  const container = document.createElement('div');
  container.setAttribute('data-skool-dl-btn', info.id || 'skool');
  container.setAttribute('data-clientclub-overlay', 'true');
  container.style.setProperty('z-index', '2147483647', 'important');
  container.style.setProperty('pointer-events', 'none', 'important');
  // Default inline overlay positioning (will be overridden by floating overlay path)
  container.style.setProperty('position', 'absolute', 'important');
  container.style.setProperty('top', '8px', 'important');
  container.style.setProperty('right', '8px', 'important');
  container.style.setProperty('left', 'auto', 'important');
  container.style.setProperty('bottom', 'auto', 'important');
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
  // Brand colors from CSS vars or fallback to site-config defaults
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
      // For Skool, pass full videoInfo; handler expects Skool info (m3u8, etc.)
      chrome.runtime.sendMessage({
        action: 'downloadVideo',
        url: info.url || info.m3u8Url || window.location.href,
        videoInfo: { ...info, platform: 'Skool' },
      });
    } catch (err) {
      console.error('❌ Failed to trigger Skool download:', err);
    }
  });

  container.appendChild(btn);

  const isShadow = element.getRootNode && (element.getRootNode() instanceof ShadowRoot);
  const isMuxPlayerHost = String(element.tagName).toLowerCase() === 'mux-player';

  if (isShadow || isMuxPlayerHost) {
    // Use a floating overlay anchored to the element's bounding box to bypass shadow DOM boundaries
    attachFloatingOverlay(element, container);
    return;
  }

  // Default: attach overlay inside parent container
  const parent = element.parentElement;
  if (!parent) return;
  const computed = window.getComputedStyle(parent);
  if (computed.position === 'static') parent.style.position = 'relative';

  if (!element.id) { try { element.id = 'skool-native-el-' + Math.random().toString(36).slice(2,9); } catch (e) {} }
  const existing = parent.querySelector(`div[data-skool-dl-btn][data-for-element-id="${element.id}"]`);
  if (!existing) { container.setAttribute('data-for-element-id', element.id); parent.appendChild(container); }
}

// Create a fixed-position overlay anchored to an element's boundingClientRect
function attachFloatingOverlay(targetEl, container) {
  if (!document.body) return;

  // Idempotency check for floating overlay on this element
  if (targetEl.dataset && targetEl.dataset.skoolFloatingAttached === 'true') return;
  try { targetEl.dataset.skoolFloatingAttached = 'true'; } catch (e) {}

  container.style.setProperty('position', 'fixed', 'important');
  container.style.setProperty('pointer-events', 'none', 'important');
  container.style.setProperty('display', 'block', 'important');
  container.style.setProperty('width', 'max-content', 'important');
  const btn = container.querySelector('button');
  if (btn) btn.style.pointerEvents = 'auto';

  document.body.appendChild(container);

  const position = () => {
    try {
      const rect = targetEl.getBoundingClientRect();
      // If not visible, hide container
      const offscreen = rect.width === 0 || rect.height === 0 || rect.bottom < 0 || rect.top > window.innerHeight;
      container.style.display = offscreen ? 'none' : 'block';
      const top = Math.max(8, rect.top + 8);
      const left = Math.min(window.innerWidth - 8, rect.right - 8);
      container.style.setProperty('top', `${top}px`, 'important');
      // Align container's right edge with player right edge
      const width = container.offsetWidth || 0;
      container.style.setProperty('left', `${Math.max(8, left - width)}px`, 'important');
    } catch (e) {}
  };

  // Initial and reactive positioning
  position();
  const onScroll = () => position();
  const onResize = () => position();
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onResize, { passive: true });

  // Observe size/position changes of target
  let ro;
  try {
    ro = new ResizeObserver(() => position());
    ro.observe(targetEl);
  } catch (e) {}

  // Store cleanup hooks on element for potential future removal
  try {
    targetEl.__skoolFloatingCleanup = () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
      if (ro) try { ro.disconnect(); } catch (_) {}
      try { container.remove(); } catch (_) {}
      try { delete targetEl.__skoolFloatingCleanup; } catch (_) {}
      try { delete targetEl.dataset.skoolFloatingAttached; } catch (_) {}
    };
  } catch (e) {}
}

function attachSkoolDownloadButtons() {
  try {
    // NOTE: Avoid calling findAllSkoolNativeVideos() here to prevent downstream
    // detector side-effects from throwing (e.g., poster access on undefined).
    // We'll directly scan for mux-player and mux-video elements instead.

    // Get a single consolidated Skool videoInfo if available (for cases without mux-player)
    let baseInfo = null;
    try { baseInfo = findSkoolNativeVideo(); } catch (_) {}

    // Additionally, handle pages where <mux-video> is present directly in light DOM
    const muxVideos = document.querySelectorAll('mux-video');
    console.log(`[Skool Overlay] Found mux-video count: ${muxVideos.length}`);
    muxVideos.forEach((mv) => {
      try {
        const src = mv.getAttribute('src') || mv.src || '';
        const isSkoolStream = src && (
          src.includes('.m3u8') ||
          src.includes('.mpd') ||
          src.includes('mux') ||
          src.includes('cdn') ||
          src.includes('video')
        );
        if (!src || !isSkoolStream) return;

        const idMatch = src.match(/\/([^\/\?]+)\.m3u8/);
        const playbackId = idMatch ? idMatch[1] : null;

        const info = {
          id: playbackId || 'skool',
          playbackId: playbackId,
          title: document.title || 'Skool Video',
          url: src,
          m3u8Url: src,
          element: mv,
          platform: 'Skool',
          source: 'mux_video_element',
          pageUrl: window.location.href,
          pageTitle: document.title,
          isSkoolNative: true,
        };
        attachSkoolButtonToElement(mv, info);
      } catch (e) {
        // continue
      }
    });

    // Handle mux-player with Shadow DOM containing mux-video
    const muxPlayers = document.querySelectorAll('mux-player');
    console.log(`[Skool Overlay] Found mux-player count: ${muxPlayers.length}`);
    muxPlayers.forEach((mp) => {
      try {
        let src = mp.getAttribute('src') || '';
        const playbackIdAttr = mp.getAttribute('playback-id') || '';
        // If no direct src, synthesize from playback-id and custom-domain
        if (!src && playbackIdAttr) {
          const cd = mp.getAttribute('custom-domain') || 'stream.video.skool.com';
          src = `https://${cd}/${playbackIdAttr}.m3u8`;
        }
        if (!src && mp.shadowRoot) {
          const mv = mp.shadowRoot.querySelector('mux-video');
          if (mv) {
            src = mv.getAttribute('src') || mv.getAttribute('cast-src') || mv.src || '';
          }
        }
        const isSkoolStream = src && (
          src.includes('.m3u8') ||
          src.includes('.mpd') ||
          src.includes('mux') ||
          src.includes('cdn') ||
          src.includes('video')
        );
        if (!isSkoolStream) return;

        const idMatch = src.match(/\/([^\/\?]+)\.m3u8/);
        const playbackId = idMatch ? idMatch[1] : (playbackIdAttr || null);

        const info = {
          id: playbackId || 'skool',
          playbackId: playbackId,
          title: document.title || 'Skool Video',
          url: src,
          m3u8Url: src,
          element: mp,
          platform: 'Skool',
          source: 'mux_player_shadow',
          pageUrl: window.location.href,
          pageTitle: document.title,
          isSkoolNative: true,
        };
        attachSkoolButtonToElement(mp, info);
      } catch (e) {
        // continue
      }
    });

    // Handle ReactPlayer wrappers used by some Skool pages
    // Examples of classes: styled__ReactPlayer-sc-..., btcLRL, or generic ReactPlayer
    const reactPlayers = document.querySelectorAll('[class*="ReactPlayer"], [class*="ReactPlayer-sc-"]');
    console.log(`[Skool Overlay] Found ReactPlayer-like wrappers: ${reactPlayers.length}`);
    reactPlayers.forEach((rp) => {
      try {
        // Avoid duplicate attachments
        if (rp.dataset && rp.dataset.skoolDlBtnAttached === 'true') return;
        // Prefer info from base detection if present
        const info = baseInfo && baseInfo.m3u8Url ? {
          ...baseInfo,
          element: rp,
          source: (baseInfo.source || 'react_player_wrapper')
        } : null;
        // If we have a usable Skool info, attach a floating overlay to the wrapper
        if (info && (info.m3u8Url || info.url)) {
          console.log('[Skool Overlay] Attaching to ReactPlayer with baseInfo');
          attachSkoolButtonToElement(rp, info);
        } else {
          // Try to locate a child video element and synthesize a minimal info
          const vid = rp.querySelector('video');
          const src = vid?.getAttribute('src') || vid?.src || '';
          const looksSkool = src && (
            src.includes('.m3u8') ||
            src.includes('.mpd') ||
            src.includes('mux') ||
            src.includes('cdn') ||
            src.includes('video')
          );
          if (looksSkool || baseInfo) {
            const fallbackInfo = {
              id: baseInfo?.playbackId || 'skool',
              playbackId: baseInfo?.playbackId || null,
              title: (baseInfo?.title) || (document.title || 'Skool Video'),
              url: baseInfo?.m3u8Url || src || window.location.href,
              m3u8Url: baseInfo?.m3u8Url || (src || ''),
              element: rp,
              platform: 'Skool',
              source: 'react_player_wrapper',
              pageUrl: window.location.href,
              pageTitle: document.title,
              isSkoolNative: true,
            };
            console.log('[Skool Overlay] Attaching to ReactPlayer with fallback info');
            attachSkoolButtonToElement(rp, fallbackInfo);
          }
        }
      } catch (e) {
        // continue
      }
    });

    // Attach directly to blob video elements as a fallback
    const blobVideos = document.querySelectorAll('video[src^="blob:"]');
    console.log(`[Skool Overlay] Found blob video elements: ${blobVideos.length}`);
    blobVideos.forEach((vid) => {
      try {
        if (vid.dataset && vid.dataset.skoolDlBtnAttached === 'true') return;
        const src = vid.getAttribute('src') || vid.src || '';
        const info = baseInfo && (baseInfo.m3u8Url || baseInfo.url) ? {
          ...baseInfo,
          element: vid,
          source: (baseInfo.source || 'blob_video_element')
        } : {
          id: baseInfo?.playbackId || 'skool',
          playbackId: baseInfo?.playbackId || null,
          title: (baseInfo?.title) || (document.title || 'Skool Video'),
          url: baseInfo?.m3u8Url || baseInfo?.url || src || window.location.href,
          m3u8Url: baseInfo?.m3u8Url || '',
          element: vid,
          platform: 'Skool',
          source: 'blob_video_element',
          pageUrl: window.location.href,
          pageTitle: document.title,
          isSkoolNative: true,
        };
        console.log('[Skool Overlay] Attaching to blob video');
        attachSkoolButtonToElement(vid, info);
      } catch (_) {}
    });
  } catch (e) {
    console.warn('⚠️ Failed to attach Skool buttons:', e);
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  try {
    if (!window.__skoolButtonsObserverAttached) {
      window.__skoolButtonsObserverAttached = true;
      const init = () => {
        try {
          console.log('🎯 [Skool Overlay] Initializing overlay attachment');
          attachSkoolDownloadButtons();
        } catch (e) { console.warn('⚠️ [Skool Overlay] init error:', e); }
      };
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
                  el.matches?.('mux-player, mux-video, video[src^="blob:"] , [class*="ReactPlayer"], [class*="ReactPlayer-sc-"]') ||
                  el.querySelector?.('mux-player, mux-video, video[src^="blob:"], [class*="ReactPlayer"], [class*="ReactPlayer-sc-"]')
                ) { shouldAttach = true; break; }
              }
            }
          }
          if (shouldAttach) break;
        }
        if (shouldAttach) setTimeout(() => {
          try {
            console.log('🔁 [Skool Overlay] Mutation detected – attempting reattach');
            attachSkoolDownloadButtons();
          } catch (e) { console.warn('⚠️ [Skool Overlay] reattach error:', e); }
        }, 200);
      });
      try { obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['playback-id'] }); } catch (e) {
        document.addEventListener('DOMContentLoaded', () => { try { obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['playback-id'] }); } catch (_) {} }, { once: true });
      }
    }
  } catch (e) {}
}
