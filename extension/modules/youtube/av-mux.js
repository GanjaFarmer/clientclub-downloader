// [YT-HD-AVMUX-20261108] One MP4 from a separate YouTube video stream and audio stream.
//
// The YouTube handler downloads the chosen video-only stream and audio-only stream as contiguous
// byte ranges (stored as Blobs in IndexedDB). This module, loaded by the offscreen document, reads
// both files lazily through MediaBunny's BlobSource, copies their packets (no re-encode) into one
// MP4 interleaved by timestamp, and streams that MP4 into an OPFS file instead of an in-memory
// buffer. A failed mux fails closed: no separate _video/_audio files are saved.
//
// Before this module the apps sent YouTube pairs through their generic DASH path, which joined
// everything in memory, converted each track separately and, when the final mux failed, saved
// `<title>_video.mp4` and `<title>_audio.mp4` (QA 2026-11-08: Kajabi 1080p) or ran out of memory
// (2160p VP9). Same file in every app that ships modules/youtube; keep the copies identical.

const MEDIABUNNY_URL = new URL('../mediabunny/dist/bundles/mediabunny.min.mjs', import.meta.url).href;
const OPFS_DIR = 'yt-merge';
const STALE_MS = 60 * 60 * 1000;

const toBlobPart = (data) => {
  if (data instanceof Blob) return data;
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) return new Blob([data]);
  if (Array.isArray(data)) return new Blob([new Uint8Array(data)]);
  throw new Error('Unsupported segment data');
};

// [YT-CANCEL-20261110] Merge cancels (YT_MERGE_CANCEL { requestId } from the YouTube handler) land in this set;
// the offscreen document records them too, before this module is loaded.
export const MERGE_CANCELLED = 'Download cancelled';
export function installMergeCancelListener(runtime = globalThis.chrome?.runtime) {
  globalThis.__serpYtMergeCancelled = globalThis.__serpYtMergeCancelled || new Set();
  if (!globalThis.__serpYtMergeCancelListener && runtime?.onMessage?.addListener) {
    globalThis.__serpYtMergeCancelListener = true;
    runtime.onMessage.addListener((msg) => {
      if (msg?.type === 'YT_MERGE_CANCEL' && msg.requestId) globalThis.__serpYtMergeCancelled.add(String(msg.requestId));
      return false;
    });
  }
  return globalThis.__serpYtMergeCancelled;
}
export function isMergeCancelled(requestId) {
  return requestId != null && !!globalThis.__serpYtMergeCancelled?.has(String(requestId));
}
installMergeCancelListener();

export function joinParts(parts, type) {
  return new Blob((parts || []).map(toBlobPart), { type });
}

// Copies the packets of the first video track of videoBlob and the first audio track of audioBlob
// into one MP4 written to `writable` (a WritableStream of MediaBunny StreamTarget chunks).
export async function muxSeparateAv({ videoBlob, audioBlob, writable, mediabunny = null, log = () => {}, shouldCancel = () => false }) {
  const mb = mediabunny || (await import(MEDIABUNNY_URL));
  const {
    Input, Output, ALL_FORMATS, BlobSource, Mp4OutputFormat, StreamTarget,
    EncodedVideoPacketSource, EncodedAudioPacketSource, EncodedPacketSink,
  } = mb;
  const videoInput = new Input({ formats: ALL_FORMATS, source: new BlobSource(videoBlob) });
  const audioInput = new Input({ formats: ALL_FORMATS, source: new BlobSource(audioBlob) });
  const videoTrack = await videoInput.getPrimaryVideoTrack();
  const audioTrack = await audioInput.getPrimaryAudioTrack();
  if (!videoTrack) throw new Error('No video track found in the video stream');
  if (!audioTrack) throw new Error('No audio track found in the audio stream');
  log(`[YT-AVMUX] tracks: video ${videoTrack.codec} ${videoTrack.codedWidth}x${videoTrack.codedHeight}, audio ${audioTrack.codec}`);

  const target = new StreamTarget(writable, { chunked: true, chunkSize: 16 * 1024 * 1024 });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target });
  const videoSource = new EncodedVideoPacketSource(videoTrack.codec);
  const audioSource = new EncodedAudioPacketSource(audioTrack.codec);
  output.addVideoTrack(videoSource);
  output.addAudioTrack(audioSource);
  await output.start();

  const videoDecoderConfig = await videoTrack.getDecoderConfig();
  const audioDecoderConfig = await audioTrack.getDecoderConfig();
  const videoIter = new EncodedPacketSink(videoTrack).packets()[Symbol.asyncIterator]();
  const audioIter = new EncodedPacketSink(audioTrack).packets()[Symbol.asyncIterator]();
  let nextVideo = await videoIter.next();
  let nextAudio = await audioIter.next();
  let videoPackets = 0;
  let audioPackets = 0;
  try {
    while (!nextVideo.done || !nextAudio.done) {
      if (shouldCancel()) throw new Error(MERGE_CANCELLED);
      const takeVideo = nextAudio.done || (!nextVideo.done && nextVideo.value.timestamp <= nextAudio.value.timestamp);
      if (takeVideo) {
        await videoSource.add(nextVideo.value, videoPackets === 0 ? { decoderConfig: videoDecoderConfig } : undefined);
        videoPackets++;
        nextVideo = await videoIter.next();
      } else {
        await audioSource.add(nextAudio.value, audioPackets === 0 ? { decoderConfig: audioDecoderConfig } : undefined);
        audioPackets++;
        nextAudio = await audioIter.next();
      }
    }
    if (videoPackets === 0) throw new Error('No video packets were muxed');
    if (audioPackets === 0) throw new Error('No audio packets were muxed');
    videoSource.close();
    audioSource.close();
    await output.finalize();
  } catch (error) {
    try { await output.cancel(); } catch {}
    throw error;
  }
  log(`[YT-AVMUX] muxed ${videoPackets} video and ${audioPackets} audio packets`);
  return { videoPackets, audioPackets, videoCodec: videoTrack.codec, audioCodec: audioTrack.codec };
}

