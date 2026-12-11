import { createMMKV } from 'react-native-mmkv';
import { resolveTflStopId } from '../utils/resolveTflStopId';
import { APP_CONFIG } from '../config/app.config';

const journeyCache = createMMKV({ id: 'live-journey-penalty-cache' });
const backgroundStorage = createMMKV({ id: 'background-storage' });
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes TTL
const DURATION_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours for corridor baseline + live snapshot
const API_TIMEOUT_MS = 3000; // 3-second strict AbortController timeout

interface CacheEntry {
  extraTimeMinutes: number;
  timestamp: number;
}

export interface CachedJourneyDurations {
  standardMinutes: number | null;
  liveMinutes: number;
  updatedAt: number;
}

export interface LiveJourneyPenaltyResult {
  extraTimeMinutes: number;
  isLive: boolean;
}

function durationKey(originStationId: string, destinationId: string): string {
  const originNaPTAN = resolveTflStopId(originStationId) || originStationId;
  const destNaPTAN = resolveTflStopId(destinationId) || destinationId;
  return `journey_durations_${originNaPTAN}_${destNaPTAN}`;
}

export function getCachedJourneyDurations(
  originStationId: string,
  destinationId: string | null | undefined
): CachedJourneyDurations | null {
  if (!originStationId || !destinationId) return null;

  const candidateKeys = Array.from(
    new Set([
      durationKey(originStationId, destinationId),
      `journey_durations_${originStationId}_${destinationId}`,
    ])
  );

  for (const key of candidateKeys) {
    const raw = backgroundStorage.getString(key);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as Partial<CachedJourneyDurations>;
      if (
        typeof parsed.liveMinutes === 'number' &&
        Number.isFinite(parsed.liveMinutes) &&
        typeof parsed.updatedAt === 'number' &&
        Date.now() - parsed.updatedAt < DURATION_CACHE_TTL_MS
      ) {
        return {
          standardMinutes:
            typeof parsed.standardMinutes === 'number' && Number.isFinite(parsed.standardMinutes)
              ? parsed.standardMinutes
              : null,
          liveMinutes: parsed.liveMinutes,
          updatedAt: parsed.updatedAt,
        };
      }
    } catch {
      // Ignore malformed cache entry
    }
  }
  return null;
}

export async function fetchLiveJourneyPenalty({
  originStationId,
  destinationTerminus,
  lineId,
}: {
  originStationId?: string;
  destinationTerminus?: string;
  lineId?: string;
}): Promise<LiveJourneyPenaltyResult | null> {
  if (!originStationId || !destinationTerminus) return null;

  const originNaPTAN = resolveTflStopId(originStationId) || originStationId;
  const destNaPTAN = resolveTflStopId(destinationTerminus) || destinationTerminus;
  const cacheKey = `penalty_${originNaPTAN}_${destNaPTAN}_${lineId || ''}`;

  // 1. Check local cache (5 min TTL)
  const cachedStr = journeyCache.getString(cacheKey);
  if (cachedStr) {
    try {
      const entry: CacheEntry = JSON.parse(cachedStr);
      if (Date.now() - entry.timestamp < CACHE_TTL_MS) {
        return { extraTimeMinutes: entry.extraTimeMinutes, isLive: true };
      }
    } catch {
      // Ignore cache parse error
    }
  }

  // 2. Fetch live Journey Planner API with 3s timeout
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), API_TIMEOUT_MS);

  try {
    const url = `${APP_CONFIG.BACKEND_URL}/api/journey-planner`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from_station: originNaPTAN,
        to_station: destNaPTAN,
        ...(lineId ? { line_id: lineId } : {}),
      }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!response.ok) return null;
    const data = await response.json();

    if (data?.journeys && data.journeys.length > 0) {
      const liveDuration = Number(data.journeys[0].duration);
      if (!Number.isFinite(liveDuration) || liveDuration < 0) return null;

      const rawStandard = data.journeys[0].standardDuration;
      const standardDuration =
        typeof rawStandard === 'number' && Number.isFinite(rawStandard) && rawStandard >= 0
          ? rawStandard
          : null;

      const durationEntry: CachedJourneyDurations = {
        standardMinutes: standardDuration,
        liveMinutes: liveDuration,
        updatedAt: Date.now(),
      };
      backgroundStorage.set(durationKey(originStationId, destinationTerminus), JSON.stringify(durationEntry));

      if (standardDuration === null) {
        return null;
      }

      const extraTimeMinutes = Math.max(0, Math.round(liveDuration - standardDuration));

      // Cache penalty result
      const entry: CacheEntry = { extraTimeMinutes, timestamp: Date.now() };
      journeyCache.set(cacheKey, JSON.stringify(entry));

      return { extraTimeMinutes, isLive: true };
    }
  } catch {
    clearTimeout(timeoutId);
    // Network failure or 3s timeout -> return null to signal graceful fallback
    return null;
  }

  return null;
}
