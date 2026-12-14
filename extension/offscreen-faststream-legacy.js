// FastStream-based offscreen script for HLS processing (Enhanced with fMP4 support)
import './site-config.js';
import './logger.js';
import { OFFSCREEN_HEARTBEAT_MS, OFFSCREEN_PROGRESS } from './utils/offscreen-response.js';
try {
  const map = { none: 'silent', error: 'error', warn: 'warn', log: 'info', info: 'info', debug: 'debug' };
  const sc = globalThis.SiteConfig || {};
  const lvl = map[String(sc.LOG_LEVEL || '').toLowerCase()] || undefined;
  if (lvl && globalThis.sLogger) globalThis.sLogger.setLevel(lvl);
} catch (_) {}
import {
  set as idbSet,
  get as idbGet,
  remove as idbRemove,
} from "./indexed-db.js";

console.log("🚀 FastStream Offscreen script starting...");

// Global variables to hold loaded modules
let SimpleHLS2MP4Converter = null;

// Utility functions
const getBatchSize = (totalSegments) => Math.min(10, totalSegments);

const debugLog = (message, level = "info") => {
  // Only log important messages to reduce spam
  const isImportant = message.includes('❌') || message.includes('✅') || 
                     message.includes('Starting') || message.includes('Failed') || 
                     message.includes('completed') || level === "error";
  
  if (isImportant) {
    console.log(message);
    try {
      chrome.runtime
        .sendMessage({
          type: "DEBUG_MESSAGE",
          message: `📱 FASTSTREAM OFFSCREEN: ${message}`,
          level: level,
        })
        .catch(() => {});
    } catch (error) {}
  }
};

const toUint8Array = (data) => {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return new Uint8Array(data);
};

// [FMP4-EMPTY-20261124] The fMP4 path read segments with toUint8Array, but Circle and Patreon store each segment
// as an IndexedDB Blob and `new Uint8Array(blob)` is an EMPTY array, so a 0-byte file was saved and the job
// reported success. Segments are now read as bytes (Blob/Response via arrayBuffer()), anything that is not bytes
// (e.g. `{}`, an ArrayBuffer that went through JSON extension messaging) fails the job, and a merged file with no
// track or no media data is never saved.
const FMP4_EMPTY_MESSAGE =
  "The downloaded video parts contained no playable video, so nothing was saved. Please try the download again.";

const readSegmentBytes = async (data) => {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof Blob !== "undefined" && data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
  if (typeof Response !== "undefined" && data instanceof Response) return new Uint8Array(await data.arrayBuffer());
  debugLog(`❌ fMP4 segment is not binary data (${data?.constructor?.name || typeof data})`, "error");
  throw new Error(FMP4_EMPTY_MESSAGE);
};

// Top-level box walk: tracks = trak boxes in moov, mediaBytes = mdat payload bytes.
const inspectMp4 = (bytes) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const walk = (start, end, visit) => {
    let pos = start;
    while (pos + 8 <= end) {
      let size = view.getUint32(pos);
      let header = 8;
      if (size === 1) {
        if (pos + 16 > end) return;
        size = Number(view.getBigUint64(pos + 8));
        header = 16;
      } else if (size === 0) {
        size = end - pos;
      }
      if (size < header) return;
      const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
      const boxEnd = Math.min(pos + size, end);
      visit(type, pos + header, boxEnd);
      pos += size;
    }
  };
  let tracks = 0;
  let mediaBytes = 0;
  walk(0, bytes.length, (type, start, end) => {
    if (type === "moov") walk(start, end, (child) => { if (child === "trak") tracks += 1; });
    if (type === "mdat") mediaBytes += Math.max(0, end - start);
  });
  return { tracks, mediaBytes };
};

const assertMp4HasMedia = (bytes) => {
  const { tracks, mediaBytes } = bytes.length ? inspectMp4(bytes) : { tracks: 0, mediaBytes: 0 };
  if (!tracks || !mediaBytes) {
    debugLog(`❌ fMP4 output rejected: ${bytes.length} bytes, ${tracks} tracks, ${mediaBytes} media bytes`, "error");
    throw new Error(FMP4_EMPTY_MESSAGE);
  }
};

const compareLoadedSegments = (a, b) => {
  if (a.isInitSegment !== b.isInitSegment) {
    return a.isInitSegment ? -1 : 1;
  }

  const aOrder =
    typeof a.segmentIndex === "number" ? a.segmentIndex : a.index;
  const bOrder =
    typeof b.segmentIndex === "number" ? b.segmentIndex : b.index;

  if (aOrder !== bOrder) {
    return aOrder - bOrder;
  }

  return a.index - b.index;
};

const containsMP4Box = (data, boxType) => {
  const dataArray = toUint8Array(data);
  const boxBytes = new TextEncoder().encode(boxType);
  for (let i = 0; i <= dataArray.length - boxBytes.length; i++) {
    let match = true;
    for (let j = 0; j < boxBytes.length; j++) {
      if (dataArray[i + j] !== boxBytes[j]) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
};

const isSegmentFMP4 = (segmentData) => {
  try {
    const data = toUint8Array(segmentData);
    if (data.length < 16) return false;

    const hasMP4Boxes = containsMP4Box(data, "ftyp") || 
                       containsMP4Box(data, "moof") || 
                       containsMP4Box(data, "moov");
    
    return hasMP4Boxes;
  } catch (error) {
    return false;
  }
};

const getMP4BoxType = (data) => {
  if (data.length < 8) return "unknown";
  const type = String.fromCharCode(data[4], data[5], data[6], data[7]);
  const knownTypes = [
    "ftyp", "moov", "moof", "mdat", "free", "skip", "wide", "pdin", "meco", "styp",
  ];
  return knownTypes.includes(type) ? type : "unknown";
};

const containsBox = (data, boxType) => containsMP4Box(data, boxType);

const parseMpdData = (mpdData) => {
  try {
    let mpdXml = "";
    if (typeof mpdData === "string") {
      mpdXml = mpdData;
    } else if (mpdData.mpdContent) {
      mpdXml = mpdData.mpdContent;
    } else if (mpdData.manifestContent) {
      mpdXml = mpdData.manifestContent;
    } else {
      debugLog("DASH MPD: Unknown data format, using defaults");
      mpdXml = "";
    }

    debugLog(`DASH MPD: Processing XML length: ${mpdXml.length} chars`);

    let totalDuration = 509.037;
    const durationMatch = mpdXml.match(/mediaPresentationDuration="PT([\d.]+)S"/);
    if (durationMatch) {
      totalDuration = parseFloat(durationMatch[1]);
      debugLog(`DASH MPD: Found duration: ${totalDuration}s`);
    }

    const timescale = 1000000;
    const segmentTimeline = { video: [], audio: [] };

    // Parse audio AdaptationSet
    const audioAdaptationMatch = mpdXml.match(
      /<AdaptationSet[^>]*contentType="audio"[^>]*>.*?<\/AdaptationSet>/s
    );
    if (audioAdaptationMatch) {
      const audioSection = audioAdaptationMatch[0];
      const audioTimelineMatches = [
        ...audioSection.matchAll(/<S t="(\d+)" d="(\d+)"/g),
      ];
      audioTimelineMatches.forEach((match) => {
        const t = parseInt(match[1]);
        const d = parseInt(match[2]);
        segmentTimeline.audio.push({ t, d });
      });
      debugLog(`DASH MPD: Found ${segmentTimeline.audio.length} audio timeline entries`);
    }

    // Parse video AdaptationSet
    const allAdaptationSets = [
      ...mpdXml.matchAll(/<AdaptationSet[^>]*>.*?<\/AdaptationSet>/gs),
    ];
    for (const adaptationSet of allAdaptationSets) {
      const section = adaptationSet[0];
      if (section.includes('contentType="audio"')) continue;

      const representations = [
        ...section.matchAll(/<Representation[^>]*bandwidth="(\d+)"[^>]*>/g),
      ];
      const hasHighBandwidth = representations.some(
        (rep) => parseInt(rep[1]) > 500000
      );

      if (hasHighBandwidth) {
        const videoTimelineMatches = [
          ...section.matchAll(/<S t="(\d+)" d="(\d+)"/g),
        ];
        videoTimelineMatches.forEach((match) => {
          const t = parseInt(match[1]);
          const d = parseInt(match[2]);
          segmentTimeline.video.push({ t, d });
        });
        debugLog(`DASH MPD: Found ${segmentTimeline.video.length} video timeline entries`);
        break;
      }
    }

    return { totalDuration, timescale, segmentTimeline };
  } catch (error) {
    debugLog(`DASH MPD: Parse failed, using defaults: ${error.message}`);
    return {
      totalDuration: 509.037,
      timescale: 1000000,
      segmentTimeline: { video: [], audio: [] },
    };
  }
};

// [YT-TRIAL-COMMIT-20261108] Resolves once the background has created the Chrome download (its reply
// carries chromeDownloadId), so callers report "merged" only after the file exists and the queue
// execution can commit its trial hold. Never rejects: { success: false } when the save failed or was
// cancelled, null when no reply came (the background's own attribution then decides).
const DOWNLOAD_REPLY_TIMEOUT_MS = 60000;
const downloadBlob = (blob, fileName, notificationName = fileName, requestId = null) => {
  const blobUrl = URL.createObjectURL(blob);

  let reply;
  try {
    reply = chrome.runtime.sendMessage({
      type: "DOWNLOAD_COMPLETE",
      requestId,
      blobUrl,
      fileName,
      notificationName,
      size: blob.size,
    });
  } catch (error) {
    URL.revokeObjectURL(blobUrl);
    return Promise.resolve({ success: false, error: error?.message || String(error) });
  }
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), DOWNLOAD_REPLY_TIMEOUT_MS);
  });
  const answered = Promise.resolve(reply).then(
    (response) => (response && typeof response === "object" ? response : null),
    () => {
      URL.revokeObjectURL(blobUrl);
      return null;
    }
  );
  return Promise.race([answered, timeout]).finally(() => clearTimeout(timer));
};

