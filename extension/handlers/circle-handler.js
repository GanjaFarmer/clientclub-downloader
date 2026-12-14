// =================================================================================
// CIRCLE HANDLER
// =================================================================================

const SITE_NAME = (globalThis.SiteConfig && globalThis.SiteConfig.SITE_NAME) || "ClientClub";

export class CircleHandler {
  constructor(utils) {
    this.utils = utils;
  }

  // Provide registry accessor consistent with other handlers if needed
  getRegistry() {
    return this.utils?.downloadTaskRegistry || this.utils?.registry || { trackChromeDownload: () => {} };
  }

  isDownloadCancelled() {
    try {
      const state = this.utils?.getGlobalState?.();
      return !!state?.downloadCancelled;
    } catch (_) {
      return false;
    }
  }

  /**
   * Safely returns the current download ID associated with this handler
   */
  getCurrentDownloadId() {
    return this.utils && this.utils.currentDownloadId
      ? this.utils.currentDownloadId
      : null;
  }

  // The content-script proxy answers in base64 because extension messages are JSON.
  proxyBytes(response) {
    if (response?.dataType !== 'base64' || typeof response?.data !== 'string') {
      throw new Error('Invalid proxy response format');
    }
    const binary = atob(response.data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  /**
   * Download a Circle video with progress tracking
   * @param {Object} videoInfo - Video information 
   * @param {string|null} downloadId - Download ID from queue system
   */
  async downloadVideo(videoInfo, downloadId = null) {
    console.log(`🔵 Starting background ${SITE_NAME} download for: "${videoInfo.title}"`);

    // Use provided downloadId or get from utils (queue system should always provide this now)
    const actualDownloadId = downloadId || this.utils.currentDownloadId;
    if (!actualDownloadId) {
      throw new Error('No download ID available - queue system error');
    }
    console.log(`🔵 Using download ID: ${actualDownloadId}`);

    const globalState = this.utils.getGlobalState();
    this.utils.setGlobalState({
      activeDownloads: globalState.activeDownloads + 1,
    });

    try {
      const fileName = this.utils.sanitizeFileName(videoInfo.title) + ".mp4";

      // Get active tab for content script communication
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });
      if (!tab) throw new Error("No active tab found to extract video info.");

      this.utils.sendProgressToPopup(0, `Extracting ${SITE_NAME} video information...`, "", actualDownloadId);

      // Get Circle video info from content script
      const response = await chrome.tabs.sendMessage(tab.id, {
        action: "findCircleNativeVideo",
        videoInfo: videoInfo,
      });

      if (!response || !response.success || !response.embedInfo) {
        throw new Error(
          response.error || `Failed to extract ${SITE_NAME} video information.`
        );
      }

      const circleVideoInfo = response.embedInfo;
      console.log(`✅ Found ${SITE_NAME} video info:`, circleVideoInfo);

      // Check if we have a direct download URL
      if (circleVideoInfo.downloadUrl) {
        console.log(`🎯 Using direct download URL from ${SITE_NAME} media-theme`);
        await this.downloadDirectVideo(circleVideoInfo.downloadUrl, fileName, tab.id, actualDownloadId);
      } else if (circleVideoInfo.isHLS || circleVideoInfo.src?.includes('.m3u8')) {
        console.log(`📺 Processing HLS stream from ${SITE_NAME}`);
        await this.downloadHLSVideo(circleVideoInfo.src, fileName, tab.id, actualDownloadId);
      } else if (circleVideoInfo.src) {
        console.log(`🎬 Processing direct video URL from ${SITE_NAME}`);
        await this.downloadDirectVideo(circleVideoInfo.src, fileName, tab.id, actualDownloadId);
      } else {
        throw new Error(`No downloadable video source found in ${SITE_NAME} video info`);
      }
      
    } catch (error) {
      console.error(`❌ ${SITE_NAME} background download failed:`, error);
      
      // Check if this was a cancellation rather than an actual error
      if (error.message.includes('cancelled by user')) {
        console.log('🚫 Download was cancelled, sending cancellation notification');
        this.utils.sendDownloadCancelled(`${SITE_NAME} download cancelled`);
      } else {
        this.utils.sendDownloadError(`${SITE_NAME} Download Failed: ${error.message}`);
      }
      
      const globalState = this.utils.getGlobalState();
      this.utils.setGlobalState({
        activeDownloads: Math.max(0, globalState.activeDownloads - 1),
      });
      throw error;
    }
  }

