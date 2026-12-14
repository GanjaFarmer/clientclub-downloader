/**
 * Video Detector Coordinator
 * 
 * Coordinates all platform-specific detectors and provides a unified interface
 * for detecting videos across all supported platforms.
 */

import { findLoomEmbed, findAllLoomEmbeds, isLoomDomain } from './loom-detector.js';
import { findVimeoEmbed, extractVimeoPageInfo, isVimeoDomain, extractVimeoEmbedInfo } from './vimeo-detector.js';
import { findYouTubeEmbed, extractYouTubePageInfo, isYouTubeDomain } from './youtube-detector.js';
import { findWistiaEmbed, isWistiaDomain } from './wistia-detector.js';
import { findGoHighLevelNativeVideo, isGoHighLevelDomain } from './gohighlevel-detector.js';
import { findCircleNativeVideo, findAllCircleVideos, isCircleDomain } from './circle-detector.js';

/**
 * Detect videos using all available platform detectors
 * @returns {Object|null} Video information with platform details or null
 */
export function detectVideo() {
  console.log("🔍 Starting unified video detection...");
  
  const currentUrl = window.location.href;
  console.log("🔍 Current URL:", currentUrl);

  // Third-party sites - look for embeds only (not native content)
  const circleHeuristicElements = document.querySelector('media-theme,hls-video');
  const treatAsCircle = !isCircleDomain() && circleHeuristicElements;

  if (!isLoomDomain() && !isVimeoDomain() && !isYouTubeDomain() && 
      !isWistiaDomain() && !isCircleDomain() && !treatAsCircle) {
    console.log("🔍 Third-party site - checking for embeds only (no Circle heuristics)");
    
    // Check for embeds in priority order
    const loomEmbed = findLoomEmbed();
    if (loomEmbed) {
      console.log("✅ Found Loom embed on third-party site");
      return { ...loomEmbed, platform: "Loom" };
    }

    const vimeoEmbed = findVimeoEmbed();
    if (vimeoEmbed) {
      console.log("✅ Found Vimeo embed on third-party site");
      return { ...vimeoEmbed, platform: "Vimeo" };
    }

    const youtubeEmbed = findYouTubeEmbed();
    if (youtubeEmbed) {
      console.log("✅ Found YouTube embed on third-party site");
      return { ...youtubeEmbed, platform: "YouTube" };
    }

    const wistiaEmbed = findWistiaEmbed();
    if (wistiaEmbed) {
      console.log("✅ Found Wistia embed on third-party site");
      return { ...wistiaEmbed, platform: "Wistia" };
    }

    // Check for GoHighLevel native player
    const ghlVideo = findGoHighLevelNativeVideo();
    if (ghlVideo && (ghlVideo.m3u8Url || ghlVideo.url)) {
      console.log('✅ Found GoHighLevel native video');
      return ghlVideo;
    }

    // Heuristic Circle detection on white-label domains
    if (circleHeuristicElements) {
      console.log('🔍 Detected media-theme/hls-video on third-party domain, attempting Circle heuristic detection');
      const circleInfo = findCircleNativeVideo();
      if (circleInfo) {
        console.log('✅ Heuristic Circle detection succeeded on white-label domain');
        return circleInfo;
      } else {
        console.log('❌ Heuristic Circle detection failed despite player elements');
      }
    }

    console.log("❌ No video embeds found on third-party site");
    return null;
  }

  // Platform-specific sites - check embeds first, then native content
  
  // Loom domain
  if (isLoomDomain()) {
    console.log("🔍 On Loom domain - checking for content");
    const loomEmbed = findLoomEmbed();
    if (loomEmbed) return { ...loomEmbed, platform: "Loom" };
  }

  // Vimeo domain
  if (isVimeoDomain()) {
    console.log("🔍 On Vimeo domain - checking for content");
    const vimeoInfo = extractVimeoPageInfo();
    if (vimeoInfo) return { ...vimeoInfo, platform: "Vimeo" };
    
    const vimeoEmbed = findVimeoEmbed();
    if (vimeoEmbed) return { ...vimeoEmbed, platform: "Vimeo" };
  }

  // YouTube domain
  if (isYouTubeDomain()) {
    console.log("🔍 On YouTube domain - checking for content");
    const youtubeInfo = extractYouTubePageInfo();
    if (youtubeInfo) return { ...youtubeInfo, platform: "YouTube" };
  }

  // Wistia domain
  if (isWistiaDomain()) {
    console.log("🔍 On Wistia domain - checking for content");
    const wistiaEmbed = findWistiaEmbed();
    if (wistiaEmbed) return { ...wistiaEmbed, platform: "Wistia" };
  }

  // GoHighLevel domain
  if (isGoHighLevelDomain()) {
    console.log('🔍 On GoHighLevel-like domain - checking for native video');
    const v = findGoHighLevelNativeVideo();
    if (v) return v;
  }

  // Circle domain - check for native Circle videos
  if (isCircleDomain() || treatAsCircle) {
    console.log(`🔍 ${treatAsCircle ? 'Heuristic Circle (white-label)' : 'On Circle domain'} - checking for native content`);
    const mediaThemes = document.querySelectorAll('media-theme');
    console.log(`🔍 Found ${mediaThemes.length} media-theme elements on page`);
    const circleInfo = findCircleNativeVideo();
    if (circleInfo) {
      console.log("✅ Found Circle video:", circleInfo);
      return circleInfo;
    } else {
      console.log("❌ No Circle video found (domain match or heuristic) – will continue");
    }
  }

  console.log("❌ No videos detected on any platform");
  return null;
}

