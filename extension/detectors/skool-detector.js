/**
 * Skool Video Detector
 * 
 * Detects and extracts Skool native video information from:
 * - Page props data (Next.js)
 * - Mux player elements
 * - Native video elements with blob sources
 * - Course structure data
 */

/**
 * Extract video data from Skool page props
 * @returns {Object|null} Video information from page props or null
 */
export function extractSkoolPagePropsData() {
  console.log("🔍 Extracting video data from Skool page props...");

  try {
    // Method 1: Check for __NEXT_DATA__ in window object
    if (window.__NEXT_DATA__ && window.__NEXT_DATA__.props) {
      console.log("✅ Found __NEXT_DATA__ in window object");
      const videoInfo = parseSkoolPropsForVideo(window.__NEXT_DATA__.props);
      if (videoInfo) return videoInfo;
    }

    // Method 2: Look for Next.js script tag with props data
    const nextDataScript = document.querySelector("script#__NEXT_DATA__");
    if (nextDataScript && nextDataScript.textContent) {
      console.log("✅ Found __NEXT_DATA__ script tag");
      try {
        const nextData = JSON.parse(nextDataScript.textContent);
        if (nextData.props) {
          const videoInfo = parseSkoolPropsForVideo(nextData.props);
          if (videoInfo) return videoInfo;
        }
      } catch (parseError) {}
    }

    // Method 3: Look for any script tag containing the props pattern
    const scriptTags = document.querySelectorAll("script");
    for (const script of scriptTags) {
      const content = script.textContent || script.innerHTML;
      if (
        content &&
        content.includes("videoStream") &&
        content.includes("videoLink")
      ) {
        console.log("✅ Found script with video data");
        try {
          // Try to extract JSON from the script content
          const jsonMatch = content.match(/\{[\s\S]*"videoStream"[\s\S]*\}/);
          if (jsonMatch) {
            const propsData = JSON.parse(jsonMatch[0]);
            const videoInfo = parseSkoolPropsForVideo({ props: propsData });
            if (videoInfo) return videoInfo;
          }
        } catch (parseError) {}
      }
    }

    console.log("❌ No Skool video props data found");
    return null;
  } catch (error) {
    console.error("❌ Error extracting Skool page props data:", error);
    return null;
  }
}

/**
 * Parse Skool props data structure to extract video information
 * @param {Object} props - The props object from Next.js data
 * @returns {Object|null} Parsed video info or null
 */
export function parseSkoolPropsForVideo(props) {
  console.log("🔍 Parsing props structure for video data...");

  try {
    // Navigate through the props structure to find video data
    const pageProps = props.pageProps;
    if (!pageProps) {
      console.log("❌ No pageProps found");
      return null;
    }

    // Check for selectedModule in course structure
    const selectedModule = pageProps.selectedModule;
    const course = pageProps.course;

    if (selectedModule && course && course.children) {
      console.log("✅ Found course structure with selectedModule");

      // Find the selected module in the course children
      const videoModule = findModuleInCourse(course.children, selectedModule);

      if (videoModule && videoModule.course && videoModule.course.metadata) {
        const metadata = videoModule.course.metadata;

        if (metadata.videoStream || metadata.videoLink) {
          console.log("✅ Found video data in selected module");

          return {
            id: videoModule.course.id,
            title: metadata.title || document.title || "Skool Video",
            videoStream: metadata.videoStream,
            videoLink: metadata.videoLink,
            thumbnail: metadata.videoThumbnail,
            duration: metadata.videoLenMs
              ? Math.round(metadata.videoLenMs / 1000)
              : null,
          };
        }
      }
    }

    // Fallback: Look for any video data in the course structure
    if (course && course.children) {
      console.log("🔍 Searching all modules for video data...");

      const videoModule = findAnyVideoInCourse(course.children);
      if (videoModule && videoModule.course && videoModule.course.metadata) {
        const metadata = videoModule.course.metadata;

        if (metadata.videoStream || metadata.videoLink) {
          console.log("✅ Found video data in course modules");

          return {
            id: videoModule.course.id,
            title: metadata.title || document.title || "Skool Video",
            videoStream: metadata.videoStream,
            videoLink: metadata.videoLink,
            thumbnail: metadata.videoThumbnail,
            duration: metadata.videoLenMs
              ? Math.round(metadata.videoLenMs / 1000)
              : null,
          };
        }
      }
    }

    console.log("❌ No video data found in props structure");
    return null;
  } catch (error) {
    console.error("❌ Error parsing props for video:", error);
    return null;
  }
}

/**
 * Find a specific module by ID in course structure
 * @param {Array} children - Course children array
 * @param {string} moduleId - Module ID to find
 * @returns {Object|null} Found module or null
 */