// A save the background reported as failed fails the merge (the app releases the trial hold).
const downloadBlobOrThrow = async (blob, fileName, notificationName = fileName, requestId = null) => {
  const response = await downloadBlob(blob, fileName, notificationName, requestId);
  if (response && response.success === false) {
    throw new Error(response.error === "cancelled" ? "Download cancelled" : response.error || "Failed to save the final file.");
  }
  return response;
};

// Load modules dynamically
async function loadModules() {
  try {
    debugLog("🔄 Loading modules...");
    debugLog("✅ IndexedDB module imported");

    const { HLS2MP4 } = await import("./modules/hls2mp4/hls2mp4.mjs");

    SimpleHLS2MP4Converter = class FastStreamHLS2MP4Wrapper {
      constructor(options = {}) {
        this.cancelled = false;
        this.progressCallback = options.onProgress;
        this.hls2mp4 = null;
      }

      cancel() {
        this.cancelled = true;
        if (this.hls2mp4) {
          this.hls2mp4.cancel();
        }
      }

      async convertSegments(segments, options = {}) {
        debugLog(`🔧 FastStream converter processing ${segments.length} segments`);
        debugLog(`🔧 Stream format detected: ${options.streamFormat || "unknown"}`);

        try {
          if (this.isFMP4Stream(segments, options)) {
            debugLog("🔧 Detected fMP4 HLS stream with init segments");
            return await this.convertFMP4Segments(segments, options);
          }

          if (options.isDASH || options.segmentType === "DASH") {
            debugLog("🔧 Detected DASH segments, processing...");
            return await this.convertDashSegments(segments, options);
          }

          debugLog("🔧 Processing traditional TS segments");
          return await this.convertTSSegments(segments, options);
        } catch (error) {
          debugLog(`🔧 FastStream conversion failed: ${error.message}`);
          throw error;
        }
      }

      isFMP4Stream(segments, options) {
        if (options.streamFormat === "ts") {
          debugLog("🔧 TS stream format confirmed by handler; skipping fMP4 detection");
          return false;
        }

        if (
          options.streamFormat === "fmp4" ||
          options.sourceUrl?.includes("sf=fmp4") ||
          options.sourceUrl?.includes("format=fmp4")
        ) {
          debugLog("🔧 fMP4 detected via URL parameters");
          return true;
        }

        if (options.manifestContent) {
          const hasMap = options.manifestContent.includes("#EXT-X-MAP:");
          if (hasMap) {
            debugLog("🔧 fMP4 indicator found: EXT-X-MAP");
            return true;
          }
        }

        if (segments.length > 0) {
          const firstSegment = segments[0];
          const outer = firstSegment && typeof firstSegment === 'object' && 'data' in firstSegment ? firstSegment.data : firstSegment;
          const bytes = outer && typeof outer === 'object' && 'data' in outer ? outer.data : outer;

          if (
            this.containsMP4Box(bytes, "ftyp") ||
            this.containsMP4Box(bytes, "moof")
          ) {
            debugLog("🔧 Found MP4 box structure in segments");
            return true;
          }
        }

        return false;
      }

      async convertFMP4Segments(segments, options = {}) {
        debugLog(`🔧 Processing ${segments.length} fMP4 HLS segments`);

        try {
          const { initSegments, mediaSegments } = await this.separateFMP4Segments(segments);

          debugLog(`🔧 Found ${initSegments.length} init segments and ${mediaSegments.length} media segments`);

          if (initSegments.length === 0) {
            debugLog("🔧 No init segments found, trying fallback concatenation");
            return await this.fallbackConcatenateFMP4(segments, options);
          }

          const completeStream = await this.buildFMP4Stream(
            initSegments,
            mediaSegments,
            options
          );

          const result = await this.processWithMediaBunny(completeStream, options);
          return result;
        } catch (error) {
          debugLog(`🔧 fMP4 processing failed: ${error.message}`);
          debugLog("🔧 Trying fallback: concatenate all fMP4 segments");
          return await this.fallbackConcatenateFMP4(segments, options);
        }
      }

      async separateFMP4Segments(segments) {
        const initSegments = [];
        const mediaSegments = [];

        for (let i = 0; i < segments.length; i++) {
          const segment = segments[i];
          const segmentData = segment.data || segment;
          const dataArray = await readSegmentBytes(segmentData);

          const isMarkedInit = segment.isInit === true;
          const isContentInit = this.isInitializationSegment(dataArray);
          const isInitSegment = isMarkedInit || isContentInit;


          if (isInitSegment) {
            initSegments.push(dataArray);
          } else {
            mediaSegments.push(dataArray);
          }
        }

        return { initSegments, mediaSegments };
      }

      isInitializationSegment(data) {
        if (data.length < 16) return false;

        const hasFtyp = this.containsMP4Box(data, "ftyp");
        const hasMoov = this.containsMP4Box(data, "moov");
        const hasMoof = this.containsMP4Box(data, "moof");

        if ((hasFtyp || hasMoov) && !hasMoof) {
          return true;
        }

        if (data.length < 10000 && (hasFtyp || hasMoov)) {
          return true;
        }

        return false;
      }

      async buildFMP4Stream(initSegments, mediaSegments, options) {
        debugLog("🔧 Building complete fMP4 stream");

        const initSegment = initSegments.reduce((largest, current) =>
          current.length > largest.length ? current : largest
        );

        debugLog(`🔧 Using init segment: ${initSegment.length} bytes`);

        const totalSize =
          initSegment.length +
          mediaSegments.reduce((sum, seg) => sum + seg.length, 0);

        const completeStream = new Uint8Array(totalSize);
        let offset = 0;

        completeStream.set(initSegment, offset);
        offset += initSegment.length;

        for (const mediaSegment of mediaSegments) {
          completeStream.set(mediaSegment, offset);
          offset += mediaSegment.length;
        }

        debugLog(`🔧 Complete fMP4 stream built: ${completeStream.length} bytes`);
        return completeStream;
      }

      async processWithMediaBunny(streamData, options) {
        debugLog(`🔧 Processing fMP4 with MediaBunny: ${streamData.length} bytes`);

        try {
          const {
            Input,
            Output,
            Conversion,
            ALL_FORMATS,
            BufferSource,
            BufferTarget,
            Mp4OutputFormat,
          } = await import("./modules/mediabunny/dist/modules/src/index.js");

          const input = new Input({
            source: new BufferSource(streamData.buffer),
            formats: ALL_FORMATS,
          });

          const output = new Output({
            format: new Mp4OutputFormat({
              fastStart: "in-memory",
            }),
            target: new BufferTarget(),
          });

          debugLog("🔧 Starting MediaBunny conversion...");

          const conversion = await Conversion.init({
            input: input,
            output: output,
          });

          await conversion.execute();

          const outputBuffer = output.target.buffer;
          if (!outputBuffer || outputBuffer.byteLength === 0) {
            throw new Error(
              "MediaBunny conversion failed - output buffer is empty"
            );
          }

          assertMp4HasMedia(new Uint8Array(outputBuffer));

          const outputBlob = new Blob([outputBuffer], { type: "video/mp4" });

          debugLog(`🔧 MediaBunny conversion successful: ${(
              outputBlob.size /
              1024 /
              1024
            ).toFixed(2)} MB`);

          return outputBlob;
        } catch (error) {
          debugLog(`🔧 MediaBunny processing failed: ${error.message}`);
          throw error;
        }
      }

      async fallbackConcatenateFMP4(segments, options) {
        debugLog(`🔧 Fallback: concatenating ${segments.length} fMP4 segments`);

        try {
          const parts = [];
          for (const segment of segments) {
            parts.push(await readSegmentBytes(segment.data || segment));
          }
          const totalSize = parts.reduce((sum, part) => sum + part.length, 0);

          const concatenated = new Uint8Array(totalSize);
          let offset = 0;

          for (const dataArray of parts) {
            concatenated.set(dataArray, offset);
            offset += dataArray.length;
          }
          assertMp4HasMedia(concatenated);

          const resultBlob = new Blob([concatenated], { type: "video/mp4" });

          debugLog(`🔧 Fallback concatenation complete: ${(
              resultBlob.size /
              1024 /
              1024
            ).toFixed(2)} MB`);

          return resultBlob;
        } catch (error) {
          debugLog(`🔧 Fallback concatenation failed: ${error.message}`);
          throw error;
        }
      }

      async convertTSSegments(segments, options = {}) {
        debugLog("🔧 Processing traditional TS segments with FastStream HLS2MP4");

        this.hls2mp4 = new HLS2MP4();

        if (this.progressCallback) {
          this.hls2mp4.on("progress", this.progressCallback);
        }

        const finalDuration =
          options.totalDuration || options.duration || segments.length * 2;

        const level = {
          audioCodec: options.audioCodec || "mp4a.40.2",
          videoCodec: options.videoCodec || "avc1.42E01E",
          details: {
            totalduration: finalDuration,
          },
        };

        const zippedFragments = [];

        for (let i = 0; i < segments.length; i++) {
          if (this.cancelled) {
            throw new Error("Conversion cancelled");
          }

          // Unwrap potential wrappers: segment may be { data: { data: Uint8Array, ... } } or similar
          const seg = segments[i];
          const outer = seg && typeof seg === 'object' && 'data' in seg ? seg.data : seg;
          const inner = outer && typeof outer === 'object' && 'data' in outer ? outer.data : outer;

          let arrayBuffer;
          if (inner instanceof ArrayBuffer) {
            arrayBuffer = inner;
          } else if (inner instanceof Uint8Array) {
            // Slice to a tight buffer to avoid including the full underlying ArrayBuffer
            arrayBuffer = inner.byteOffset === 0 && inner.byteLength === inner.buffer.byteLength
              ? inner.buffer
              : inner.slice().buffer;
          } else if (inner instanceof Blob) {
            arrayBuffer = await inner.arrayBuffer();
          } else if (inner && inner.buffer && inner.byteLength !== undefined) {
            // Typed array-like
            try {
              arrayBuffer = new Uint8Array(inner.buffer, inner.byteOffset || 0, inner.byteLength).slice().buffer;
            } catch {
              const blob = new Blob([inner]);
              arrayBuffer = await blob.arrayBuffer();
            }
          } else {
            // Last resort: try to coerce into a Blob then ArrayBuffer
            const blob = new Blob([inner]);
            arrayBuffer = await blob.arrayBuffer();
          }

          const fragment = {
            track: 0,
            fragment: {
              sn: i,
              cc: 0,
            },
            async getEntry() {
              return {
                async getDataFromBlob() {
                  return arrayBuffer;
                },
              };
            },
          };

          zippedFragments.push(fragment);
        }

        debugLog(`🔧 Starting FastStream TS conversion with ${zippedFragments.length} fragments`);

        const resultBlob = await this.hls2mp4.convert(
          level,
          null,
          null,
          null,
          zippedFragments
        );

        debugLog(`🔧 FastStream TS conversion complete: ${(
            resultBlob.size /
            1024 /
            1024
          ).toFixed(2)} MB`);

        return resultBlob;
      }

      toUint8Array = toUint8Array;

      containsMP4Box = containsMP4Box;

      async convertDashSegments(segments, options = {}) {
        debugLog(`🔧 DASH: Processing ${segments.length} DASH segments with proper muxing`);

        try {
          const result = await processDashSegments(
            segments,
            options.mpdData || {}
          );

          if (result.videoBlob && result.audioBlob) {
            debugLog(`🔧 DASH: Successfully created separate files - Video: ${(
                result.videoBlob.size /
                1024 /
                1024
              ).toFixed(2)} MB, Audio: ${(
                result.audioBlob.size /
                1024 /
                1024
              ).toFixed(2)} MB`);
            return result;
          } else if (result.videoBlob) {
            debugLog(`🔧 DASH: Successfully created video file: ${(
                result.videoBlob.size /
                1024 /
                1024
              ).toFixed(2)} MB (no audio)`);
            return result;
          } else {
            debugLog(`🔧 DASH: Successfully created ${(
                result.size /
                1024 /
                1024
              ).toFixed(2)} MB file`);
            return result;
          }
        } catch (error) {
          debugLog(`🔧 DASH: Processing failed: ${error.message}`);
          throw error;
        }
      }

      destroy() {
        if (this.hls2mp4) {
          this.hls2mp4.destroy();
          this.hls2mp4 = null;
        }
      }
    };

    debugLog("✅ All modules loaded successfully");
    return true;
  } catch (error) {
    debugLog(`❌ Failed to load modules: ${error.message}`);
    console.error("Failed to load modules:", error);
    return false;
  }
}

