/**
 * ============================================================================
 * LiveActivityService — READ-ONLY bridge to the Swift Live Activity.
 * ============================================================================
 *
 * CRITICAL ARCHITECTURE RULE (do not violate):
 *   The React Native layer (Tier2CacheManager) is the ONE AND ONLY writer of
 *   the Tier 2 cache. This service READS that cache and forwards a flattened,
 *   display-ready projection to the native bridge module
 *   (modules/my-commute-live-activity). It NEVER fetches TfL, NEVER owns or
 *   duplicates cache state. Single source of truth = the Tier 2 cache.
 *
 *   The native bridge writes a slim JSON mirror of the payload into the App
 *   Group container (group.com.mycommute.app) so the Widget Extension process
 *   — which cannot call this bridge — can render the Lock Screen / Dynamic
 *   Island passively from the same single source of truth.
 *
 * Lifecycle (per master plan & Shush Mode v2.0):
 *   - Starts on Tier 2 geofence entry (NOT Tier 1 exit).
 *   - Respects Shush Mode delivery state ('loud' | 'shush' | 'off').
 *   - Auto-registers dual APNs push tokens (Push-to-Start on iOS 17.2+ & Live Activity).
 *   - Ends at closeSession() (Tier 1 destination arrival) or timeout.
 *   - If there is NOTHING cached, the activity is NOT started (honest void).
 * ============================================================================
 */

import { AppState, Platform, type AppStateStatus } from 'react-native';

declare global {
  // Persists across Fast Refresh module re-evaluations to prevent duplicate AppState listeners.
  var __myCommuteLiveActivityAppStateSub: { remove?: () => void } | undefined;
}
import { requireOptionalNativeModule } from 'expo-modules-core';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { createMMKV } from 'react-native-mmkv';
import { getTier2Cache } from '../services/tier2Cache';
import { getVisibleArrivals } from '../selectors/stationLines';
import { cleanDisplayStationName } from '../data/tflStations';
import { normaliseLineId } from '../utils/normaliseLineId';
import { tflCapitalise } from '../utils/tflCapitalise';
import MyCommuteLiveActivityModuleDefault, {
  addPushToStartListener,
  addLiveActivityPushTokenListener,
  addActivityUpdateListener,
  getPushToStartToken,
  getActiveLiveActivityTokens,
} from '../modules/my-commute-live-activity';
import { track } from './analyticsService';
import { APP_CONFIG } from '../config/app.config';
import { ensureDeviceIdentity } from './deviceIdentity';
import { formatDisruptionNotificationBody } from './notifications/disruptionCopy';
import { getCachedJourneyDurations } from './liveJourneyService';
import { fetchWithTimeout } from '../utils/network';

const TOKEN_SYNC_TIMEOUT_MS = 10000;

function getIosMajorVersion(): number | undefined {
  if (Platform.OS !== 'ios') return undefined;
  const parsed = parseInt(String(Platform.Version), 10);
  if (!Number.isInteger(parsed) || parsed < 15 || parsed > 99) return undefined;
  return parsed;
}

function toShortStatusText(raw: string, maxLen = 60): string {
  const clean = raw.trim();
  if (clean.length <= maxLen) return clean;
  const bounded = clean.substring(0, maxLen - 1);
  const lastSpace = bounded.lastIndexOf(' ');
  return `${(lastSpace > 20 ? bounded.substring(0, lastSpace) : bounded).trimEnd()}…`;
}

// Lazy require to eliminate circular dependency cycle with userPreferencesStore (AGENTS.md / startup performance)
function getUserPreferencesStore(): typeof import('../store/userPreferencesStore').useUserPreferencesStore {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('../store/userPreferencesStore').useUserPreferencesStore;
}

export interface SavedLinePayload {
  id: string;   // Canonical TfL line ID slug (e.g. 'jubilee', 'elizabeth')
  name: string; // Display name (e.g. 'Jubilee', 'Elizabeth line')
}

export interface WidgetLineStatusPayload {
  id: string;
  name: string;
  status: string;
  severity: number;
}

// Detect Expo Go where custom native modules are unsupported by design
export const isExpoGo =
  Constants.appOwnership === 'expo' ||
  Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

// Re-use the same background MMKV the SessionManager uses (single store).
const backgroundStorage = createMMKV({ id: 'background-storage' });

// Offline token queue: latest-wins per tokenType in dedicated MMKV store
// so token updates never depend on network availability.
export const LIVE_ACTIVITY_TOKEN_QUEUE_ID = 'live-activity-token-queue';
export const LIVE_ACTIVITY_TOKEN_QUEUE_KEY = 'pending_token_sync';
const tokenQueue = createMMKV({ id: LIVE_ACTIVITY_TOKEN_QUEUE_ID });

function removeMMKVKey(mmkv: any, key: string) {
  if (typeof mmkv.remove === 'function') {
    mmkv.remove(key);
  } else if (typeof mmkv.delete === 'function') {
    mmkv.delete(key);
  }
}

export interface PendingTokenSyncItem {
  tokenType: 'device' | 'liveActivity' | 'pushToStart';
  token: string;
  journeyId?: string;
  activityId?: string;
  enqueuedAt: number;
}
export type PendingTokenQueue = Record<string, PendingTokenSyncItem>;

// The Expo Modules bridge (expo-modules-core requireOptionalNativeModule with fallback).
let testModuleOverride: any = null;
const getLiveActivityModule = () => {
  if (testModuleOverride) return testModuleOverride;
  return (
    requireOptionalNativeModule('MyCommuteLiveActivityModule') ??
    requireOptionalNativeModule('MyCommuteLiveActivity') ??
    MyCommuteLiveActivityModuleDefault
  );
};
// Fail-loud dev invariant (Rule 21): Alert if native bridge was not linked in custom binary
if (Platform.OS === 'ios' && !isExpoGo && !getLiveActivityModule()) {
  console.error(
    '[LiveActivityService] CRITICAL: MyCommuteLiveActivityModule is NOT linked in this binary! ' +
    'Live Activities and Dynamic Island require an EAS Development Client build with the native module autolinked.'
  );
}

export type LiveActivitySupportStatus =
  | 'expo_go'         // Running inside Expo Go (custom native modules unavailable by design)
  | 'bridge_unlinked' // Running in custom client/build but Swift module was not linked into binary
  | 'unsupported'     // iOS < 16.1 or device lacks Live Activity capability
  | 'system_disabled' // User toggled Live Activities OFF in iOS Settings
  | 'supported';      // Native bridge available & Live Activities permitted in iOS Settings

export type LiveActivitySignalState = 'ok' | 'no-signal' | 'meltdown';

export interface ApproachingEndpointPayload {
  destinationName: string;
  branchText?: string;
  minutesToArrival: number;
  previousStationName?: string;
  remainingStationSequence?: string[];
  stopsAway: number;
  etaTimestamp?: number;
}

export interface LiveActivityBridgePayload {
  journeyId?: string;
  backendUrl?: string;
  userId?: string;
  apiKey?: string;
  originStation?: string;
  destinationStation?: string;
  stationId: string;
  lineId: string;
  lineName: string;
  branchKnown: boolean;
  branchName?: string;
  arrivals: { destinationName: string; timeToStationSeconds: number; via?: string; branch?: string }[];
  statusSeverity?: 'good' | 'minor_delays' | 'severe_delays' | 'suspended' | 'part_suspended' | 'part_closure' | 'planned_closure';
  statusText: string;
  reason?: string | null;
  severityTier?: number;
  nextTrainMinutes?: number;
  etaTimestamp?: number;
  etaDelta?: string;
  isDisrupted: boolean;
  isEscalated?: boolean;
  detourLine?: string | null;
  detourMinutes?: number | null;
  detourStatus?: string | null;
  delayRepayEligible?: boolean;
  estimatedFare?: string | null;
  delayMinutes?: number;
  tunnelState?: 'normal' | 'held' | 'offline';
  progress?: number;
  segmentMaxDuration?: number;
  signalState: LiveActivitySignalState;
  phase?: 'line_picker' | 'approaching' | 'in_transit' | 'arrived';
  selectedEndpoint?: string;
  availableEndpoints?: string[];
  sessionStartTime?: number;
  currentStationName?: string;
  destinationStationName?: string;
  availableLines?: string[];
  availableLineNames?: string[];
  approachingEndpoints?: ApproachingEndpointPayload[];
  nextStationName?: string;
  nextStationEtaMinutes?: number;
  nextStationEtaTimestamp?: number;
  isStaleEta?: boolean;
  alertDeliveryMode?: 'loud' | 'shush' | 'off';
  alertSound?: 'default' | 'silent';
  cardKind?: 'shush' | 'journey';
}

const MAX_CACHE_AGE_MS = 5 * 60 * 1000; // 5 minutes

export class LiveActivityService {
  private static activeAbortController: AbortController | null = null;
  private static lastDisruptedAtByLine: Record<string, number> = {};
  private static lastWidgetLinesSyncAt = 0;
  private static lastWidgetStatusesSyncAt = 0;
  private static lastSyncedWidgetLinesJson = '';
  private static readonly WIDGET_RELOAD_DEBOUNCE_MS = 30_000;
  private static lastUpdatePayloadHashByCard: Record<string, string> = {};
  private static lastUpdateTimeByCard: Record<string, number> = {};
  private static cachedDeviceIdentity: { userId: string; apiKey: string } | null = null;

  private static syncNativeDeviceCredentials(identity: { userId: string; apiKey: string }): void {
    if (Platform.OS !== 'ios') return;
    try {
      const mod = MyCommuteLiveActivityModuleDefault as {
        syncDeviceCredentials?: (apiUrl: string, userId: string, apiKey: string) => Promise<void>;
      };
      if (typeof mod?.syncDeviceCredentials === 'function') {
        void mod.syncDeviceCredentials(APP_CONFIG.BACKEND_URL, identity.userId, identity.apiKey).catch(() => {});
      }
    } catch {
      // Non-fatal: JS upload path still works when app is foregrounded.
    }
  }