function findModuleInCourse(children, moduleId) {
  for (const child of children) {
    if (child.course && child.course.id === moduleId) {
      return child;
    }

    if (child.children) {
      const found = findModuleInCourse(child.children, moduleId);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Find any module with video data in course structure
 * @param {Array} children - Course children array
 * @returns {Object|null} First module with video data or null
 */
function findAnyVideoInCourse(children) {
  for (const child of children) {
    if (child.course && child.course.metadata) {
      const metadata = child.course.metadata;
      if (metadata.videoStream || metadata.videoLink) {
        return child;
      }
    }

    if (child.children) {
      const found = findAnyVideoInCourse(child.children);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Finds Skool native videos with authenticated URLs
 * @returns {Object|null} First Skool native video found or null
 */
export function findSkoolNativeVideo() {
  console.log("🔍 Searching for Skool native videos...");

  const hostname = window.location.hostname || '';
  const onSkoolDomain = hostname.includes('skool.com');
  if (!onSkoolDomain) {
    console.log('🔍 Not on skool.com, attempting Skool detection for potential white-label site');
  }

  // Check for native video elements with blob sources or Mux player elements
  const videoElements = document.querySelectorAll('video[src^="blob:"]');
  const muxPlayerElements = document.querySelectorAll('mux-player');

  if (videoElements.length > 0 || muxPlayerElements.length > 0) {
    console.log(`✅ Found ${videoElements.length} blob video element(s) and ${muxPlayerElements.length} mux-player element(s)`);

    // Try to extract video info from page props data
    const pagePropsInfo = extractSkoolPagePropsData();

    if (pagePropsInfo) {
      console.log("✅ Found video info in page props data");
      console.log("🔍 DEBUG: pagePropsInfo.videoLink =", pagePropsInfo.videoLink);

      // Check if this is actually a different platform's video embedded in Skool
      let platform = null;
      let isSkoolNative = false;

      if (pagePropsInfo.videoLink) {
        console.log("🔍 DEBUG: Checking videoLink for platform detection:", pagePropsInfo.videoLink);

        if (pagePropsInfo.videoLink.includes("loom.com")) {
          console.log("🎬 DETECTED LOOM VIDEO EMBEDDED IN SKOOL:", pagePropsInfo.videoLink);
          console.log("🔍 DEBUG: Returning null - this should be handled by Loom detection, not Skool");
          return null; // This should be handled by Loom detection, not Skool
        } else if (pagePropsInfo.videoLink.includes("vimeo.com")) {
          console.log("🎬 DETECTED VIMEO VIDEO EMBEDDED IN SKOOL:", pagePropsInfo.videoLink);
          console.log("🔍 DEBUG: Returning null - this should be handled by Vimeo detection, not Skool");
          return null; // This should be handled by Vimeo detection, not Skool
        } else if (
          pagePropsInfo.videoLink.includes("youtube.com") ||
          pagePropsInfo.videoLink.includes("youtu.be")
        ) {
          console.log("🎬 DETECTED YOUTUBE VIDEO EMBEDDED IN SKOOL:", pagePropsInfo.videoLink);
          console.log("🔍 DEBUG: Returning null - this should be handled by YouTube detection, not Skool");
          return null; // This should be handled by YouTube detection, not Skool
        } else if (pagePropsInfo.videoLink.includes("wistia.com")) {
          console.log("🎬 DETECTED WISTIA VIDEO EMBEDDED IN SKOOL:", pagePropsInfo.videoLink);
          console.log("🔍 DEBUG: Returning null - this should be handled by Wistia detection, not Skool");
          return null; // This should be handled by Wistia detection, not Skool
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
          console.log("🔍 DEBUG: videoLink doesn't match any known platforms, checking if truly Skool native");
          // Continue to check if it's truly a Skool native video
        }
      }

      // Verify this is truly a Skool native video
      const hasNativeVideoElement = 
        // Check blob video elements
        (videoElements.length > 0 &&
         Array.from(videoElements).some(v => 
           v.src && (v.src.startsWith("blob:") || v.src.includes('.m3u8') || v.src.includes('.mpd'))
         )) ||
        // Check mux-player elements
        (muxPlayerElements.length > 0 &&
         Array.from(muxPlayerElements).some(player => {
           const playbackId = player.getAttribute("playback-id");
           return playbackId && playbackId.length > 0;
         }));
      
      const hasValidVideoStream = typeof pagePropsInfo.videoStream === 'string' &&
        (
          pagePropsInfo.videoStream.includes('.m3u8') ||
          pagePropsInfo.videoStream.includes('.mpd') ||
          pagePropsInfo.videoStream.includes('mux') ||
          pagePropsInfo.videoStream.includes('cdn') ||
          pagePropsInfo.videoStream.includes('video')
        );

      if (hasNativeVideoElement && hasValidVideoStream) {
        console.log("🎓 CONFIRMED SKOOL NATIVE VIDEO with proper native video sources");
        
        return {
          id: pagePropsInfo.id,
          playbackId: pagePropsInfo.id,
          title: pagePropsInfo.title,
          url: pagePropsInfo.videoLink || pagePropsInfo.videoStream,
          m3u8Url: pagePropsInfo.videoStream,
          thumbnail: pagePropsInfo.thumbnail,
          videoLink: pagePropsInfo.videoLink,
          element: videoElements[0] || muxPlayerElements[0],
          platform: platform || "Skool",
          source: "native_video_props",
          pageUrl: window.location.href,
          pageTitle: document.title,
          isSkoolNative: isSkoolNative || true,
          duration: pagePropsInfo.duration,
          authContext: {
            origin: location.origin,
            referrer: document.referrer || location.href,
            cookies: typeof document !== 'undefined' ? (document.cookie || '').length > 0 : false,
          },
        };
      } else {
        console.log("🔍 DEBUG: Insufficient evidence of Skool native video");
        console.log("🔍 DEBUG: hasNativeVideoElement =", hasNativeVideoElement);
        console.log("🔍 DEBUG: hasValidVideoStream =", hasValidVideoStream);
        console.log("🔍 DEBUG: videoElements found:", videoElements.length);
        console.log("🔍 DEBUG: muxPlayerElements found:", muxPlayerElements.length);
        Array.from(videoElements).forEach((el, idx) => {
          console.log(`🔍 DEBUG: Video Element ${idx}:`, {
            tagName: el.tagName,
            src: el.getAttribute('src')
          });
        });
        Array.from(muxPlayerElements).forEach((el, idx) => {
          console.log(`🔍 DEBUG: Mux Player ${idx}:`, {
            tagName: el.tagName,
            playbackId: el.getAttribute('playback-id'),
            customDomain: el.getAttribute('custom-domain')
          });
        });
        return null;
      }
    }

    // Fallback if no props data found but we have video elements on Skool domain
    console.log("⚠️ No page props data found, extracting from DOM as fallback");
    const videoElement = videoElements[0];
    const title = document.title || "Skool Video";

    // Try to find thumbnail
    let thumbnail = null;
    if (videoElement.poster) {
      thumbnail = videoElement.poster;
    }

    return {
      id: "skool-native-video",
      playbackId: "skool-native-video",
      title: title,
      url: window.location.href,
      element: videoElement,
      platform: "Skool",
      source: "native_video_fallback",
      pageUrl: window.location.href,
      pageTitle: document.title,
      isSkoolNative: true,
      thumbnail: thumbnail,
      authContext: {
        origin: location.origin,
        referrer: document.referrer || location.href,
        cookies: typeof document !== 'undefined' ? (document.cookie || '').length > 0 : false,
      },
    };
  }

  console.log("❌ No Skool native videos found");
  return null;
}

/**
 * Find all Skool native videos on the page
 * @returns {Array} Array of all Skool native videos found
 */
export function findAllSkoolNativeVideos() {
  const allVideos = [];
  
  // Look for mux-player elements (Skool's video player)
  const muxPlayers = document.querySelectorAll("mux-player");
  
  muxPlayers.forEach((muxPlayer) => {
    const playbackId = muxPlayer.getAttribute("playback-id");
    if (playbackId) {
      console.log("✅ Found Skool mux-player with playback ID:", playbackId);
      
      // Extract additional info
      let m3u8Url = null;
      let thumbnail = null;
      
      if (muxPlayer.getAttribute("src")) {
        m3u8Url = muxPlayer.getAttribute("src");
      } else {
        const customDomain = muxPlayer.getAttribute("custom-domain") || "stream.video.skool.com";
        m3u8Url = `https://${customDomain}/${playbackId}.m3u8`;
      }
      
      if (muxPlayer.getAttribute("poster")) {
        thumbnail = muxPlayer.getAttribute("poster");
      } else {
        const customDomain = muxPlayer.getAttribute("custom-domain") || "image.video.skool.com";
        thumbnail = `https://${customDomain}/${playbackId}/thumbnail.webp`;
      }
      
      const title = muxPlayer.getAttribute("title") || 
                   muxPlayer.getAttribute("metadata-video-title") ||
                   document.title ||
                   "Skool Video";
      
      allVideos.push({
        id: playbackId,
        playbackId: playbackId,
        title: title,
        m3u8Url: m3u8Url,
        thumbnail: thumbnail,
        element: muxPlayer,
        platform: "Skool",
        source: "mux_player",
        pageUrl: window.location.href,
        pageTitle: document.title,
        isSkoolNative: true,
      });
    }
  });
  
  // Also check for the main Skool native video
  const mainVideo = findSkoolNativeVideo();
  if (mainVideo && !allVideos.find(v => v.id === mainVideo.id)) {
    allVideos.push(mainVideo);
  }
  
  console.log(`✅ Found ${allVideos.length} Skool native videos total`);
  return allVideos;
}

/**
 * Check if current page is a Skool domain
 * @returns {boolean}
 */
export function isSkoolDomain() {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname || '';
  if (host.includes('skool.com')) return true;

  try {
    if (typeof document !== 'undefined') {
      if (document.querySelector('[data-skool-app]')) return true;

      const scriptMatch = Array.from(document.scripts || []).some((script) => {
        const src = script.src || '';
        const content = script.textContent || '';
        return src.includes('skool') || content.includes('skoolcdn');
      });
      if (scriptMatch) return true;

      const linkMatch = Array.from(document.querySelectorAll('link[href]') || []).some((link) => {
        const href = link.getAttribute('href') || '';
        return href.includes('skoolcdn') || href.includes('skool.com');
      });
      if (linkMatch) return true;
    }
  } catch (_) {}

  return false;
}