// Load all segments at once
async function loadAllSegments(segmentsKey, totalSegments) {
  debugLog(`🔍 Loading all ${totalSegments} segments...`);

  const segments = [];
  const BATCH_SIZE = getBatchSize(totalSegments);

  for (let i = 0; i < totalSegments; i += BATCH_SIZE) {
    const batchEnd = Math.min(i + BATCH_SIZE, totalSegments);
    const batchPromises = [];

    for (let j = i; j < batchEnd; j++) {
      const segmentKey = `${segmentsKey}_${j}`;
      batchPromises.push(
        idbGet(segmentKey).then(async (segmentData) => {
          if (segmentData) {
            await idbRemove(segmentKey);
            return {
              index: j,
              data: segmentData,
            };
          }
          return null;
        })
      );
    }

    const batchResults = await Promise.all(batchPromises);

    for (const result of batchResults) {
      if (result && result.data) {
        segments.push(result);
      }
    }

    const loadedCount = batchResults.filter((r) => r && r.data).length;
    const batchNo = Math.floor(i / BATCH_SIZE) + 1;
    debugLog(`🔍 Batch ${batchNo}: Loaded ${loadedCount} segments`);
    if (loadedCount === 0) {
      try {
        const keys = [];
        for (let j = i; j < batchEnd && keys.length < 10; j++) keys.push(`${segmentsKey}_${j}`);
        console.log('🔎 No segments loaded for this batch. Tried keys:', keys.join(', '));
      } catch(_) {}
    }
  }

  segments.sort((a, b) => a.index - b.index);
  debugLog(`🔍 ✅ Successfully loaded ${segments.length} segments total`);

  return segments;
}

// Load separate A/V segments
async function loadSeparateAVSegments(
  segmentsKey,
  totalSegments,
  videoCount,
  audioCount
) {
  debugLog(`🔍 Loading ${videoCount} video and ${audioCount} audio segments...`);

  const videoSegments = [];
  const audioSegments = [];
  const BATCH_SIZE = getBatchSize(totalSegments);

  // Load video segments (indices 0 to videoCount-1)
  for (let i = 0; i < videoCount; i += BATCH_SIZE) {
    const batchEnd = Math.min(i + BATCH_SIZE, videoCount);
    const batchPromises = [];

    for (let j = i; j < batchEnd; j++) {
      const segmentKey = `${segmentsKey}_${j}`;
      batchPromises.push(
        idbGet(segmentKey).then(async (segmentData) => {
          if (segmentData) {
            await idbRemove(segmentKey);
            return {
              index: j,
              data: segmentData.data ?? segmentData,
              isInitSegment:
                segmentData.isInitSegment ??
                segmentData.isInitializationSegment ??
                false,
              segmentType: segmentData.segmentType ?? 'video',
              segmentIndex: segmentData.segmentIndex ?? j,
              mimeType: segmentData.mimeType ?? 'video/mp4'
            };
          }
          return null;
        })
      );
    }

    const batchResults = await Promise.all(batchPromises);
    for (const result of batchResults) {
      if (result && result.data) {
        videoSegments.push(result);
      }
    }
  }

  // Load audio segments (indices videoCount to totalSegments-1)
  for (let i = videoCount; i < totalSegments; i += BATCH_SIZE) {
    const batchEnd = Math.min(i + BATCH_SIZE, totalSegments);
    const batchPromises = [];

    for (let j = i; j < batchEnd; j++) {
      const segmentKey = `${segmentsKey}_${j}`;
      batchPromises.push(
        idbGet(segmentKey).then(async (segmentData) => {
          if (segmentData) {
            await idbRemove(segmentKey);
            return {
              index: j - videoCount,
              data: segmentData.data ?? segmentData,
              isInitSegment:
                segmentData.isInitSegment ??
                segmentData.isInitializationSegment ??
                false,
              segmentType: segmentData.segmentType ?? 'audio',
              segmentIndex: segmentData.segmentIndex ?? (j - videoCount),
              mimeType: segmentData.mimeType ?? 'audio/mp4'
            };
          }
          return null;
        })
      );
    }

    const batchResults = await Promise.all(batchPromises);
    for (const result of batchResults) {
      if (result && result.data) {
        audioSegments.push(result);
      }
    }
  }

  videoSegments.sort(compareLoadedSegments);
  audioSegments.sort(compareLoadedSegments);

  debugLog(`🔍 ✅ Loaded ${videoSegments.length} video and ${audioSegments.length} audio segments`);

  return { videoSegments, audioSegments };
}