  private static async resolveDeviceIdentity(): Promise<{ userId: string; apiKey: string } | null> {
    if (this.cachedDeviceIdentity) {
      this.syncNativeDeviceCredentials(this.cachedDeviceIdentity);
      return this.cachedDeviceIdentity;
    }
    const identity = await ensureDeviceIdentity().catch(() => null);
    if (identity?.userId && identity?.apiKey) {
      this.cachedDeviceIdentity = identity;
      this.syncNativeDeviceCredentials(identity);
      return identity;
    }
    return null;
  }

  private static withAuthBridgeFields(
    payload: LiveActivityBridgePayload,
    identity?: { userId: string; apiKey: string } | null
  ): LiveActivityBridgePayload {
    const resolved = identity ?? this.cachedDeviceIdentity;
    if (!resolved?.userId || !resolved?.apiKey) {
      return payload;
    }
    return {
      ...payload,
      userId: payload.userId || resolved.userId,
      apiKey: payload.apiKey || resolved.apiKey,
    };
  }
  private static trailingFlushTimersByCard: Record<string, ReturnType<typeof setTimeout>> = {};
  private static lastSentTierByLine: Record<string, number> = {};
  private static tokenSubscriptions: { remove: () => void }[] = [];
  private static appStateSubscription: { remove: () => void } | null = null;
  private static startupTokenRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private static flushTokenPromise: Promise<boolean> | null = null;
  private static latestActivityByJourney: Record<string, { activityId: string; seq: number; recordedAt?: number }> = {};
  private static supersededActivityIdsByJourney: Record<string, Set<string>> = {};
  private static activitySyncSeq = 0;
  private static lastSyncedLiveActivityTuples: Set<string> = new Set();
  private static liveActivityTokenByKey: Record<string, { journeyId: string; activityId?: string; token: string }> = {};

  private static liveActivityTupleKey(journeyId?: string, activityId?: string, token?: string): string {
    return `${journeyId ?? ''}:${activityId ?? ''}:${token ?? ''}`;
  }

  private static cacheLiveActivityToken(journeyId?: string, activityId?: string, token?: string): void {
    if (!journeyId || !token) return;
    const key = `${journeyId}:${activityId ?? ''}`;
    this.liveActivityTokenByKey[key] = { journeyId, activityId, token };
  }

  private static dismissBackupPopupForJourney(journeyId?: string): void {
    if (!journeyId || !journeyId.toLowerCase().startsWith('disruption-')) return;
    const lineId = journeyId.slice('disruption-'.length).trim().toLowerCase();
    if (!lineId) return;
    try {
      // Lazy require: keeps expo-notifications out of static import graph for pure tests
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { dismissDisruptionNotification } = require('./notifications/dispatch') as {
        dismissDisruptionNotification?: (opts: { lineId: string }) => Promise<unknown>;
      };
      if (typeof dismissDisruptionNotification === 'function') {
        void Promise.resolve(dismissDisruptionNotification({ lineId })).catch(() => {});
      }
    } catch {
      // best effort cleanup
    }
  }

