// [FAILURE-CODES-20261110] Turns a download error into a short telemetry code for the trial tracker's
// download_failed event (errorCode, /^[a-z0-9_]{1,40}$/; serp-auth stores slugs up to 64 chars), so real
// failures can be told apart instead of all arriving as a generic download_failed. Unknown errors return
// null: the event keeps its generic reason. Classic script and ES module alike: it only sets
// globalThis.SerpFailureCode (loaded with importScripts in classic workers, a side-effect import in module workers).
// Identical copy in every app that ships it.
(function (root) {
  const CODE = /^[a-z0-9_]{1,40}$/;
  // First match wins; specific causes before the generic HTTP/network buckets.
  const RULES = [
    ['drm_protected', /\bDRM\b|widevine|playready|fairplay|encrypted media/i],
    ['quota_exceeded', /QuotaExceeded|quota (?:has been |was )?exceeded|exceeded the quota|ENOSPC|not enough (?:disk )?space|FILE_NO_SPACE|disk is full|full disk/i],
    ['age_restricted', /age[- ]restricted|confirm your age|AGE_VERIFICATION_REQUIRED|AGE_CHECK_REQUIRED|inappropriate for some users/i],
    ['members_only', /members[- ]only|join this channel|channel members|available to (?:this channel's )?members|patrons? only|become a patron|locked post/i],
    ['signin_required', /LOGIN_REQUIRED|sign in to confirm|not a bot|sign[- ]?in required|log ?in required|session expired|not (?:signed|logged) in|\bHTTP 401\b|unauthori[sz]ed/i],
    ['live_not_supported', /\blive ?stream|\bis live\b|LIVE_STREAM_OFFLINE|\bpremiere\b|live event/i],
    ['video_unavailable', /video (?:is )?unavailable|private video|has been removed|no longer available|\bUNPLAYABLE\b|not available in your country/i],
    ['manifest_403', /(?:manifest|playlist|m3u8|\bmpd\b|master)[^\n]{0,60}\b403\b|\b403\b[^\n]{0,60}(?:manifest|playlist|m3u8|\bmpd\b)/i],
    ['segment_403', /(?:\bseg(?:ment)?|chunk|init|preflight|range)[^\n]{0,40}(?:\bHTTP 403\b|\(403\))/i],
    ['http_403', /\bHTTP 403\b|\bstatus 403\b|: 403\b|\(403\)|\b403 forbidden/i],
    ['http_404', /\bHTTP 40[48]\b|\bHTTP 410\b|\bstatus 404\b|: 404\b|\((?:40[48]|410)\)|\b404 not found/i],
    ['rate_limited', /\bHTTP 429\b|\bstatus 429\b|: 429\b|\(429\)|too many requests|rate[- ]limit/i],
    ['server_error', /\bHTTP 5\d\d\b|\bstatus 5\d\d\b|: 5\d\d\b|\(5\d\d\)/i],
    ['merge_timeout', /offscreen (?:save )?timeout/i],
    ['merge_failed', /mux failed|merge failed|\bremux|no (?:video|audio) (?:track|packets)|conversion failed|transmux|MP3 encod|offscreen save failed|could not (?:merge|convert)/i],
    ['save_error', /chrome\.downloads|invalid filename|download interrupted|FILE_FAILED|FILE_ACCESS_DENIED|FILE_TOO_LONG|could not save/i],
    ['timeout', /timed? ?out\b|timeout|over budget/i],
    ['network_error', /failed to fetch|networkerror|network error|net::ERR|ERR_(?:NETWORK|INTERNET|CONNECTION|NAME_NOT_RESOLVED|TIMED_OUT)|ECONNRESET|load failed|stream ended early|unexpected end/i],
    ['no_formats', /suitable playable|no (?:audio-only |playable |downloadable )?(?:youtube )?formats|all clients failed|no streaming ?data|no (?:video|media|stream) (?:source|url|stream)s? (?:was |were )?found|could not find (?:a )?(?:video|stream)|no downloadable/i],
    ['unsupported_content', /unsupported|not supported|invalid youtube url|cannot download this|not downloadable/i],
  ];

  function textOf(error) {
    if (error == null) return '';
    if (typeof error === 'string') return error;
    const parts = [];
    for (const key of ['name', 'message', 'reason', 'error', 'status']) {
      const value = error[key];
      if (typeof value === 'string' && value) parts.push(value);
      else if (value && typeof value === 'object' && typeof value.message === 'string') parts.push(value.message);
    }
    if (error.cause) parts.push(textOf(error.cause));
    return parts.join(' | ');
  }

  // error: an Error, a { code, message } object or a message string. An explicit valid code wins.
  function classifyDownloadFailure(error) {
    const explicit = error && typeof error === 'object' && typeof (error.errorCode || error.code) === 'string'
      ? String(error.errorCode || error.code).toLowerCase()
      : '';
    if (CODE.test(explicit) && explicit !== 'cancelled') return explicit;
    const text = textOf(error);
    if (!text) return null;
    for (const [code, pattern] of RULES) {
      if (pattern.test(text)) return code;
    }
    return null;
  }

  root.SerpFailureCode = Object.freeze({ classifyDownloadFailure, FAILURE_CODE_RULES: RULES.map(([code]) => code) });
})(typeof globalThis !== 'undefined' ? globalThis : self);