// An OPFS file opened for random-access writes, wrapped as the WritableStream MediaBunny's
// StreamTarget expects. Files older than an hour (earlier merges) are removed first.
export async function openOpfsSink(storage = globalThis.navigator?.storage) {
  if (!storage?.getDirectory) throw new Error('OPFS is not available');
  const root = await storage.getDirectory();
  const dir = await root.getDirectoryHandle(OPFS_DIR, { create: true });
  try {
    const cutoff = Date.now() - STALE_MS;
    for await (const [name, handle] of dir.entries()) {
      const stamp = Number(String(name).split('-')[0]);
      if (handle.kind === 'file' && Number.isFinite(stamp) && stamp < cutoff) {
        try { await dir.removeEntry(name); } catch {}
      }
    }
  } catch {}
  const name = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}.mp4`;
  const handle = await dir.getFileHandle(name, { create: true });
  const file = await handle.createWritable();
  let closed = false;
  const writable = new WritableStream({
    async write(chunk) { await file.write({ type: 'write', position: chunk.position, data: chunk.data }); },
    async close() { if (!closed) { closed = true; await file.close(); } },
    async abort() { closed = true; try { await file.abort(); } catch {} },
  });
  return {
    writable,
    async finish() { if (!closed) { closed = true; await file.close(); } return handle.getFile(); },
    async discard() { if (!closed) { closed = true; try { await file.abort(); } catch {} } try { await dir.removeEntry(name); } catch {} },
  };
}

export function muxedFileName(fileName) {
  return `${String(fileName || 'video').replace(/\.(webm|mkv|avi|ts|mp4|m4a)$/i, '')}.mp4`;
}

// Offscreen entry point: segments as loaded by loadSeparateAVSegments (ordered; the init segment
// first), saved with the offscreen document's downloadBlob(blob, fileName).
// requestId: the merge request; a YT_MERGE_CANCEL for it stops the mux and nothing is saved.
export async function saveYouTubeAvAsMp4({ videoSegments, audioSegments, fileName, downloadBlob, log = () => {}, openSink = openOpfsSink, requestId = null }) {
  const shouldCancel = () => isMergeCancelled(requestId);
  if (!videoSegments?.length) throw new Error('No video segments found');
  if (!audioSegments?.length) throw new Error('No audio segments found');
  const videoBlob = joinParts(videoSegments.map((s) => s.data), 'video/mp4');
  const audioBlob = joinParts(audioSegments.map((s) => s.data), 'audio/mp4');
  videoSegments.length = 0;
  audioSegments.length = 0;
  log(`[YT-AVMUX] video ${(videoBlob.size / 1048576).toFixed(2)} MB, audio ${(audioBlob.size / 1048576).toFixed(2)} MB`);
  const sink = await openSink();
  let file;
  try {
    await muxSeparateAv({ videoBlob, audioBlob, writable: sink.writable, log, shouldCancel });
    file = await sink.finish();
    if (shouldCancel()) throw new Error(MERGE_CANCELLED);
  } catch (error) {
    await sink.discard();
    if (shouldCancel()) throw new Error(MERGE_CANCELLED);
    throw new Error(`MP4 A/V mux failed: ${error?.message || error}`);
  }
  const outputFileName = muxedFileName(fileName);
  log(`[YT-AVMUX] saving ${outputFileName} (${(file.size / 1048576).toFixed(2)} MB)`);
  await downloadBlob(new Blob([file], { type: 'video/mp4' }), outputFileName);
  return { fileName: outputFileName, size: file.size, success: true };
}
