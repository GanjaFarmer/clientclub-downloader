// YouTube Downloader - Shared Constants (trimmed for extension)
export const INNERTUBE_CLIENTS = {
  // [YT-HD-VISIONOS-20261108] Apple Vision Pro client (yt-dlp 2026.08.19+, a default client since then).
  // Measured 2026-11-08: its adaptive URLs (H.264/VP9/AV1 up to 2160p, AAC/Opus) download to the end
  // without a PO token and carry no n challenge, so no player JS is needed. ANDROID_VR/IOS/MWEB adaptive
  // URLs answer 206 for byte 0 and 403 past about the first minute. Needs the watch page's visitorData
  // (without it: LOGIN_REQUIRED). "Made for kids" videos are not available with this client.
  visionos: {
    INNERTUBE_CONTEXT: {
      client: {
        clientName: 'VISIONOS',
        clientVersion: '1.02',
        deviceMake: 'Apple',
        deviceModel: 'RealityDevice17,1',
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
        osName: 'visionOS',
        osVersion: '26.5.23O471',
        hl: 'en',
        gl: 'US'
      }
    },
    INNERTUBE_CONTEXT_CLIENT_NAME: 101,
    INNERTUBE_HOST: 'www.youtube.com'
  },
  web: {
    INNERTUBE_CONTEXT: {
      client: {
        clientName: 'WEB',
        clientVersion: '2.20250312.04.00'
      }
    },
    INNERTUBE_CONTEXT_CLIENT_NAME: 1,
    INNERTUBE_HOST: 'www.youtube.com'
  },
  web_embedded: {
    INNERTUBE_CONTEXT: {
      client: {
        clientName: 'WEB_EMBEDDED_PLAYER',
        clientVersion: '1.20250310.01.00',
        hl: 'en',
        gl: 'US'
      }
    },
    INNERTUBE_CONTEXT_CLIENT_NAME: 56,
    INNERTUBE_HOST: 'www.youtube.com'
  },
  android: {
    INNERTUBE_CONTEXT: {
      client: {
        clientName: 'ANDROID',
        clientVersion: '21.02.35',
        androidSdkVersion: 30,
        userAgent: 'com.google.android.youtube/21.02.35 (Linux; U; Android 11) gzip',
        osName: 'Android',
        osVersion: '11',
        hl: 'en',
        gl: 'US'
      }
    },
    INNERTUBE_CONTEXT_CLIENT_NAME: 3,
    INNERTUBE_HOST: 'www.youtube.com'
  },
  android_vr: {
    INNERTUBE_CONTEXT: {
      client: {
        clientName: 'ANDROID_VR',
        clientVersion: '1.65.10',
        deviceMake: 'Oculus',
        deviceModel: 'Quest 3',
        androidSdkVersion: 32,
        userAgent: 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
        osName: 'Android',
        osVersion: '12L',
        hl: 'en',
        gl: 'US'
      }
    },
    INNERTUBE_CONTEXT_CLIENT_NAME: 28,
    INNERTUBE_HOST: 'www.youtube.com'
  },
  ios: {
    INNERTUBE_CONTEXT: {
      client: {
        clientName: 'IOS',
        clientVersion: '20.10.4',
        deviceMake: 'Apple',
        deviceModel: 'iPhone16,2',
        userAgent: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
        osName: 'iPhone',
        osVersion: '18.3.2.22D82',
        hl: 'en',
        gl: 'US'
      }
    },
    INNERTUBE_CONTEXT_CLIENT_NAME: 5,
    INNERTUBE_HOST: 'www.youtube.com'
  },
  mweb: {
    INNERTUBE_CONTEXT: {
      client: {
        clientName: 'MWEB',
        // Same version as yt-dlp 2026.10.26 (2.20250311 still answered identically on 2026-11-08).
        clientVersion: '2.20260708.05.00',
        userAgent: 'Mozilla/5.0 (iPad; CPU OS 16_7_10 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1,gzip(gfe)',
        hl: 'en',
        gl: 'US'
      }
    },
    INNERTUBE_CONTEXT_CLIENT_NAME: 2,
    INNERTUBE_HOST: 'www.youtube.com'
  },
  tv_embedded: {
    INNERTUBE_CONTEXT: {
      client: {
        clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER',
        clientVersion: '2.0',
        hl: 'en',
        gl: 'US',
        thirdParty: { embedUrl: 'https://www.youtube.com/' }
      }
    },
    INNERTUBE_CONTEXT_CLIENT_NAME: 85,
    INNERTUBE_HOST: 'www.youtube.com'
  }
};

export const DEFAULT_CLIENTS = [
  'visionos',
  'android_vr',
  'web_embedded',
  'android',
  'ios',
  'mweb',
  'tv_embedded',
  'web'
];

export const ENDPOINTS = {
  INNERTUBE_API: 'https://www.youtube.com/youtubei/v1/player',
  INNERTUBE_API_KEY: 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8'
};

export const USER_AGENTS = {
  DESKTOP: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  ANDROID: 'com.google.android.youtube/21.02.35 (Linux; U; Android 11) gzip',
  ANDROID_VR: 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
  IOS: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)'
};

