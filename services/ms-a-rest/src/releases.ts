import { log } from '../../shared/src/logger.ts';

export const GITHUB_LATEST_RELEASE_API = 'https://api.github.com/repos/Gui1Kk/SQLBackupAndFTP-AutoRunner/releases/latest';
export const GITHUB_LATEST_RELEASE_PAGE = 'https://github.com/Gui1Kk/SQLBackupAndFTP-AutoRunner/releases/latest';
export const ALLOWED_RELEASE_DOWNLOAD_PREFIX = 'https://github.com/Gui1Kk/SQLBackupAndFTP-AutoRunner/releases/download/';
export const PREFERRED_INSTALLER_REGEX = /^SQLBackupAndFTP-AutoRunner-Setup-v(\d+\.\d+\.\d+)\.exe$/i;

const DEFAULT_TTL_MS = 5 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 5000;
const SEMVER_REGEX = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/i;

function validateDownloadUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return null;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
  if (!parsed.href.startsWith(ALLOWED_RELEASE_DOWNLOAD_PREFIX)) return null;
  return parsed.href;
}

function selectReleaseAsset(data) {
  const assets = Array.isArray(data?.assets) ? data.assets : [];
  let preferred = null;
  let exeFallback = null;

  for (const asset of assets) {
    const name = typeof asset?.name === 'string' ? asset.name : '';
    const downloadUrl = validateDownloadUrl(asset?.browser_download_url);
    if (!name || !downloadUrl) continue;
    if (PREFERRED_INSTALLER_REGEX.test(name)) {
      preferred = { name, downloadUrl };
      break;
    }
    if (!exeFallback && name.toLowerCase().endsWith('.exe')) {
      exeFallback = { name, downloadUrl };
    }
  }

  const chosen = preferred || exeFallback;
  if (!chosen) return null;

  const tagName = typeof data?.tag_name === 'string' ? data.tag_name.trim() : null;
  const tagMatch = tagName ? SEMVER_REGEX.exec(tagName) : null;
  const assetMatch = PREFERRED_INSTALLER_REGEX.exec(chosen.name);
  const version = tagMatch?.[1] || assetMatch?.[1] || null;

  return {
    version,
    tagName: tagName || (version ? `v${version}` : null),
    downloadUrl: chosen.downloadUrl,
    assetName: chosen.name,
  };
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
        hasStaleCache: Boolean(cached),
      });
      if (cached) {
        return { ...cached.value, source: 'stale-cache' };
      }
      return {
        version: null,
        tagName: null,
        downloadUrl: GITHUB_LATEST_RELEASE_PAGE,
        assetName: null,
        source: 'fallback',
      };
    }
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
