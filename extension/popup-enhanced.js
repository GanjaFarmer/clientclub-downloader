// =================================================================================================
//
//        UNIFIED POPUP SCRIPT - LOOM & VIMEO EMBEDDED VIDEO DOWNLOADER
//
// =================================================================================================

document.addEventListener("DOMContentLoaded", () => {
  console.log("🚀 Unified popup script loaded and DOM ready");

  // DOM Elements
  const statusDiv = document.getElementById("status");
  const videoInfoDiv = document.getElementById("videoInfo");
  const downloadBtn = document.getElementById("downloadBtn");
  const passwordSection = document.getElementById("passwordSection");
  const passwordInput = document.getElementById("passwordInput");
  const helpBtn = document.getElementById("helpBtn");
  const helpTextDisplay = document.getElementById("helpTextDisplay");
  const bootSplash = document.getElementById("bootSplash");
  const activationSection = document.getElementById("activationSection");
  const mainContent = document.getElementById("mainContent");
  const licenseKeyInput = document.getElementById("licenseKeyInput");
  const emailInput = document.getElementById("emailInput");
  const activateBtn = document.getElementById("activateBtn");
  const activationStatus = document.getElementById("activationStatus");
  const embedDetected = document.getElementById("embedDetected");
  const qualitySection = document.getElementById("qualitySection");
  const qualitySelect = document.getElementById("qualitySelect");
  const youtubeUrlSection = document.getElementById("youtubeUrlSection");
  const youtubeUrlInput = document.getElementById("youtubeUrl");
  const copyUrlBtn = document.getElementById("copyUrlBtn");
  const ytDlpMacBtn = document.getElementById("ytDlpMacBtn");
  const ytDlpWindowsBtn = document.getElementById("ytDlpWindowsBtn");
  const progressContainer = document.getElementById("progress");
  const progressFill = document.getElementById("progressFill");
  const progressText = document.getElementById("progressText");
  const progressSpeed = document.getElementById("progressSpeed");
  const cancelBtn = document.getElementById("cancelBtn");
  const siteName = (window.SiteConfig && window.SiteConfig.SITE_NAME) || "ClientClub";
  
  // Progress elements (simplified for side panel mode)
  const singleProgress = document.getElementById("singleProgress");

  console.log("✅ All DOM elements loaded");

  // Apply SiteConfig product link if available
  try {
    const buyKeyLinkEl = document.getElementById("buyKeyLink");
    if (buyKeyLinkEl && window.SiteConfig && window.SiteConfig.PRODUCT_URL) {
      buyKeyLinkEl.href = window.SiteConfig.PRODUCT_URL;
    }
  } catch {}

  // State Variables
  let currentVideoInfo = null;
  let downloadInProgress = false;
  let detectedPlatform = null; // 'Loom', 'Vimeo', 'YouTube', 'Wistia', 'Skool', or Kajabi
  let hasDownloadAccess = false;
  let hasActiveDownload = false;
  
  // Duplicate download prevention
  const activeVideoUrls = new Set(); // Track currently downloading URLs

  // =================================================================================
  // UTILITY FUNCTIONS
  // =================================================================================

  async function loadThumbnailFromContentScript(url) {
    try {
      console.log("🖼️ Loading thumbnail via content script:", url);

      // Get the active tab to send message to content script
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });
      if (!tab) {
        console.error("❌ No active tab found for thumbnail loading");
        throw new Error("No active tab found");
      }

      console.log("🖼️ Sending fetchThumbnail message to tab:", tab.id);
      
      const response = await chrome.tabs.sendMessage(tab.id, {
        action: "fetchThumbnail",
        url: url,
      });

      console.log("🖼️ Received response from content script:", response);

      if (response && response.success) {
        console.log("✅ Thumbnail loaded successfully via content script");
        return response.dataUrl;
      } else {
        console.warn(
          "⚠️ Content script thumbnail fetch returned no data; trying proxy.",
          response ? response.error : "No response received"
        );
        // Fall through to proxy attempt below
      }
    } catch (error) {
      const msg = (error && (error.message || String(error))) || "";
      const noReceiver =
        msg.includes("Receiving end does not exist") ||
        msg.includes("Could not establish connection");

      if (noReceiver) {
        console.log(
          "ℹ️ Content script unavailable; switching to background proxy."
        );
      } else {
        console.warn(
          "⚠️ Thumbnail via content script failed; trying background proxy:",
          msg
        );
      }
    }

    // Fallback: Try using background script proxy (used when content script not available)
    try {
      const fallbackResponse = await chrome.runtime.sendMessage({
        action: "loadThumbnailProxy",
        url: url,
      });

      if (fallbackResponse && fallbackResponse.success) {
        console.log("✅ Thumbnail loaded via background proxy");
        return fallbackResponse.dataUrl;
      }
    } catch (fallbackError) {
      console.error("❌ Background proxy thumbnail load failed:", fallbackError);
    }
    // Both methods failed
    console.error("❌ Unable to load thumbnail via content script or proxy");
    return null;
  }

  function showStatus(message, type = "info") {
    // Clear any previous content
    statusDiv.innerHTML = "";
    statusDiv.className = `status ${type}`;

    // Check if this is the generic "Navigate to..." message
    if (
      message.includes("Navigate to") &&
      message.includes("video page to begin")
    ) {
      // Create text span
      const textSpan = document.createElement("span");
      textSpan.textContent = message;
      statusDiv.appendChild(textSpan);

      // Create refresh button
      const refreshBtn = document.createElement("button");
      refreshBtn.textContent = "Refresh";
      refreshBtn.className = "refresh-btn";
      refreshBtn.style.marginLeft = "10px";
      refreshBtn.style.padding = "4px 8px";
      refreshBtn.style.fontSize = "12px";
      refreshBtn.style.border = "1px solid #ccc";
      refreshBtn.style.borderRadius = "4px";
      refreshBtn.style.background = "#f5f5f5";
      refreshBtn.style.cursor = "pointer";
      refreshBtn.title = "Try to detect video again";

      // Add click handler to refresh detection
      refreshBtn.addEventListener("click", () => {
        console.log("🔄 Refresh button clicked - retrying video detection");
        showStatus("Checking current page for videos...", "loading");
        checkCurrentTabForVideo();
      });

      statusDiv.appendChild(refreshBtn);
    } else {
      // For other messages, just set text content
      statusDiv.textContent = message;
    }

    console.log(`Status [${type}]: ${message}`);
  }

  function updateShellVisibility() {
    const shouldShowMain = hasDownloadAccess || hasActiveDownload;
    if (shouldShowMain) {
      activationSection.classList.add("hidden");
      mainContent.classList.remove("hidden");
      try {
        if (bootSplash) bootSplash.classList.add("hidden");
      } catch {}
      return;
    }

    activationSection.classList.remove("hidden");
    mainContent.classList.add("hidden");
    try {
      if (bootSplash) bootSplash.classList.add("hidden");
    } catch {}
  }

  function updateDownloadActionAvailability() {
    downloadBtn.disabled = !hasDownloadAccess || downloadInProgress || !currentVideoInfo;
  }

  async function queryBackgroundDownloadState() {
    try {
      const response = await new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({ action: "checkDownloadStatus" }, (reply) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          resolve(reply || null);
        });
      });

      return {
        inProgress: Boolean(response?.success && response?.inProgress),
        currentProgress: response?.currentProgress || null,
      };
    } catch (error) {
      console.log("Could not query background download state:", error);
      return { inProgress: false, currentProgress: null };
    }
  }


  // =================================================================================
  // DUPLICATE DOWNLOAD PREVENTION
  // =================================================================================

  function checkDuplicateDownload(videoUrl) {
    if (!videoUrl) return false;
    
    // Normalize URL for comparison
    let normalizedUrl = videoUrl;
    try {
      const url = new URL(videoUrl);
      normalizedUrl = url.hostname + url.pathname;
    } catch (e) {
      // Use original URL if parsing fails
    }
    
    return activeVideoUrls.has(normalizedUrl);
  }

  function addActiveDownloadUrl(videoUrl) {
    if (!videoUrl) return;
    
    try {
      const url = new URL(videoUrl);
      const normalizedUrl = url.hostname + url.pathname;
      activeVideoUrls.add(normalizedUrl);
    } catch (e) {
      activeVideoUrls.add(videoUrl);
    }
  }

  function removeActiveDownloadUrl(videoUrl) {
    if (!videoUrl) return;
    
    try {
      const url = new URL(videoUrl);
      const normalizedUrl = url.hostname + url.pathname;
      activeVideoUrls.delete(normalizedUrl);
    } catch (e) {
      activeVideoUrls.delete(videoUrl);
    }
  }

  function showProgress(percentage, status, speed = "") {
    console.log(`📊 Progress: ${percentage}% - ${status}`);

    downloadInProgress = true;
    hasActiveDownload = true;

    // Store download state
    chrome.storage.local.set({
      downloadInProgress: true,
      downloadPercentage: percentage,
      downloadStatus: status,
      downloadSpeed: speed,
    });

    // Show progress container
    progressContainer.classList.remove("hidden");

    // Enable cancel button when showing progress
    cancelBtn.disabled = false;

    // Update progress bar
    progressFill.style.width = `${Math.max(0, Math.min(100, percentage))}%`;

    // Update progress text
    progressText.textContent = `${Math.round(percentage)}%`;

    // Update speed info
    progressSpeed.textContent = speed;

    // Update status
    showStatus(status, percentage >= 100 ? "success" : "loading");
    updateShellVisibility();
    updateDownloadActionAvailability();
  }

  function hideProgress() {
    console.log("🔲 Hiding progress");
    downloadInProgress = false;
    hasActiveDownload = false;

    // Clear download state from storage
    chrome.storage.local.remove([
      "downloadInProgress",
      "downloadPercentage",
      "downloadStatus",
      "downloadSpeed",
    ]);

    // Disable cancel button when hiding progress
    cancelBtn.disabled = true;

    progressContainer.classList.add("hidden");
    progressFill.style.width = "0%";
    progressText.textContent = "0%";
    progressSpeed.textContent = "";
    updateShellVisibility();
    updateDownloadActionAvailability();
  }

  function populateQualityDropdown(videoInfo) {
    console.log("🔍 populateQualityDropdown called with videoInfo:", videoInfo);

    // Clear existing options
    qualitySelect.innerHTML = "";

    // Get available qualities from YouTube formats or Vimeo files
    const availableQualities = [];

    if (Array.isArray(videoInfo.formats) && videoInfo.platform === 'YouTube') {
      videoInfo.formats.forEach((fmt, index) => {
        const width = fmt.width || 0;
        const height = fmt.height || 0;
        const label = fmt.qualityLabel || (height ? `${height}p` : 'audio');
        const container = fmt.container || (fmt.mimeType?.split('/')[1] || 'mp4');
        const av = fmt.hasVideo && fmt.hasAudio ? 'AV' : (fmt.hasVideo ? 'Video' : 'Audio');
        availableQualities.push({
          index,
          rendition: `${label} ${container} ${av}`,
          width,
          height,
          fps: fmt.fps,
          link: fmt.url
        });
      });
    } else if (videoInfo.files && Array.isArray(videoInfo.files)) {
      videoInfo.files.forEach((file, index) => {
        // Include files that have either:
        // 1. A rendition property that's not "adaptive"
        // 2. Width/height properties (progressive files)
        // 3. A link/url property (downloadable files)
        const hasRendition = file.rendition && file.rendition !== "adaptive";
        const hasResolution = file.width && file.height;
        const hasDownloadLink = file.link || file.url;

        if (hasRendition || hasResolution || hasDownloadLink) {
          // Determine quality label
          let qualityLabel = "Unknown";
          if (file.rendition) {
            qualityLabel = file.rendition;
          } else if (file.quality) {
            qualityLabel = file.quality;
          } else if (file.width && file.height) {
            qualityLabel = `${file.width}x${file.height}`;
          }

          // Determine size info
          let sizeInfo = "Unknown size";
          if (file.size_short) {
            sizeInfo = file.size_short;
          } else if (file.size) {
            // Convert bytes to MB if needed
            const sizeInMB = Math.round(file.size / (1024 * 1024));
            sizeInfo = `${sizeInMB} MB`;
          }

          availableQualities.push({
            index: index,
            rendition: qualityLabel,
            quality: file.quality || qualityLabel,
            width: file.width || 0,
            height: file.height || 0,
            size_short: sizeInfo,
            fps: file.fps,
            link: file.link || file.url,
          });
        }
      });
    }

    // Sort by resolution (width) in descending order
    availableQualities.sort((a, b) => (b.width || 0) - (a.width || 0));

    console.log("✅ Available qualities after processing:", availableQualities);

    // Never leave the select empty: a single format gets its one option, and HLS-only
    // info (no files/formats) gets one honest "Unknown - HLS" option. The section
    // itself still stays hidden below. Non-HLS info without files gets no option.
    if (availableQualities.length === 1) {
      const quality = availableQualities[0];
      const option = document.createElement("option");
      // Empty value on purpose: the download code keeps receiving "" exactly as it did
      // when this select was empty, so it still chooses the file itself.
      option.value = "";
      const sizeText = quality.size_short ? ` - ${quality.size_short}` : '';
      const resText = (quality.width && quality.height) ? ` (${quality.width}x${quality.height})` : '';
      option.textContent = `${quality.rendition}${resText}${sizeText}`;
      qualitySelect.appendChild(option);
      qualitySelect.value = "";
    } else if (availableQualities.length === 0 && (videoInfo.isHLS || videoInfo.m3u8Url)) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "Unknown - HLS";
      qualitySelect.appendChild(option);
      qualitySelect.value = "";
    }

    if (availableQualities.length <= 1) {
      // Hide the quality section when no options or only one option is available
      qualitySection.classList.add("hidden");
      console.log("🔍 Hiding quality selection - not enough options");
      return;
    }

    // Add options to dropdown
    availableQualities.forEach((quality) => {
      const option = document.createElement("option");
      option.value = quality.index;
      const sizeText = quality.size_short ? ` - ${quality.size_short}` : '';
      const resText = (quality.width && quality.height) ? ` (${quality.width}x${quality.height})` : '';
      option.textContent = `${quality.rendition}${resText}${sizeText}`;
      qualitySelect.appendChild(option);
    });

    // Select the highest quality by default
    if (availableQualities.length > 0) {
      qualitySelect.value = availableQualities[0].index;
    }

    qualitySection.classList.remove("hidden");
  }

  function showYouTubeUrlSection(url) {
    console.log("🎯 Showing YouTube URL section with URL:", url);

    if (!url) {
      console.warn("⚠️ No URL provided to YouTube URL section");
      return;
    }

    // Populate the URL input
    youtubeUrlInput.value = url;

    // Show the section
    youtubeUrlSection.classList.remove("hidden");

    console.log("✅ YouTube URL section displayed");
  }

  function hideYouTubeUrlSection() {
    console.log("🎯 Hiding YouTube URL section");
    youtubeUrlSection.classList.add("hidden");
    youtubeUrlInput.value = "";
  }

  function resetDetectedVideoState() {
    currentVideoInfo = null;
    detectedPlatform = null;
    downloadBtn.disabled = true;
    qualitySection.classList.add("hidden");
    videoInfoDiv.classList.add("hidden");
    videoInfoDiv.style.display = "none";
    hideYouTubeUrlSection();
  }

  function displayVideoInfo(videoInfo) {
    console.log("🎬 displayVideoInfo called with:", videoInfo);
    console.log("🎬 Platform detected:", videoInfo.platform);

    currentVideoInfo = videoInfo;
    const platformName = typeof videoInfo.platform === "string" ? videoInfo.platform.toLowerCase() : "";
    const isSiteNativePlatform = platformName === "circle" || platformName === "gohighlevel";
    const displayPlatform = (!videoInfo.platform || isSiteNativePlatform) ? siteName : videoInfo.platform;
    detectedPlatform = displayPlatform;

    // Update thumbnail
    const thumbnailImg = document.getElementById("videoThumbnail");
    const thumbnailPlaceholder = document.getElementById(
      "thumbnailPlaceholder"
    );

    console.log("🎬 Thumbnail handling - URL:", videoInfo.thumbnail);
    console.log("🎬 Thumbnail handling - Platform:", videoInfo.platform);

    if (videoInfo.thumbnail) {
      console.log(
        "🎬 Loading thumbnail via content script:",
        videoInfo.thumbnail
      );

      // Show placeholder while loading
      thumbnailImg.style.display = "none";
      thumbnailImg.classList.add("hidden");
      thumbnailPlaceholder.style.display = "flex";
      thumbnailPlaceholder.classList.remove("no-thumb");

      // Load thumbnail via content script to bypass CORS
      loadThumbnailFromContentScript(videoInfo.thumbnail)
        .then((dataUrl) => {
          if (dataUrl) {
            console.log("✅ Thumbnail loaded successfully via content script");
            thumbnailImg.src = dataUrl;
            thumbnailImg.style.display = "block";
            thumbnailImg.classList.remove("hidden");
            thumbnailPlaceholder.style.display = "none";
            thumbnailPlaceholder.classList.remove("no-thumb");
          } else {
            console.error("❌ Failed to load thumbnail via content script");
            thumbnailImg.style.display = "none";
            thumbnailImg.classList.add("hidden");
            thumbnailPlaceholder.style.display = "flex";
            thumbnailPlaceholder.classList.add("no-thumb");
          }
        })
        .catch((error) => {
          console.error("❌ Error loading thumbnail:", error);
          thumbnailImg.style.display = "none";
          thumbnailImg.classList.add("hidden");
          thumbnailPlaceholder.style.display = "flex";
          thumbnailPlaceholder.classList.add("no-thumb");
        });
    } else {
      console.log("⚠️ No thumbnail URL provided");
      thumbnailImg.classList.add("hidden");
      thumbnailPlaceholder.style.display = "flex";
      thumbnailPlaceholder.classList.add("no-thumb");
    }

    // Update duration badge on thumbnail
    const durationBadge = document.getElementById("durationBadge");
    if (videoInfo.duration) {
      const minutes = Math.floor(videoInfo.duration / 60);
      const seconds = Math.floor(videoInfo.duration % 60);
      durationBadge.textContent = `${minutes}:${seconds
        .toString()
        .padStart(2, "0")}`;
    } else {
      durationBadge.textContent = "";
    }

    // Update video details
    const videoTitle = document.getElementById("videoTitle");
    const videoOwner = document.getElementById("videoOwner");
    const videoResolution = document.getElementById("videoResolution");
    const videoDescription = document.getElementById("videoDescription");

    videoTitle.textContent = videoInfo.title || "Untitled Video";

    // Display owner in metadata
    if (videoInfo.owner) {
      videoOwner.textContent = videoInfo.owner;
    } else {
      videoOwner.textContent = "";
    }

    // Display resolution in metadata
    if (videoInfo.width && videoInfo.height) {
      videoResolution.textContent = `${videoInfo.width}x${videoInfo.height}`;
    } else {
      videoResolution.textContent = "";
    }

    // Display description with automatic truncation (handled by CSS)
    if (videoInfo.description) {
      videoDescription.textContent = videoInfo.description;
      videoDescription.title = videoInfo.description; // Full text on hover
    } else {
      videoDescription.textContent = "";
    }

    console.log("🎬 Making videoInfoDiv visible...");
    videoInfoDiv.classList.remove("hidden");
    videoInfoDiv.style.display = "block";

    // Populate quality dropdown (mainly for Vimeo)
    populateQualityDropdown(videoInfo);

    updateDownloadActionAvailability();
    cancelBtn.disabled = true;
    showStatus(
      `${detectedPlatform} video info extracted. Ready to download.`,
      "success"
    );
  }

  async function detectVideo(action, platformName, options = {}) {
    const {
      payload = {},
      transform,
      onDetected,
      afterDisplay,
      hideYouTubeSection: hideYouTube = false,
    } = options;

    try {
      const response = await chrome.runtime.sendMessage({ action, ...payload });
      const rawInfo = response?.videoInfo || response?.embedInfo;

      if (response?.success && rawInfo) {
        let videoInfo = typeof transform === "function"
          ? transform({ ...rawInfo }, response)
          : { ...rawInfo };

        if (!videoInfo || typeof videoInfo !== "object") {
          videoInfo = { ...rawInfo };
        }

        if (!videoInfo.platform) {
          videoInfo.platform = platformName;
        }

        let shouldDisplay = true;
        if (typeof onDetected === "function") {
          const result = await onDetected(videoInfo, response);
          if (result === false) {
            shouldDisplay = false;
          }
        }

        if (shouldDisplay) {
          displayVideoInfo(videoInfo);
        }

        if (hideYouTube) {
          hideYouTubeUrlSection();
        }

        if (typeof afterDisplay === "function") {
          afterDisplay(videoInfo, response, shouldDisplay);
        }

        return true;
      }
    } catch (error) {
      console.error(`Error checking for ${platformName} videos:`, error);
    }

    return false;
  }

  // =================================================================================
  // PLATFORM DETECTION FUNCTIONS
  // =================================================================================

  async function checkForLoomVideo() {
    console.log("🔍 Checking for Loom videos...");

    try {
      // First check for direct Loom URLs
      const tabs = await new Promise((resolve) => {
        chrome.tabs.query({ active: true, currentWindow: true }, resolve);
      });

      const currentTab = tabs[0];
      if (
        currentTab?.url &&
        /loom\.com\/(share|embed)\//.test(currentTab.url)
      ) {
        console.log("✅ Direct Loom URL detected:", currentTab.url);
        showStatus("Loom video detected. Extracting info...", "loading");

        try {
          // Try to get thumbnail from page elements first
          const embedResponse = await chrome.runtime.sendMessage({
            action: "findLoomEmbed",
          });

          // Extract video info from API
          const response = await chrome.runtime.sendMessage({
            action: "extractVideoInfo",
            url: currentTab.url,
            password: null,
          });

          if (response?.success && response.videoInfo) {
            console.log("✅ Loom video info extracted:", response.videoInfo);

            // Enrich with thumbnail from DOM if available
            const enrichedVideoInfo = {
              ...response.videoInfo,
              platform: "Loom",
              thumbnail:
                embedResponse?.embedInfo?.thumbnail ||
                response.videoInfo.thumbnail,
            };

            displayVideoInfo(enrichedVideoInfo);
            return true;
          } else {
            console.warn(
              "⚠️ Failed to extract Loom video info:",
              response?.error
            );
            if (response?.error?.includes("password-protected")) {
              passwordSection.classList.remove("hidden");
              passwordInput.focus();
              showStatus(
                "This Loom video is password-protected. Please provide the password.",
                "error"
              );
              return true; // Still found a video, just needs password
            }
          }
        } catch (error) {
          console.error("❌ Error extracting Loom video info:", error);
        }
      }

      // Check for Loom embeds on third-party sites
      const embedResponse = await chrome.runtime.sendMessage({
        action: "findLoomEmbed",
      });

      if (embedResponse?.success && embedResponse.embedInfo) {
        console.log("✅ Loom embed found:", embedResponse.embedInfo);

        // Embed notice removed from UI; guard in case element exists
        embedDetected?.classList.remove("hidden");
        const embedText = document.querySelector(".embed-text");
        if (embedText) {
          embedText.textContent = "Loom embed detected on this page!";
        }

        // Try to get video info for the embed
        try {
          const shareUrl = `https://www.loom.com/share/${embedResponse.embedInfo.videoId}`;
          const videoInfoResponse = await chrome.runtime.sendMessage({
            action: "extractVideoInfo",
            url: shareUrl,
            password: null,
          });

          if (videoInfoResponse?.success) {
            const enrichedVideoInfo = {
              ...videoInfoResponse.videoInfo,
              platform: "Loom",
              thumbnail:
                embedResponse.embedInfo.thumbnail ||
                videoInfoResponse.videoInfo.thumbnail,
            };
            displayVideoInfo(enrichedVideoInfo);
            hideYouTubeUrlSection(); // Hide YouTube section for Loom videos
          } else {
            // Still show as detected even if we can't get full info
            showStatus("Loom embed detected! Ready to download.", "success");
            updateDownloadActionAvailability();
            hideYouTubeUrlSection(); // Hide YouTube section for Loom videos
          }
        } catch (error) {
          console.warn("⚠️ Could not get detailed info for Loom embed:", error);
          showStatus("Loom embed detected! Ready to download.", "success");
          updateDownloadActionAvailability();
          hideYouTubeUrlSection(); // Hide YouTube section for Loom videos
        }

        return true;
      }

      return false;
    } catch (error) {
      console.error("❌ Error checking for Loom videos:", error);
      return false;
    }
  }

  async function checkForVimeoVideo() {
    console.log("🔍 Checking for Vimeo videos...");

    try {
      // First check for direct Vimeo URLs
      const tabs = await new Promise((resolve) => {
        chrome.tabs.query({ active: true, currentWindow: true }, resolve);
      });

      const currentTab = tabs[0];
      if (
        currentTab?.url &&
        /vimeo\.com\/(?:channels\/[^/]+\/|groups\/[^/]+\/|album\/\d+\/|video\/|ondemand\/|user[^/]+\/review\/|event\/)*(?:\d+\/)*\d+/.test(
          currentTab.url
        )
      ) {
        console.log("✅ Direct Vimeo URL detected:", currentTab.url);
        showStatus("Vimeo video detected. Extracting info...", "loading");

        try {
          const response = await chrome.runtime.sendMessage({
            action: "getVideoInfo",
            url: currentTab.url,
            password: null,
          });

          if (response?.success && response.videoInfo) {
            console.log("✅ Vimeo video info extracted:", response.videoInfo);

            const enrichedVideoInfo = {
              ...response.videoInfo,
              platform: "Vimeo",
            };

            displayVideoInfo(enrichedVideoInfo);
            hideYouTubeUrlSection(); // Hide YouTube section for Vimeo videos
            return true;
          } else {
            console.warn(
              "⚠️ Failed to extract Vimeo video info:",
              response?.error
            );
            if (response?.error?.includes("password-protected")) {
              passwordSection.classList.remove("hidden");
              passwordInput.focus();
              showStatus(
                "This Vimeo video is password-protected. Please provide the password.",
                "error"
              );
              return true;
            }
          }
        } catch (error) {
          console.error("❌ Error extracting Vimeo video info:", error);
        }
      }

      // Check for Vimeo embeds on third-party sites
      const embedResponse = await chrome.runtime.sendMessage({
        action: "findVimeoEmbed",
      });

      if (embedResponse?.success && embedResponse.embedInfo) {
        console.log("✅ Vimeo embed found:", embedResponse.embedInfo);

        // Embed notice removed from UI; guard in case element exists
        embedDetected?.classList.remove("hidden");
        const embedText = document.querySelector(".embed-text");
        if (embedText) {
          embedText.textContent = "Vimeo embed detected on this page!";
        }

        if (embedResponse.videoInfo) {
          const enrichedVideoInfo = {
            ...embedResponse.videoInfo,
            platform: "Vimeo",
          };
          displayVideoInfo(enrichedVideoInfo);
          hideYouTubeUrlSection(); // Hide YouTube section for Vimeo videos
        } else {
          showStatus("Vimeo embed detected! Ready to download.", "success");
          updateDownloadActionAvailability();
          hideYouTubeUrlSection(); // Hide YouTube section for Vimeo videos
        }

        return true;
      }

      return false;
    } catch (error) {
      console.error("❌ Error checking for Vimeo videos:", error);
      return false;
    }
  }

  async function checkForYouTubeVideo() {
    console.log("🎯 Checking for YouTube videos...");

    try {
      // First check for direct YouTube URLs
      const tabs = await new Promise((resolve) => {
        chrome.tabs.query({ active: true, currentWindow: true }, resolve);
      });

      const currentTab = tabs[0];
      if (
        currentTab?.url &&
        (currentTab.url.includes("youtube.com/watch") ||
          currentTab.url.includes("youtu.be/") ||
          currentTab.url.includes("youtube.com/embed") ||
          currentTab.url.includes("youtube.com/shorts"))
      ) {
        console.log("✅ Direct YouTube URL detected:", currentTab.url);
        showStatus("YouTube video detected. Extracting info...", "loading");

        try {
          const response = await chrome.runtime.sendMessage({
            action: "extractVideoInfo",
            url: currentTab.url,
          });

          if (response?.success && response.videoInfo) {
            console.log("✅ YouTube video info extracted:", response.videoInfo);

            const enrichedVideoInfo = {
              ...response.videoInfo,
              platform: "YouTube",
              isYouTubeVideo: true,
            };

            displayVideoInfo(enrichedVideoInfo);
            showYouTubeUrlSection(enrichedVideoInfo.url || currentTab.url);
            showStatus("YouTube video detected. Choose a quality and download.", "success");
            updateDownloadActionAvailability();
            
            return true;
          } else {
            console.warn(
              "⚠️ Failed to extract YouTube video info:",
              response?.error
            );
          }
        } catch (error) {
          console.error("❌ Error extracting YouTube video info:", error);
        }
      }

      const foundEmbed = await detectVideo("findYouTubeEmbed", "YouTube", {
        onDetected: (videoInfo, response) => {
          embedDetected?.classList.remove("hidden");
          const embedText = document.querySelector(".embed-text");
          if (embedText) embedText.textContent = "YouTube embed detected on this page!";

          const youtubeUrl =
            response.embedInfo?.url ||
            videoInfo.url ||
            (response.embedInfo?.videoId
              ? `https://www.youtube.com/watch?v=${response.embedInfo.videoId}`
              : null);

          if (response.videoInfo) {
            videoInfo.isYouTubeVideo = true;
            showYouTubeUrlSection(youtubeUrl || response.videoInfo.url);
            showStatus(
              "YouTube embed detected. Choose a quality and download.",
              "success"
            );
            updateDownloadActionAvailability();
            return true;
          }

          if (youtubeUrl) {
            showYouTubeUrlSection(youtubeUrl);
          }
          currentVideoInfo = {
            ...videoInfo,
            url: youtubeUrl || videoInfo.url,
            platform: "YouTube",
            isYouTubeVideo: true,
          };
          detectedPlatform = "YouTube";

          showStatus(
            "YouTube embed detected. Click download to fetch formats.",
            "info"
          );
          updateDownloadActionAvailability();
          return false;
        }
      });

      return foundEmbed;
    } catch (error) {
      console.error("❌ Error checking for YouTube videos:", error);
      return false;
    }
  }

  async function checkForWistiaVideo() {
    console.log("🎯 Checking for Wistia videos...");

    try {
      // First check for direct Wistia URLs
      const tabs = await new Promise((resolve) => {
        chrome.tabs.query({ active: true, currentWindow: true }, resolve);
      });

      const currentTab = tabs[0];
      if (
        currentTab?.url &&
        (currentTab.url.includes("wistia.com") ||
          currentTab.url.includes("wistia.net"))
      ) {
        console.log("✅ Direct Wistia URL detected:", currentTab.url);
        showStatus("Wistia video detected. Extracting info...", "loading");

        try {
          const response = await chrome.runtime.sendMessage({
            action: "extractVideoInfo",
            url: currentTab.url,
          });

          if (response?.success && response.videoInfo) {
            console.log("✅ Wistia video info extracted:", response.videoInfo);

            const enrichedVideoInfo = {
              ...response.videoInfo,
              platform: "Wistia",
              isWistiaVideo: true,
            };

            displayVideoInfo(enrichedVideoInfo);
            detectedPlatform = "Wistia";
            currentVideoInfo = enrichedVideoInfo;

            showStatus(
              "Wistia video detected and ready for download!",
              "success"
            );

            updateDownloadActionAvailability();
            const downloadBtnText = downloadBtn.querySelector(".btn-text");
            if (downloadBtnText) {
              downloadBtnText.textContent = "Download Video";
            }

            return true;
          } else {
            console.warn(
              "⚠️ Failed to extract Wistia video info:",
              response?.error
            );
          }
        } catch (error) {
          console.error("❌ Error extracting Wistia video info:", error);
        }
      }

      const foundEmbed = await detectVideo("findWistiaEmbed", "Wistia", {
        onDetected: (videoInfo) => {
          embedDetected?.classList.remove("hidden");
          const embedText = document.querySelector(".embed-text");
          if (embedText) {
            embedText.textContent = "Wistia embed detected on this page!";
          }

          videoInfo.isWistiaVideo = true;

          showStatus(
            "Wistia video detected and ready for download!",
            "success"
          );

          updateDownloadActionAvailability();
          const downloadBtnText = downloadBtn.querySelector(".btn-text");
          if (downloadBtnText) {
            downloadBtnText.textContent = "Download Video";
          }

          return true;
        }
      });

      return foundEmbed;
    } catch (error) {
      console.error("❌ Error checking for Wistia videos:", error);
      return false;
    }
  }

  async function checkForSkoolVideo() {
    console.log("🎓 Checking for Skool videos...");

    try {
      // First check for direct Skool URLs
      const tabs = await new Promise((resolve) => {
        chrome.tabs.query({ active: true, currentWindow: true }, resolve);
      });

      const currentTab = tabs[0];
      if (currentTab?.url && currentTab.url.includes("skool.com")) {
        console.log("✅ Skool page detected:", currentTab.url);
        showStatus("Checking for Skool native videos...", "loading");

        try {
          const skoolDetected = await detectVideo("findSkoolNativeVideo", "Skool", {
            onDetected: () => {
              showStatus(
                "Skool native video detected. Ready to download.",
                "success"
              );
            }
          });

          if (skoolDetected) {
            return true;
          }

          console.log("ℹ️ No Skool native video found on this page");
        } catch (error) {
          console.error("❌ Error checking for Skool embed:", error);
        }
      }

      return false;
    } catch (error) {
      console.error("❌ Error checking for Skool videos:", error);
      return false;
    }
  }

  async function checkForKajabiVideo() {
    console.log(`🔵 Checking for ${siteName} videos...`);
    try {
      // Direct Circle domain heuristic (official + white-label). We rely on background/content heuristic.
      const tabs = await new Promise((resolve) => {
        chrome.tabs.query({ active: true, currentWindow: true }, resolve);
      });
      const currentTab = tabs[0];

      const isLikelyCircle = currentTab?.url && /(circle\.so|circle\.com)/.test(currentTab.url);

      if (isLikelyCircle) {
        showStatus(`Checking for ${siteName} video...`, "loading");
      }

      // Ask background/content for Circle video (native detector path)
      const kajabiDetected = await detectVideo("findCircleVideo", siteName, {
        onDetected: (videoInfo) => {
          showStatus(`${siteName} video detected. Ready to download.`, "success");
        }
      });
      if (kajabiDetected) {
        return true;
      }

      // Try native video variant
      const kajabiNative = await detectVideo("findCircleNativeVideo", siteName, {
        onDetected: (videoInfo) => {
          showStatus(`${siteName} video detected. Ready to download.`, "success");
        }
      });
      if (kajabiNative) return true;

      return false;
    } catch (e) {
      console.error(`❌ Error checking for ${siteName} videos:`, e);
      return false;
    }
  }

  let videoDetectionTimeout = null;
  
  async function checkCurrentTabForVideo() {
    // Don't run video detection if download is in progress
    if (downloadInProgress) {
      console.log("⚠️ Download in progress, skipping video detection");
      return;
    }
    
    // Clear any pending video detection to prevent double calls
    if (videoDetectionTimeout) {
      clearTimeout(videoDetectionTimeout);
      videoDetectionTimeout = null;
      console.log("🔄 Cancelled pending video detection to prevent duplicate");
    }
    // Clear any previously detected lesson info to avoid stale downloads
    resetDetectedVideoState();
    // Check for Skool LAST (only for true native videos)

    console.log("🔍 Checking current tab for videos...");

    const foundLoom = await checkForLoomVideo();
    if (foundLoom) return;

    const foundVimeo = await checkForVimeoVideo();
    if (foundVimeo) return;

    const foundYouTube = await checkForYouTubeVideo();
    if (foundYouTube) return;

    const foundWistia = await checkForWistiaVideo();
    if (foundWistia) return;

    const foundSkool = await checkForSkoolVideo();
    if (foundSkool) return;

    const foundKajabi = await checkForKajabiVideo();
    if (foundKajabi) return;

    // No videos found
    console.log("ℹ️ No supported videos detected on current page");
    resetDetectedVideoState();
    // Embed notice removed from UI; guard in case element exists
    embedDetected?.classList.add("hidden");
    showStatus(
      `Navigate to a Loom, Vimeo, YouTube, Wistia, or ${siteName} video page to begin. Remember to press play to detect video.`,
      "info"
    );
  }

  // =================================================================================
  // DOWNLOAD FUNCTIONS
  // =================================================================================

  async function handleDownload() {
    console.log("⬇️ handleDownload called");

    if (!hasDownloadAccess) {
      showStatus(
        "No access available. If you've used your free trial, please purchase access and try again.",
        "error"
      );
      updateDownloadActionAvailability();
      return;
    }

    if (!currentVideoInfo) {
      console.error("❌ No video info available for download");
      showStatus(
        "No video information available. Please navigate to a supported video page first.",
        "error"
      );
      return;
    }

    // Check for duplicate download
    const videoUrl = currentVideoInfo.url || window.location.href;
    if (checkDuplicateDownload(videoUrl)) {
      console.log("⚠️ Duplicate download prevented for:", videoUrl);
      showStatus(
        "This video is already being downloaded. Please wait for it to complete.",
        "warning"
      );
      return;
    }

    // For YouTube, we now support direct download

    // Wistia videos can be downloaded normally (no special handling needed)

    const password = passwordInput ? passwordInput.value : null;
    const url = currentVideoInfo?.url || currentVideoInfo?.pageUrl;
    const selectedQualityIndex = qualitySelect.value;

    console.log("📤 Starting download with:", {
      platform: detectedPlatform,
      url,
      password: password ? "***" : null,
      selectedQualityIndex,
    });

    showStatus("Initiating download...", "loading");
    downloadInProgress = true;
    downloadBtn.disabled = true;
    cancelBtn.disabled = false;

    try {
      console.log("📤 Sending downloadVideo message to background");

      // Always use unified action handled by background
      // Background routes to the correct handler based on platform info
      let action = "downloadVideo";

      const response = await chrome.runtime.sendMessage({
        action: action,
        url: url,
        password: password,
        videoInfo: currentVideoInfo,
        embedInfo: currentVideoInfo, // For embed downloads
        selectedQualityIndex: selectedQualityIndex,
      });

      console.log("📥 Received download response from background:", response);

      if (response && response.success) {
        console.log("✅ Download started successfully");
        hasActiveDownload = true;
        updateShellVisibility();
        
        // Track this video URL as active
        addActiveDownloadUrl(videoUrl);
        
        // Handle queue response with downloadId
        if (response.downloadId) {
          console.log(`📋 Download queued with ID: ${response.downloadId}`);
          
          // Update popup status - downloads will show in side panel
          showStatus(
            `Download started! Progress will show in the side panel on supported pages.`,
            "success"
          );
        } else {
          // Legacy single download
          showStatus(
            response.message || "Download started successfully!",
            "success"
          );
        }
      } else {
        console.error("❌ Download failed:", response?.error);
        showStatus(
          response?.error || "An unknown error occurred during download.",
          "error"
        );
        downloadInProgress = false;
        updateDownloadActionAvailability();
        cancelBtn.disabled = true;
      }
    } catch (error) {
      console.error("❌ Error in handleDownload:", error);
      showStatus(`Download Error: ${error.message}`, "error");
      downloadInProgress = false;
      updateDownloadActionAvailability();
      cancelBtn.disabled = true;
    }
  }

  async function handleCancelDownload() {
    console.log("❌ User requested download cancellation");

    try {
      const response = await new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({ action: "cancelDownload" }, (response) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else {
            resolve(response);
          }
        });
      });

      if (response && response.success) {
        console.log("✅ Cancel request sent to background");
        showStatus("Cancelling download...", "warning");
      } else {
        console.error(
          "❌ Failed to cancel download:",
          response?.message || "No response"
        );
        showStatus(
          response?.message || "No active download to cancel",
          "warning"
        );
        cancelBtn.disabled = true;
      }
    } catch (error) {
      console.error("❌ Error cancelling download:", error);
      showStatus("Error communicating with background script", "error");
      cancelBtn.disabled = true;
    }
  }

  // =================================================================================
  // ACTIVATION FUNCTIONS
  // =================================================================================

  async function handleActivation() {
    const licenseKey = licenseKeyInput.value.trim();
    const email = emailInput.value.trim();

    if (!email) {
      activationStatus.textContent = "Please enter your email.";
      activationStatus.className = "status error";
      return;
    }

    if (!licenseKey) {
      activationStatus.textContent = "Please enter a license key.";
      activationStatus.className = "status error";
      return;
    }

    activationStatus.textContent = "Verifying license key...";
    activationStatus.className = "status loading";
    activateBtn.disabled = true;

    try {
      const result = await Auth.activateLicense(licenseKey, email);

      if (result.success) {
        // Show green + blue stacked banners before loading main content
        activationStatus.className = "activation-status status-stack";
        activationStatus.innerHTML = `
          <div class="status-banner success">Activation successful!</div>
          <div class="status-banner info">Loading extension...</div>
        `;
        // Small delay to let user see success
        setTimeout(() => {
          showActivationSuccess();
        }, 900);
      } else {
        activationStatus.textContent =
          result.error || "License verification failed.";
        activationStatus.className = "status error";
      }
    } catch (error) {
      console.error("Error during activation:", error);
      activationStatus.textContent =
        "An error occurred during verification. Please try again.";
      activationStatus.className = "status error";
    } finally {
      activateBtn.disabled = false;
    }
  }

  function showActivationSuccess() {
    hasDownloadAccess = true;
    updateShellVisibility();
    showStatus("Video Downloader activated!", "success");

    // Check download state first, then video detection if needed
    setTimeout(() => {
      void checkDownloadState();
    }, 1000);
  }

  async function checkDownloadState() {
    const backgroundState = await queryBackgroundDownloadState();
    hasActiveDownload = Boolean(backgroundState?.inProgress);
    downloadInProgress = hasActiveDownload;
    updateShellVisibility();

    if (hasActiveDownload) {
      const currentProgress = backgroundState?.currentProgress;
      if (
        currentProgress &&
        (currentProgress.percentage > 0 || currentProgress.status)
      ) {
        showProgress(
          currentProgress.percentage,
          currentProgress.status,
          currentProgress.speed || ""
        );
      } else {
        showStatus("Download in progress...", "loading");
      }
      return;
    }

    if (!window.downloadCompleted) {
      hideProgress();
    }

    if (hasDownloadAccess) {
      checkCurrentTabForVideo();
      return;
    }

    showStatus("Please sign in or purchase access to continue.", "info");
  }

  function showMainContent() {
    updateShellVisibility();
    void checkDownloadState();
  }

  // =================================================================================
  // INITIALIZATION FUNCTIONS
  // =================================================================================

  async function initializeButtonStates() {
    try {
      const response = await queryBackgroundDownloadState();
      hasActiveDownload = Boolean(response?.inProgress);
      downloadInProgress = hasActiveDownload;

      if (hasActiveDownload) {
        // Download is active, enable cancel button and show current progress
        cancelBtn.disabled = false;
        downloadBtn.disabled = true;

        const currentProgress = response.currentProgress;
        if (
          currentProgress &&
          (currentProgress.percentage > 0 || currentProgress.status)
        ) {
          showProgress(
            currentProgress.percentage,
            currentProgress.status,
            currentProgress.speed || ""
          );
        } else {
          showStatus("Download in progress...", "loading");
        }
      } else {
        // No download active, disable cancel button
        cancelBtn.disabled = true;
        updateDownloadActionAvailability();
      }
    } catch (error) {
      console.log("Could not check download status:", error);
      cancelBtn.disabled = true;
      updateDownloadActionAvailability();
    }
  }

  // =================================================================================
  // EVENT LISTENERS
  // =================================================================================

  downloadBtn.addEventListener("click", handleDownload);

  cancelBtn.addEventListener("click", (event) => {
    console.log("🖱️ Cancel button clicked!");
    if (!cancelBtn.disabled) {
      handleCancelDownload();
    } else {
      console.log("⚠️ Cancel button is disabled, ignoring click");
    }
  });

  let helpTimeout;
  helpBtn.addEventListener("click", () => {
    if (helpTimeout) {
      clearTimeout(helpTimeout);
    }
    helpTextDisplay.classList.remove("hidden");
    helpTimeout = setTimeout(() => {
      helpTextDisplay.classList.add("hidden");
    }, 5000);
  });

  if (activateBtn && licenseKeyInput && activationStatus) {
    activateBtn.addEventListener("click", handleActivation);
  }

  // Copy URL button functionality
  copyUrlBtn.addEventListener("click", async () => {
    console.log("📋 Copy URL button clicked");

    const url = youtubeUrlInput.value;
    if (!url) {
      console.warn("❌ No URL to copy");
      return;
    }

    try {
      await navigator.clipboard.writeText(url);
      console.log("✅ URL copied to clipboard:", url);

      // Visual feedback
      const originalIcon = copyUrlBtn.querySelector(".copy-icon");
      const originalText = originalIcon.textContent;

      copyUrlBtn.classList.add("copied");
      originalIcon.textContent = "OK";
      copyUrlBtn.title = "URL copied!";

      setTimeout(() => {
        copyUrlBtn.classList.remove("copied");
        originalIcon.textContent = originalText;
        copyUrlBtn.title = "Copy URL to clipboard";
      }, 2000);

      showStatus("YouTube URL copied to clipboard!", "success");
    } catch (error) {
      console.error("❌ Failed to copy URL:", error);

      // Fallback: select the text
      youtubeUrlInput.select();
      youtubeUrlInput.setSelectionRange(0, 99999);

      try {
        document.execCommand("copy");
        showStatus("YouTube URL copied to clipboard!", "success");

        // Visual feedback
        const originalIcon = copyUrlBtn.querySelector(".copy-icon");
        const originalText = originalIcon.textContent;

        copyUrlBtn.classList.add("copied");
        originalIcon.textContent = "OK";
        copyUrlBtn.title = "URL copied!";

        setTimeout(() => {
          copyUrlBtn.classList.remove("copied");
          originalIcon.textContent = originalText;
          copyUrlBtn.title = "Copy URL to clipboard";
        }, 2000);
      } catch (fallbackError) {
        console.error("❌ Fallback copy also failed:", fallbackError);
        showStatus("Please manually copy the URL", "error");
      }
    }
  });

  // yt-dlp command button event handlers
  ytDlpMacBtn.addEventListener("click", async () => {
    console.log("📋 yt-dlp Mac button clicked");

    const url = youtubeUrlInput.value;
    if (!url) {
      console.warn("❌ No URL to copy");
      return;
    }

    const macCommand = `yt-dlp -P ~/Desktop '${url}'`;

    try {
      await navigator.clipboard.writeText(macCommand);
      console.log("✅ Mac yt-dlp command copied:", macCommand);

      // Visual feedback
      const originalText = ytDlpMacBtn.textContent;
      ytDlpMacBtn.classList.add("copied");
      ytDlpMacBtn.textContent = "Copied!";

      setTimeout(() => {
        ytDlpMacBtn.classList.remove("copied");
        ytDlpMacBtn.textContent = originalText;
      }, 2000);

      showStatus("Mac yt-dlp command copied to clipboard!", "success");
    } catch (error) {
      console.error("❌ Failed to copy Mac command:", error);
      showStatus("Failed to copy Mac command", "error");
    }
  });

  ytDlpWindowsBtn.addEventListener("click", async () => {
    console.log("📋 yt-dlp Windows button clicked");

    const url = youtubeUrlInput.value;
    if (!url) {
      console.warn("❌ No URL to copy");
      return;
    }

    const windowsCommand = `yt-dlp -P %USERPROFILE%\\Desktop "${url}"`;

    try {
      await navigator.clipboard.writeText(windowsCommand);
      console.log("✅ Windows yt-dlp command copied:", windowsCommand);

      // Visual feedback
      const originalText = ytDlpWindowsBtn.textContent;
      ytDlpWindowsBtn.classList.add("copied");
      ytDlpWindowsBtn.textContent = "Copied!";

      setTimeout(() => {
        ytDlpWindowsBtn.classList.remove("copied");
        ytDlpWindowsBtn.textContent = originalText;
      }, 2000);

      showStatus("Windows yt-dlp command copied to clipboard!", "success");
    } catch (error) {
      console.error("❌ Failed to copy Windows command:", error);
      showStatus("Failed to copy Windows command", "error");
    }
  });

  // Listen for progress updates from background script
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    console.log("📩 Popup received message:", message);

    switch (message.type) {
      case "DOWNLOAD_PROGRESS":
        // Downloads now show in side panel, just show a simple status message
        hasActiveDownload = true;
        downloadInProgress = true;
        updateShellVisibility();
        updateDownloadActionAvailability();
        showStatus("Download in progress. Check the side panel on supported pages for progress.", "loading");
        break;

      case "DOWNLOAD_COMPLETE":
        downloadInProgress = false;
        hasActiveDownload = false;
        window.downloadCompleted = true; // Flag to prevent polling interference
        showProgress(100, message.status || "Download completed!");
        updateDownloadActionAvailability();
        cancelBtn.disabled = true;
        setTimeout(() => {
          window.downloadCompleted = false; // Reset flag
          hideProgress();
          
          // Close the popup window after download completion
          setTimeout(() => {
            window.close();
          }, 1000);
          
          videoDetectionTimeout = setTimeout(() => {
            if (hasDownloadAccess) {
              checkCurrentTabForVideo();
            } else {
              showStatus("Please sign in or purchase access to continue.", "info");
            }
            videoDetectionTimeout = null;
          }, 500);
        }, 3000);
        break;

      case "DOWNLOAD_ERROR":
        downloadInProgress = false;
        hasActiveDownload = false;
        hideProgress();
        showStatus(message.error || "Download failed", "error");
        updateDownloadActionAvailability();
        cancelBtn.disabled = true;
        videoDetectionTimeout = setTimeout(() => {
          if (hasDownloadAccess) {
            checkCurrentTabForVideo();
          } else {
            showStatus("Please sign in or purchase access to continue.", "info");
          }
          videoDetectionTimeout = null;
        }, 3000);
        break;

      case "DOWNLOAD_CANCELLED":
        console.log("✅ Download cancelled, resetting UI");
        downloadInProgress = false;
        hasActiveDownload = false;
        hideProgress();
        showStatus("Download cancelled", "warning");
        updateDownloadActionAvailability();
        cancelBtn.disabled = true;
        videoDetectionTimeout = setTimeout(() => {
          if (hasDownloadAccess) {
            checkCurrentTabForVideo();
          } else {
            showStatus("Please sign in or purchase access to continue.", "info");
          }
          videoDetectionTimeout = null;
        }, 2000);
        break;
    }
  });

  // =================================================================================
  // INITIALIZATION
  // =================================================================================

  // Initialize button states
  initializeButtonStates();

  // Check activation status on load
  // If we were previously activated, avoid a blank popup while a fresh entitlement
  // check runs (network).
  try {
    chrome.storage.local.get(["isActivated"], (data) => {
      if (data && data.isActivated) {
        showMainContent();
      }
    });
  } catch {}

  Promise.allSettled([
    Auth.checkActivationStatus(),
    queryBackgroundDownloadState(),
  ]).then((results) => {
    const status =
      results[0]?.status === "fulfilled" ? results[0].value : null;
    const backgroundState =
      results[1]?.status === "fulfilled" ? results[1].value : { inProgress: false };

    console.log("🔍 Checking activation status:", status);
    hasDownloadAccess = Boolean(status?.isActivated);
    hasActiveDownload = Boolean(backgroundState?.inProgress);
    downloadInProgress = hasActiveDownload;
    updateShellVisibility();

    if (hasDownloadAccess || hasActiveDownload) {
      showMainContent();
      return;
    }

    showStatus("Please sign in or purchase access to continue.", "info");
  }).catch((error) => {
    console.warn("Error checking activation status:", error);
    hasDownloadAccess = false;
    hasActiveDownload = false;
    downloadInProgress = false;
    updateShellVisibility();
    showStatus("Please sign in or purchase access to continue.", "info");
  });

  try {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local") return;
      const activationChange = changes?.isActivated;
      if (!activationChange) return;

      hasDownloadAccess = Boolean(activationChange.newValue);
      updateShellVisibility();

      if (!hasDownloadAccess && !hasActiveDownload) {
        showStatus("Please sign in or purchase access to continue.", "info");
        updateDownloadActionAvailability();
        return;
      }

      if (hasDownloadAccess && !downloadInProgress && currentVideoInfo) {
        updateDownloadActionAvailability();
      }
    });
  } catch {}
});
