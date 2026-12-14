/**
 * Circle Video Detector
 * 
 * Detects Circle videos and extracts their information for downloading.
 * Circle uses custom media elements with HLS streaming.
 * Handles shadow DOM elements that Circle uses for video players.
 */

/**
 * Traverse shadow DOM to find elements
 * @param {Element} root - Root element to start traversal
 * @param {string} selector - CSS selector to find
 * @returns {Array} Array of found elements
 */
function traverseShadowDOM(root, selector) {
  const found = [];
  
  function traverse(element) {
    // Check current element
    if (element.matches && element.matches(selector)) {
      found.push(element);
    }
    
    // Check direct children
    const directMatches = element.querySelectorAll(selector);
    found.push(...directMatches);
    
    // Check shadow roots
    if (element.shadowRoot) {
      const shadowMatches = element.shadowRoot.querySelectorAll(selector);
      found.push(...shadowMatches);
      
      // Recursively traverse shadow DOM children
      const shadowChildren = element.shadowRoot.querySelectorAll('*');
      for (const child of shadowChildren) {
        if (child.shadowRoot) {
          traverse(child);
        }
      }
    }
    
    // Traverse child elements that might have shadow roots
    const children = element.querySelectorAll('*');
    for (const child of children) {
      if (child.shadowRoot) {
        traverse(child);
      }
    }
  }
  
  traverse(root);
  return found;
}

/**
 * Find all video elements including those in shadow DOM
 * @returns {Array} Array of video elements
 */
function findAllVideoElements() {
  const videos = [];
  
  // Regular video elements
  videos.push(...document.querySelectorAll('video'));
  
  // Video elements in shadow DOM
  const shadowHosts = document.querySelectorAll('*');
  for (const host of shadowHosts) {
    if (host.shadowRoot) {
      videos.push(...traverseShadowDOM(host, 'video'));
    }
  }
  
  return videos;
}

/**
 * Determine if current page is a Circle-powered community (supports white-label domains)
 * Heuristics:
 *  1. Direct domain match to circle.so / circle.com
 *  2. Presence of player custom elements (media-theme / hls-video) PLUS Circle CDN asset references
 *  3. HTML contains circle CDN references AND player elements
 */
export function isCircleDomain() {
  try {
    const hostname = window.location.hostname;
    let reasons = [];
    let isCircle = false;

    if (hostname === 'circle.so' || hostname.endsWith('.circle.so') || hostname === 'circle.com' || hostname.endsWith('.circle.com')) {
      isCircle = true;
      reasons.push('matched circle apex/managed domain');
    }

    const hasPlayerEl = !!document.querySelector('media-theme,hls-video');
    // Quick asset probe (avoid scanning whole DOM until needed)
    const hasAssetRef = Array.from(document.querySelectorAll('script[src],link[href],img[src],source[src]')).some(el => {
      const u = el.src || el.href || '';
      return /cdn-media\.circle\.so|assets-v2\.circle\.so/.test(u);
    });

    if (!isCircle && hasPlayerEl && hasAssetRef) {
      isCircle = true;
      reasons.push('player elements + circle CDN asset references');
    }

    if (!isCircle && hasPlayerEl) {
      // 1) Attribute scan on media-theme / hls-video elements (cheap targeted)
      const candidateEls = Array.from(document.querySelectorAll('media-theme,hls-video'));
      const attrHit = candidateEls.some(el => {
        return Array.from(el.attributes).some(a => /playbacksrc|src|downloadurl|poster/i.test(a.name) && /circle\.so/.test(a.value));
      });
      if (attrHit) {
        isCircle = true;
        reasons.push('player element attribute (src/playbacksrc/downloadurl/poster) contains circle CDN');
      }

      // 2) Shadow DOM dive: look for <source> tags with circle URLs without forcing full outerHTML slice
      if (!isCircle) {
        for (const el of candidateEls) {
          if (el.shadowRoot) {
            const sourceHit = el.shadowRoot.querySelector('source[src*="circle.so"],video[src*="circle.so"],video[source*="circle.so"]');
            if (sourceHit) {
              isCircle = true;
              reasons.push('shadowRoot video/source element with circle CDN src');
              break;
            }
          }
        }
      }

      // 3) Fallback: light HTML sample (head + initial body slice)
      if (!isCircle) {
        const sample = document.documentElement.outerHTML.slice(0, 120000);
        if (/cdn-media\.circle\.so|assets-v2\.circle\.so/.test(sample)) {
          isCircle = true;
          reasons.push('HTML sample contains circle CDN + player elements');
        }
      }
    }

    console.log(`🔍 isCircleDomain heuristic: hostname="${hostname}" result=${isCircle} reasons=${reasons.join('; ')}`);
    return isCircle;
  } catch (err) {
    console.warn('⚠️ isCircleDomain heuristic failed:', err);
    return false;
  }
}