async function muxDashStreamsWithMediaBunny(videoBlob, audioBlob) {
  debugLog("🔧 MUXING: Using EncodedVideoPacketSource with proper metadata...");

  try {
    const {
      Input,
      Output,
      ALL_FORMATS,
      BufferSource,
      BufferTarget,
      Mp4OutputFormat,
      EncodedVideoPacketSource,
      EncodedAudioPacketSource,
      EncodedPacketSink,
    } = await import("./modules/mediabunny/dist/modules/src/index.js");

    const videoBuffer = await videoBlob.arrayBuffer();
    const audioBuffer = await audioBlob.arrayBuffer();

    const videoInput = new Input({
      source: new BufferSource(videoBuffer),
      formats: ALL_FORMATS,
    });

    const audioInput = new Input({
      source: new BufferSource(audioBuffer),
      formats: ALL_FORMATS,
    });

    const videoTrack = await videoInput.getPrimaryVideoTrack();
    const audioTrack = await audioInput.getPrimaryAudioTrack();

    if (!videoTrack) throw new Error("No video track found");

    const videoWidth = videoTrack.codedWidth || videoTrack.displayWidth || 1920;
    const videoHeight =
      videoTrack.codedHeight || videoTrack.displayHeight || 1080;
    const audioChannels = audioTrack ? audioTrack.numberOfChannels || 2 : 2;
    const audioSampleRate = audioTrack ? audioTrack.sampleRate || 48000 : 48000;

    const videoDecoderConfig = await videoTrack.getDecoderConfig();
    const audioDecoderConfig = audioTrack
      ? await audioTrack.getDecoderConfig()
      : null;

    debugLog(`🔧 MUXING: Video: ${videoWidth}x${videoHeight}, Audio: ${audioChannels}ch @ ${audioSampleRate}Hz`);

    const output = new Output({
      format: new Mp4OutputFormat({
        fastStart: "in-memory",
      }),
      target: new BufferTarget(),
    });

    const videoSource = new EncodedVideoPacketSource(videoTrack.codec);

    let audioSource = null;
    if (audioTrack) {
      audioSource = new EncodedAudioPacketSource(audioTrack.codec);
    }

    output.addVideoTrack(videoSource);
    if (audioSource) {
      output.addAudioTrack(audioSource);
    }

    await output.start();

    const videoSink = new EncodedPacketSink(videoTrack);
    let videoCount = 0;
    let isFirstVideoPacket = true;

    debugLog("🔧 MUXING: Processing video packets...");

    for await (const packet of videoSink.packets()) {
      videoCount++;

      try {
        if (isFirstVideoPacket) {
          await videoSource.add(packet, {
            decoderConfig: videoDecoderConfig,
          });
          isFirstVideoPacket = false;
          debugLog("🔧 MUXING: Added first video packet with decoder config");
        } else {
          await videoSource.add(packet);
        }
      } catch (methodError) {
        debugLog(`🔧 MUXING: Error with video packet ${videoCount}: ${methodError.message}`);
        if (videoCount === 1) {
          throw methodError;
        }
      }

      if (videoCount % 100 === 0) {
        debugLog(`🔧 MUXING: Processed ${videoCount} video packets...`);
      }
    }

    debugLog(`🔧 MUXING: Processed ${videoCount} video packets total`);

    if (audioTrack && audioSource) {
      debugLog("🔧 MUXING: Processing audio packets...");

      const audioSink = new EncodedPacketSink(audioTrack);
      let audioCount = 0;
      let isFirstAudioPacket = true;

      for await (const packet of audioSink.packets()) {
        audioCount++;

        try {
          if (isFirstAudioPacket) {
            await audioSource.add(packet, {
              decoderConfig: audioDecoderConfig,
            });
            isFirstAudioPacket = false;
            debugLog("🔧 MUXING: Added first audio packet with decoder config");
          } else {
            await audioSource.add(packet);
          }
        } catch (methodError) {
          debugLog(`🔧 MUXING: Error with audio packet ${audioCount}: ${methodError.message}`);
          if (audioCount === 1) {
            throw methodError;
          }
        }

        if (audioCount % 100 === 0) {
          debugLog(`🔧 MUXING: Processed ${audioCount} audio packets...`);
        }
      }

      debugLog(`🔧 MUXING: Processed ${audioCount} audio packets total`);
    }

    await output.finalize();

    const muxedBuffer = output.target.buffer;
    if (!muxedBuffer || muxedBuffer.byteLength === 0) {
      throw new Error("Output buffer is empty");
    }

    const muxedBlob = new Blob([muxedBuffer], { type: "video/mp4" });
    debugLog(`🔧 MUXING: Success! Created ${(muxedBlob.size / 1024 / 1024).toFixed(
        2
      )} MB MP4`);

    return muxedBlob;
  } catch (error) {
    debugLog(`🔧 MUXING: Failed: ${error.message}`);
    throw error;
  }
}

