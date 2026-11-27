import { createMMKV } from 'react-native-mmkv';
import { APP_CONFIG } from '../config/app.config';
import { ensureDeviceIdentity } from './deviceIdentity';
import type { ClaimsResponse } from '../components/refunds/types';

const CLAIMS_STORAGE_KEY = 'cached_claims_response';
const CLAIMS_STORAGE_ID = 'claims-radar-cache';

let claimsStorage: ReturnType<typeof createMMKV> | null = null;
function getClaimsStorage() {
  if (claimsStorage) return claimsStorage;
  try {
    claimsStorage = createMMKV({ id: CLAIMS_STORAGE_ID });
  } catch {
    claimsStorage = null;
  }
  return claimsStorage;
}

let memoryClaimsCache: ClaimsResponse | null = null;

export function getCachedClaims(): ClaimsResponse | null {
  if (memoryClaimsCache) return memoryClaimsCache;
  try {
    const raw = getClaimsStorage()?.getString(CLAIMS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ClaimsResponse;
    if (parsed && Array.isArray(parsed.claims)) {
      memoryClaimsCache = parsed;
      return parsed;
    }
  } catch {
    // Ignore corrupt cache
  }
  return null;
}

export function setCachedClaims(data: ClaimsResponse): void {
  memoryClaimsCache = data;
  try {
    getClaimsStorage()?.set(CLAIMS_STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage write failure
  }
}

export function clearMemoryClaimsForTesting(): void {
  memoryClaimsCache = null;
}

export function clearCachedClaims(): void {
  memoryClaimsCache = null;
  try {
    getClaimsStorage()?.remove(CLAIMS_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

let inFlightClaimsPrefetch: Promise<void> | null = null;

export function prefetchClaims(): Promise<void> {
  if (getCachedClaims() !== null) return Promise.resolve();
  if (inFlightClaimsPrefetch) return inFlightClaimsPrefetch;

  inFlightClaimsPrefetch = (async () => {
    try {
      const { userId, apiKey } = await ensureDeviceIdentity();
      const res = await fetch(`${APP_CONFIG.BACKEND_API_URL}/api/claims`, {
        headers: { 'x-user-id': userId, 'x-api-key': apiKey },
      });
      if (!res.ok) return;
      const json = (await res.json()) as ClaimsResponse;
      if (json && Array.isArray(json.claims)) {
        setCachedClaims(json);
      }
    } catch {
      // Non-fatal: Radar screen will fetch on mount
    } finally {
      inFlightClaimsPrefetch = null;
    }
  })();

  return inFlightClaimsPrefetch;
}
