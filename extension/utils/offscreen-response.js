// Waits for the offscreen document to answer a processing request.
//
// The old callers used one fixed timer (60 s for Loom DASH, 300 s for Skool HLS). A real mux of a
// long lesson can take longer than that, and nothing moved the progress bar meanwhile, so customers
// saw "Processing DASH segments..." frozen at 85% and then a timeout.
//
// Contract with the offscreen document:
//   - While a job runs it sends { type: "OFFSCREEN_PROGRESS", requestId, percent?, stage? } at least
//     every OFFSCREEN_HEARTBEAT_MS. `percent` is 0-100 of the processing stage when known.
//   - It ends the job with exactly one { type: "MERGE_SEGMENTS_RESPONSE", requestId, success, error? }.
// The wait fails only when the offscreen goes silent for `idleTimeoutMs` (crashed or closed), or the
// job exceeds the absolute `maxTotalMs` safety cap.

export const OFFSCREEN_PROGRESS = "OFFSCREEN_PROGRESS";
export const OFFSCREEN_HEARTBEAT_MS = 5000;
export const OFFSCREEN_IDLE_TIMEOUT_MS = 90000;
export const OFFSCREEN_MAX_TOTAL_MS = 60 * 60 * 1000;

export function waitForOffscreenResponse({
  requestId,
  send,
  onProgress = null,
  idleTimeoutMs = OFFSCREEN_IDLE_TIMEOUT_MS,
  maxTotalMs = OFFSCREEN_MAX_TOTAL_MS,
  runtime = globalThis.chrome?.runtime,
  timers = globalThis,
} = {}) {
  if (!requestId) throw new Error("waitForOffscreenResponse: requestId is required");
  if (!runtime?.onMessage) throw new Error("waitForOffscreenResponse: chrome.runtime is unavailable");

  return new Promise((resolve, reject) => {
    let settled = false;
    let idleTimer = null;
    let totalTimer = null;

    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      timers.clearTimeout(idleTimer);
      timers.clearTimeout(totalTimer);
      runtime.onMessage.removeListener(listener);
      if (error) reject(error);
      else resolve(value);
    };

    const armIdle = () => {
      timers.clearTimeout(idleTimer);
      idleTimer = timers.setTimeout(() => {
        finish(new Error(
          `Offscreen processing stopped responding (no progress for ${Math.round(idleTimeoutMs / 1000)} s)`
        ));
      }, idleTimeoutMs);
    };

    function listener(message) {
      if (!message || message.requestId !== requestId) return;
      if (message.type === OFFSCREEN_PROGRESS) {
        armIdle();
        if (onProgress) {
          try {
            onProgress(message);
          } catch (_) {
            // Progress reporting must never break the job.
          }
        }
        return;
      }
      if (message.type === "MERGE_SEGMENTS_RESPONSE") {
        if (message.success) finish(null, message);
        else finish(new Error(message.error?.message || message.error || "Offscreen processing failed"));
      }
    }

    runtime.onMessage.addListener(listener);
    armIdle();
    totalTimer = timers.setTimeout(() => {
      finish(new Error(`Offscreen processing exceeded ${Math.round(maxTotalMs / 60000)} minutes`));
    }, maxTotalMs);

    if (send) {
      Promise.resolve()
        .then(send)
        .catch((error) => finish(error instanceof Error ? error : new Error(String(error))));
    }
  });
}

// Maps an offscreen stage percentage (0-100) into the popup's processing band (default 85-99), so
// the bar keeps moving after downloads finish instead of sitting at 85%.
export function processingBandPercent(stagePercent, from = 85, to = 99) {
  const p = Number(stagePercent);
  if (!Number.isFinite(p)) return from;
  const clamped = Math.min(100, Math.max(0, p));
  return Math.round(from + ((to - from) * clamped) / 100);
}