async function processDashSegments(segments, mpdData) {
  debugLog(`🔧 MEDIABUNNY: Processing ${segments.length} DASH segments using Conversion API`);

  let videoBlob = null;
  let audioBlob = null;

  try {
    const { totalDuration, timescale, segmentTimeline } = parseMpdData(mpdData);

    debugLog(`🔧 MEDIABUNNY: Total duration: ${totalDuration}s, Timescale: ${timescale}`);

    const {
      Input,
      Output,
      Conversion,
      ALL_FORMATS,
      BufferSource,
      WebMOutputFormat,
      BufferTarget,
      Mp4OutputFormat,
    } = await import("./modules/mediabunny/dist/modules/src/index.js");

    debugLog("🔧 MEDIABUNNY: Analyzing segment structure...");

    let videoInit = null;
    let audioInit = null;
    const videoMediaSegments = [];
    const audioMediaSegments = [];

    segments.forEach((segment, index) => {
      const segmentData = segment.data || segment;

      let dataArray;
      if (segmentData instanceof Uint8Array) {
        dataArray = segmentData;
      } else if (segmentData instanceof ArrayBuffer) {
        dataArray = new Uint8Array(segmentData);
      } else {
        dataArray = new Uint8Array(segmentData);
      }

      const boxType = getMP4BoxType(dataArray);
      const containsFtyp = boxType === "ftyp" || containsBox(dataArray, "ftyp");
      const containsMoov = containsBox(dataArray, "moov");
      const isInitSegment =
        containsFtyp ||
        containsMoov ||
        segment.isInitSegment ||
        segment.url?.includes("init") ||
        (segment.range && segment.range.includes("0-")) ||
        dataArray.length < 10000;

      const isVideoSegment =
        segment.segmentType === "video" || segment.mimeType?.includes("video");
      const isAudioSegment =
        segment.segmentType === "audio" || segment.mimeType?.includes("audio");

      const likelyAudioBySize =
        dataArray.length < 100000 && dataArray.length > 1000;
      const likelyVideoBySize = dataArray.length > 200000;

      debugLog(`🔧 MEDIABUNNY: Segment ${index}: ${
          dataArray.length
        } bytes, box: ${boxType}, init: ${isInitSegment}, type: ${
          segment.segmentType || "unknown"
        }, audioSize: ${likelyAudioBySize}, videoSize: ${likelyVideoBySize}`);

      if (isInitSegment) {
        if (isVideoSegment) {
          videoInit = dataArray;
          debugLog(`🔧 MEDIABUNNY: Found VIDEO init segment at index ${index}: ${dataArray.length} bytes (by metadata)`);
        } else if (isAudioSegment) {
          if (!audioInit) {
            audioInit = dataArray;
            debugLog(`🔧 MEDIABUNNY: Found FIRST AUDIO init segment at index ${index}: ${dataArray.length} bytes (by metadata)`);
          } else {
            debugLog(`🔧 MEDIABUNNY: Skipping additional audio init segment at index ${index}: ${dataArray.length} bytes (already have audio init)`);
          }
        } else if (likelyVideoBySize && !videoInit) {
          videoInit = dataArray;
          debugLog(`🔧 MEDIABUNNY: Found VIDEO init segment (size fallback) at index ${index}: ${dataArray.length} bytes`);
        } else if (likelyAudioBySize && !audioInit) {
          audioInit = dataArray;
          debugLog(`🔧 MEDIABUNNY: Found AUDIO init segment (size fallback) at index ${index}: ${dataArray.length} bytes`);
        }
      } else {
        if (isVideoSegment) {
          videoMediaSegments.push(dataArray);
          debugLog(`🔧 MEDIABUNNY: Added video media segment ${index}: ${dataArray.length} bytes (by metadata)`);
        } else if (isAudioSegment) {
          audioMediaSegments.push(dataArray);
          debugLog(`🔧 MEDIABUNNY: Added audio media segment ${index}: ${dataArray.length} bytes (by metadata)`);
        } else if (likelyVideoBySize || dataArray.length > 100000) {
          videoMediaSegments.push(dataArray);
          debugLog(`🔧 MEDIABUNNY: Added video media segment ${index}: ${dataArray.length} bytes (by size fallback)`);
        } else if (likelyAudioBySize || dataArray.length < 100000) {
          audioMediaSegments.push(dataArray);
          debugLog(`🔧 MEDIABUNNY: Added audio media segment ${index}: ${dataArray.length} bytes (by size fallback)`);
        }
      }
    });

    debugLog(`🔧 MEDIABUNNY: Found ${videoMediaSegments.length} video segments and ${audioMediaSegments.length} audio segments`);

    if (!videoInit) {
      debugLog("🔧 MEDIABUNNY: No video init found by structure analysis, trying fallback...");

      for (let i = 0; i < Math.min(5, segments.length); i++) {
        const segment = segments[i];
        const segmentData = segment.data || segment;
        const dataArray =
          segmentData instanceof Uint8Array
            ? segmentData
            : new Uint8Array(segmentData);

        if (dataArray.length < 100000) {
          videoInit = dataArray;
          debugLog(`🔧 MEDIABUNNY: Using segment ${i} as video init (${dataArray.length} bytes)`);

          const index = videoMediaSegments.findIndex(
            (seg) => seg.length === dataArray.length
          );
          if (index >= 0) {
            videoMediaSegments.splice(index, 1);
            debugLog("🔧 MEDIABUNNY: Removed from video media segments");
          }
          break;
        }
      }
    }

    if (!audioInit && audioMediaSegments.length > 0) {
      debugLog("🔧 MEDIABUNNY: No audio init found, looking for FIRST audio init segment...");

      for (let i = 0; i < segments.length; i++) {
        const segment = segments[i];
        const segmentData = segment.data || segment;
        const dataArray =
          segmentData instanceof Uint8Array
            ? segmentData
            : new Uint8Array(segmentData);

        if (dataArray.length < 50000 && dataArray.length > 100) {
          const boxType = getMP4BoxType(dataArray);
          const containsFtyp =
            boxType === "ftyp" || containsBox(dataArray, "ftyp");
          const containsMoov = containsBox(dataArray, "moov");

          if (containsFtyp || containsMoov) {
            audioInit = dataArray;
            debugLog(`🔧 MEDIABUNNY: Found FIRST AUDIO init segment at index ${i}: ${dataArray.length} bytes`);

            const mediaIndex = audioMediaSegments.findIndex(
              (seg) => seg.length === dataArray.length
            );
            if (mediaIndex >= 0) {
              audioMediaSegments.splice(mediaIndex, 1);
              debugLog("🔧 MEDIABUNNY: Removed audio init from media segments");
            }
            break;
          }
        }
      }
    }

    if (!videoInit) {
      throw new Error("No video initialization segment found - unable to process DASH stream");
    }

    if (!audioInit && audioMediaSegments.length > 0) {
      throw new Error("No audio initialization segment found - cannot create playable audio MP4");
    }

    if (videoMediaSegments.length === 0) {
      throw new Error("No video media segments found");
    }

    debugLog("🔧 MEDIABUNNY: Creating complete video MP4...");

    const videoDataSize = videoMediaSegments.reduce(
      (total, seg) => total + seg.length,
      0
    );
    const videoMP4Size = videoInit.length + videoDataSize;
    const videoMP4Data = new Uint8Array(videoMP4Size);

    videoMP4Data.set(videoInit, 0);
    let offset = videoInit.length;

    for (const segment of videoMediaSegments) {
      videoMP4Data.set(segment, offset);
      offset += segment.length;
    }

    debugLog(`🔧 MEDIABUNNY: Complete video MP4: ${videoMP4Data.length} bytes`);

    let audioMP4Data = null;
    if (audioInit && audioMediaSegments.length > 0) {
      debugLog("🔧 MEDIABUNNY: Creating complete audio MP4...");

      const audioDataSize = audioMediaSegments.reduce(
        (total, seg) => total + seg.length,
        0
      );
      const audioMP4Size = audioInit.length + audioDataSize;
      audioMP4Data = new Uint8Array(audioMP4Size);

      audioMP4Data.set(audioInit, 0);
      offset = audioInit.length;

      for (const segment of audioMediaSegments) {
        audioMP4Data.set(segment, offset);
        offset += segment.length;
      }

      debugLog(`🔧 MEDIABUNNY: Complete audio MP4: ${audioMP4Data.length} bytes`);
    }

    debugLog("🔧 MEDIABUNNY: Creating separate video and audio outputs...");

    try {
      const videoInput = new Input({
        source: new BufferSource(videoMP4Data.buffer),
        formats: ALL_FORMATS,
      });

      const videoOutput = new Output({
        format: new Mp4OutputFormat({
          fastStart: "in-memory",
        }),
        target: new BufferTarget(),
      });

      debugLog("🔧 MEDIABUNNY: Converting video MP4...");

      const videoConversion = await Conversion.init({
        input: videoInput,
        output: videoOutput,
      });

    await videoConversion.execute();

    const videoOutputBuffer = videoOutput.target.buffer;
    if (!videoOutputBuffer || videoOutputBuffer.byteLength === 0) {
      throw new Error("MediaBunny video conversion failed - output buffer is empty");
    }

    videoBlob = new Blob([videoOutputBuffer], { type: "video/mp4" });

    debugLog(`🔧 MEDIABUNNY: Video conversion completed! Created ${(
        videoBlob.size /
        1024 /
        1024
      ).toFixed(2)} MB MP4`);

    if (audioMP4Data) {
      debugLog("🔧 MEDIABUNNY: Processing audio with Media Bunny...");

      try {
        const audioInput = new Input({
          source: new BufferSource(audioMP4Data.buffer),
          formats: ALL_FORMATS,
        });

        const audioOutput = new Output({
          format: new Mp4OutputFormat({
            fastStart: "in-memory",
          }),
          target: new BufferTarget(),
        });

        debugLog("🔧 MEDIABUNNY: Converting audio to MP4 format...");

        const audioConversion = await Conversion.init({
          input: audioInput,
          output: audioOutput,
        });

        await audioConversion.execute();

        const audioOutputBuffer = audioOutput.target.buffer;
        if (!audioOutputBuffer || audioOutputBuffer.byteLength === 0) {
          throw new Error("MediaBunny audio conversion failed - output buffer is empty");
        }

        audioBlob = new Blob([audioOutputBuffer], { type: "audio/mp4" });

        debugLog(`🔧 MEDIABUNNY: Audio conversion completed! Created ${(
            audioBlob.size /
            1024 /
            1024
          ).toFixed(2)} MB MP4`);
      } catch (audioError) {
        debugLog(`🔧 MEDIABUNNY: Audio MP4 conversion failed: ${audioError.message}`);
        debugLog("🔧 MEDIABUNNY: Trying alternative MP4 format fallback...");

        try {
          const audioInput = new Input({
            source: new BufferSource(audioMP4Data.buffer),
            formats: ALL_FORMATS,
          });

          const audioOutput = new Output({
            format: new Mp4OutputFormat({
              fastStart: "in-memory",
            }),
            target: new BufferTarget(),
          });

          const audioConversion = await Conversion.init({
            input: audioInput,
            output: audioOutput,
          });

          await audioConversion.execute();

          const audioOutputBuffer = audioOutput.target.buffer;
          if (!audioOutputBuffer || audioOutputBuffer.byteLength === 0) {
            throw new Error("MediaBunny audio MP4 conversion failed - output buffer is empty");
          }

          audioBlob = new Blob([audioOutputBuffer], { type: "audio/mp4" });

          debugLog(`🔧 MEDIABUNNY: Audio MP4 fallback completed! Created ${(
              audioBlob.size /
              1024 /
              1024
            ).toFixed(2)} MB MP4`);
        } catch (mp4Error) {
          debugLog(`🔧 MEDIABUNNY: Audio MP4 fallback also failed: ${mp4Error.message}`);
          throw new Error(`Audio processing failed - Media Bunny cannot process the audio format. WebM error: ${audioError.message}, MP4 error: ${mp4Error.message}`);
        }
      }
    }

    } catch (mediaBunnyError) {
      debugLog(`🔧 MEDIABUNNY: MediaBunny processing failed: ${mediaBunnyError.message}`);
      debugLog("🔧 MEDIABUNNY: Falling back to direct file download approach...");
      
      videoBlob = new Blob([videoMP4Data], { type: "video/mp4" });
      audioBlob = audioMP4Data ? new Blob([audioMP4Data], { type: "audio/mp4" }) : null;
      
      debugLog(`🔧 MEDIABUNNY: Fallback - Video file: ${(videoBlob.size / 1024 / 1024).toFixed(2)} MB`);
      if (audioBlob) {
        debugLog(`🔧 MEDIABUNNY: Fallback - Audio file: ${(audioBlob.size / 1024 / 1024).toFixed(2)} MB`);
      }
      
      return { 
        videoBlob, 
        audioBlob,
        success: true,
        message: "Processed as separate video and audio files (MediaBunny fallback)"
      };
    }

    if (videoBlob && audioBlob) {
      try {
        debugLog("🔧 MEDIABUNNY: Attempting to mux video and audio MP4s using media sources...");
        const muxedBlob = await muxDashStreamsWithMediaBunny(videoBlob, audioBlob);
        if (muxedBlob && muxedBlob.size > 0) {
          debugLog(`🔧 MEDIABUNNY: Successfully muxed! Returning single combined MP4 (${(
              muxedBlob.size /
              1024 /
              1024
            ).toFixed(2)} MB)`);
          return muxedBlob;
        }
      } catch (muxError) {
        debugLog(`🔧 MEDIABUNNY: Muxing failed: ${muxError.message}, falling back to separate files`);
      }
    }

    return { videoBlob, audioBlob };
  } catch (error) {
    debugLog(`🔧 MEDIABUNNY: Conversion failed: ${error.message}`);
    debugLog(`🔧 MEDIABUNNY: Error stack: ${error.stack}`);
    throw error;
  }
}