  private static async reportLiveActivityEnded(
    journeyId?: string,
    activityId?: string,
    token?: string
  ): Promise<boolean> {
    if (!journeyId || !token) return false;
    try {
      const { userId, apiKey } = await ensureDeviceIdentity();
      if (!userId || !apiKey) return false;
      const res = await fetchWithTimeout(`${APP_CONFIG.BACKEND_API_URL}/api/devices/tokens`, {
        method: 'POST',
        timeoutMs: TOKEN_SYNC_TIMEOUT_MS,
        headers: {
          'Content-Type': 'application/json',
          'x-user-id': userId,
          'x-api-key': apiKey,
        },
        body: JSON.stringify({
          tokenType: 'liveActivity',
          token,
          ended: true,
          journeyId,
          activityId,
          userId,
        }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  private static redactToken(token: string): string {
    if (!token || token.length <= 12) return '***';
    return `${token.slice(0, 6)}...${token.slice(-4)} (len=${token.length})`;
  }

  private static isSupersededActivity(journeyId?: string, activityId?: string): boolean {
    if (!journeyId || !activityId) return false;
    return this.supersededActivityIdsByJourney[journeyId]?.has(activityId) ?? false;
  }

  /**
   * Throttle identity for one Live Activity card. A stable journeyId keeps a
   * card's window stable across updates; payloads without one fall back to
   * card kind + line so journey and Shush cards never share a throttle bucket.
   */
  private static cardThrottleKey(payload: LiveActivityBridgePayload, cleanLineId: string): string {
    if (payload.journeyId) {
      return payload.journeyId;
    }
    return `${payload.cardKind ?? 'journey'}:${cleanLineId}`;
  }

  private static clearCardThrottle(cardKey: string): void {
    const timer = this.trailingFlushTimersByCard[cardKey];
    if (timer) {
      clearTimeout(timer);
      delete this.trailingFlushTimersByCard[cardKey];
    }
    delete this.lastUpdateTimeByCard[cardKey];
    delete this.lastUpdatePayloadHashByCard[cardKey];
  }

  private static purgeSupersededTokenQueue(journeyId?: string, activityId?: string): void {
    if (!journeyId || !activityId) return;
    try {
      const raw = tokenQueue.getString(LIVE_ACTIVITY_TOKEN_QUEUE_KEY);
      if (!raw) return;
      const queue: PendingTokenQueue = JSON.parse(raw);
      let changed = false;
      for (const key of Object.keys(queue)) {
        const item = queue[key];
        if (item?.journeyId === journeyId && item?.activityId === activityId) {
          delete queue[key];
          changed = true;
        }
      }
      if (!changed) return;
      if (Object.keys(queue).length === 0) {
        removeMMKVKey(tokenQueue, LIVE_ACTIVITY_TOKEN_QUEUE_KEY);
      } else {
        tokenQueue.set(LIVE_ACTIVITY_TOKEN_QUEUE_KEY, JSON.stringify(queue));
      }
    } catch {
      // queue cleanup is best effort
    }
  }

  /**
   * The native bridge retires duplicate Shush cards for one line. Mirror that
   * decision in JS so a superseded card cannot keep a queued token or throttle
   * window alive.
   */
  private static handleShushSuperseded(event: {
    activityId?: string;
    journeyId?: string;
    lineId?: string;
  }): void {
    const { activityId, journeyId, lineId } = event;
    if (!activityId) return;
    if (journeyId) {
      const tokenKey = `${journeyId}:${activityId}`;
      const cached = this.liveActivityTokenByKey[tokenKey];
      if (cached?.token) {
        void this.reportLiveActivityEnded(journeyId, activityId, cached.token);
        this.lastSyncedLiveActivityTuples.delete(
          this.liveActivityTupleKey(journeyId, activityId, cached.token)
        );
        delete this.liveActivityTokenByKey[tokenKey];
      }
      if (!this.supersededActivityIdsByJourney[journeyId]) {
        this.supersededActivityIdsByJourney[journeyId] = new Set();
      }
      this.supersededActivityIdsByJourney[journeyId].add(activityId);
      if (this.latestActivityByJourney[journeyId]?.activityId === activityId) {
        delete this.latestActivityByJourney[journeyId];
      }
    }
    this.clearCardThrottle(journeyId || lineId || activityId);
    this.purgeSupersededTokenQueue(journeyId, activityId);
  }

  private static recordActiveActivityId(
    journeyId?: string,
    activityId?: string,
    sourceTimestamp?: number
  ): boolean {
    if (!journeyId || !activityId) return true;
    if (this.isSupersededActivity(journeyId, activityId)) {
      return false;
    }
    const current = this.latestActivityByJourney[journeyId];
    if (current && current.activityId !== activityId) {
      if (
        sourceTimestamp !== undefined &&
        current.recordedAt !== undefined &&
        sourceTimestamp < current.recordedAt
      ) {
        if (!this.supersededActivityIdsByJourney[journeyId]) {
          this.supersededActivityIdsByJourney[journeyId] = new Set();
        }
        this.supersededActivityIdsByJourney[journeyId].add(activityId);
        return false;
      }
      if (!this.supersededActivityIdsByJourney[journeyId]) {
        this.supersededActivityIdsByJourney[journeyId] = new Set();
      }
      this.supersededActivityIdsByJourney[journeyId].add(current.activityId);
    }
    const nextRecordedAt =
      current && current.activityId === activityId && current.recordedAt !== undefined
        ? sourceTimestamp !== undefined
          ? Math.max(current.recordedAt, sourceTimestamp)
          : current.recordedAt
        : sourceTimestamp;
    this.latestActivityByJourney[journeyId] = {
      activityId,
      seq: ++this.activitySyncSeq,
      recordedAt: nextRecordedAt,
    };
    return true;
  }

  /**
   * Deliver queued tokens after network recovery, app launch, or foregrounding.
   * Returns true when all queued items were successfully flushed.
   * Deduplicates concurrent calls via single in-flight promise.
   */
  static async flushPendingTokenSync(): Promise<boolean> {
    if (this.flushTokenPromise) {
      return this.flushTokenPromise;
    }
    this.flushTokenPromise = this.performFlushPendingTokenSync().finally(() => {
      this.flushTokenPromise = null;
    });
    return this.flushTokenPromise;
  }

  private static async performFlushPendingTokenSync(): Promise<boolean> {
    try {
      if (!tokenQueue.contains(LIVE_ACTIVITY_TOKEN_QUEUE_KEY)) {
        return false;
      }
      const raw = tokenQueue.getString(LIVE_ACTIVITY_TOKEN_QUEUE_KEY);
      if (!raw) {
        removeMMKVKey(tokenQueue, LIVE_ACTIVITY_TOKEN_QUEUE_KEY);
        return false;
      }
      let queue: PendingTokenQueue;
      try {
        queue = JSON.parse(raw);
      } catch {
        removeMMKVKey(tokenQueue, LIVE_ACTIVITY_TOKEN_QUEUE_KEY);
        return false;
      }
      const keys = Object.keys(queue);
      if (keys.length === 0) {
        removeMMKVKey(tokenQueue, LIVE_ACTIVITY_TOKEN_QUEUE_KEY);
        return false;
      }

      const { userId, apiKey } = await ensureDeviceIdentity();
      let allSucceeded = true;
      const succeededKeys: string[] = [];

      for (const k of keys) {
        const item = queue[k];
        if (!this.recordActiveActivityId(item.journeyId, item.activityId, item.enqueuedAt)) {
          succeededKeys.push(k);
          continue;
        }
        try {
          const iosMajorVersion =
            item.tokenType === 'pushToStart' ? getIosMajorVersion() : undefined;
          const res = await fetchWithTimeout(`${APP_CONFIG.BACKEND_API_URL}/api/devices/tokens`, {
            method: 'POST',
            timeoutMs: TOKEN_SYNC_TIMEOUT_MS,
            headers: {
              'Content-Type': 'application/json',
              ...(userId && { 'x-user-id': userId }),
              ...(apiKey && { 'x-api-key': apiKey }),
            },
            body: JSON.stringify({
              tokenType: item.tokenType,
              token: item.token,
              journeyId: item.journeyId,
              activityId: item.activityId,
              userId,
              ...(iosMajorVersion !== undefined ? { iosMajorVersion } : {}),
            }),
          });
          if (res.ok) {
            succeededKeys.push(k);
            if (item.tokenType === 'liveActivity' && item.journeyId) {
              this.cacheLiveActivityToken(item.journeyId, item.activityId, item.token);
              this.lastSyncedLiveActivityTuples.add(
                this.liveActivityTupleKey(item.journeyId, item.activityId, item.token)
              );
              this.dismissBackupPopupForJourney(item.journeyId);
            }
          } else {
            allSucceeded = false;
          }
        } catch {
          allSucceeded = false;
        }
      }

      if (succeededKeys.length > 0) {
        try {
          const latestRaw = tokenQueue.getString(LIVE_ACTIVITY_TOKEN_QUEUE_KEY);
          if (latestRaw) {
            const latestQueue: PendingTokenQueue = JSON.parse(latestRaw);
            for (const key of succeededKeys) {
              if (
                latestQueue[key] &&
                latestQueue[key].enqueuedAt === queue[key]?.enqueuedAt &&
                latestQueue[key].token === queue[key]?.token &&
                latestQueue[key].activityId === queue[key]?.activityId
              ) {
                delete latestQueue[key];
              }
            }
            if (Object.keys(latestQueue).length === 0) {
              removeMMKVKey(tokenQueue, LIVE_ACTIVITY_TOKEN_QUEUE_KEY);
            } else {
              tokenQueue.set(LIVE_ACTIVITY_TOKEN_QUEUE_KEY, JSON.stringify(latestQueue));
            }
          }
        } catch {
          // queue cleanup is best effort
        }
      }

      return allSucceeded;
    } catch {
      return false;
    }
  }

  private static queryPushToStartToken(delaysRemaining: number[]): void {
    void getPushToStartToken()
      .then((cachedToken) => {
        if (cachedToken) {
          console.log('[LiveActivityService] Recovered startup Push-to-Start token from native cache.');
          backgroundStorage.set('push_to_start_token', cachedToken);
          void this.syncTokenToBackend('pushToStart', cachedToken);
          return;
        }
        if (delaysRemaining.length > 0) {
          const [nextDelay, ...rest] = delaysRemaining;
          if (this.startupTokenRetryTimer) clearTimeout(this.startupTokenRetryTimer);
          this.startupTokenRetryTimer = setTimeout(() => this.queryPushToStartToken(rest), nextDelay);
        }
      })
      .catch((e) => {
        console.warn('[LiveActivityService] Startup Push-to-Start token query failed:', e);
        if (delaysRemaining.length > 0) {
          const [nextDelay, ...rest] = delaysRemaining;
          if (this.startupTokenRetryTimer) clearTimeout(this.startupTokenRetryTimer);
          this.startupTokenRetryTimer = setTimeout(() => this.queryPushToStartToken(rest), nextDelay);
        }
      });
  }

  private static async recoverActiveLiveActivityTokens(source: 'startup' | 'foreground' = 'startup'): Promise<void> {
    if (typeof getActiveLiveActivityTokens !== 'function') return;
    const queryStartedAt = Date.now();
    try {
      const entries = await getActiveLiveActivityTokens();
      if (!Array.isArray(entries)) return;
      for (const entry of entries) {
        if (!entry?.token) continue;
        if (this.isSupersededActivity(entry.journeyId, entry.activityId)) continue;
        const tupleKey = this.liveActivityTupleKey(entry.journeyId, entry.activityId, entry.token);
        if (this.lastSyncedLiveActivityTuples.has(tupleKey)) continue;
        backgroundStorage.set('live_activity_token', entry.token);
        this.cacheLiveActivityToken(entry.journeyId, entry.activityId, entry.token);
        void this.syncTokenToBackend('liveActivity', entry.token, entry.journeyId, entry.activityId, queryStartedAt);
      }
    } catch (e) {
      console.warn(
        `[LiveActivityService] ${source === 'foreground' ? 'Foreground' : 'Startup'} active Live Activity tokens query failed:`,
        e
      );
    }
  }

  private static clearGlobalAppStateSubscription(): void {
    const staleSub = globalThis.__myCommuteLiveActivityAppStateSub;
    if (typeof staleSub?.remove === 'function') {
      try {
        staleSub.remove();
      } catch {
        // best effort cleanup
      }
    }
    globalThis.__myCommuteLiveActivityAppStateSub = undefined;
  }

  private static ensureAppStateListener(): void {
    if (this.appStateSubscription) return;
    // Remove any stale listener left behind when Fast Refresh reloads this module
    this.clearGlobalAppStateSubscription();
    if (typeof AppState?.addEventListener !== 'function') return;
    const sub = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state !== 'active') return;
      void this.flushPendingTokenSync();
      void this.recoverActiveLiveActivityTokens('foreground');
      if (!backgroundStorage.getString('push_to_start_token')) {
        this.queryPushToStartToken([]);
      }
      const nativeModule = getLiveActivityModule();
      if (typeof nativeModule?.reconcileShushDisruptionActivities === 'function') {
        void Promise.resolve(nativeModule.reconcileShushDisruptionActivities()).catch(() => {});
      }
    });
    this.appStateSubscription = sub;
    globalThis.__myCommuteLiveActivityAppStateSub = sub;
  }

  /**
   * Initialize dual-token listeners for APNs push updates.
   * Observed asynchronously on module mount.
   */
  static initTokenListeners(): void {
    if (Platform.OS !== 'ios') return;
    if (this.tokenSubscriptions.length > 0 || this.appStateSubscription) return;

    try {
      void this.resolveDeviceIdentity();
      const subStart = addPushToStartListener((event) => {
        if (!event?.token) return;
        console.log('[LiveActivityService] Push-to-Start token updated:', this.redactToken(event.token));
        backgroundStorage.set('push_to_start_token', event.token);
        track('shush_pushtostart_triggered');
        track('shush_token_rotated', { type: 'pushToStart' });
        void this.syncTokenToBackend('pushToStart', event.token);
      });
      this.tokenSubscriptions.push(subStart);

      const subLive = addLiveActivityPushTokenListener((event) => {
        if (!event?.token) return;
        if (this.isSupersededActivity(event.journeyId, event.activityId)) return;
        console.log(
          `[LiveActivityService] Live Activity token for ${event.journeyId} (activityId=${event.activityId ?? 'unknown'}):`,
          this.redactToken(event.token)
        );
        backgroundStorage.set('live_activity_token', event.token);
        this.cacheLiveActivityToken(event.journeyId, event.activityId, event.token);
        track('shush_token_rotated', { type: 'liveActivity', journeyId: event.journeyId });
        void this.syncTokenToBackend('liveActivity', event.token, event.journeyId, event.activityId);
      });
      this.tokenSubscriptions.push(subLive);

      const subActivity = addActivityUpdateListener((event) => {
        if (event?.type !== 'shush_superseded') return;
        this.handleShushSuperseded(event);
      });
      this.tokenSubscriptions.push(subActivity);
    } catch (e) {
      console.warn('[LiveActivityService] Error initializing token listeners:', e);
    }

    // Flush any pending tokens and warm cached device auth identity for Widget/Intent App Group sync
    this.ensureAppStateListener();
    void this.flushPendingTokenSync();
    void this.resolveDeviceIdentity();

    // Startup race fix with retry backoff: the native bridge starts observing
    // pushToStartTokenUpdates in OnCreate — before this JS listener attaches — so an early
    // token emission would be missed by the event listener above. Query the bridge-cached
    // token once at init and retry with backoff (1s, 2s, 5s) until a token is returned.
    const retryDelays = [1000, 2000, 5000];
    this.queryPushToStartToken(retryDelays);

    void this.recoverActiveLiveActivityTokens('startup');
  }

  private static async syncTokenToBackend(
    tokenType: 'device' | 'liveActivity' | 'pushToStart',
    token: string,
    journeyId?: string,
    activityId?: string,
    sourceTimestamp?: number
  ): Promise<boolean> {
    const queueKey = journeyId ? `${tokenType}:${journeyId}` : tokenType;
    const callTime = sourceTimestamp ?? Date.now();
    if (!this.recordActiveActivityId(journeyId, activityId, callTime)) {
      return false;
    }
    try {
      const { userId, apiKey } = await ensureDeviceIdentity();
      if (userId && apiKey) {
        this.cachedDeviceIdentity = { userId, apiKey };
      }
      if (this.isSupersededActivity(journeyId, activityId)) {
        return false;
      }
      const iosMajorVersion =
        tokenType === 'pushToStart' ? getIosMajorVersion() : undefined;
      const res = await fetchWithTimeout(`${APP_CONFIG.BACKEND_API_URL}/api/devices/tokens`, {
        method: 'POST',
        timeoutMs: TOKEN_SYNC_TIMEOUT_MS,
        headers: {
          'Content-Type': 'application/json',
          ...(userId && { 'x-user-id': userId }),
          ...(apiKey && { 'x-api-key': apiKey }),
        },
        body: JSON.stringify({
          tokenType,
          token,
          journeyId,
          activityId,
          userId,
          ...(iosMajorVersion !== undefined ? { iosMajorVersion } : {}),
        }),
      });

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      if (tokenType === 'liveActivity' && journeyId) {
        this.cacheLiveActivityToken(journeyId, activityId, token);
        this.lastSyncedLiveActivityTuples.add(
          this.liveActivityTupleKey(journeyId, activityId, token)
        );
        this.dismissBackupPopupForJourney(journeyId);
      }

      // Successful sync removes any pending token for this key if it hasn't been replaced
      try {
        if (tokenQueue.contains(LIVE_ACTIVITY_TOKEN_QUEUE_KEY)) {
          const raw = tokenQueue.getString(LIVE_ACTIVITY_TOKEN_QUEUE_KEY);
          if (raw) {
            const queue: PendingTokenQueue = JSON.parse(raw);
            if (
              queue[queueKey] &&
              queue[queueKey].token === token &&
              (!queue[queueKey].activityId || queue[queueKey].activityId === activityId)
            ) {
              delete queue[queueKey];
              if (Object.keys(queue).length === 0) {
                removeMMKVKey(tokenQueue, LIVE_ACTIVITY_TOKEN_QUEUE_KEY);
              } else {
                tokenQueue.set(LIVE_ACTIVITY_TOKEN_QUEUE_KEY, JSON.stringify(queue));
              }
            }
          }
        }
      } catch {
        // queue cleanup is best effort
      }

      return true;
    } catch (err) {
      console.warn(`[LiveActivityService] Failed to sync ${tokenType} token to backend:`, err);
      if (this.isSupersededActivity(journeyId, activityId)) {
        return false;
      }
      try {
        const raw = tokenQueue.getString(LIVE_ACTIVITY_TOKEN_QUEUE_KEY);
        const queue: PendingTokenQueue = raw ? JSON.parse(raw) : {};
        const existing = queue[queueKey];
        if (
          existing &&
          existing.activityId &&
          activityId &&
          existing.activityId !== activityId &&
          existing.enqueuedAt > callTime
        ) {
          return false;
        }
        queue[queueKey] = {
          tokenType,
          token,
          journeyId,
          activityId,
          enqueuedAt: callTime,
        };
        tokenQueue.set(LIVE_ACTIVITY_TOKEN_QUEUE_KEY, JSON.stringify(queue));
      } catch (queueErr) {
        console.warn('[LiveActivityService] Failed to write token to MMKV queue:', queueErr);
      }
      return false;
    }
  }

  /**
   * Build the bridge payload from the Tier 2 cache + session context.
   * Returns null when there is nothing usable to show (honest void).
   */
  public static buildPayload(
    stationId: string,
    lineId: string,
    signalStateOverride?: LiveActivitySignalState
  ): LiveActivityBridgePayload | null {
    const cache = getTier2Cache(stationId);
    if (!cache) {
      // Truly nothing cached -> do NOT start a false card.
      return null;
    }

    const ageMs = Date.now() - new Date(cache.arrivalsLastUpdated || cache.grabbedAt).getTime();
    if (!Number.isFinite(ageMs) || ageMs > MAX_CACHE_AGE_MS) {
      console.log(`[LiveActivityService] Tier 2 cache for ${stationId} is stale (${Math.round(ageMs / 1000)}s old) — dropping.`);
      return null;
    }

    const { cleanLineId } = normaliseLineId(cache.lineId || lineId);
    const lineName = tflCapitalise(cleanLineId);

    // Filter arrivals strictly to the user's dashboard lines when lineId metadata is present
    // (reuses canonical getVisibleArrivals selector — never reinvents line filtering).
    const rawPlatforms = cache.platforms || [];
    const dashboardLines = getUserPreferencesStore()?.getState?.()?.selectedLines || [];
    const hasLineIds = rawPlatforms.some((p) => typeof p.lineId === 'string' && p.lineId.trim().length > 0);
    const filteredPlatforms =
      hasLineIds && dashboardLines.length > 0
        ? getVisibleArrivals(
            rawPlatforms.map((p) => ({ ...p, lineId: p.lineId || '' })),
            dashboardLines
          )
        : rawPlatforms;

    // Arrivals: keep soonest 3 for hero/countdown row; endpoint list scans ALL filtered platforms.
    const allFilteredArrivals = filteredPlatforms.map((p) => ({
      destinationName: cleanDisplayStationName(p.destinationName || '').trim() || (p.destinationName || ''),
      timeToStationSeconds: Math.max(0, Math.round(p.timeToStation || 0)),
      via: p.via,
    }));
    const arrivals = allFilteredArrivals.slice(0, 3);

    if (arrivals.length === 0) {
      // No arrivals cached -> honest void, not a false card.
      return null;
    }

    const disruption = cache.disruption;
    const rawIsDisrupted = disruption?.isDisrupted ?? false;

    const lineDisruptedAt = LiveActivityService.lastDisruptedAtByLine[cleanLineId] ?? 0;
    if (rawIsDisrupted) {
      LiveActivityService.lastDisruptedAtByLine[cleanLineId] = Date.now();
    }

    // 120s Anti-Flap Debounce: do not revert to 'Good Service' until 120s of continuous clean data on this line
    const effectiveDisruptedAt = rawIsDisrupted ? Date.now() : lineDisruptedAt;
    const isWithinDebounce = Date.now() - effectiveDisruptedAt < 120 * 1000;
    const isDisrupted = rawIsDisrupted || (effectiveDisruptedAt > 0 && isWithinDebounce);

    // Shush Mode Severity Classification (Section 8)
    let severityTier = 0;
    let statusSeverity: 'good' | 'minor_delays' | 'severe_delays' | 'suspended' | 'part_suspended' | 'part_closure' | 'planned_closure' = 'good';
    const statusDescription = disruption?.description || (isDisrupted ? 'Severe Delays' : 'Good Service');

    if (isDisrupted) {
      const desc = statusDescription.toLowerCase();
      if (desc.includes('part closure') || desc.includes('part closed')) {
        severityTier = 3;
        statusSeverity = 'part_closure';
      } else if (desc.includes('planned closure')) {
        severityTier = 3;
        statusSeverity = 'planned_closure';
      } else if (desc.includes('part suspended')) {
        severityTier = 2;
        statusSeverity = 'part_suspended';
      } else if (desc.includes('suspended') || desc.includes('closure') || desc.includes('no service') || desc.includes('closed')) {
        severityTier = 3;
        statusSeverity = 'suspended';
      } else if (desc.includes('severe')) {
        severityTier = 2;
        statusSeverity = 'severe_delays';
      } else {
        severityTier = 1;
        statusSeverity = 'minor_delays';
      }
    }

    // Concise status headline (<= 60 chars) aligned with Swift resolvedDisruptionHeadline;
    // full disruption body copy lives in `reason`.
    const statusText = isDisrupted ? toShortStatusText(statusDescription, 60) : 'Good Service';

    const nextTrainMinutes = Math.max(0, Math.round(arrivals[0].timeToStationSeconds / 60));

    // Formatted disruption reason for the card using normal notification rules
    const rawReason = isDisrupted ? ((disruption?.reason ?? '').trim() || null) : null;
    let reason: string | null = null;
    if (rawReason) {
      const cleanCause = rawReason.replace(/^(?:[a-z0-9\s&-]+line|docklands\s+light\s+railway|dlr|london\s+overground|overground)\s*[:-]\s*/i, '').trim();
      const cleanLower = cleanCause.toLowerCase().replace(/[.,]$/, '').trim();
      const statusLower = statusDescription.toLowerCase().trim();
      const genericHeadlines = new Set([
        'good service', 'minor delays', 'severe delays', 'part suspended',
        'suspended', 'part closure', 'part closed', 'planned closure',
        'closure', 'closed', 'service closed', 'reduced service', 'special service',
      ]);
      if (cleanCause && cleanLower !== statusLower && !genericHeadlines.has(cleanLower)) {
        reason = formatDisruptionNotificationBody({
          statusDescription,
          cause: cleanCause,
        });
      }
    }
    const destId = backgroundStorage.getString('commute_destination_id');
    const branchKnown = !!destId;
    const cachedDurations = getCachedJourneyDurations(stationId, destId);
    const standardMinutes = cachedDurations?.standardMinutes ?? null;
    const liveMinutes = cachedDurations?.liveMinutes ?? null;
    const nowUnix = Math.floor(Date.now() / 1000);
    const estimatedTransitSec = standardMinutes != null ? Math.round(standardMinutes * 60) : null;
    const etaDurationSec =
      liveMinutes != null
        ? Math.round(liveMinutes * 60)
        : estimatedTransitSec ?? 0;
    const etaTimestamp = nowUnix + arrivals[0].timeToStationSeconds + etaDurationSec;
    const delayMinutes =
      standardMinutes != null && liveMinutes != null
        ? Math.max(0, Math.round(liveMinutes - standardMinutes))
        : 0;
    const etaDelta = delayMinutes > 0 ? `+${delayMinutes}m` : isDisrupted ? 'N/A' : 'On time';

    // Delay Repay Eligibility: Live Activity strictly displays transit tracking (Rule 16: Refund drafts live exclusively on Refund Radar page)
    const delayRepayEligible = false;
    const estimatedFare = null;

    // Branch known when the session has resolved a destination (Priority 1-3).
    const stationJourneyKey = `commute_journey_id:${stationId}`;
    let journeyId = backgroundStorage.getString(stationJourneyKey);
    if (!journeyId) {
      const legacyOwner = backgroundStorage.getString('commute_journey_id_station');
      const legacyId = backgroundStorage.getString('commute_journey_id');
      if (!legacyOwner && legacyId) {
        journeyId = legacyId;
      } else {
        const stationSuffix = stationId.replace(/[^a-zA-Z0-9]/g, '').slice(-6) || 'stn';
        this.journeyIdSeq += 1;
        journeyId = `j_${Math.floor(Date.now() / 1000)}_${stationSuffix}_${this.journeyIdSeq}`;
      }
      backgroundStorage.set(stationJourneyKey, journeyId);
      const tracked = (backgroundStorage.getString('commute_journey_id_stations') || '')
        .split(',')
        .filter(Boolean);
      if (!tracked.includes(stationId)) {
        tracked.push(stationId);
        backgroundStorage.set('commute_journey_id_stations', tracked.join(','));
      }
    }
    backgroundStorage.set('commute_journey_id', journeyId);
    backgroundStorage.set('commute_journey_id_station', stationId);

    // Derive branchName from hero arrival via, backgroundStorage, or cache
    const rawBranchName =
      backgroundStorage.getString('commute_branch_name') ||
      arrivals[0]?.via ||
      cache.platforms?.[0]?.via ||
      undefined;
    const branchName = rawBranchName
      ? rawBranchName.replace(/^via\s+/i, '').trim()
      : undefined;

    // Signal state override or read from storage.
    const signalState: LiveActivitySignalState =
      signalStateOverride ?? LiveActivityService.readSignalState();

    // Live Activity must only present authentic transit data. Detour alternatives are disabled
    // until verified journey planner results are wired (Zero-Fabrication Invariant).

    const liveEndpoints = Array.from(
      new Set(
        allFilteredArrivals.map((a) => {
          if (a.via) {
            const shortVia = a.via.replace(/^via\s+/i, '').trim();
            return `${a.destinationName} (${shortVia})`;
          }
          return a.destinationName;
        }).filter(Boolean)
      )
    );
    const lineTerminals: Record<string, string[]> = {
      central: ['Epping', 'Hainault', 'West Ruislip', 'Ealing Broadway'],
      northern: ['Bank', 'Charing Cross', 'Edgware', 'High Barnet'],
      piccadilly: ['Cockfosters', 'Heathrow T5', 'Uxbridge'],
      district: ['Upminster', 'Wimbledon', 'Richmond', 'Ealing Broadway'],
      metropolitan: ['Aldgate', 'Amersham', 'Watford', 'Uxbridge'],
      elizabeth: ['Reading', 'Heathrow', 'Shenfield', 'Abbey Wood'],
      victoria: ['Brixton', 'Walthamstow Central'],
      jubilee: ['Stratford', 'Stanmore'],
      bakerloo: ['Elephant & Castle', 'Harrow & Wealdstone'],
      circle: ['Hammersmith', 'Edgware Road'],
      hammersmith: ['Barking', 'Hammersmith'],
    };
    const availableEndpoints =
      liveEndpoints.length > 0
        ? liveEndpoints
        : lineTerminals[cleanLineId.toLowerCase()] || [];
    const selectedEndpoint =
      backgroundStorage.getString('commute_selected_endpoint') ||
      (arrivals[0]?.via
        ? `${arrivals[0].destinationName} (${arrivals[0].via.replace(/^via\s+/i, '').trim()})`
        : arrivals[0]?.destinationName) ||
      availableEndpoints[0] ||
      undefined;
    const sessionStartTime =
      backgroundStorage.getNumber('commute_session_start_time') || nowUnix;
    const phase =
      (backgroundStorage.getString('commute_phase') as
        | 'line_picker'
        | 'approaching'
        | 'in_transit'
        | 'arrived'
        | undefined) || 'approaching';
    const currentStationName =
      backgroundStorage.getString('commute_origin_name') || undefined;
    const destinationStationName =
      backgroundStorage.getString('commute_destination_name') || undefined;

    // Build ALL distinct approaching endpoints from dashboard-line arrivals (not capped to first 3 trains).
    // Order: usual/pinned destination first, then soonest arrival.
    // Display cap: 1–4 endpoints -> show all; 5+ endpoints -> top 3 chips + "+X more" (computed from availableEndpoints.length).
    const distinctEndpointsMap = new Map<string, ApproachingEndpointPayload>();
    for (const arr of allFilteredArrivals) {
      const dest = arr.destinationName;
      if (!dest) continue;
      const viaClean = arr.via ? arr.via.replace(/^via\s+/i, '').trim() : undefined;
      const key = `${dest.toLowerCase()}_${(viaClean || '').toLowerCase()}`;
      if (!distinctEndpointsMap.has(key)) {
        const mins = Math.max(0, Math.round(arr.timeToStationSeconds / 60));
        distinctEndpointsMap.set(key, {
          destinationName: dest,
          branchText: viaClean,
          minutesToArrival: mins,
          previousStationName: 'Approaching',
          stopsAway: mins <= 1 ? 1 : Math.min(5, Math.max(1, Math.round(mins / 2))),
          etaTimestamp: nowUnix + arr.timeToStationSeconds,
        });
      }
    }
    const allDistinctEndpoints = Array.from(distinctEndpointsMap.values());
    const preferredLower = (
      backgroundStorage.getString('commute_selected_endpoint') ||
      destinationStationName ||
      ''
    )
      .toLowerCase()
      .trim();
    if (preferredLower) {
      allDistinctEndpoints.sort((a, b) => {
        const aPref = preferredLower.includes(a.destinationName.toLowerCase()) || a.destinationName.toLowerCase().includes(preferredLower);
        const bPref = preferredLower.includes(b.destinationName.toLowerCase()) || b.destinationName.toLowerCase().includes(preferredLower);
        if (aPref !== bPref) return aPref ? -1 : 1;
        return (a.etaTimestamp ?? 0) - (b.etaTimestamp ?? 0);
      });
    }
    const approachingEndpoints =
      allDistinctEndpoints.length > 4
        ? allDistinctEndpoints.slice(0, 3)
        : allDistinctEndpoints.slice(0, 4);

    const nextStationName = backgroundStorage.getString('commute_next_station_name') || undefined;
    const nextStationEtaTimestamp = backgroundStorage.getNumber('commute_next_station_eta_timestamp') || undefined;
    let nextStationEtaMinutes: number | undefined = undefined;
    let isStaleEta = false;
    if (nextStationEtaTimestamp) {
      const diffSec = nextStationEtaTimestamp - nowUnix;
      nextStationEtaMinutes = Math.max(0, Math.round(diffSec / 60));
      if (diffSec < -120) {
        isStaleEta = true;
      }
    }

    // Physical delay accumulation: If in-transit elapsed time exceeds verified baseline, accumulate physical delay minutes
    let effectiveDelayMinutes = delayMinutes;
    if (phase === 'in_transit' && sessionStartTime > 0 && estimatedTransitSec !== null) {
      const elapsedSec = nowUnix - sessionStartTime;
      if (elapsedSec > estimatedTransitSec) {
        const physicalDelay = Math.max(0, Math.round((elapsedSec - estimatedTransitSec) / 60));
        effectiveDelayMinutes = Math.max(delayMinutes, physicalDelay);
      }
    }

    return {
      journeyId,
      backendUrl: APP_CONFIG.BACKEND_API_URL,
      originStation: stationId,
      destinationStation: destId || '',
      stationId,
      lineId: cleanLineId,
      lineName,
      branchKnown,
      branchName,
      arrivals,
      statusSeverity,
      statusText,
      reason,
      severityTier,
      nextTrainMinutes,
      etaTimestamp,
      etaDelta,
      isDisrupted,
      isEscalated: severityTier >= 3,
      detourLine: null,
      detourMinutes: null,
      detourStatus: null,
      delayRepayEligible,
      estimatedFare,
      delayMinutes: effectiveDelayMinutes,
      tunnelState: isStaleEta ? 'offline' : 'normal',
      progress: 0.15,
      segmentMaxDuration: 180,
      signalState,
      phase,
      selectedEndpoint,
      availableEndpoints,
      sessionStartTime,
      currentStationName,
      destinationStationName,
      approachingEndpoints,
      nextStationName,
      nextStationEtaMinutes,
      nextStationEtaTimestamp,
      isStaleEta,
      alertDeliveryMode: getUserPreferencesStore()?.getState?.()?.shushPreferences?.alertDeliveryMode || 'shush',
      alertSound: getUserPreferencesStore()?.getState?.()?.shushPreferences?.alertDeliveryMode === 'loud' ? 'default' : 'silent',
      cardKind: 'journey',
    };
  }

  private static readSignalState(): LiveActivitySignalState {
    const meltdown = backgroundStorage.getBoolean('tfl_global_outage') ?? false;
    return meltdown ? 'meltdown' : 'ok';
  }

  /**
   * Start Live Activity in Phase 0 (multi-line station hub picker chips).
   */
  static async startLinePicker(
    stationId: string,
    stationName: string,
    availableLines: string[]
  ): Promise<string | null> {
    if (Platform.OS !== 'ios') return null;
    const nativeModule = getLiveActivityModule();
    if (!nativeModule || typeof nativeModule.startCommuteActivity !== 'function') {
      return null;
    }

    backgroundStorage.set('commute_phase', 'line_picker');
    backgroundStorage.set('commute_origin_id', stationId);
    backgroundStorage.set('commute_origin_name', stationName);

    const availableLineNames = availableLines.map((l) => tflCapitalise(l));
    const defaultLine = availableLines[0] || 'victoria';

    const payload: LiveActivityBridgePayload = {
      journeyId: `hub_${Math.floor(Date.now() / 1000)}`,
      backendUrl: APP_CONFIG.BACKEND_API_URL,
      stationId,
      lineId: defaultLine,
      lineName: tflCapitalise(defaultLine),
      branchKnown: false,
      arrivals: [],
      statusSeverity: 'good',
      statusText: `${availableLines.length} lines available`,
      severityTier: 0,
      isDisrupted: false,
      signalState: 'ok',
      phase: 'line_picker',
      currentStationName: stationName,
      availableLines,
      availableLineNames,
      sessionStartTime: Math.floor(Date.now() / 1000),
      delayRepayEligible: false,
      estimatedFare: null,
      cardKind: 'journey',
    };

    try {
      const identity = await this.resolveDeviceIdentity();
      const enrichedPayload = this.withAuthBridgeFields(payload, identity);
      const activityId = await nativeModule.startCommuteActivity(enrichedPayload);
      console.log(`[LiveActivityService] Started line picker activity ${activityId} at ${stationName}`);
      track('shush_session_started', { trigger: 'multi_line_hub', mode: 'shush' });
      return activityId;
    } catch (e) {
      console.error('[LiveActivityService] Failed to start line picker activity:', e);
      return null;
    }
  }

  /**
   * Transition Live Activity into Phase 2 (In-Transit) upon downstream beacon fix.
   */
  static async transitionToInTransit(
    originStationName: string,
    nextStationName: string,
    etaMinutes: number = 2
  ): Promise<void> {
    const nowUnix = Math.floor(Date.now() / 1000);
    const etaTimestamp = nowUnix + etaMinutes * 60;

    backgroundStorage.set('commute_phase', 'in_transit');
    backgroundStorage.set('commute_next_station_name', nextStationName);
    backgroundStorage.set('commute_next_station_eta_timestamp', etaTimestamp);

    const originId = backgroundStorage.getString('commute_origin_id');
    const lineId = backgroundStorage.getString('commute_line_id');

    if (originId && lineId) {
      await this.update(originId, lineId);
    }
  }
  static async start(stationId: string, lineId: string, trigger = 'geofence'): Promise<string | null> {
    if (Platform.OS !== 'ios') return null;

    const deliveryMode = getUserPreferencesStore()?.getState?.()?.shushPreferences?.alertDeliveryMode || 'shush';
    if (deliveryMode === 'off') {
      console.log('[LiveActivityService] Delivery mode is OFF — suppressing Live Activity start.');
      return null;
    }

    const nativeModule = getLiveActivityModule();
    if (!nativeModule || typeof nativeModule.startCommuteActivity !== 'function') {
      console.warn('[LiveActivityService] MyCommuteLiveActivityModule.startCommuteActivity unavailable.');
      return null;
    }

    const payload = this.buildPayload(stationId, lineId);
    if (!payload) {
      console.log('[LiveActivityService] No cache available — not starting a false Live Activity.');
      return null;
    }

    try {
      const identity = await this.resolveDeviceIdentity();
      const enrichedPayload = this.withAuthBridgeFields(payload, identity);

      // When iPhone is locked/backgrounded, iOS blocks local Activity.request().
      // Trigger backend APNs Push-to-Start so Apple places the Station / Journey card on Lock Screen.
      if (AppState.currentState && AppState.currentState !== 'active' && identity?.userId && identity?.apiKey) {
        try {
          const resp = await fetchWithTimeout(`${APP_CONFIG.BACKEND_API_URL}/api/sessions/start-live-activity`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-user-id': identity.userId,
              'x-api-key': identity.apiKey,
            },
            body: JSON.stringify(enrichedPayload),
            timeoutMs: 6000,
          });
          if (resp.ok) {
            const data = await resp.json().catch(() => null);
            if (data?.started) {
              console.log(`[LiveActivityService] Started background Push-to-Start ${data.journeyId} in ${deliveryMode} mode`);
              track('shush_session_started', { trigger: `${trigger}_pts`, mode: deliveryMode });
              return String(data.journeyId || payload.journeyId);
            }
          }
        } catch (ptsErr) {
          console.warn('[LiveActivityService] Background Push-to-Start fallback failed, trying local start:', ptsErr);
        }
      }

      const activityId = await nativeModule.startCommuteActivity(enrichedPayload);
      console.log(`[LiveActivityService] Started activity ${activityId} in ${deliveryMode} mode`);
      track('shush_session_started', { trigger, mode: deliveryMode });
      if (payload.severityTier === 3) {
        track('shush_escalation_fired', { line: payload.lineId, tier: 3 });
      }
      return activityId;
    } catch (e) {
      console.error('[LiveActivityService] Failed to start activity:', e);
      return null;
    }
  }

