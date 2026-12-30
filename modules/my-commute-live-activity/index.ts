import { Platform } from 'react-native';
import { requireOptionalNativeModule, EventEmitter } from 'expo-modules-core';

export type TimeSensitiveStatus = 'not_supported' | 'disabled' | 'enabled';

export interface EventSubscription {
  remove(): void;
}

const mockFallbackModule = {
  startCommuteActivity: async () => null,
  startGoodServiceActivity: async (_lineId: string, _lineName: string) => null,
  endGoodServiceActivities: async () => {},
  updateCommuteActivity: async () => {},
  endCommuteActivity: async () => {},
  isActivityActive: async () => false,
  syncWidgetCache: async () => {},
  hasDynamicIsland: async () => false,
  getTimeSensitiveStatus: async (): Promise<TimeSensitiveStatus> => 'not_supported',
  checkTimeSensitivePermission: async () => false,
  requestTimeSensitivePermission: async () => false,
  areActivitiesEnabled: async () => false,
  activityAuthorizationInfo: async () => ({ supported: false, enabled: false }),
  getManualShushDate: async () => null,
  setManualShushDate: async () => {},
  getAlertDeliveryMode: async (): Promise<'loud' | 'shush' | 'off' | null> => null,
  setAlertDeliveryMode: async (_mode: 'loud' | 'shush' | 'off') => {},
  getSelectedTrainEndpoint: async (): Promise<string | null> => null,
  registerNotificationCategories: async () => {},
  syncDeviceCredentials: async (_apiUrl: string, _userId: string, _apiKey: string) => {},
  getPushToStartToken: async () => null,
  getActiveLiveActivityTokens: async (): Promise<ActiveLiveActivityTokenEntry[]> => [],
  addListener: () => ({ remove: () => {} }),
  removeListeners: () => {},
};

// The native module is registered by ExpoModulesCore via expo-module.config.json.
const rawNativeModule =
  requireOptionalNativeModule('MyCommuteLiveActivityModule') ??
  requireOptionalNativeModule('MyCommuteLiveActivity');

const MyCommuteLiveActivityModule = rawNativeModule
  ? new Proxy(rawNativeModule, {
      get(target, prop, receiver) {
        const val = Reflect.get(target, prop, receiver);
        if (typeof val !== 'undefined') {
          return typeof val === 'function' ? val.bind(target) : val;
        }
        return (mockFallbackModule as any)[prop];
      },
    })
  : mockFallbackModule;

const emitter = new EventEmitter((rawNativeModule ?? mockFallbackModule) as any);

export type LiveActivitySignalState = 'ok' | 'no-signal' | 'meltdown';

/**
 * The exact contract the native Swift layer expects. It is a flattened,
 * display-ready projection of the Tier 2 cache — shaped by the RN layer
 * (Tier2CacheManager agent) BEFORE it reaches the bridge. The bridge does
 * NOT fetch, compute, or duplicate cache data. It only forwards + mirrors.
 */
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
  arrivals: {
    destinationName: string;
    timeToStationSeconds: number;
    via?: string;
    branch?: string;
  }[];
  statusSeverity?: 'good' | 'minor_delays' | 'severe_delays' | 'suspended';
  statusText: string;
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
  tunnelState?: 'normal' | 'held';
  progress?: number;
  segmentMaxDuration?: number;
  signalState: LiveActivitySignalState;
  phase?: 'approaching' | 'in_transit' | 'arrived';
  selectedEndpoint?: string;
  availableEndpoints?: string[];
  sessionStartTime?: number;
  currentStationName?: string;
  destinationStationName?: string;
  cardKind?: 'shush' | 'journey';
}