// Enhanced segment processing function that detects stream format
async function processSegmentsWithFastStream(
  segments,
  fileName,
  totalDuration = null,
  options = {}
) {
  debugLog(`🔍 Processing ${segments.length} segments with Enhanced FastStream`);

  const baseFileName = fileName.replace(/\.(webm|mkv|avi|ts|mp4)$/i, "");
  const outputFileName = `${baseFileName}.mp4`;
  const requestId = options.requestId || null;

  try {
    const converter = new SimpleHLS2MP4Converter({
      onProgress: (progress) => {
        setJobPercent(progress * 100);
        const progressPercent = (progress * 100).toFixed(1);
        if (progressPercent % 10 === 0 || progressPercent == 100) {
          debugLog(`🔍 Conversion progress: ${progressPercent}%`);
        }
      },
    });

    // Normalize to raw byte-like payloads if possible
    const segmentBuffers = segments.map((segment) => {
      const outer = segment && typeof segment === 'object' && 'data' in segment ? segment.data : segment;
      const inner = outer && typeof outer === 'object' && 'data' in outer ? outer.data : outer;
      return inner ?? outer ?? segment;
    });

    if (segmentBuffers.length > 0) {
      const firstSegment = segmentBuffers[0];
      debugLog("🔍 📊 SEGMENT FORMAT ANALYSIS:");
      debugLog(`🔍 📊 - Total segments: ${segmentBuffers.length}`);
      debugLog(`🔍 📊 - First segment type: ${firstSegment?.constructor?.name || typeof firstSegment}`);
      debugLog(`🔍 📊 - First segment size: ${firstSegment?.byteLength || firstSegment?.length || 'unknown'} bytes`);
      
      let headerBytes = null;
      if (firstSegment instanceof ArrayBuffer) {
        headerBytes = new Uint8Array(firstSegment.slice(0, 32));
      } else if (firstSegment instanceof Uint8Array) {
        headerBytes = firstSegment.slice(0, 32);
      } else if (firstSegment?.buffer) {
        headerBytes = new Uint8Array(firstSegment.buffer.slice(0, 32));
      }
      
      if (headerBytes) {
        const hexString = Array.from(headerBytes).map(b => b.toString(16).padStart(2, '0')).join(' ');
        const asciiString = Array.from(headerBytes).map(b => (b >= 32 && b <= 126) ? String.fromCharCode(b) : '.').join('');
        debugLog(`🔍 📊 - First 32 bytes (hex): ${hexString}`);
        debugLog(`🔍 📊 - First 32 bytes (ascii): ${asciiString}`);
        
        const header = headerBytes.slice(0, 16);
        if (header[0] === 0x47) {
          debugLog("🔍 📊 - Format detected: MPEG-TS (Transport Stream) - starts with sync byte 0x47");
        } else if (header[4] === 0x66 && header[5] === 0x74 && header[6] === 0x79 && header[7] === 0x70) {
          debugLog("🔍 📊 - Format detected: MP4/fMP4 - contains 'ftyp' box");
        } else if (header[4] === 0x6D && header[5] === 0x6F && header[6] === 0x6F && header[7] === 0x66) {
          debugLog("🔍 📊 - Format detected: fMP4 - contains 'moof' box");
        } else if (header[0] === 0x00 && header[1] === 0x00 && header[2] === 0x00) {
          debugLog("🔍 📊 - Format detected: Possible MP4 box structure");
        } else {
          debugLog("🔍 📊 - Format detected: UNKNOWN - header doesn't match common patterns");
        }
      }
    }

    const startTime = performance.now();

    const outputBlob = await converter.convertSegments(segmentBuffers, {
      videoCodec: "avc1.42E01E",
      audioCodec: "mp4a.40.2",
      totalDuration: totalDuration,
      duration: totalDuration || segmentBuffers.length * 2,
      isDASH: options.isDASH,
      segmentType: options.segmentType,
      streamFormat: options.streamFormat,
      sourceUrl: options.sourceUrl,
      manifestContent: options.manifestContent,
      videoMimeType: options.videoMimeType,
      audioMimeType: options.audioMimeType,
      videoInitSegment: options.videoInitSegment,
      audioInitSegment: options.audioInitSegment,
    });

    const endTime = performance.now();
    debugLog(`🔍 ✅ Enhanced FastStream conversion completed in ${(
        endTime - startTime
      ).toFixed(2)}ms`);
    debugLog(`🔍 Output file size: ${(outputBlob.size / 1024 / 1024).toFixed(2)} MB`);

    // Handle different result types
    if (outputBlob.videoBlob || outputBlob.audioBlob) {
      const baseFileName = fileName.replace(/\.(webm|mkv|avi|ts|mp4)$/i, "");
      let totalSize = 0;

      // Both tracks exist and no muxer produced one file. Fail the job rather than saving two
      // files and reporting success.
      if (outputBlob.videoBlob && outputBlob.audioBlob) {
        throw new Error(AV_MERGE_FAILED_MESSAGE);
      }

      if (outputBlob.videoBlob && outputBlob.videoBlob instanceof Blob) {
        const videoFileName = `${baseFileName}_video.mp4`;
        await downloadBlob(outputBlob.videoBlob, videoFileName, videoFileName, requestId);
        totalSize += outputBlob.videoBlob.size;
        debugLog(`🔍 Downloaded video file: ${videoFileName}`);
      }

      if (outputBlob.audioBlob && outputBlob.audioBlob instanceof Blob) {
        const audioExtension = outputBlob.audioBlob.type.includes("webm")
          ? "webm"
          : "mp4";
        const audioFileName = `${baseFileName}_audio.${audioExtension}`;
        await downloadBlob(outputBlob.audioBlob, audioFileName, audioFileName, requestId);
        totalSize += outputBlob.audioBlob.size;
        debugLog(`🔍 Downloaded audio file: ${audioFileName}`);
      }

      return {
        fileName: `${baseFileName}_video.mp4 + ${baseFileName}_audio.mp4`,
        size: totalSize,
        success: true,
      };
    } else {
      await downloadBlob(outputBlob, outputFileName, outputFileName, requestId);
      debugLog(`🔍 ✅ Download initiated for ${outputFileName}`);

      converter.destroy();

      return {
        fileName: outputFileName,
        size: outputBlob.size,
        success: true,
      };
    }
  } catch (error) {
    debugLog(`🔍 ❌ Enhanced FastStream processing failed: ${error.message}`);
    throw error;
  }
}