  /**
   * Update the running Live Activity from the (already refreshed) Tier 2 cache.
   */
  static async update(
    stationId: string,
    lineId: string,
    signalStateOverride?: LiveActivitySignalState
  ): Promise<void> {
    if (Platform.OS !== 'ios') return;
    const nativeModule = getLiveActivityModule();
    if (!nativeModule || typeof nativeModule.updateCommuteActivity !== 'function') {
      return;
    }
    const builtPayload = this.buildPayload(stationId, lineId, signalStateOverride);
    if (!builtPayload) {
      return;
    }
    const payload = this.withAuthBridgeFields(builtPayload);

    const cleanLineId = lineId.toLowerCase().trim();
    const cardKey = this.cardThrottleKey(payload, cleanLineId);
    const currentTier = payload.severityTier ?? 0;
    const previousTier = this.lastSentTierByLine[cleanLineId] ?? 0;
    const isEscalation = currentTier > previousTier && currentTier >= 2;
    const payloadHash = `${stationId}:${cleanLineId}:${payload.statusText}:${payload.severityTier}:${payload.nextTrainMinutes}:${payload.phase}`;
    const now = Date.now();
    const lastUpdateTime = this.lastUpdateTimeByCard[cardKey] ?? 0;

    if (isEscalation) {
      this.clearCardThrottle(cardKey);
      this.lastSentTierByLine[cleanLineId] = currentTier;
      this.lastUpdatePayloadHashByCard[cardKey] = payloadHash;
      this.lastUpdateTimeByCard[cardKey] = now;

      try {
        await nativeModule.updateCommuteActivity(payload);
      } catch (e) {
        console.error('[LiveActivityService] Update failed:', e);
      }
      return;
    }

    if (now - lastUpdateTime < 2000) {
      const existingTimer = this.trailingFlushTimersByCard[cardKey];
      if (existingTimer) {
        clearTimeout(existingTimer);
      }
      this.trailingFlushTimersByCard[cardKey] = setTimeout(() => {
        delete this.trailingFlushTimersByCard[cardKey];
        this.lastUpdateTimeByCard[cardKey] = Date.now();
        this.lastUpdatePayloadHashByCard[cardKey] = payloadHash;
        this.lastSentTierByLine[cleanLineId] = currentTier;
        void nativeModule.updateCommuteActivity(payload).catch((e: any) => {
          console.error('[LiveActivityService] Trailing flush update failed:', e);
        });
      }, 2000 - (now - lastUpdateTime));
      return;
    }

    this.clearCardThrottle(cardKey);
    this.lastSentTierByLine[cleanLineId] = currentTier;
    this.lastUpdatePayloadHashByCard[cardKey] = payloadHash;
    this.lastUpdateTimeByCard[cardKey] = now;

    try {
      await nativeModule.updateCommuteActivity(payload);
    } catch (e) {
      console.error('[LiveActivityService] Update failed:', e);
    }
  }