export interface MyCommuteLiveActivity {
  startCommuteActivity(payload: LiveActivityBridgePayload): Promise<string | null>;
  startGoodServiceActivity(lineId: string, lineName: string): Promise<string | null>;
  endGoodServiceActivities(): Promise<void>;
  updateCommuteActivity(payload: LiveActivityBridgePayload): Promise<void>;
  endCommuteActivity(cardKind?: 'journey' | 'shush' | 'preview', targetId?: string): Promise<void>;
  isActivityActive(): Promise<boolean>;
  syncWidgetCache(linesJson: string, statusesJson: string): Promise<void>;
  hasDynamicIsland(): Promise<boolean>;
  getTimeSensitiveStatus(): Promise<TimeSensitiveStatus>;
  checkTimeSensitivePermission(): Promise<boolean>;
  requestTimeSensitivePermission(): Promise<boolean>;
  areActivitiesEnabled(): Promise<boolean>;
  activityAuthorizationInfo(): Promise<{ supported: boolean; enabled: boolean }>;
  /** Shared App Group manual-shush key. Unix seconds, or null when unshushed. */
  getManualShushDate(): Promise<number | null>;
  setManualShushDate(epochSeconds: number | null): Promise<void>;
  /** Shared App Group alertDeliveryMode ('loud' | 'shush' | 'off') synced with Control Center. */
  getAlertDeliveryMode(): Promise<'loud' | 'shush' | 'off' | null>;
  setAlertDeliveryMode(mode: 'loud' | 'shush' | 'off'): Promise<void>;
  /** Endpoint tapped in the Lock Screen Live Activity via SwitchEndpointIntent. */
  getSelectedTrainEndpoint(): Promise<string | null>;
  /** Registers native UNNotificationCategory with UNNotificationActionIcon for REROUTE_ONLY. */
  registerNotificationCategories(): Promise<void>;
  /** Persists device identity into App Group UserDefaults for pre-RN Shush token uploads. */
  syncDeviceCredentials(apiUrl: string, userId: string, apiKey: string): Promise<void>;
  /** Bridge-cached Push-to-Start token (hex), or null when none has been emitted yet. */
  getPushToStartToken(): Promise<string | null>;
  /** Active Live Activity tokens currently observed by the native bridge. */
  getActiveLiveActivityTokens(): Promise<ActiveLiveActivityTokenEntry[]>;
}

export interface ActiveLiveActivityTokenEntry {
  activityId: string;
  journeyId: string;
  token: string;
}

export function addPushToStartListener(listener: (event: { token: string }) => void): EventSubscription {
  return (emitter as any).addListener('onPushToStartTokenUpdate', listener);
}

export function addLiveActivityPushTokenListener(
  listener: (event: { journeyId: string; token: string; activityId?: string }) => void
): EventSubscription {
  return (emitter as any).addListener('onLiveActivityPushTokenUpdate', listener);
}

export interface ActivityUpdateEvent {
  type?: string;
  activityId?: string;
  journeyId?: string;
  lineId?: string;
}

/**
 * Observes native Live Activity lifecycle events. `shush_superseded` fires when
 * the native bridge retired a duplicate Shush card for the same line. The JS
 * layer uses it to purge that card's queued push token and throttle state.
 */
export function addActivityUpdateListener(
  listener: (event: ActivityUpdateEvent) => void
): EventSubscription {
  return (emitter as any).addListener('onActivityUpdate', listener);
}

/**
 * Returns the Push-to-Start token most recently observed (and cached) by the
 * native bridge, recovering tokens emitted before JS listeners attached.
 * Resolves to null on any error or on non-iOS platforms.
 */
export async function getPushToStartToken(): Promise<string | null> {
  if (Platform.OS !== 'ios') return null;
  try {
    const mod = MyCommuteLiveActivityModule as unknown as {
      getPushToStartToken?: () => Promise<string | null>;
    };
    if (typeof mod.getPushToStartToken !== 'function') return null;
    return await mod.getPushToStartToken();
  } catch {
    return null;
  }
}

/**
 * Returns all currently active Live Activity push tokens observed by the native
 * bridge, recovering tokens emitted before JS listeners attached (e.g. Push-to-Start).
 * Resolves to [] on any error or on non-iOS platforms.
 */
export async function getActiveLiveActivityTokens(): Promise<ActiveLiveActivityTokenEntry[]> {
  if (Platform.OS !== 'ios') return [];
  try {
    const mod = MyCommuteLiveActivityModule as unknown as {
      getActiveLiveActivityTokens?: () => Promise<ActiveLiveActivityTokenEntry[]>;
    };
    if (typeof mod.getActiveLiveActivityTokens !== 'function') return [];
    const entries = await mod.getActiveLiveActivityTokens();
    return Array.isArray(entries) ? entries : [];
  } catch {
    return [];
  }
}

export default MyCommuteLiveActivityModule as MyCommuteLiveActivity;