// Process A/V segments with FastStream
async function processAVSegmentsWithFastStream(
  videoSegments,
  audioSegments,
  fileName,
  totalDuration = null,
  options = {}
) {
  debugLog(`🔍 Processing ${videoSegments.length} video and ${audioSegments.length} audio segments with FastStream`);

  const baseFileName = fileName.replace(/\.(webm|mkv|avi|ts|mp4)$/i, "");
  const outputFileName = `${baseFileName}.mp4`;
  const requestId = options.requestId || null;

  try {
    if (options.isDASH) {
      debugLog("🔍 Detected DASH A/V segments, using proper DASH processing");
      const analyzedSegments = [
        ...videoSegments.map((segment) => ({
          data: segment.data,
          segmentType: segment.segmentType || 'video',
          mimeType: segment.mimeType || 'video/mp4',
          isInitSegment: segment.isInitSegment || false,
          segmentIndex: segment.segmentIndex || 0
        })),
        ...audioSegments.map((segment) => ({
          data: segment.data,
          segmentType: segment.segmentType || 'audio',
          mimeType: segment.mimeType || 'audio/mp4',
          isInitSegment: segment.isInitSegment || false,
          segmentIndex: segment.segmentIndex || 0
        }))
      ];
      debugLog(`🔍 Analyzed ${analyzedSegments.length} segments with proper metadata`);
      const result = await processDashSegments(
        analyzedSegments,
        options.mpdData || {}
      );

      const baseFileName = fileName.replace(/\.(webm|mkv|avi|ts|mp4)$/i, "");
      let totalSize = 0;

      if (result.videoBlob || result.audioBlob) {
        debugLog("🔍 DASH A/V: Downloading separate video and audio files");

        // Both tracks exist and no muxer produced one file. Fail the job rather than saving two
        // files and reporting success.
        if (result.videoBlob && result.audioBlob) {
          throw new Error(AV_MERGE_FAILED_MESSAGE);
        }

        if (result.videoBlob && result.videoBlob instanceof Blob) {
          const videoFileName = `${baseFileName}_video.mp4`;
          debugLog(`🔍 DASH A/V: Creating video download URL for ${result.videoBlob.size} bytes...`);
          await downloadBlob(result.videoBlob, videoFileName, videoFileName, requestId);
          totalSize += result.videoBlob.size;
          debugLog(`🔍 DASH A/V: Downloaded video file: ${videoFileName}`);
        }

        if (result.audioBlob && result.audioBlob instanceof Blob) {
          const audioExtension = result.audioBlob.type.includes("webm") ? "webm" : "mp4";
          const audioFileName = `${baseFileName}_audio.${audioExtension}`;
          debugLog(`🔍 DASH A/V: Creating audio download URL for ${result.audioBlob.size} bytes (${result.audioBlob.type})...`);
          await downloadBlob(result.audioBlob, audioFileName, audioFileName, requestId);
          totalSize += result.audioBlob.size;
          debugLog(`🔍 DASH A/V: Downloaded audio file: ${audioFileName}`);
        }

        return {
          fileName: `${baseFileName}_video.mp4 + ${baseFileName}_audio.mp4`,
          size: totalSize,
          success: true,
        };
      } else {
        const outputFileName = baseFileName + ".webm";
        await downloadBlob(result, outputFileName, outputFileName, requestId);

        return {
          fileName: outputFileName,
          size: result.size,
          success: true,
        };
      }
    }

    const hasExplicitInitSegments =
      videoSegments.some((segment) => segment.isInitSegment) ||
      audioSegments.some((segment) => segment.isInitSegment);

    const isKnownTSStream = options.streamFormat === "ts";
    const isFMP4Stream =
      !isKnownTSStream &&
      (
        options.streamFormat === "fmp4" ||
        hasExplicitInitSegments ||
        options.sourceUrl?.includes("sf=fmp4") ||
        options.sourceUrl?.includes("format=fmp4") ||
        (videoSegments.length > 0 && isSegmentFMP4(videoSegments[0].data))
      );

    if (isFMP4Stream) {
      debugLog("🔍 Detected FMP4 A/V segments, using MediaBunny proper conversion");
      
      let videoSize = 0;
      videoSegments.forEach(segment => {
        if (segment.data instanceof ArrayBuffer) {
          videoSize += segment.data.byteLength;
        } else if (segment.data instanceof Uint8Array) {
          videoSize += segment.data.byteLength;
        } else {
          videoSize += segment.data.size || 0;
        }
      });
      
      let audioSize = 0;
      audioSegments.forEach(segment => {
        if (segment.data instanceof ArrayBuffer) {
          audioSize += segment.data.byteLength;
        } else if (segment.data instanceof Uint8Array) {
          audioSize += segment.data.byteLength;
        } else {
          audioSize += segment.data.size || 0;
        }
      });
      
      const videoBuffer = new Uint8Array(videoSize);
      let videoOffset = 0;
      
      for (const segment of videoSegments) {
        let data;
        if (segment.data instanceof ArrayBuffer) {
          data = new Uint8Array(segment.data);
        } else if (segment.data instanceof Uint8Array) {
          data = segment.data;
        } else if (segment.data instanceof Blob) {
          data = new Uint8Array(await segment.data.arrayBuffer());
        } else {
          data = new Uint8Array(segment.data);
        }
        
        videoBuffer.set(data, videoOffset);
        videoOffset += data.byteLength;
      }
      
      const audioBuffer = new Uint8Array(audioSize);
      let audioOffset = 0;
      
      for (const segment of audioSegments) {
        let data;
        if (segment.data instanceof ArrayBuffer) {
          data = new Uint8Array(segment.data);
        } else if (segment.data instanceof Uint8Array) {
          data = segment.data;
        } else if (segment.data instanceof Blob) {
          data = new Uint8Array(await segment.data.arrayBuffer());
        } else {
          data = new Uint8Array(segment.data);
        }
        
        audioBuffer.set(data, audioOffset);
        audioOffset += data.byteLength;
      }
      
      debugLog(`🔍 Created separate video buffer: ${(videoBuffer.byteLength / 1024 / 1024).toFixed(2)} MB`);
      debugLog(`🔍 Created separate audio buffer: ${(audioBuffer.byteLength / 1024 / 1024).toFixed(2)} MB`);
      
      try {
        debugLog("🔍 Loading MediaBunny for proper FMP4 conversion");
        
        const {
          Input,
          Output, 
          Conversion,
          ALL_FORMATS,
          BufferSource,
          Mp4OutputFormat,
          BufferTarget,
          EncodedVideoPacketSource,
          EncodedAudioPacketSource,
          EncodedPacketSink
        } = await import("./modules/mediabunny/dist/modules/src/index.js");
        
        debugLog("🔍 MediaBunny loaded successfully, creating separate video and audio inputs");
        
        const videoInput = new Input({
          formats: ALL_FORMATS,
          source: new BufferSource(videoBuffer.buffer),
        });
        
        const audioInput = new Input({
          formats: ALL_FORMATS,
          source: new BufferSource(audioBuffer.buffer),
        });
        
        const output = new Output({
          format: new Mp4OutputFormat(),
          target: new BufferTarget(),
        });
        
        debugLog("🔍 Getting video and audio tracks from separate inputs");
        
        const videoTrack = await videoInput.getPrimaryVideoTrack();
        const audioTrack = await audioInput.getPrimaryAudioTrack();
        
        if (!videoTrack) {
          throw new Error('No video track found in video input');
        }
        if (!audioTrack) {
          throw new Error('No audio track found in audio input');
        }
        
        debugLog("🔍 Starting MediaBunny muxing with separate tracks");
        debugLog(`🔍 Video track codec: ${videoTrack.codec}, Audio track codec: ${audioTrack.codec}`);
        
        const videoSource = new EncodedVideoPacketSource(videoTrack.codec);
        output.addVideoTrack(videoSource);
        debugLog("🔍 Added video track to output");
        
        const audioSource = new EncodedAudioPacketSource(audioTrack.codec);
        output.addAudioTrack(audioSource);
        debugLog("🔍 Added audio track to output");
        
        debugLog(`🔍 Starting output with ${output.tracks?.length || 'unknown'} tracks`);
        await output.start();
        debugLog("🔍 Output started successfully");
        
        const videoSink = new EncodedPacketSink(videoTrack);
        const videoDecoderConfig = await videoTrack.getDecoderConfig();
        let isFirstVideoPacket = true;
        
        for await (const packet of videoSink.packets()) {
          if (isFirstVideoPacket) {
            await videoSource.add(packet, {
              decoderConfig: videoDecoderConfig
            });
            isFirstVideoPacket = false;
          } else {
            await videoSource.add(packet);
          }
        }
        await videoSource.close();
        
        const audioSink = new EncodedPacketSink(audioTrack);
        const audioDecoderConfig = await audioTrack.getDecoderConfig();
        let isFirstAudioPacket = true;
        
        for await (const packet of audioSink.packets()) {
          if (isFirstAudioPacket) {
            await audioSource.add(packet, {
              decoderConfig: audioDecoderConfig
            });
            isFirstAudioPacket = false;
          } else {
            await audioSource.add(packet);
          }
        }
        await audioSource.close();
        
        await output.finalize();
        
        debugLog("🔍 MediaBunny conversion completed successfully");
        
        const resultBuffer = output.target.buffer;
        const resultBlob = new Blob([resultBuffer], { type: 'video/mp4' });
        
        await downloadBlob(resultBlob, outputFileName, outputFileName, requestId);
        debugLog(`🔍 ✅ MediaBunny FMP4 Download initiated for ${outputFileName}`);

        return {
          fileName: outputFileName,
          size: resultBlob.size,
          success: true,
        };
        
      } catch (error) {
        debugLog(`🔍 MediaBunny conversion failed: ${error.message}`);
        // Appending the audio bytes after the video bytes does not make one playable file. Fail the
        // job instead of saving it and reporting success.
        throw new Error(AV_MERGE_FAILED_MESSAGE);
      }
    }

    // Create converter with progress tracking
    const converter = new SimpleHLS2MP4Converter({
      onProgress: (progress) => {
        setJobPercent(progress * 100);
        const progressPercent = (progress * 100).toFixed(1);
        if (progressPercent % 10 === 0 || progressPercent == 100) {
          debugLog(`🔍 A/V Conversion progress: ${progressPercent}%`);
        }
      },
    });

    debugLog("🔍 Setting up separate A/V conversion");

    const { HLS2MP4 } = await import("./modules/hls2mp4/hls2mp4.mjs");
    const hls2mp4 = new HLS2MP4();

    hls2mp4.on("progress", (progress) => {
      setJobPercent(progress * 100);
      const progressPercent = (progress * 100).toFixed(1);
      if (progressPercent % 10 === 0 || progressPercent == 100) {
        debugLog(`🔍 A/V FastStream progress: ${progressPercent}%`);
      }
    });

    const calculatedDuration =
      totalDuration || Math.max(videoSegments.length, audioSegments.length) * 2;

    const videoLevel = {
      audioCodec: "mp4a.40.2",
      videoCodec: "avc1.42E01E",
      details: {
        totalduration: calculatedDuration,
      },
    };

    const audioLevel = {
      audioCodec: "mp4a.40.2",
      videoCodec: "",
      details: {
        totalduration: calculatedDuration,
      },
    };

    hls2mp4.setup(videoLevel, null, audioLevel, null);

    // Process video segments in batches of 20
    const BATCH_SIZE = 20;
    for (
      let batchStart = 0;
      batchStart < videoSegments.length;
      batchStart += BATCH_SIZE
    ) {
      const batchEnd = Math.min(batchStart + BATCH_SIZE, videoSegments.length);
      const batch = videoSegments.slice(batchStart, batchEnd);

      await Promise.all(
        batch.map(async (segment, batchIndex) => {
          const i = batchStart + batchIndex;
          const segmentData = segment.data;
          let arrayBuffer;

          if (segmentData instanceof ArrayBuffer) {
            arrayBuffer = segmentData;
          } else if (segmentData instanceof Uint8Array) {
            arrayBuffer = segmentData.buffer;
          } else if (segmentData instanceof Blob) {
            arrayBuffer = await segmentData.arrayBuffer();
          } else {
            const blob = new Blob([segmentData]);
            arrayBuffer = await blob.arrayBuffer();
          }

          const fragment = {
            fragment: {
              sn: i,
              cc: 0,
            },
            async getEntry() {
              return {
                async getDataFromBlob() {
                  return arrayBuffer;
                },
              };
            },
          };

          await hls2mp4.pushFragment(fragment);
        })
      );
    }

    // Process audio segments in batches of 20
    for (
      let batchStart = 0;
      batchStart < audioSegments.length;
      batchStart += BATCH_SIZE
    ) {
      const batchEnd = Math.min(batchStart + BATCH_SIZE, audioSegments.length);
      const batch = audioSegments.slice(batchStart, batchEnd);

      await Promise.all(
        batch.map(async (segment, batchIndex) => {
          const i = batchStart + batchIndex;
          const segmentData = segment.data;
          let arrayBuffer;

          if (segmentData instanceof ArrayBuffer) {
            arrayBuffer = segmentData;
          } else if (segmentData instanceof Uint8Array) {
            arrayBuffer = segmentData.buffer;
          } else if (segmentData instanceof Blob) {
            arrayBuffer = await segmentData.arrayBuffer();
          } else {
            const blob = new Blob([segmentData]);
            arrayBuffer = await blob.arrayBuffer();
          }

          const fragment = {
            fragment: {
              sn: i,
              cc: 0,
            },
            async getEntry() {
              return {
                async getDataFromBlob() {
                  return arrayBuffer;
                },
              };
            },
          };

          await hls2mp4.pushFragmentAudio(fragment);
        })
      );
    }

    const outputBlob = await hls2mp4.finalize();

    debugLog("🔍 ✅ A/V FastStream conversion completed");
    debugLog(`🔍 Output file size: ${(outputBlob.size / 1024 / 1024).toFixed(2)} MB`);

    await downloadBlob(outputBlob, outputFileName, outputFileName, requestId);
    debugLog(`🔍 ✅ Download initiated for ${outputFileName}`);

    hls2mp4.destroy();

    return {
      fileName: outputFileName,
      size: outputBlob.size,
      success: true,
    };
  } catch (error) {
    debugLog(`🔍 A/V Processing failed: ${error.message}`);
    throw error;
  }
}

// HLS segments merge using FastStream
async function mergeSegmentsWithFastStream(request) {
  debugLog("🔄 Starting FastStream segments merge...");

  const {
    requestId,
    segmentsKey,
    fileName,
    totalSegments,
    totalDuration,
    isDashStream,
    streamFormat,
    sourceUrl,
    manifestContent,
  } = request;

  console.log("🕐 FastStream received totalDuration:", totalDuration);
  try { console.log("🔎 FastStream merge params:", { requestId, segmentsKey, totalSegments, streamFormat, sourceUrl }); } catch(_) {}

  try {
    chrome.runtime
      .sendMessage({
        type: "DEBUG_MESSAGE",
        message: `🔄 FASTSTREAM OFFSCREEN: Starting HLS merge for ${totalSegments} segments`,
      })
      .catch(() => {});
  } catch (error) {}

  try {
    const segments = await loadAllSegments(segmentsKey, totalSegments);

    if (segments.length === 0) {
      throw new Error("No segments found");
    }

    setJobStage("Merging video segments");
    const result = await processSegmentsWithFastStream(
      segments,
      fileName,
      totalDuration,
      {
        requestId,
        isDASH: isDashStream,
        streamFormat: streamFormat,
        sourceUrl: sourceUrl,
        manifestContent: manifestContent,
      }
    );

    debugLog("🔍 ✅ FastStream merge completed successfully");

    try {
      chrome.runtime
        .sendMessage({
          type: "MERGE_SEGMENTS_RESPONSE",
          success: true,
          requestId: requestId,
          downloadInitiated: true,
          splitIntoMultipleParts: false,
          totalParts: 1,
          successfulParts: 1,
          failedParts: 0,
          results: [result],
        })
        .catch(() => {});
    } catch (error) {}
  } catch (error) {
    debugLog(`🔍 ❌ FastStream merge failed: ${error.message}`);
    console.error("❌ FastStream segments merge failed:", error);

    try {
      chrome.runtime
        .sendMessage({
          type: "MERGE_SEGMENTS_RESPONSE",
          success: false,
          requestId: requestId,
          error: {
            message: error.message,
            stack: error.stack,
            name: error.name,
          },
        })
        .catch(() => {});
    } catch (error) {}
  }
}