  /** Force a meltdown / no-signal / recovery render. */
  static async updateSignalState(state: LiveActivitySignalState, stationId?: string, lineId?: string): Promise<void> {
    if (Platform.OS !== 'ios') return;
    if (state === 'meltdown') {
      backgroundStorage.set('tfl_global_outage', true);
    } else {
      backgroundStorage.set('tfl_global_outage', false);
    }
    const sid = stationId || backgroundStorage.getString('commute_origin_id') || '';
    const lid = lineId || backgroundStorage.getString('commute_line_id') || '';
    if (sid) {
      await this.update(sid, lid, state);
    }
  }

  /** Update the Live Activity phase (approaching -> in_transit -> arrived). */
  static async updatePhase(
    phase: 'approaching' | 'in_transit' | 'arrived',
    destinationName?: string
  ): Promise<void> {
    backgroundStorage.set('commute_phase', phase);
    if (destinationName) {
      backgroundStorage.set('commute_destination_name', destinationName);
    }
    const originId = backgroundStorage.getString('commute_origin_id');
    const lineId = backgroundStorage.getString('commute_line_id');
    if (originId && lineId) {
      await this.update(originId, lineId);
    }
  }

  /**
   * Synchronizes user's saved lines and latest status snapshots to the App Group UserDefaults.
   */
  static async syncWidgetCache(selectedLines: string[], customStatuses?: { id: string; name: string; status: string; severity: number }[]): Promise<void> {
    if (Platform.OS !== 'ios') return;
    const nativeModule = getLiveActivityModule();
    if (!nativeModule || typeof nativeModule.syncWidgetCache !== 'function') {
      return;
    }

    try {
      const lines: string[] = Array.isArray(selectedLines)
        ? selectedLines
        : (getUserPreferencesStore()?.getState?.()?.selectedLines || []);

      const linesArray: SavedLinePayload[] = lines.length > 0
        ? lines.map(rawId => ({
            id: normaliseLineId(rawId).cleanLineId,
            name: tflCapitalise(rawId),
          }))
        : [];

      // Pre-write validation guard: ensure no malformed objects poison the App Group
      const isMalformed = linesArray.some(l => typeof l.id !== 'string' || typeof l.name !== 'string' || !l.id || !l.name);
      if (isMalformed) {
        console.error('[LiveActivityService] Blocked malformed widget payload from poisoning App Group:', linesArray);
        return;
      }

      const linesJson = JSON.stringify(linesArray);
      const linesChanged = linesJson !== this.lastSyncedWidgetLinesJson;
      const now = Date.now();
      const hasCustomStatuses = Boolean(customStatuses && customStatuses.length > 0);
      // Selected-line mutations (add/remove/reorder) must always flush immediately;
      // otherwise debounce steady-state refreshes cleanly by kind.
      if (!linesChanged) {
        if (hasCustomStatuses) {
          if (now - this.lastWidgetStatusesSyncAt < this.WIDGET_RELOAD_DEBOUNCE_MS) {
            return;
          }
        } else if (now - this.lastWidgetLinesSyncAt < this.WIDGET_RELOAD_DEBOUNCE_MS) {
          return;
        }
      }

      let statusesJson = '';
      if (customStatuses && customStatuses.length > 0) {
        const selectedSet = new Set(lines.map(id => normaliseLineId(id).cleanLineId));
        const filteredStatuses: WidgetLineStatusPayload[] = customStatuses
          .filter(s => selectedSet.has(normaliseLineId(s.id).cleanLineId))
          .map(s => ({
            id: normaliseLineId(s.id).cleanLineId,
            name: s.name,
            status: s.status,
            severity: s.severity,
          }));
        // No live status snapshot means NO status write. The widget must fall
        // back to its own fetch rather than render a fabricated Good Service.
        if (filteredStatuses.length > 0) {
          statusesJson = JSON.stringify(filteredStatuses);
        }
      }

      await nativeModule.syncWidgetCache(linesJson, statusesJson);
      // Only a successful native write earns the debounce window; a failed or
      // malformed call must not block the next real sync for 30 seconds.
      this.lastSyncedWidgetLinesJson = linesJson;
      if (statusesJson) {
        this.lastWidgetStatusesSyncAt = now;
      } else {
        this.lastWidgetLinesSyncAt = now;
      }
      console.log('[LiveActivityService] Synced widget pre-warmed snapshot cache.');
    } catch (e) {
      console.error('[LiveActivityService] syncWidgetCache failed:', e);
    }
  }