  /**
   * Download a direct video file (MP4 or other direct formats)
   * @param {string} videoUrl - Direct video URL
   * @param {string} fileName - Output filename
   * @param {number} tabId - Active tab ID for content script communication
   * @param {string} downloadId - Download ID for tracking
   */
  async downloadDirectVideo(videoUrl, fileName, tabId, downloadId) {
    console.log(`🎯 Downloading direct ${SITE_NAME} video: ${videoUrl.substring(0, 120)}...`);
    this.utils.sendProgressToPopup(10, "Starting direct video download...", "", downloadId);
    try {
      // First attempt: leverage existing generic downloadFile utility (handles chrome.downloads + fetch fallback)
      await this.utils.downloadFile(videoUrl, fileName, downloadId);
      this.utils.sendProgressToPopup(100, "Download complete!", "", downloadId);
      const globalState = this.utils.getGlobalState();
      this.utils.setGlobalState({ activeDownloads: Math.max(0, globalState.activeDownloads - 1) });
    } catch (primaryError) {
      console.warn("⚠️ Primary direct download failed, trying authenticated proxy path:", primaryError?.message || primaryError);
      try {
        this.utils.sendProgressToPopup(30, "Fetching via authenticated proxy...", "", downloadId);
        const response = await chrome.tabs.sendMessage(tabId, {
          action: "proxyAuthenticatedRequest",
          url: videoUrl,
          options: { method: 'GET' }
        });
        if (!response || !response.success) {
          throw new Error(response?.error || 'Proxy fetch failed');
        }
        this.utils.sendProgressToPopup(55, "Processing video data...", "", downloadId);
        const videoBlob = new Blob([this.proxyBytes(response)], { type: 'video/mp4' });

        // Fallback creation function (service worker may not have createObjectURL)
        const blobToDataUrl = async (blob) => {
          const arrayBuffer = await blob.arrayBuffer();
          const bytes = new Uint8Array(arrayBuffer);
            let binary = '';
            for (let i = 0; i < bytes.length; i++) {
              binary += String.fromCharCode(bytes[i]);
            }
            const base64 = btoa(binary);
            return `data:video/mp4;base64,${base64}`;
        };

        let downloadUrl = null;
        if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
          try { downloadUrl = URL.createObjectURL(videoBlob); } catch (_) { downloadUrl = null; }
        }
        if (!downloadUrl) {
          this.utils.sendProgressToPopup(70, "Encoding video (fallback)...", "", downloadId);
          downloadUrl = await blobToDataUrl(videoBlob);
        }
        this.utils.sendProgressToPopup(90, "Starting file download...", "", downloadId);
        await chrome.downloads.download({ url: downloadUrl, filename: fileName, saveAs: false });
        this.utils.sendProgressToPopup(100, "Download complete!", "", downloadId);
        if (downloadUrl.startsWith('blob:')) {
          setTimeout(() => { try { URL.revokeObjectURL(downloadUrl); } catch(_){} }, 60000);
        }
        const globalState = this.utils.getGlobalState();
        this.utils.setGlobalState({ activeDownloads: Math.max(0, globalState.activeDownloads - 1) });
      } catch (fallbackError) {
        console.error(`❌ ${SITE_NAME} direct download failed (all strategies):`, fallbackError);
        throw fallbackError;
      }
    }
  }

  /**
   * Download an HLS video stream by processing segments
   * @param {string} hlsUrl - HLS playlist URL
   * @param {string} fileName - Output filename
   * @param {number} tabId - Active tab ID for content script communication
   * @param {string} downloadId - Download ID for tracking
   */
  async downloadHLSVideo(hlsUrl, fileName, tabId, downloadId) {
    console.log(`📺 Downloading ${SITE_NAME} HLS video: ${hlsUrl.substring(0, 100)}...`);
    
    this.utils.sendProgressToPopup(5, "Fetching HLS manifest...", "", downloadId);

    try {
      // Get the HLS manifest via content script
      const manifestResponse = await chrome.tabs.sendMessage(tabId, {
        action: "proxyAuthenticatedRequest",
        url: hlsUrl,
        options: {
          method: 'GET'
        }
      });

      if (!manifestResponse || !manifestResponse.success) {
        throw new Error(`Failed to fetch HLS manifest: ${manifestResponse?.error || 'Unknown error'}`);
      }

      // Parse manifest text
      const manifestText = new TextDecoder().decode(this.proxyBytes(manifestResponse));
      console.log("✅ HLS manifest fetched successfully");

      this.utils.sendProgressToPopup(10, "Parsing HLS manifest...", "", downloadId);

      // Parse segment URLs from manifest
      const segmentLines = manifestText.split('\n').filter(line => 
        line && !line.startsWith('#') && line.trim().length > 0
      );
      
      if (segmentLines.length === 0) {
        throw new Error("No video segments found in HLS manifest");
      }

      console.log(`📊 Found ${segmentLines.length} video segments`);
      const totalSegments = segmentLines.length;

      this.utils.sendProgressToPopup(15, `Found ${totalSegments} segments, downloading...`, "", downloadId);

      // Download all segments
      const segments = [];
      let completedSegments = 0;

      for (let i = 0; i < segmentLines.length; i++) {
        // Check for cancellation
        if (this.utils.isDownloadCancelled()) {
          throw new Error('Download cancelled by user');
        }

        const segmentUrl = segmentLines[i];
        
        // Make segment URL absolute if needed
        const fullSegmentUrl = segmentUrl.startsWith('http') ? 
          segmentUrl : 
          new URL(segmentUrl, hlsUrl).href;

        console.log(`📥 Downloading segment ${i + 1}/${totalSegments}: ${fullSegmentUrl.substring(0, 100)}...`);

        const segmentResponse = await chrome.tabs.sendMessage(tabId, {
          action: "proxyAuthenticatedRequest",
          url: fullSegmentUrl,
          options: {
            method: 'GET'
          }
        });

        if (!segmentResponse || !segmentResponse.success) {
          throw new Error(`Failed to download segment ${i + 1}: ${segmentResponse?.error || 'Unknown error'}`);
        }

        segments.push(this.proxyBytes(segmentResponse));
        completedSegments++;
        
        const progress = 15 + Math.round((completedSegments / totalSegments) * 70); // 15-85% range
        this.utils.sendProgressToPopup(
          progress, 
          `Downloaded ${completedSegments}/${totalSegments} segments`, 
          "", 
          downloadId
        );
      }

      this.utils.sendProgressToPopup(90, "Combining video segments...", "", downloadId);

      // Combine all segments into one file
      const totalLength = segments.reduce((sum, segment) => sum + segment.length, 0);
      const combinedVideo = new Uint8Array(totalLength);
      let offset = 0;
      
      for (const segment of segments) {
        combinedVideo.set(segment, offset);
        offset += segment.length;
      }

      console.log(`📁 Combined video file size: ${(combinedVideo.length / 1024 / 1024).toFixed(2)} MB`);

      // Create blob and trigger download with fallback that doesn't rely on object URLs existing in SW
      const videoBlob = new Blob([combinedVideo], { type: 'video/mp4' });
      const blobToDataUrl = async (blob) => {
        const arrayBuffer = await blob.arrayBuffer();
        const bytes = new Uint8Array(arrayBuffer);
        let binary = '';
        for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
        return `data:video/mp4;base64,${btoa(binary)}`;
      };
      let downloadUrl = null;
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        try { downloadUrl = URL.createObjectURL(videoBlob); } catch(_) { downloadUrl = null; }
      }
      if (!downloadUrl) {
        this.utils.sendProgressToPopup(92, "Encoding combined video (fallback)...", "", downloadId);
        downloadUrl = await blobToDataUrl(videoBlob);
      }
      this.utils.sendProgressToPopup(95, "Starting file download...", "", downloadId);
      await chrome.downloads.download({ url: downloadUrl, filename: fileName, saveAs: false });
      this.utils.sendProgressToPopup(100, "Download completed!", "", downloadId);
      if (downloadUrl.startsWith('blob:')) {
        setTimeout(() => { try { URL.revokeObjectURL(downloadUrl); } catch(_){} }, 60000);
      }
      const globalState = this.utils.getGlobalState();
      this.utils.setGlobalState({ activeDownloads: Math.max(0, globalState.activeDownloads - 1) });
    } catch (error) {
      console.error(`❌ ${SITE_NAME} HLS download failed:`, error);
      throw error;
    }
  }

  /**
   * Find Circle video embed on current page
   * @param {number} tabId - Tab ID to search in
   * @returns {Promise<Object|null>} Video information or null
   */
  async findEmbed(request, sender, sendResponse) {
    try {
      console.log(`🔍 Searching for ${SITE_NAME} video embed...`);

      let targetTabId = null;
      // Prefer explicit tabId from request
      if (request && typeof request.tabId === 'number') {
        targetTabId = request.tabId;
      } else if (sender && sender.tab && typeof sender.tab.id === 'number') {
        targetTabId = sender.tab.id;
      } else {
        // Fallback: active tab in current window
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tabs && tabs[0]) targetTabId = tabs[0].id;
      }

      if (typeof targetTabId !== 'number') {
        console.warn(`⚠️ No tabId available for ${SITE_NAME} findEmbed`);
        sendResponse?.({ success: false, error: 'No tabId available' });
        return;
      }

      const response = await chrome.tabs.sendMessage(targetTabId, { action: 'findCircleNativeVideo' });
      if (response && response.success && response.embedInfo) {
        console.log(`✅ Found ${SITE_NAME} video:`, response.embedInfo);
        sendResponse?.({ success: true, embedInfo: response.embedInfo });
        return;
      }
      console.log(`❌ No ${SITE_NAME} video found`);
      sendResponse?.({ success: false, error: `No ${SITE_NAME} video found` });
    } catch (error) {
      console.error(`❌ Error finding ${SITE_NAME} embed:`, error);
      sendResponse?.({ success: false, error: error?.message || String(error) });
    }
  }

  /**
   * Extract video information from Circle page
   * @param {string} videoUrl - Circle video page URL
   * @returns {Promise<Object|null>} Video information or null
   */
  async extractVideoInfo(videoUrl) {
    try {
      console.log(`🔍 Extracting ${SITE_NAME} video info from URL:`, videoUrl);
      
      // For Circle, we need to be on the actual page to detect the video
      // since the video information is embedded in the DOM
      const tabs = await chrome.tabs.query({ url: `*://*circle.so/*` });
      
      if (tabs.length === 0) {
        console.log(`❌ No ${SITE_NAME} tabs found - need to be on ${SITE_NAME} page`);
        return null;
      }

      // Try each Kajabi tab
      for (const tab of tabs) {
        const response = await chrome.tabs.sendMessage(tab.id, {
          action: "findCircleNativeVideo"
        });

        if (response && response.success && response.embedInfo) {
          console.log(`✅ Found ${SITE_NAME} video info:`, response.embedInfo);
          return response.embedInfo;
        }
      }

      console.log(`❌ No ${SITE_NAME} video found in any open tabs`);
      return null;
    } catch (error) {
      console.error(`❌ Error extracting ${SITE_NAME} video info:`, error);
      return null;
    }
  }

  /**
   * Get all Circle videos on current page
   * @param {number} tabId - Tab ID to search in
   * @returns {Promise<Array>} Array of video information objects
   */
  async getAllVideos(tabId) {
    try {
      console.log(`🔍 Getting all ${SITE_NAME} videos...`);
      const response = await chrome.tabs.sendMessage(tabId, {
        action: "getAllCircleVideos"
      });

      if (response && Array.isArray(response)) {
        console.log(`✅ Found ${response.length} ${SITE_NAME} videos`);
        return response;
      }

      console.log(`❌ No ${SITE_NAME} videos found`);
      return [];
    } catch (error) {
      console.error(`❌ Error getting all ${SITE_NAME} videos:`, error);
      return [];
    }
  }
}