const AV_MERGE_FAILED_MESSAGE =
  "Could not merge the audio and video for this video. Nothing was saved, so please try the download again.";

// The job currently running in this document. Merge requests are queued by the caller, so one at a time.
let activeJob = null;

function setJobStage(stage) {
  if (activeJob) {
    activeJob.stage = stage;
    activeJob.percent = undefined;
  }
}

function setJobPercent(percent) {
  if (activeJob && Number.isFinite(percent)) {
    activeJob.percent = Math.min(99, Math.max(0, Math.round(percent)));
  }
}

// Each merge request ends with exactly one MERGE_SEGMENTS_RESPONSE, sent by the job itself (or here when
// the job cannot start). While a job runs, an OFFSCREEN_PROGRESS heartbeat tells the handler the document
// is alive, so a long mux is never cut off by a fixed timer.
function runMergeJob(request, job, ready = Promise.resolve()) {
  const { requestId } = request;
  activeJob = { requestId, stage: "Loading segments", percent: undefined };

  const heartbeat = setInterval(() => {
    try {
      chrome.runtime
        .sendMessage({
          type: OFFSCREEN_PROGRESS,
          requestId,
          stage: activeJob?.stage,
          percent: activeJob?.percent,
        })
        .catch(() => {});
    } catch (_) {}
  }, OFFSCREEN_HEARTBEAT_MS);

  const stop = () => {
    clearInterval(heartbeat);
    if (activeJob?.requestId === requestId) activeJob = null;
  };

  Promise.resolve(ready)
    .then(
      () => job(request),
      (e) => {
        debugLog(`❌ Merge modules unavailable for ${requestId}: ${e?.message || e}`);
        sendMergeFailure(requestId, e);
      }
    )
    .catch((e) => {
      debugLog(`❌ Merge job ${requestId} crashed: ${e?.message || e}`);
      sendMergeFailure(requestId, e);
    })
    .finally(stop);
}

function sendMergeFailure(requestId, error) {
  try {
    chrome.runtime
      .sendMessage({
        type: "MERGE_SEGMENTS_RESPONSE",
        success: false,
        requestId,
        error: { message: error?.message || String(error), name: error?.name },
      })
      .catch(() => {});
  } catch (_) {}
}

// A/V segments merge using FastStream
async function mergeSeparateAVSegmentsWithFastStream(request) {
  debugLog("🔄 Starting FastStream A/V segments merge...");

  const {
    requestId,
    segmentsKey,
    fileName,
    totalSegments,
    videoCount,
    audioCount,
    totalDuration,
    isDashStream,
    mpdContent,
    streamFormat,
    sourceUrl,
    manifestContent,
  } = request;

  try {
    chrome.runtime
      .sendMessage({
        type: "DEBUG_MESSAGE",
        message: `🔄 FASTSTREAM OFFSCREEN: Starting A/V merge (${videoCount} video, ${audioCount} audio)`,
      })
      .catch(() => {});
  } catch (error) {}

  try {
    setJobStage("Merging audio and video");
    const { videoSegments, audioSegments } = await loadSeparateAVSegments(
      segmentsKey,
      totalSegments,
      videoCount,
      audioCount
    );

    if (videoSegments.length === 0) {
      throw new Error("No video segments found");
    }

    // [YT-HD-AVMUX-20261108] YouTube video+audio pairs become one streamed MP4 (modules/youtube/av-mux.js);
    // the generic DASH path below saved separate _video/_audio files or ran out of memory for them.
    const result = request.youtubeAvMux
      ? await (await import("./modules/youtube/av-mux.js")).saveYouTubeAvAsMp4({ videoSegments, audioSegments, fileName, downloadBlob: (blob, name) => downloadBlobOrThrow(blob, name, name, requestId), log: debugLog, requestId })
      : await processAVSegmentsWithFastStream(
      videoSegments,
      audioSegments,
      fileName,
      totalDuration,
      {
        requestId,
        isDASH: isDashStream,
        mpdData: mpdContent,
        streamFormat: streamFormat,
        sourceUrl: sourceUrl,
        manifestContent: manifestContent,
      }
    );

    debugLog("🔍 ✅ FastStream A/V merge completed successfully");

    try {
      chrome.runtime
        .sendMessage({
          type: "MERGE_SEGMENTS_RESPONSE",
          success: true,
          requestId: requestId,
          downloadInitiated: true,
          splitIntoMultipleParts: false,
          totalParts: 1,
          successfulParts: 1,
          failedParts: 0,
          results: [result],
        })
        .catch(() => {});
    } catch (error) {}
  } catch (error) {
    console.error("❌ FastStream A/V merge failed:", error);
    try {
      chrome.runtime
        .sendMessage({
          type: "MERGE_SEGMENTS_RESPONSE",
          success: false,
          requestId: requestId,
          error: {
            message: error.message,
            stack: error.stack,
            name: error.name,
          },
        })
        .catch(() => {});
    } catch (error) {}
  }
}

async function saveRawSegmentsFromIndexedDB(request) {
  const { requestId, segmentsKey, fileName, totalSegments, mimeType = 'application/octet-stream' } = request;
  debugLog(`🔄 Saving raw file from ${totalSegments} stored segments...`);

  try {
    const segments = await loadAllSegments(segmentsKey, totalSegments);
    if (!segments.length) {
      throw new Error('No raw segments found');
    }

    const parts = segments.map((segment) => {
      const outer = segment && typeof segment === 'object' && 'data' in segment ? segment.data : segment;
      const inner = outer && typeof outer === 'object' && 'data' in outer ? outer.data : outer;
      if (inner instanceof Uint8Array) return inner;
      if (inner instanceof ArrayBuffer) return inner;
      if (inner instanceof Blob) return inner;
      if (inner?.buffer instanceof ArrayBuffer) return new Uint8Array(inner.buffer, inner.byteOffset || 0, inner.byteLength || inner.buffer.byteLength);
      return inner ?? outer ?? segment;
    });

    const blob = new Blob(parts, { type: mimeType });
    debugLog(`✅ Raw file blob assembled: ${(blob.size / 1024 / 1024).toFixed(2)} MB`);
    await downloadBlobOrThrow(blob, fileName, fileName, requestId);

    chrome.runtime.sendMessage({
      type: 'MERGE_SEGMENTS_RESPONSE',
      success: true,
      requestId,
      downloadInitiated: true,
      results: [{ fileName, size: blob.size, success: true }]
    }).catch(() => {});
  } catch (error) {
    debugLog(`❌ Raw segment save failed: ${error.message}`);
    chrome.runtime.sendMessage({
      type: 'MERGE_SEGMENTS_RESPONSE',
      success: false,
      requestId,
      error: { message: error.message, stack: error.stack, name: error.name }
    }).catch(() => {});
  }
}

// Initialize the module
async function initialize() {
  debugLog("🔄 Initializing FastStream offscreen document...");

  const success = await loadModules();
  if (!success) {
    debugLog("❌ Module loading failed");
    return;
  }

  // [YT-CANCEL-20261110] Merge cancels from the YouTube handler (YT_MERGE_CANCEL { requestId }) are recorded
  // here (registered with the main listener, before any merge runs); the mux checks globalThis.__serpYtMergeCancelled and saves nothing.
  if (!globalThis.__serpYtMergeCancelListener && globalThis.chrome?.runtime?.onMessage) {
    globalThis.__serpYtMergeCancelListener = true;
    globalThis.__serpYtMergeCancelled = globalThis.__serpYtMergeCancelled || new Set();
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg?.type === 'YT_MERGE_CANCEL' && msg.requestId) globalThis.__serpYtMergeCancelled.add(String(msg.requestId));
      return false;
    });
  }

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    console.log("🔔 FastStream Offscreen received message:", request);
    debugLog(`🔍 MESSAGE: Received ${request.type} message`);

    switch (request.type) {
      case "SAVE_RAW_SEGMENTS_FASTSTREAM":
        saveRawSegmentsFromIndexedDB(request);
        break;
      case "MERGE_SEGMENTS_FASTSTREAM":
        runMergeJob(request, mergeSegmentsWithFastStream);
        break;
      case "MERGE_SEPARATE_AV_FASTSTREAM":
        runMergeJob(request, mergeSeparateAVSegmentsWithFastStream);
        break;
      case "PING":
        console.log("Received PING, sending PONG");
        sendResponse({ type: "PONG", testId: request.testId });
        return true;
    }

    return false;
  });

  console.log("✅ FastStream Offscreen document ready");
  try {
    chrome.runtime
      .sendMessage({ type: "FASTSTREAM_OFFSCREEN_READY" })
      .catch(() => {});
  } catch (error) {}
}

initialize();