  private static journeyIdSeq = 0;
  private static previewTimeout: ReturnType<typeof setTimeout> | null = null;
  private static previewJourneyId: string | null = null;

  /**
   * 1-Tap Preview trigger for instant on-device testing of Dynamic Island & Lock Screen Live Activity.
   * Keeps preview active so user can lock their phone to view the Lock Screen card,
   * backed by a 45s safety timeout (or custom duration).
   */
  static async startPreviewActivity(opts?: {
    lineId?: string;
    lineName?: string;
    isDisruption?: boolean;
    durationSeconds?: number;
    statusText?: string;
    disruptionReason?: string;
  }): Promise<string | null> {
    if (!__DEV__) {
      console.warn('[LiveActivityService] Preview activities are disabled in production builds.');
      return null;
    }
    if (Platform.OS !== 'ios') return null;
    const nativeModule = getLiveActivityModule();
    if (!nativeModule || typeof nativeModule.startCommuteActivity !== 'function') {
      return null;
    }

    if (this.previewTimeout) {
      clearTimeout(this.previewTimeout);
      this.previewTimeout = null;
    }

    const isDisruption = opts?.isDisruption ?? true;
    const lineId = opts?.lineId || (isDisruption ? 'victoria' : 'northern');
    const lineName = opts?.lineName || (isDisruption ? 'Victoria' : 'Northern');
    const duration = opts?.durationSeconds ?? 45;

    const nowSec = Math.floor(Date.now() / 1000);
    const statusText = opts?.statusText ?? formatDisruptionNotificationBody({
      statusDescription: 'Severe Delays',
      cause: opts?.disruptionReason,
    });

    const previewPayload: LiveActivityBridgePayload = isDisruption
      ? {
          journeyId: `preview_disruption_${nowSec}`,
          stationId: 'preview_disruption',
          lineId,
          lineName,
          branchKnown: false,
          arrivals: [],
          statusSeverity: 'severe_delays',
          statusText,
          reason: opts?.disruptionReason ?? null,
          severityTier: 2,
          isDisrupted: true,
          isEscalated: false,
          delayRepayEligible: false,
          delayMinutes: 0,
          tunnelState: 'normal',
          progress: 0.0,
          segmentMaxDuration: duration,
          signalState: 'ok',
          phase: 'in_transit',
          sessionStartTime: nowSec,
          alertDeliveryMode: 'shush',
          alertSound: 'silent',
          cardKind: 'shush',
        }
      : {
          journeyId: `preview_${Math.floor(Date.now() / 1000)}`,
          originStation: '940GZZLUCTN', // Camden Town
          destinationStation: 'High Barnet',
          stationId: '940GZZLUCTN',
          lineId: 'northern',
          lineName: 'Northern',
          branchKnown: true,
          branchName: 'via Bank',
          arrivals: [
            { destinationName: 'High Barnet', timeToStationSeconds: 180, via: 'Bank' },
          ],
          statusSeverity: 'good',
          statusText: 'Good Service',
          severityTier: 0,
          nextTrainMinutes: 3,
          etaTimestamp: Math.floor(Date.now() / 1000) + 180,
          etaDelta: 'On time',
          isDisrupted: false,
          isEscalated: false,
          delayRepayEligible: false,
          delayMinutes: 0,
          tunnelState: 'normal',
          progress: 0.35,
          segmentMaxDuration: 180,
          signalState: 'ok',
          phase: 'approaching',
          availableEndpoints: ['High Barnet', 'Mill Hill East'],
          selectedEndpoint: 'High Barnet',
          sessionStartTime: Math.floor(Date.now() / 1000),
          currentStationName: 'Camden Town',
          destinationStationName: 'High Barnet',
          approachingEndpoints: [
            {
              destinationName: 'High Barnet',
              branchText: 'via Bank',
              minutesToArrival: 3,
              previousStationName: "King's Cross St. Pancras",
              remainingStationSequence: ['Euston'],
              stopsAway: 1,
              etaTimestamp: Math.floor(Date.now() / 1000) + 180,
            },
          ],
          cardKind: 'journey',
        };

    try {
      this.previewJourneyId = previewPayload.journeyId ?? null;
      const activityId = await nativeModule.startCommuteActivity(previewPayload);
      console.log(`[LiveActivityService] Started preview activity ${activityId}`);
      track('shush_session_started', { trigger: 'preview', mode: 'shush' });

      // Precise auto-dissolve timer (default 45s for Shush Disruption Flash)
      const targetPreviewId = this.previewJourneyId ?? undefined;
      this.previewTimeout = setTimeout(() => {
        void this.end('demo_timeout', 'preview', targetPreviewId);
        this.previewTimeout = null;
        this.previewJourneyId = null;
      }, duration * 1000);

      return activityId;
    } catch (e) {
      console.error('[LiveActivityService] Failed to start preview activity:', e);
      return null;
    }
  }

