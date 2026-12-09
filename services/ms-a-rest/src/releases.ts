import { log } from '../../shared/src/logger.ts';

export const GITHUB_LATEST_RELEASE_API = 'https://api.github.com/repos/Gui1Kk/SQLBackupAndFTP-AutoRunner/releases/latest';
export const GITHUB_LATEST_RELEASE_PAGE = 'https://github.com/Gui1Kk/SQLBackupAndFTP-AutoRunner/releases/latest';
export const ALLOWED_RELEASE_DOWNLOAD_PREFIX = 'https://github.com/Gui1Kk/SQLBackupAndFTP-AutoRunner/releases/download/';

const DEFAULT_TTL_MS = 30 * 1000;
const DEFAULT_TIMEOUT_MS = 5000;
const RELEASE_TAG_PREFIX = GITHUB_LATEST_RELEASE_PAGE.replace(/latest$/, 'tag/');
const STABLE_TAG_REGEX = /^v(\d+\.\d+\.\d+)$/;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const ASSET_HOSTS = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com', 'github-releases.githubusercontent.com']);
const INSTALLER_CONTENT_TYPES = new Set(['application/octet-stream', 'binary/octet-stream', 'application/x-msdownload', 'application/vnd.microsoft.portable-executable']);

function installerForTag(tagName: unknown) {
  if (typeof tagName !== 'string') return null;
  const version = STABLE_TAG_REGEX.exec(tagName)?.[1];
  if (!version) return null;
  const assetName = `SQLBackupAndFTP-AutoRunner-Setup-v${version}.exe`;
  return { version, tagName, assetName, downloadUrl: `${ALLOWED_RELEASE_DOWNLOAD_PREFIX}${tagName}/${assetName}` };
}

function selectReleaseAsset(data) {
  const release = installerForTag(data?.tag_name);
  if (!release || data.draft || data.prerelease || !Array.isArray(data.assets)) return null;
  return data.assets.some((asset) => asset?.name === release.assetName && asset.browser_download_url === release.downloadUrl)
    ? release
    : null;
}

async function resolveFromReleasePage(fetchImpl: typeof fetch, timeoutMs: number) {
  const response = await fetchImpl(GITHUB_LATEST_RELEASE_PAGE, {
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const location = response.headers.get('location');
  await response.body?.cancel();
  if (!REDIRECT_STATUS.has(response.status) || !location) return null;
  const target = new URL(location, GITHUB_LATEST_RELEASE_PAGE).href;
  if (!target.startsWith(RELEASE_TAG_PREFIX)) return null;
  return installerForTag(target.slice(RELEASE_TAG_PREFIX.length));
}

export async function fetchWindowsInstaller(release: ReturnType<typeof installerForTag>, fetchImpl = globalThis.fetch) {
  if (!release) throw new Error('Release estável indisponível');
  let url = release.downloadUrl;
  const signal = AbortSignal.timeout(30_000);
  for (let request = 0; request < 4; request++) {
    const response = await fetchImpl(url, { redirect: 'manual', signal, headers: { 'accept-encoding': 'identity' } });
    if (response.status === 200 && response.body &&
        INSTALLER_CONTENT_TYPES.has(response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase())) {
      return { response, body: response.body };
    }
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!REDIRECT_STATUS.has(response.status) || !location) throw new Error(`GitHub asset HTTP ${response.status}`);
    const target = new URL(location, url);
    if (target.protocol !== 'https:' || target.username || target.password || target.port || !ASSET_HOSTS.has(target.hostname)) {
      throw new Error('GitHub asset redirect rejected');
    }
    url = target.href;
  }
  throw new Error('GitHub asset redirect limit exceeded');
}

type ReleaseResolverOptions = {
  ttlMs?: number;
  timeoutMs?: number;
  now?: () => number;
  githubToken?: string | null;
  fetchImpl?: typeof fetch;
};

export function createLatestReleaseResolver(options: ReleaseResolverOptions = {}) {
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = options.now || (() => Date.now());
  const getToken = () => (options.githubToken !== undefined ? options.githubToken : process.env.GITHUB_TOKEN || null);

  let cached = null;
  let inFlight = null;

  async function refresh() {
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    const headers: Record<string, string> = {
      accept: 'application/vnd.github+json',
      'user-agent': 'AutoRunner-ControlPlane',
      'x-github-api-version': '2022-11-28',
    };
    const token = getToken();
    if (token) headers.authorization = `Bearer ${token}`;
    if (cached?.etag) headers['if-none-match'] = cached.etag;

    try {
      const response = await fetchImpl(GITHUB_LATEST_RELEASE_API, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (response.status === 304 && cached) {
        const nextEtag = response.headers?.get?.('etag') || cached.etag;
        cached = {
          etag: nextEtag,
          expiresAt: now() + ttlMs,
          value: cached.value,
        };
        return { ...cached.value, source: 'cache' };
      }

      if (!response.ok) {
        throw new Error(`GitHub API HTTP ${response.status}`);
      }

      const payload = await response.json();
      const selected = selectReleaseAsset(payload);
      if (!selected) {
        throw new Error('Nenhum asset .exe válido encontrado na release.');
      }

      const etag = response.headers?.get?.('etag') || null;
      cached = {
        etag,
        expiresAt: now() + ttlMs,
        value: selected,
      };
      return { ...selected, source: 'github' };
    } catch (error) {
      log('warn', 'github_latest_release_failed', {
        error: error?.name === 'TimeoutError' ? 'timeout' : error?.message || String(error),
      });
    }

    try {
      const selected = await resolveFromReleasePage(fetchImpl, timeoutMs);
      if (selected) {
        cached = { etag: null, expiresAt: now() + ttlMs, value: selected };
        return { ...selected, source: 'github-release-page' };
      }
    } catch (error) {
      log('warn', 'github_release_page_failed', { error: error?.name || 'Error' });
    }
    return null;
  }

  return async function resolveLatestWindowsRelease() {
    if (cached && now() < cached.expiresAt) {
      return { ...cached.value, source: 'cache' };
    }
    if (!inFlight) {
      inFlight = refresh().finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  };
}

export const resolveLatestWindowsRelease = createLatestReleaseResolver();