/**
 * Detect all videos on the page across all platforms
 * @returns {Array} Array of all videos found
 */
export function detectAllVideos() {
  console.log("🔍 Starting detection of all videos on page...");
  
  const allVideos = [];

  // Loom videos
  try {
    const loomVideos = findAllLoomEmbeds();
    allVideos.push(...loomVideos.map(video => ({ ...video, platform: "Loom" })));
  } catch (error) {
    console.warn("Error detecting Loom videos:", error);
  }

  // Vimeo videos (single embed detection for now)
  try {
    const vimeoEmbed = findVimeoEmbed();
    if (vimeoEmbed) {
      allVideos.push({ ...vimeoEmbed, platform: "Vimeo" });
    }
  } catch (error) {
    console.warn("Error detecting Vimeo videos:", error);
  }

  // YouTube videos (single embed detection for now)  
  try {
    const youtubeEmbed = findYouTubeEmbed();
    if (youtubeEmbed) {
      allVideos.push({ ...youtubeEmbed, platform: "YouTube" });
    }
  } catch (error) {
    console.warn("Error detecting YouTube videos:", error);
  }

  // Wistia videos (single embed detection for now)
  try {
    const wistiaEmbed = findWistiaEmbed();
    if (wistiaEmbed) {
      allVideos.push({ ...wistiaEmbed, platform: "Wistia" });
    }
  } catch (error) {
    console.warn("Error detecting Wistia videos:", error);
  }

  // Skool videos disabled

  // Circle videos
  try {
    const circleVideos = findAllCircleVideos();
    allVideos.push(...circleVideos);
  } catch (error) {
    console.warn("Error detecting Circle videos:", error);
  }

  console.log(`✅ Found ${allVideos.length} total videos across all platforms`);
  return allVideos;
}

/**
 * Enhanced detection for specific platforms with additional processing
 * @param {string} platform - Platform to detect ('loom', 'vimeo', etc.)
 * @returns {Promise<Object|null>} Enhanced video information
 */
export async function detectVideoWithEnhancements(platform) {
  let videoInfo = null;

  // Handle undefined or null platform parameter
  if (!platform || typeof platform !== 'string') {
    platform = '';
  }

  switch (platform.toLowerCase()) {
    case 'loom':
      videoInfo = findLoomEmbed();
      break;
    case 'vimeo':
      videoInfo = findVimeoEmbed();
      if (videoInfo) {
        // Enhance with oEmbed data
        videoInfo = await extractVimeoEmbedInfo(videoInfo);
      }
      break;
    case 'youtube':
      videoInfo = findYouTubeEmbed();
      break;
    case 'wistia':
      videoInfo = findWistiaEmbed();
      break;
    case 'gohighlevel':
      videoInfo = findGoHighLevelNativeVideo();
      break;
    case 'circle':
      videoInfo = findCircleNativeVideo();
      break;
    default:
      // Auto-detect
      videoInfo = detectVideo();
      if (videoInfo && videoInfo.platform === 'Vimeo') {
        videoInfo = await extractVimeoEmbedInfo(videoInfo);
      }
  }

  return videoInfo;
}

/**
 * Check what platforms are available on current page
 * @returns {Object} Object with boolean flags for each platform
 */
export function getPlatformAvailability() {
  return {
    loom: isLoomDomain() || !!findLoomEmbed(),
    vimeo: isVimeoDomain() || !!findVimeoEmbed(),
    youtube: isYouTubeDomain() || !!findYouTubeEmbed(),
    wistia: isWistiaDomain() || !!findWistiaEmbed(),
    gohighlevel: isGoHighLevelDomain() || !!findGoHighLevelNativeVideo(),
    circle: isCircleDomain() || !!findCircleNativeVideo(),
  };
}

/**
 * Get current domain type
 * @returns {string} Domain type ('loom', 'vimeo', 'youtube', 'wistia', 'skool', 'third-party')
 */
export function getCurrentDomainType() {
  if (isLoomDomain()) return 'loom';
  if (isVimeoDomain()) return 'vimeo';
  if (isYouTubeDomain()) return 'youtube';
  if (isWistiaDomain()) return 'wistia';
  if (isGoHighLevelDomain()) return 'gohighlevel';
  if (isCircleDomain()) return 'circle';
  return 'third-party';
}