  static async stopPreviewActivity(): Promise<void> {
    if (this.previewTimeout) {
      clearTimeout(this.previewTimeout);
      this.previewTimeout = null;
    }
    const targetPreviewId = this.previewJourneyId ?? undefined;
    this.previewJourneyId = null;
    await this.end('manual_preview_stop', 'preview', targetPreviewId);
  }


  /**
   * Starts a persistent simulated Northern Line commute Live Activity (Euston -> Morden).
   * Injects real branch endpoints ('Morden (via Bank)' and 'Morden (via Charing Cross)')
   * so developers/testers outside of London can test interactive pill switching on iOS 17+.
   */
  static async startSimulatedNorthernCommute(): Promise<string | null> {
    if (!__DEV__) {
      console.warn('[LiveActivityService] Simulated commutes are disabled in production builds.');
      return null;
    }
    if (Platform.OS !== 'ios') return null;
    const nativeModule = getLiveActivityModule();
    if (!nativeModule || typeof nativeModule.startCommuteActivity !== 'function') {
      return null;
    }

    const payload: LiveActivityBridgePayload = {
      journeyId: `sim_northern_${Math.floor(Date.now() / 1000)}`,
      originStation: '940GZZLUEUS',
      destinationStation: 'Morden',
      stationId: '940GZZLUEUS',
      lineId: 'northern',
      lineName: 'Northern',
      branchKnown: true,
      branchName: 'Bank',
      arrivals: [
        { destinationName: 'Morden', timeToStationSeconds: 90, via: 'via Bank', branch: 'Bank' },
        { destinationName: 'Morden', timeToStationSeconds: 210, via: 'via Charing Cross', branch: 'Charing Cross' },
        { destinationName: 'Battersea Power Station', timeToStationSeconds: 360, via: 'via Charing Cross', branch: 'Charing Cross' },
      ],
      statusSeverity: 'good',
      statusText: 'Good Service',
      severityTier: 0,
      nextTrainMinutes: 2,
      etaTimestamp: Math.floor(Date.now() / 1000) + 1200,
      etaDelta: 'On time',
      isDisrupted: false,
      isEscalated: false,
      delayRepayEligible: false,
      delayMinutes: 0,
      tunnelState: 'normal',
      progress: 0.35,
      segmentMaxDuration: 300,
      signalState: 'ok',
      phase: 'in_transit',
      availableEndpoints: ['Morden (via Bank)', 'Morden (via Charing Cross)'],
      selectedEndpoint: 'Morden (via Bank)',
      sessionStartTime: Math.floor(Date.now() / 1000),
      currentStationName: 'Euston',
      destinationStationName: 'Morden',
      cardKind: 'journey',
    };

    try {
      const identity = await this.resolveDeviceIdentity();
      const enrichedPayload = this.withAuthBridgeFields(payload, identity);
      const activityId = await nativeModule.startCommuteActivity(enrichedPayload);
      console.log(`[LiveActivityService] Started simulated Northern commute activity ${activityId}`);
      track('shush_session_started', { trigger: 'simulate_northern', mode: 'shush' });
      return activityId;
    } catch (e) {
      console.error('[LiveActivityService] Failed to start simulated Northern commute:', e);
      return null;
    }
  }