/**
 * Check if Circle detector is available for current page
 * @returns {boolean} True if Circle content can be detected
 */
export function isCircleDetectorAvailable() {
  return isCircleDomain() || document.querySelector('media-theme, hls-video') !== null;
}

/**
 * Manual test function for debugging Circle detection
 * Call this from the browser console to test detection
 */
export function testCircleDetection() {
  console.log("🧪 MANUAL CIRCLE DETECTION TEST");
  console.log("================================");
  
  console.log("1. Domain check:");
  console.log("   Current hostname:", window.location.hostname);
  console.log("   Is Circle domain:", isCircleDomain());
  
  console.log("\n2. Element search:");
  const mediaThemes = document.querySelectorAll('media-theme');
  console.log(`   Found ${mediaThemes.length} media-theme elements:`, mediaThemes);
  
  const hlsVideos = document.querySelectorAll('hls-video');
  console.log(`   Found ${hlsVideos.length} hls-video elements:`, hlsVideos);
  
  const videos = findAllVideoElements();
  console.log(`   Found ${videos.length} total video elements:`, videos);
  
  console.log("\n3. Shadow DOM inspection:");
  mediaThemes.forEach((mediaTheme, index) => {
    console.log(`   media-theme[${index}]:`);
    console.log(`     innerHTML: ${mediaTheme.innerHTML.substring(0, 200)}...`);
    console.log(`     shadowRoot:`, mediaTheme.shadowRoot);
    if (mediaTheme.shadowRoot) {
      console.log(`     shadowRoot content:`, mediaTheme.shadowRoot.innerHTML);
    }
    console.log(`     attributes:`, Array.from(mediaTheme.attributes).map(attr => `${attr.name}=${attr.value}`));
  });
  
  console.log("\n4. URL search in page content:");
  const pageContent = document.documentElement.outerHTML;
  const circleUrlMatches = pageContent.match(/https:\/\/[^\s"']*(?:circle\.so|cdn-media\.circle\.so)[^\s"']*/g);
  console.log(`   Found ${circleUrlMatches ? circleUrlMatches.length : 0} Circle URLs:`, circleUrlMatches);
  
  console.log("\n5. Detection test:");
  const detectedVideo = findCircleNativeVideo();
  console.log("   Detected video:", detectedVideo);
  
  console.log("\n6. All videos test:");
  const allVideos = findAllCircleVideos();
  console.log("   All detected videos:", allVideos);
  
  return {
    domain: isCircleDomain(),
    mediaThemes: mediaThemes.length,
    hlsVideos: hlsVideos.length,
    totalVideos: videos.length,
    urlMatches: circleUrlMatches ? circleUrlMatches.length : 0,
    detectedVideo,
    allVideos
  };
}

// Make test function available globally for console access
if (typeof window !== 'undefined') {
  window.testCircleDetection = testCircleDetection;
}

/**
 * Find Circle native video on the page
 * @returns {Object|null} Video information or null
 */
export function findCircleNativeVideo() {
  console.log("🔍 Searching for Circle native video...");
  
  try {
    // Look for media-theme elements (Circle's custom video player)
    const mediaThemes = document.querySelectorAll('media-theme');
    console.log(`🔍 Found ${mediaThemes.length} media-theme elements`);
    
    for (const mediaTheme of mediaThemes) {
      console.log("🔍 Examining media-theme:", mediaTheme);
      console.log("🔍 Media-theme innerHTML:", mediaTheme.innerHTML);
      console.log("🔍 Media-theme shadowRoot:", mediaTheme.shadowRoot);
      
      const videoInfo = extractCircleVideoInfo(mediaTheme);
      if (videoInfo) {
        console.log("✅ Found Circle video:", videoInfo);
        return videoInfo;
      }
    }

    // Fallback: Look for hls-video elements directly
    const hlsVideos = document.querySelectorAll('hls-video');
    console.log(`🔍 Found ${hlsVideos.length} hls-video elements`);
    
    for (const hlsVideo of hlsVideos) {
      const videoInfo = extractCircleVideoFromHLS(hlsVideo);
      if (videoInfo) {
        console.log("✅ Found Circle HLS video:", videoInfo);
        return videoInfo;
      }
    }

    // Enhanced: Look for any video elements including those in shadow DOM
    const videoElements = findAllVideoElements();
    console.log(`🔍 Found ${videoElements.length} total video elements (including shadow DOM)`);
    
    for (const video of videoElements) {
      console.log("🔍 Checking video element:", video, "src:", video.src || video.currentSrc);
      if (video.src && (video.src.includes('circle.so') || video.src.includes('cdn-media.circle.so'))) {
        const videoInfo = extractCircleVideoFromElement(video);
        if (videoInfo) {
          console.log("✅ Found Circle video from video element:", videoInfo);
          return videoInfo;
        }
      }
    }

    // Additional check: Look for any URLs in the page that might be video sources
    console.log("🔍 Searching for Circle video URLs in page content...");
    const pageContent = document.documentElement.outerHTML;
    const circleUrlMatches = pageContent.match(/https:\/\/[^\s"']*(?:circle\.so|cdn-media\.circle\.so)[^\s"']*/g);
    if (circleUrlMatches) {
      console.log("🔍 Found Circle URLs in page:", circleUrlMatches);
      for (const url of circleUrlMatches) {
        if (url.includes('.mp4') || url.includes('.m3u8')) {
          const videoInfo = {
            id: extractCircleVideoId(url),
            src: url,
            type: url.includes('.m3u8') ? 'hls' : 'mp4',
            platform: 'Circle',
            url: window.location.href,
            title: extractTitleFromPage(),
            source: 'page-content'
          };
          console.log("✅ Found Circle video from page content:", videoInfo);
          return videoInfo;
        }
      }
    }

    console.log("❌ No Circle videos found");
    return null;
  } catch (error) {
    console.error("❌ Error in findCircleNativeVideo:", error);
    return null;
  }
}

/**
 * Find all Circle videos on the page
 * @returns {Array} Array of video information objects
 */
export function findAllCircleVideos() {
  console.log("🔍 Searching for all Circle videos...");
  
  const videos = [];
  
  try {
    // Find all media-theme elements
    const mediaThemes = document.querySelectorAll('media-theme');
    console.log(`🔍 Found ${mediaThemes.length} media-theme elements`);
    
    mediaThemes.forEach((mediaTheme, index) => {
      const videoInfo = extractCircleVideoInfo(mediaTheme);
      if (videoInfo) {
        videoInfo.elementIndex = index;
        videos.push(videoInfo);
      }
    });

    // Find all hls-video elements
    const hlsVideos = document.querySelectorAll('hls-video');
    console.log(`🔍 Found ${hlsVideos.length} hls-video elements`);
    
    hlsVideos.forEach((hlsVideo, index) => {
      // Skip if already processed via media-theme
      if (!hlsVideo.closest('media-theme')) {
        const videoInfo = extractCircleVideoFromHLS(hlsVideo);
        if (videoInfo) {
          videoInfo.elementIndex = index;
          videoInfo.source = 'hls-video-direct';
          videos.push(videoInfo);
        }
      }
    });

    console.log(`✅ Found ${videos.length} Circle videos total`);
    return videos;
  } catch (error) {
    console.error("❌ Error in findAllCircleVideos:", error);
    return [];
  }
}

/**
 * Extract video information from a media-theme element
 * @param {Element} mediaTheme - The media-theme element
 * @returns {Object|null} Video information or null
 */
function extractCircleVideoInfo(mediaTheme) {
  try {
    console.log("🔍 Extracting info from media-theme element:", mediaTheme);
    
    // Check all attributes of media-theme for video sources
    console.log("🔍 Media-theme attributes:", Array.from(mediaTheme.attributes).map(attr => `${attr.name}=${attr.value}`));
    
    // Look for video source in attributes - Circle.so uses 'playbacksrc'
    let videoSrc = null;
    const srcAttributes = ['playbacksrc', 'src', 'data-src', 'data-playback-src'];
    for (const attrName of srcAttributes) {
      const attrValue = mediaTheme.getAttribute(attrName);
      if (attrValue && (attrValue.includes('circle.so') || attrValue.includes('.mp4') || attrValue.includes('.m3u8'))) {
        videoSrc = attrValue;
        console.log(`✅ Found video source in ${attrName}:`, videoSrc);
        break;
      }
    }
    
    // If we found a video source in attributes, create video info from that
    if (videoSrc) {
      const videoInfo = {
        id: extractCircleVideoId(videoSrc),
        src: videoSrc,
        type: videoSrc.includes('.m3u8') ? 'hls' : 'mp4',
        platform: 'Circle',
        url: window.location.href,
        title: extractTitleFromPage(),
        source: 'media-theme-playbacksrc',
        element: mediaTheme
      };
      
      // Try to get additional metadata from media-theme attributes
      const downloadUrl = mediaTheme.getAttribute('downloadurl');
      if (downloadUrl) {
        videoInfo.downloadUrl = downloadUrl;
      }
      
      const template = mediaTheme.getAttribute('template');
      if (template) {
        videoInfo.template = template;
      }
      
      const poster = mediaTheme.getAttribute('poster');
      if (poster) {
        videoInfo.poster = poster;
        if (!videoInfo.thumbnail) {
          videoInfo.thumbnail = poster; // normalize for popup UI
        }
      }
      
      // Look for quality and resolution info
      const quality = mediaTheme.getAttribute('quality');
      if (quality) {
        videoInfo.quality = quality;
      }
      
      console.log("✅ Created video info from media-theme playbacksrc:", videoInfo);
      return videoInfo;
    }
    
    // Look for the hls-video element within the media-theme (regular DOM)
    let hlsVideo = mediaTheme.querySelector('hls-video');
    
    // Look in shadow DOM if not found in regular DOM
    if (!hlsVideo && mediaTheme.shadowRoot) {
      hlsVideo = mediaTheme.shadowRoot.querySelector('hls-video');
      console.log("🔍 Searching in shadow DOM for hls-video:", hlsVideo);
    }
    
    // Look for regular video elements in shadow DOM
    let videoElement = mediaTheme.querySelector('video');
    if (!videoElement && mediaTheme.shadowRoot) {
      videoElement = mediaTheme.shadowRoot.querySelector('video');
      console.log("🔍 Found video element in shadow DOM:", videoElement);
    }
    
    // If we found an hls-video element, extract from it
    if (hlsVideo) {
      const videoInfo = extractCircleVideoFromHLS(hlsVideo);
      if (videoInfo) {
        // Add media-theme specific info
        const downloadUrl = mediaTheme.getAttribute('downloadurl');
        if (downloadUrl) {
          videoInfo.downloadUrl = downloadUrl;
          console.log("✅ Found download URL from media-theme:", downloadUrl);
        }
        
        videoInfo.source = 'media-theme-hls';
        videoInfo.platform = 'Circle';
        return videoInfo;
      }
    }
    
    // If we found a regular video element, extract from it
    if (videoElement) {
      const videoInfo = extractCircleVideoFromElement(videoElement);
      if (videoInfo) {
        videoInfo.source = 'media-theme-video';
        return videoInfo;
      }
    }

    console.log("❌ No video found in media-theme");
    return null;
  } catch (error) {
    console.error("❌ Error extracting Circle video info:", error);
    return null;
  }
}

/**
 * Extract video information from an hls-video element
 * @param {Element} hlsVideo - The hls-video element
 * @returns {Object|null} Video information or null
 */
function extractCircleVideoFromHLS(hlsVideo) {
  try {
    console.log("🔍 Extracting info from hls-video element:", hlsVideo);
    console.log("🔍 HLS-video attributes:", Array.from(hlsVideo.attributes).map(attr => `${attr.name}=${attr.value}`));
    
    let src = hlsVideo.getAttribute('src') || hlsVideo.src;
    
    // Check for alternative src attributes
    if (!src) {
      const altSrcAttrs = ['data-src', 'playbacksrc', 'data-playback-src'];
      for (const attrName of altSrcAttrs) {
        src = hlsVideo.getAttribute(attrName);
        if (src) {
          console.log(`✅ Found src in ${attrName}:`, src);
          break;
        }
      }
    }
    
    if (!src) {
      console.log("❌ No src found in hls-video");
      return null;
    }

    console.log("✅ Found HLS source:", src);

    // Look for the actual video element inside hls-video shadow DOM or as child
    let videoElement = hlsVideo.querySelector('video');
    if (!videoElement && hlsVideo.shadowRoot) {
      videoElement = hlsVideo.shadowRoot.querySelector('video');
      console.log("🔍 Found video element in hls-video shadow DOM:", videoElement);
    }

    // Check if hls-video element itself has video properties
    if (!videoElement) {
      // Sometimes hls-video extends video element directly
      if (hlsVideo.duration || hlsVideo.videoWidth || hlsVideo.videoHeight) {
        videoElement = hlsVideo;
        console.log("🔍 Using hls-video element as video source");
      }
    }

    const videoInfo = {
      id: extractCircleVideoId(src),
      src: src,
      poster: hlsVideo.getAttribute('poster'),
  thumbnail: hlsVideo.getAttribute('poster') || undefined,
      type: 'hls',
      platform: 'Circle',
      url: window.location.href,
      title: extractTitleFromPage(),
      element: hlsVideo
    };

    // Get video element properties if available
    if (videoElement) {
      console.log("🔍 Video element properties:", {
        duration: videoElement.duration,
        videoWidth: videoElement.videoWidth,
        videoHeight: videoElement.videoHeight,
        readyState: videoElement.readyState,
        networkState: videoElement.networkState
      });
      
      if (videoElement.duration && !isNaN(videoElement.duration)) {
        videoInfo.duration = videoElement.duration;
      }
      if (videoElement.videoWidth) {
        videoInfo.width = videoElement.videoWidth;
      }
      if (videoElement.videoHeight) {
        videoInfo.height = videoElement.videoHeight;
      }
    }

    // Extract additional info from URL patterns
    const urlInfo = parseCircleMediaUrl(src);
    if (urlInfo) {
      Object.assign(videoInfo, urlInfo);
    }

    console.log("✅ Extracted Circle video info:", videoInfo);
    return videoInfo;
  } catch (error) {
    console.error("❌ Error extracting from hls-video:", error);
    return null;
  }
}

/**
 * Extract video information from a regular video element with Circle URLs
 * @param {Element} video - The video element
 * @returns {Object|null} Video information or null
 */
function extractCircleVideoFromElement(video) {
  try {
    console.log("🔍 Extracting info from video element:", video);
    
    const src = video.src || video.currentSrc;
    if (!src || (!src.includes('circle.so') && !src.includes('cdn-media.circle.so'))) {
      return null;
    }

    const videoInfo = {
      id: extractCircleVideoId(src),
      src: src,
      poster: video.poster,
  thumbnail: video.poster || undefined,
      type: src.includes('.m3u8') ? 'hls' : 'mp4',
      platform: 'Circle',
      url: window.location.href,
      title: extractTitleFromPage(),
      element: video
    };

    if (video.duration && !isNaN(video.duration)) {
      videoInfo.duration = video.duration;
    }
    if (video.videoWidth) {
      videoInfo.width = video.videoWidth;
    }
    if (video.videoHeight) {
      videoInfo.height = video.videoHeight;
    }

    const urlInfo = parseCircleMediaUrl(src);
    if (urlInfo) {
      Object.assign(videoInfo, urlInfo);
    }

    return videoInfo;
  } catch (error) {
    console.error("❌ Error extracting from video element:", error);
    return null;
  }
}

/**
 * Extract video ID from Circle URL
 * @param {string} url - The video URL
 * @returns {string|null} Video ID or null
 */
function extractCircleVideoId(url) {
  try {
    console.log("🔍 Extracting Circle video ID from URL:", url);
    
    // Pattern: https://cdn-media.circle.so/.../UUID/...
    const uuidMatch = url.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
    if (uuidMatch) {
      console.log("✅ Found UUID ID:", uuidMatch[1]);
      return uuidMatch[1];
    }

    // Pattern: https://assets-v2.circle.so/HASH
    const hashMatch = url.match(/assets-v2\.circle\.so\/([a-zA-Z0-9]+)/);
    if (hashMatch) {
      console.log("✅ Found hash ID:", hashMatch[1]);
      return hashMatch[1];
    }
    
    // Pattern: /bcdn_token=[TOKEN]
    const tokenMatch = url.match(/bcdn_token=([a-zA-Z0-9_-]+)/);
    if (tokenMatch) {
      console.log("✅ Found token ID:", tokenMatch[1]);
      return tokenMatch[1];
    }

    // Fallback: extract from path
    const pathMatch = url.match(/\/([^\/\?]+)\.(?:mp4|m3u8)/);
    if (pathMatch) {
      console.log("✅ Found path ID:", pathMatch[1]);
      return pathMatch[1];
    }
    
    // Last resort: use timestamp
    const timestamp = Date.now().toString();
    console.log("⚠️ Using timestamp as fallback ID:", timestamp);
    return timestamp;
  } catch (error) {
    console.error("❌ Error extracting Circle video ID:", error);
    return Date.now().toString();
  }
}

/**
 * Parse Circle media URL to extract additional information
 * @param {string} url - The media URL
 * @returns {Object|null} Additional URL information
 */
function parseCircleMediaUrl(url) {
  try {
    const urlObj = new URL(url);
    const info = {};

    // Extract token information if present
    const token = urlObj.searchParams.get('bcdn_token');
    if (token) {
      info.token = token;
    }

    const tokenPath = urlObj.searchParams.get('token_path');
    if (tokenPath) {
      info.tokenPath = tokenPath;
    }

    const expires = urlObj.searchParams.get('expires');
    if (expires) {
      info.expires = parseInt(expires);
      info.expiresDate = new Date(parseInt(expires) * 1000);
    }

    // Check if it's an HLS playlist
    if (url.includes('.m3u8')) {
      info.isHLS = true;
      info.format = 'hls';
    }

    // Extract quality information from path
    if (url.includes('/hls/')) {
      info.streamType = 'hls';
    }

    return Object.keys(info).length > 0 ? info : null;
  } catch (error) {
    console.error("❌ Error parsing Circle media URL:", error);
    return null;
  }
}

/**
 * Extract title from the current page
 * @returns {string} Page title or fallback
 */
function extractTitleFromPage() {
  try {
    // Try various selectors for title
    const titleSelectors = [
      'h1',
      '[data-title]',
      '.title',
      '.video-title',
      'title'
    ];

    for (const selector of titleSelectors) {
      const element = document.querySelector(selector);
      if (element && element.textContent.trim()) {
        return element.textContent.trim();
      }
    }

    return document.title || 'Circle Video';
  } catch (error) {
    console.error("❌ Error extracting title:", error);
    return 'Circle Video';
  }
}

/**
 * Get download information for Circle video
 * @param {Object} videoInfo - Video information object
 * @returns {Promise<Object>} Download information
 */
export async function getCircleDownloadInfo(videoInfo) {
  try {
    console.log("🔍 Getting Circle download info for:", videoInfo);

    const downloadInfo = {
      platform: 'Circle',
      id: videoInfo.id,
      title: videoInfo.title || 'Circle Video',
      url: videoInfo.url,
      type: videoInfo.type || 'hls'
    };

    // If we have a direct download URL from the media-theme element
    if (videoInfo.downloadUrl) {
      downloadInfo.directUrl = videoInfo.downloadUrl;
      downloadInfo.method = 'direct';
      console.log("✅ Using direct download URL:", videoInfo.downloadUrl);
      return downloadInfo;
    }

    // For HLS streams, we need to handle them specially
    if (videoInfo.isHLS || videoInfo.src.includes('.m3u8')) {
      downloadInfo.hlsUrl = videoInfo.src;
      downloadInfo.method = 'hls';
      
      // Try to get the master playlist to find quality options
      try {
        const response = await fetch(videoInfo.src);
        if (response.ok) {
          const playlistContent = await response.text();
          downloadInfo.playlist = playlistContent;
          downloadInfo.qualities = parseHLSPlaylist(playlistContent, videoInfo.src);
        }
      } catch (fetchError) {
        console.warn("⚠️ Could not fetch HLS playlist:", fetchError);
      }
    } else {
      // Direct MP4 or other format
      downloadInfo.directUrl = videoInfo.src;
      downloadInfo.method = 'direct';
    }

    // Add metadata
    if (videoInfo.duration) {
      downloadInfo.duration = videoInfo.duration;
    }
    if (videoInfo.width && videoInfo.height) {
      downloadInfo.resolution = `${videoInfo.width}x${videoInfo.height}`;
    }
    if (videoInfo.poster) {
      downloadInfo.thumbnail = videoInfo.poster;
    }
    if (!downloadInfo.thumbnail && videoInfo.thumbnail) {
      downloadInfo.thumbnail = videoInfo.thumbnail;
    }

    console.log("✅ Circle download info prepared:", downloadInfo);
    return downloadInfo;
  } catch (error) {
    console.error("❌ Error getting Circle download info:", error);
    throw error;
  }
}

/**
 * Parse HLS playlist to extract quality options
 * @param {string} playlistContent - The HLS playlist content
 * @param {string} baseUrl - Base URL for resolving relative URLs
 * @returns {Array} Array of quality options
 */
function parseHLSPlaylist(playlistContent, baseUrl) {
  try {
    const qualities = [];
    const lines = playlistContent.split('\n');
    
    let currentQuality = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      
      if (line.startsWith('#EXT-X-STREAM-INF:')) {
        // Parse stream info
        currentQuality = {};
        
        const resolutionMatch = line.match(/RESOLUTION=(\d+)x(\d+)/);
        if (resolutionMatch) {
          currentQuality.width = parseInt(resolutionMatch[1]);
          currentQuality.height = parseInt(resolutionMatch[2]);
          currentQuality.resolution = `${currentQuality.width}x${currentQuality.height}`;
        }
        
        const bandwidthMatch = line.match(/BANDWIDTH=(\d+)/);
        if (bandwidthMatch) {
          currentQuality.bandwidth = parseInt(bandwidthMatch[1]);
          currentQuality.bitrate = Math.round(currentQuality.bandwidth / 1000) + 'k';
        }
        
        const codecsMatch = line.match(/CODECS="([^"]+)"/);
        if (codecsMatch) {
          currentQuality.codecs = codecsMatch[1];
        }
        
      } else if (currentQuality && line && !line.startsWith('#')) {
        // This is the URL for the current quality
        currentQuality.url = new URL(line, baseUrl).href;
        qualities.push(currentQuality);
        currentQuality = null;
      }
    }
    
    // Sort by resolution (highest first)
    qualities.sort((a, b) => {
      if (a.height && b.height) return b.height - a.height;
      if (a.bandwidth && b.bandwidth) return b.bandwidth - a.bandwidth;
      return 0;
    });
    
    console.log("✅ Parsed HLS qualities:", qualities);
    return qualities;
  } catch (error) {
    console.error("❌ Error parsing HLS playlist:", error);
    return [];
  }
}

export default {
  isCircleDomain,
  findCircleNativeVideo,
  findAllCircleVideos,
  getCircleDownloadInfo,
  isCircleDetectorAvailable
};