  static async stopSimulatedCommute(): Promise<void> {
    await this.end('manual_sim_stop');
  }

  static async end(
    reason = 'destination_reached',
    cardKind: 'journey' | 'shush' | 'preview' = 'journey',
    targetId?: string
  ): Promise<void> {
    if (Platform.OS !== 'ios') return;
    const nativeModule = getLiveActivityModule();
    if (!nativeModule || typeof nativeModule.endCommuteActivity !== 'function') {
      return;
    }
    try {
      await nativeModule.endCommuteActivity(cardKind, targetId);
      console.log(`[LiveActivityService] Ended ${cardKind} activity. Reason: ${reason}`);
      track('shush_session_ended', { reason });
    } catch (e) {
      console.error('[LiveActivityService] Failed to end activity:', e);
    } finally {
      if (cardKind === 'shush' && (!targetId || !targetId.startsWith('preview_'))) {
        const entries = Object.entries(this.liveActivityTokenByKey);
        for (const [key, entry] of entries) {
          const matchesTarget =
            !targetId ||
            entry.journeyId === targetId ||
            entry.activityId === targetId ||
            entry.journeyId === `disruption-${targetId.toLowerCase().trim()}`;
          if (matchesTarget && entry.journeyId.startsWith('disruption-')) {
            void this.reportLiveActivityEnded(entry.journeyId, entry.activityId, entry.token);
            this.lastSyncedLiveActivityTuples.delete(
              this.liveActivityTupleKey(entry.journeyId, entry.activityId, entry.token)
            );
            delete this.liveActivityTokenByKey[key];
          }
        }
      }
      if (cardKind === 'journey') {
        if (targetId) {
          removeMMKVKey(backgroundStorage, `commute_journey_id:${targetId}`);
          const remaining = (backgroundStorage.getString('commute_journey_id_stations') || '')
            .split(',')
            .filter((s) => Boolean(s) && s !== targetId);
          if (remaining.length === 0) {
            removeMMKVKey(backgroundStorage, 'commute_journey_id_stations');
          } else {
            backgroundStorage.set('commute_journey_id_stations', remaining.join(','));
          }
          if (backgroundStorage.getString('commute_journey_id_station') === targetId) {
            removeMMKVKey(backgroundStorage, 'commute_journey_id');
            removeMMKVKey(backgroundStorage, 'commute_journey_id_station');
          }
        } else {
          const tracked = (backgroundStorage.getString('commute_journey_id_stations') || '')
            .split(',')
            .filter(Boolean);
          for (const stId of tracked) {
            removeMMKVKey(backgroundStorage, `commute_journey_id:${stId}`);
          }
          removeMMKVKey(backgroundStorage, 'commute_journey_id_stations');
          removeMMKVKey(backgroundStorage, 'commute_journey_id');
          removeMMKVKey(backgroundStorage, 'commute_journey_id_station');
        }
      }
    }
  }

  static async isActive(): Promise<boolean> {
    if (Platform.OS !== 'ios') return false;
    const nativeModule = getLiveActivityModule();
    if (!nativeModule || typeof nativeModule.isActivityActive !== 'function') {
      return false;
    }
    try {
      return await nativeModule.isActivityActive();
    } catch (e) {
      console.error('[LiveActivityService] isActivityActive failed:', e);
      return false;
    }
  }

  static async hasDynamicIsland(): Promise<boolean> {
    if (Platform.OS !== 'ios') return false;
    const nativeModule = getLiveActivityModule();
    if (!nativeModule || typeof nativeModule.hasDynamicIsland !== 'function') {
      return false;
    }
    try {
      return await nativeModule.hasDynamicIsland();
    } catch {
      return false;
    }
  }

  static async getTimeSensitiveStatus(): Promise<'not_supported' | 'disabled' | 'enabled'> {
    if (Platform.OS !== 'ios') return 'not_supported';
    const nativeModule = getLiveActivityModule();
    if (!nativeModule || typeof nativeModule.getTimeSensitiveStatus !== 'function') {
      return 'not_supported';
    }
    try {
      return await nativeModule.getTimeSensitiveStatus();
    } catch {
      return 'not_supported';
    }
  }

  static async checkTimeSensitivePermission(): Promise<boolean> {
    if (Platform.OS !== 'ios') return false;
    const nativeModule = getLiveActivityModule();
    if (!nativeModule || typeof nativeModule.checkTimeSensitivePermission !== 'function') {
      return false;
    }
    try {
      return await nativeModule.checkTimeSensitivePermission();
    } catch {
      return false;
    }
  }

  static async requestTimeSensitivePermission(): Promise<boolean> {
    if (Platform.OS !== 'ios') return false;
    const nativeModule = getLiveActivityModule();
    if (!nativeModule || typeof nativeModule.requestTimeSensitivePermission !== 'function') {
      return false;
    }
    try {
      const granted = await nativeModule.requestTimeSensitivePermission();
      const status = await this.getTimeSensitiveStatus();
      getUserPreferencesStore()?.getState?.()?.setTimeSensitiveStatus(status);
      return granted;
    } catch {
      return false;
    }
  }

  static _setNativeModuleForTesting(mock: any) {
    testModuleOverride = mock;
  }

  static _resetThrottleForTesting(): void {
    for (const timer of Object.values(this.trailingFlushTimersByCard)) {
      clearTimeout(timer);
    }
    this.trailingFlushTimersByCard = {};
    this.lastUpdatePayloadHashByCard = {};
    this.lastUpdateTimeByCard = {};
    this.lastSentTierByLine = {};
    this.lastWidgetLinesSyncAt = 0;
    this.lastWidgetStatusesSyncAt = 0;
    this.lastSyncedWidgetLinesJson = '';
    this.cachedDeviceIdentity = null;
  }

  static _resetTokenListenersForTesting(): void {
    if (this.startupTokenRetryTimer) {
      clearTimeout(this.startupTokenRetryTimer);
      this.startupTokenRetryTimer = null;
    }
    this.flushTokenPromise = null;
    this.latestActivityByJourney = {};
    this.supersededActivityIdsByJourney = {};
    this.lastSyncedLiveActivityTuples.clear();
    this.liveActivityTokenByKey = {};
    this.activitySyncSeq = 0;
    for (const sub of this.tokenSubscriptions) {
      sub.remove();
    }
    this.tokenSubscriptions = [];
    this.appStateSubscription?.remove();
    this.appStateSubscription = null;
    this.clearGlobalAppStateSubscription();
  }

  /**
   * Tri-state/multi-state support check distinguishing Expo Go, unlinked bridge module, iOS capability, and iOS user setting.
   */
  static async getSupportStatus(): Promise<LiveActivitySupportStatus> {
    if (Platform.OS !== 'ios') return 'unsupported';
    if (isExpoGo) return 'expo_go';
    const module = getLiveActivityModule();
    if (!module) {
      return 'bridge_unlinked';
    }
    try {
      if (typeof module.activityAuthorizationInfo === 'function') {
        const info = await module.activityAuthorizationInfo();
        if (!info.supported) return 'unsupported';
        return info.enabled ? 'supported' : 'system_disabled';
      }
      if (typeof module.areActivitiesEnabled === 'function') {
        const enabled = await module.areActivitiesEnabled();
        return enabled ? 'supported' : 'system_disabled';
      }
      return 'bridge_unlinked';
    } catch {
      return 'bridge_unlinked';
    }
  }

  /**
   * Two-bit capability check: supported (iOS 16.1+) and enabled (user toggle in iOS Settings).
   */
  static async getActivityAuthorizationInfo(): Promise<{ supported: boolean; enabled: boolean }> {
    if (Platform.OS !== 'ios' || isExpoGo) {
      return { supported: false, enabled: false };
    }
    const module = getLiveActivityModule();
    if (!module) {
      return { supported: false, enabled: false };
    }
    try {
      if (typeof module.activityAuthorizationInfo === 'function') {
        return await module.activityAuthorizationInfo();
      }
      if (typeof module.areActivitiesEnabled === 'function') {
        const enabled = await module.areActivitiesEnabled();
        return { supported: true, enabled };
      }
      return { supported: false, enabled: false };
    } catch {
      return { supported: false, enabled: false };
    }
  }

  static async areActivitiesEnabled(): Promise<boolean> {
    const status = await this.getSupportStatus();
    return status === 'supported';
  }

  public static resetDisruptionDebounce(lineId?: string): void {
    if (lineId) {
      const { cleanLineId } = normaliseLineId(lineId);
      delete LiveActivityService.lastDisruptedAtByLine[cleanLineId];
    } else {
      LiveActivityService.lastDisruptedAtByLine = {};
    }
  }
}

export const flushPendingTokenSync = LiveActivityService.flushPendingTokenSync.bind(LiveActivityService);
export default LiveActivityService;

