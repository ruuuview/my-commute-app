// store/userPreferencesStore.ts
import { create } from 'zustand';
import { persist, createJSONStorage, StateStorage } from 'zustand/middleware';
import { createMMKV } from 'react-native-mmkv';
import type { StatusLevel } from '../hooks/useWorstStatus';
import { resolveTflStopIdForStore } from '../utils/resolveTflStopId';
import { sanitiseStationName } from '../data/tflStations';
import { STORE_VERSION, runMigrations } from './migrations';

import { syncToWidget } from '../utils/widgetSync';
import { applyDismissal, dayKeyFor } from '../utils/intentPillPolicy';
import {
  getLondonWallClockMinutes,
  getLondonWeekday,
  manualShushLiftTimeMs,
  parseHHMM,
} from '../utils/londonTime';

// ── Hydration callback registry for cold-start syncs that need persisted state ──
// Declared before store creation: MMKV hydration is synchronous, so
// onRehydrateStorage can drain this array during the `persist` setup.
const hydrationReadyCbs: (() => void)[] = [];

// ── Watch-list sync (Push-to-Start) ─────────────────────────────────────
// The backend watches exactly the lines the user cares about: selectedLines
// ∪ (lines of every pinned station). Whenever that derived set can change
// (line toggled, station pinned/unpinned/reordered) we re-register the push
// token with the normalized line ids so the backend watch list never drifts.
export function deriveWatchedLineIds(state: {
  selectedLines?: string[];
  pinnedStations?: { lines?: string[] }[];
}): string[] {
  const ids = new Set<string>();
  for (const l of state.selectedLines ?? []) {
    const n = String(l ?? '').toLowerCase().trim();
    if (n) ids.add(n);
  }
  for (const s of state.pinnedStations ?? []) {
    for (const l of s.lines ?? []) {
      const n = String(l ?? '').toLowerCase().trim();
      if (n) ids.add(n);
    }
  }
  return [...ids].sort();
}

function syncWatchedLinesWithBackend(state: {
  selectedLines?: string[];
  pinnedStations?: { lines?: string[] }[];
}): void {
  try {
    // Lazy require: keeps expo-notifications out of this store's static import
    // graph (several pure-store tests import it without notification mocks).
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { syncPushTokenWithBackend } = require('../services/notificationRegistrationService');
    void Promise.resolve(syncPushTokenWithBackend(deriveWatchedLineIds(state))).catch(() => {
      // Registration failures are already logged inside the service; never
      // let a sync failure break a UI state update.
    });
  } catch {
    // Registration service unavailable (e.g. bare test environment) — skip.
  }
}

let storage: any = null;
let backgroundStorage: any = null;

try {
  storage = createMMKV();
  backgroundStorage = createMMKV({ id: 'background-storage' });
} catch {
  // SSR or test fallback
}

const memoryStore = new Map<string, string>();

const mmkvStorageAdapter: StateStorage = {
  setItem: (name, value) => {
    if (storage) {
      try {
        storage.set(name, value);
        return;
      } catch {
        // Fallback to memory
      }
    }
    memoryStore.set(name, value);
  },
  getItem: (name) => {
    if (storage) {
      try {
        const value = storage.getString(name);
        return value ?? null;
      } catch {
        // Fallback to memory
      }
    }
    return memoryStore.get(name) ?? null;
  },
  removeItem: (name) => {
    if (storage) {
      try {
        storage.remove(name);
        return;
      } catch {
        // Fallback to memory
      }
    }
    memoryStore.delete(name);
  },
};

export type TimeSensitiveStatus = 'not_supported' | 'disabled' | 'enabled';

// ---------------------------------------------------------------------------
// Manual shush (WORKER 3) — additive extension of the Shush Mode system above.
// No parallel shush state: this reuses ShushPreferences/ShushRuntimeState and
// adds one persisted timestamp + the first canonical evaluation of the
// smart/schedule/always activation preferences (previously stored but never
// evaluated).
// ---------------------------------------------------------------------------
// Manual shush (WORKER 3) — additive extension of the Shush Mode system above.
// No parallel shush state: this reuses ShushPreferences/ShushRuntimeState and
// adds one persisted timestamp + the first canonical evaluation of the
// smart/schedule/always activation preferences (previously stored but never
// evaluated). All lift boundaries and commute windows follow Europe/London.
// ---------------------------------------------------------------------------

export { parseHHMM, manualShushLiftTimeMs };

/** True when a manual shush recorded at the persisted ISO date is still in force at nowMs. */
export function isManualShushActiveAt(
  manualShushDate: string | null,
  alertWindowStart: string | null | undefined,
  nowMs: number,
): boolean {
  if (!manualShushDate) return false;
  const setMs = Date.parse(manualShushDate);
  if (!Number.isFinite(setMs) || setMs > nowMs) return false;
  return nowMs < manualShushLiftTimeMs(setMs, alertWindowStart);
}

/**
 * Writes the manual-shush state through to the shared App Group via the
 * native bridge, so the widget's ToggleShushIntent reads the same source of
 * truth (last-writer-wins). Guarded: a missing bridge is a silent no-op —
 * the in-app store remains authoritative and the widget simply won't
 * reflect in-app taps.
 */
function writeShushKeyToAppGroup(epochSeconds: number | null): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getManualShushBridge } = require('../utils/shushNativeBridge') as {
      getManualShushBridge?: () => {
        setManualShushDate?: (e: number | null) => Promise<unknown>;
      } | null;
    };
    const bridge = getManualShushBridge?.();
    if (bridge && typeof bridge.setManualShushDate === 'function') {
      void bridge.setManualShushDate(epochSeconds).catch(() => {
        // Native bridge hiccup — the store already holds the truth.
      });
    }
  } catch {
    // Bridge unavailable — ignore.
  }
}

/**
 * Canonical evaluation of the shushActivation preferences:
 * - 'always'   -> shushed all day.
 * - 'schedule' -> shushed while now falls inside a shushSchedule window on a
 *                  listed shushSchedule weekday.
 * - 'smart'    -> shushed during the shushSchedule windows (which default to
 *                  the commute peaks 07:30-09:30 / 17:00-19:00) on weekdays
 *                  (Mon-Fri).
 * Evaluated strictly in Europe/London wall-clock time, independent of device tz.
 * Pure. Exported for unit tests.
 */
export function evaluateShushActivationAt(prefs: ShushPreferences, nowMs: number): boolean {
  const activation = prefs?.shushActivation ?? 'smart';
  if (activation === 'always') return true;
  const now = new Date(nowMs);
  const nowMin = getLondonWallClockMinutes(now);
  const weekday = getLondonWeekday(now); // 0=Sun..6=Sat strictly in Europe/London
  const schedule = prefs?.shushSchedule;
  const windows = Array.isArray(schedule?.windows) ? schedule!.windows : [];
  const inWindow = windows.some((w) => {
    const s = parseHHMM(w?.start);
    const e = parseHHMM(w?.end);
    if (s == null || e == null) return false;
    if (s <= e) return nowMin >= s && nowMin < e;
    return nowMin >= s || nowMin < e; // overnight window
  });
  if (activation === 'schedule') {
    const weekdays = Array.isArray(schedule?.weekdays) ? schedule!.weekdays : [];
    return weekdays.includes(weekday) && inWindow;
  }
  // 'smart': commute-window heuristic on weekdays (Mon-Fri).
  return weekday >= 1 && weekday <= 5 && inWindow;
}

export interface ShushPreferences {
  alertDeliveryMode: 'loud' | 'shush' | 'off';
  shushActivation: 'smart' | 'schedule' | 'always';
  shushSchedule: {
    weekdays: number[];
    windows: { start: string; end: string }[]; // DateComponents, no TZ
  };
  timeSensitiveGranted: boolean;
  timeSensitiveStatus: TimeSensitiveStatus;
  hasCompletedShushOnboarding: boolean;
}

export interface ShushRuntimeState {
  currentState: 'inactive' | 'activeSilent' | 'activeEscalated' | 'tunnelHold' | 'queuedEscalation';
  currentTier: 0 | 1 | 2 | 3;
  lastServerUpdate: number;
  lastKnownETA: number;
  activeJourneyId: string | null;
}

export interface DeviceCapabilities {
  hasDynamicIsland: boolean;
  iosVersion: string;
  supportsPushToStart: boolean;
}

export interface UserPreferencesState {
  schemaVersion: number;
  hasCompletedOnboarding: boolean;
  onboardingStep: 0 | 1 | 2 | 3; // 0=lines, 1=stations, 2=tfl-registration, 3=done
  selectedLines: string[];
  pinnedStations: { id: string; name: string; lines: string[]; zone: number; role: 'home' | 'work' | 'other' }[];
  notificationsGranted: boolean;
  calendarGranted: boolean;
  locationGranted: boolean;
  tflRegistered: boolean; // TfL account registered (12mo history) vs unregistered (7-day only)
  entitlementActive: boolean;
  trialStartDate: string | null;
  lastKnownStatus: StatusLevel;
  lastKnownData: any[];
  _hasHydrated: boolean;
  sessionCount: number;
  completedJourneys: number;
  firstOpenTimestamp: number | null;
  labelsConfirmed: boolean;
  hasSeenConfirmationCard: boolean;
  arrivalNotificationsEnabled: boolean;
  arrivalSnoozeExpiry: number | null; // UTC epoch
  lastPreboardedDirection: string | null; // Priority 1 pre-board (NOT confirmed) — set by directionNotification
  // Radar v2 tri-state account status. Source of truth for Refund Radar UI;
  // legacy `tflRegistered` boolean is kept in lockstep (see setTflAccountStatus).
  tflAccountStatus: 'REGISTERED_28_DAY' | 'UNREGISTERED_7_DAY' | 'NOT_SET';
  // Optimistic local mirror: claimId(string) -> locally-marked-filed epoch ms.
  // Written instantly on "file" tap (offline-safe); pruned once server confirms.
  submittedClaims: Record<string, number>;
  // Claim IDs hidden via optimistic offline dismissal (MMKV-persisted).
  dismissedClaims: string[];
  // Alert hours (allowed window semantics) + severe bypass policy
  alertHoursMode: 'custom' | '24h';
  alertWindowStart: string; // HH:MM format (default: '00:00')
  alertWindowEnd: string;   // HH:MM format (default: '23:59')
  severeBypassAlertHours: boolean; // default: true
  lastHandledColdBootNotificationId: string | null;
  setLastHandledColdBootNotificationId: (id: string) => void;
  // Shush Mode states
  shushPreferences: ShushPreferences;
  shushRuntimeState: ShushRuntimeState;
  deviceCapabilities: DeviceCapabilities;
  setAlertDeliveryMode: (mode: 'loud' | 'shush' | 'off') => void;
  setShushActivation: (activation: 'smart' | 'schedule' | 'always') => void;
  setShushSchedule: (schedule: ShushPreferences['shushSchedule']) => void;
  setTimeSensitiveGranted: (granted: boolean) => void;
  setTimeSensitiveStatus: (status: TimeSensitiveStatus) => void;
  setHasCompletedShushOnboarding: (completed: boolean) => void;
  updateShushRuntimeState: (patch: Partial<ShushRuntimeState>) => void;
  setDeviceCapabilities: (caps: Partial<DeviceCapabilities>) => void;
  // Manual shush (WORKER 3, additive). manualShushDate is the ISO timestamp of
  // when "Shush today" was tapped; the lift rule (next alertWindowStart after
  // the set moment, else next midnight) is computed from it — no timers.
  manualShushDate: string | null;
  setManualShushToday: () => void;
  clearManualShush: () => void;
  // Per-line Silence Today: lineId -> YYYY-MM-DD
  silencedLinesToday: Record<string, string>;
  silenceLineToday: (lineId: string) => void;
  isLineSilencedToday: (lineId: string) => boolean;
  unsilenceLineToday: (lineId: string) => void;
  /** True when manual shush is active OR the smart/schedule/always evaluation says shushed. */
  isShushActiveForToday: () => boolean;
  // Assumption reveal (one-shot): the pin-order fallback (first pinned =
  // home, second = work) is surfaced once as a setup pill so the user can
  // see and correct the silent default. Persisted so it retires forever.
  assumptionRevealed: boolean;
  setAssumptionRevealed: (v: boolean) => void;
  // Shush pill once-per-day bookkeeping: local day key of the last day the
  // pill was actually shown. Written by the pill renderer via
  // recordShushPillShown(); read by utils/shushPillPolicy.ts.
  shushPillLastShownDay: string | null;
  recordShushPillShown: () => void;
  setAlertHoursMode: (mode: 'custom' | '24h') => void;
  setAlertHours: (start: string, end: string) => void;
  setSevereBypassAlertHours: (bypass: boolean) => void;
  setHasHydrated: (state: boolean) => void;
  setCalendarGranted: (granted: boolean) => void;
  setNotificationsGranted: (granted: boolean) => void;
  setLocationGranted: (granted: boolean) => void;
  setEntitlementActive: (active: boolean) => void;
  setTflRegistered: (registered: boolean) => void;
  completeOnboarding: () => void;
  toggleLine: (id: string) => void;
  pinStation: (station: { id: string; name: string; lines: string[]; zone: number }, role: 'home' | 'work' | 'other') => void;
  unpinStation: (id: string) => void;
  reorderLines: (order: string[]) => void;
  reorderStations: (order: { id: string; name: string; lines: string[]; zone: number; role: 'home' | 'work' | 'other' }[]) => void;
  resetOnboarding: () => void;
  recentSearches: string[];
  addRecentSearch: (stationId: string) => void;
  clearRecentSearches: () => void;
  setLastKnown: (status: StatusLevel, data: any[]) => void;
  stationFilterToggles: Record<string, boolean>;
  toggleStationFilter: (stationId: string) => void;
  hapticsEnabled: boolean;
  lineNotificationToggles: Record<string, boolean>;
  stationNotificationToggles: Record<string, boolean>;
  setHapticsEnabled: (enabled: boolean) => void;
  toggleLineNotification: (lineId: string) => void;
  toggleStationNotification: (stationId: string) => void;
  confirmLabels: () => void;
  dismissConfirmationCard: () => void;
  setStationRole: (stationId: string, role: 'home' | 'work' | 'other') => void;
  setArrivalNotificationsEnabled: (enabled: boolean) => void;
  setArrivalSnoozeExpiry: (expiry: number | null) => void;
  setTflAccountStatus: (status: 'REGISTERED_28_DAY' | 'UNREGISTERED_7_DAY' | 'NOT_SET') => void;
  markClaimSubmittedLocally: (claimId: number | string, filedAtMs?: number) => void;
  dismissClaimLocally: (claimId: number | string) => void;
  simulatedClaimActive: boolean;
  setSimulatedClaimActive: (active: boolean) => void;
  /** FORGETS the given ids from optimistic mirrors (server confirmed or claim gone). */
  pruneLocalClaimRecords: (idsToForget: (number | string)[]) => void;
  // Primer pill presentation counter & escalating backoff (max 3 lifetime dismissals)
  primerPillPresentationCount: number;
  primerPillLastDismissedAt: number | null;
  primerLastShown: { key: string; at: number } | null;
  primerDismissalSessionCount: number | null;
  incrementPrimerPillPresentationCount: () => void;
  recordPrimerPillDismissal: () => void;
  recordPrimerShown: (key: string, at?: number) => void;
  clearPrimerShown: () => void;
  // Intent pill dismiss-learning (Phase 3). Persisted so learning survives
  // restarts. Rules live in utils/intentPillPolicy.ts.
  intentPillDismissals: number[]; // epoch ms of shown-but-untapped intent pills
  intentPillSuppressedUntil: number | null; // epoch ms; null = not suppressed
  intentPillLastFired: { morning: string | null; evening: string | null }; // local YYYY-MM-DD day keys
  recordIntentPillDismissal: () => void;
  recordIntentPillFired: (window: 'morning' | 'evening', dayKey: string) => void;
  clearIntentPillLearning: () => void;
}

const initialState: Omit<UserPreferencesState, 'setHasHydrated' | 'setCalendarGranted' | 'setNotificationsGranted' | 'setLocationGranted' | 'setEntitlementActive' | 'setLastHandledColdBootNotificationId' | 'completeOnboarding' | 'toggleLine' | 'pinStation' | 'unpinStation' | 'reorderLines' | 'reorderStations' | 'resetOnboarding' | 'setLastKnown' | 'addRecentSearch' | 'clearRecentSearches' | 'toggleStationFilter' | 'setHapticsEnabled' | 'toggleLineNotification' | 'toggleStationNotification' | 'confirmLabels' | 'dismissConfirmationCard' | 'setStationRole' | 'setArrivalNotificationsEnabled' | 'setArrivalSnoozeExpiry' | 'setTflRegistered' | 'setTflAccountStatus' | 'markClaimSubmittedLocally' | 'dismissClaimLocally' | 'pruneLocalClaimRecords' | 'setSimulatedClaimActive' | 'setAlertHoursMode' | 'setAlertHours' | 'setSevereBypassAlertHours' | 'setAlertDeliveryMode' | 'setShushActivation' | 'setShushSchedule' | 'setTimeSensitiveGranted' | 'setTimeSensitiveStatus' | 'setHasCompletedShushOnboarding' | 'updateShushRuntimeState' | 'setDeviceCapabilities' | 'recordIntentPillDismissal' | 'recordIntentPillFired' | 'clearIntentPillLearning' | 'setManualShushToday' | 'clearManualShush' | 'silenceLineToday' | 'isLineSilencedToday' | 'unsilenceLineToday' | 'isShushActiveForToday' | 'recordShushPillShown' | 'setAssumptionRevealed' | 'incrementPrimerPillPresentationCount' | 'recordPrimerPillDismissal' | 'recordPrimerShown' | 'clearPrimerShown'> = {
  schemaVersion: 0,
  hasCompletedOnboarding: false,
  onboardingStep: 0,
  selectedLines: [],
  pinnedStations: [],
  notificationsGranted: false,
  calendarGranted: false,
  locationGranted: false,
  tflRegistered: false,
  entitlementActive: false,
  trialStartDate: null,
  lastKnownStatus: 'unknown',
  lastKnownData: [],
  _hasHydrated: false,
  sessionCount: 0,
  completedJourneys: 0,
  firstOpenTimestamp: null,
  labelsConfirmed: false,
  hasSeenConfirmationCard: false,
  arrivalNotificationsEnabled: true,
  arrivalSnoozeExpiry: null,
  lastPreboardedDirection: null,
  tflAccountStatus: 'NOT_SET',
  submittedClaims: {},
  dismissedClaims: [],
  alertHoursMode: '24h',
  alertWindowStart: '00:00',
  alertWindowEnd: '23:59',
  severeBypassAlertHours: true,
  lastHandledColdBootNotificationId: null,
  simulatedClaimActive: false,
  manualShushDate: null,
  silencedLinesToday: {},
  assumptionRevealed: false,
  shushPillLastShownDay: null,
  primerPillPresentationCount: 0,
  primerPillLastDismissedAt: null,
  primerLastShown: null,
  primerDismissalSessionCount: null,
  recentSearches: [],
  intentPillDismissals: [],
  intentPillSuppressedUntil: null,
  intentPillLastFired: { morning: null, evening: null },
  stationFilterToggles: {},
  hapticsEnabled: true,
  lineNotificationToggles: {},
  stationNotificationToggles: {},
  shushPreferences: {
    alertDeliveryMode: 'shush',
    shushActivation: 'smart',
    shushSchedule: {
      weekdays: [1, 2, 3, 4, 5],
      windows: [{ start: '07:30', end: '09:30' }, { start: '17:00', end: '19:00' }],
    },
    timeSensitiveGranted: false,
    timeSensitiveStatus: 'not_supported',
    hasCompletedShushOnboarding: false,
  },
  shushRuntimeState: {
    currentState: 'inactive',
    currentTier: 0,
    lastServerUpdate: 0,
    lastKnownETA: 0,
    activeJourneyId: null,
  },
  deviceCapabilities: {
    hasDynamicIsland: false,
    iosVersion: '17.2',
    supportsPushToStart: true,
  },
};

const validateStationZoneCache = (state: UserPreferencesState): boolean => {
  const pinnedStations = state.pinnedStations;
  if (!Array.isArray(pinnedStations)) {
    state.pinnedStations = [];
    return false;
  }

  // IDs that should never appear in pinned stations.
  // HUBKGX was removed because the correct King's Cross Hub ID path goes through
  // SLUG_TO_HUB → 940GZZLUKSX (the station's NaPTAN stop point), not via HUBKGX.
  // Keeping HUBKGX here would silently unpin any station that somehow has that ID.
  const EXCLUDED_IDS = new Set(['kings-cross-intl', 'st-pancras-international']);
  const cleanedStations = pinnedStations.filter((station): station is UserPreferencesState['pinnedStations'][number] =>
    !!station &&
    typeof station.id === 'string' &&
    typeof station.name === 'string' &&
    Array.isArray(station.lines) &&
    typeof station.zone === 'number' &&
    !EXCLUDED_IDS.has(station.id)
  );

  const changed = cleanedStations.length !== pinnedStations.length;
  state.pinnedStations = cleanedStations;
  return changed;
};

export const useUserPreferencesStore = create<UserPreferencesState>()(
  persist(
    (set, get) => ({
      ...initialState,
      addRecentSearch: (stationId: string) => {
        set(state => {
          const resolvedId = resolveTflStopIdForStore(stationId);
          const list = state.recentSearches || [];
          if (list.includes(resolvedId)) return state;
          const current = [resolvedId, ...list].slice(0, 10);
          return { recentSearches: current };
        });
      },
      clearRecentSearches: () => {
        set({ recentSearches: [] });
      },
      setLastKnown: (status, data) => set({ lastKnownStatus: status, lastKnownData: data }),
      setHasHydrated: (state) => set({ _hasHydrated: state }),
      setCalendarGranted: (granted) => set({ calendarGranted: granted }),
      setNotificationsGranted: (granted) => set({ notificationsGranted: granted }),
      setLocationGranted: (granted) => set({ locationGranted: granted }),
      setEntitlementActive: (active) => set({ entitlementActive: active }),
      setLastHandledColdBootNotificationId: (id: string) => set({ lastHandledColdBootNotificationId: id }),
      setTflRegistered: (registered) => {
        // NOTE — Day 23 copy branching (see master plan REFUND RADAR section):
        // This flag is the branch key for the Day 23 notification copy bank.
        // Registered users (tflRegistered === true) must receive the DEADLINE-URGENCY
        // variant ("your £X turns into £0.00 this week...") because they have up to
        // 12 months of claimable history and the deadline is real for them.
        // Unregistered users (tflRegistered === false) must NEVER receive deadline urgency
        // for a journey they cannot access — they get the "register now so the next one
        // doesn't vanish too" variant instead. The notification copy logic (not built here)
        // reads this flag from the store before selecting the template. Do not show urgency
        // to unregistered users.
        set((state) => ({
          tflRegistered: registered,
          tflAccountStatus: registered
            ? ('REGISTERED_28_DAY' as const)
            : state.tflAccountStatus === 'REGISTERED_28_DAY'
              ? ('UNREGISTERED_7_DAY' as const)
              : state.tflAccountStatus,
        }));
      },
      completeOnboarding: () => set({ hasCompletedOnboarding: true, onboardingStep: 3 }),
      resetOnboarding: () => {
        set({
          hasCompletedOnboarding: false,
          onboardingStep: 0,
          selectedLines: [],
          pinnedStations: [],
          primerPillPresentationCount: 0,
          primerPillLastDismissedAt: null,
          primerLastShown: null,
          primerDismissalSessionCount: null,
        });
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy to avoid a store import cycle
          const { usePillStore } = require('./pillStore');
          usePillStore.getState().clearPill();
          usePillStore.setState({ primerLastShown: null });
          // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy to avoid a store import cycle
          const { resetPrimerSession } = require('../hooks/usePrimerPill');
          resetPrimerSession();
        } catch {
          // pillStore or usePrimerPill unavailable in isolated environments
        }
      },
      toggleLine: (id: string) => {
        set(state => {
          const lines = [...state.selectedLines];
          const includes = lines.includes(id);
          if (includes) {
            lines.splice(lines.indexOf(id), 1);
          } else {
            lines.push(id);
          }
          void syncToWidget(lines);
          return { selectedLines: lines };
        });
        syncWatchedLinesWithBackend(get());
      },
      pinStation: (station: { id: string; name: string; lines: string[]; zone: number }, role: 'home' | 'work' | 'other') => {
        set(state => {
          const stations = [...state.pinnedStations];
          const resolvedId = resolveTflStopIdForStore(station.id);
          const cleanName = sanitiseStationName(station.name);
          console.log('[pinStore] id:', station.id, '→ resolved:', resolvedId, '| name:', station.name);
          if (stations.some(s => s.id === resolvedId || resolveTflStopIdForStore(s.id) === resolvedId || sanitiseStationName(s.name) === cleanName)) {
            return state;
          }
          stations.push({ ...station, id: resolvedId, role });
          return { pinnedStations: stations };
        });
        syncWatchedLinesWithBackend(get());
      },
      unpinStation: (id: string) => {
        set(state => {
          const stations = [...state.pinnedStations];
          const resolvedId = resolveTflStopIdForStore(id);
          const index = stations.findIndex(s => s.id === id || resolveTflStopIdForStore(s.id) === resolvedId);
          if (index !== -1) {
            stations.splice(index, 1);
            return { pinnedStations: stations };
          }
          return state;
        });
        syncWatchedLinesWithBackend(get());
      },
      reorderLines: (order: string[]) => {
        void syncToWidget(order);
        set({ selectedLines: order });
        syncWatchedLinesWithBackend(get());
      },
      reorderStations: (order: { id: string; name: string; lines: string[]; zone: number; role: 'home' | 'work' | 'other' }[]) => {
        set({ pinnedStations: order });
        syncWatchedLinesWithBackend(get());
      },
      toggleStationFilter: (stationId: string) => {
        set(state => {
          const current = { ...(state.stationFilterToggles || {}) };
          current[stationId] = !current[stationId];
          return { stationFilterToggles: current };
        });
      },
      setHapticsEnabled: (enabled) => set({ hapticsEnabled: enabled }),
      toggleLineNotification: (lineId: string) => {
        set(state => {
          const current = { ...(state.lineNotificationToggles || {}) };
          const isEnabled = current[lineId] !== false;
          current[lineId] = !isEnabled;
          
          backgroundStorage.set('notification-toggles', JSON.stringify({
            lines: current,
            stations: state.stationNotificationToggles || {}
          }));

          return { lineNotificationToggles: current };
        });
      },
      toggleStationNotification: (stationId: string) => {
        set(state => {
          const current = { ...(state.stationNotificationToggles || {}) };
          const isEnabled = current[stationId] !== false;
          current[stationId] = !isEnabled;

          backgroundStorage.set('notification-toggles', JSON.stringify({
            lines: state.lineNotificationToggles || {},
            stations: current
          }));

          return { stationNotificationToggles: current };
        });
      },
      confirmLabels: () => set({ labelsConfirmed: true, hasSeenConfirmationCard: true }),
      dismissConfirmationCard: () => set({ hasSeenConfirmationCard: true }),
      setStationRole: (stationId, role) => {
        set(state => {
          // If setting to 'home' or 'work', clear existing station with that role
          let updated = [...state.pinnedStations];
          if (role === 'home' || role === 'work') {
            updated = updated.map(s => s.id === stationId ? { ...s, role } : { ...s, role: s.role === role ? 'other' as const : s.role });
          } else {
            updated = updated.map(s => s.id === stationId ? { ...s, role } : s);
          }
          return { pinnedStations: updated };
        });
      },
      setArrivalNotificationsEnabled: (enabled) => set({ arrivalNotificationsEnabled: enabled }),
      setArrivalSnoozeExpiry: (expiry) => set({ arrivalSnoozeExpiry: expiry }),
      // Intent pill dismiss-learning (Phase 3). Pure policy in
      // utils/intentPillPolicy.ts; these are just the persisted writers.
      recordIntentPillDismissal: () =>
        set((state) => {
          const { dismissals, suppressedUntil } = applyDismissal(
            state.intentPillDismissals ?? [],
            state.intentPillSuppressedUntil ?? null,
            Date.now(),
          );
          return { intentPillDismissals: dismissals, intentPillSuppressedUntil: suppressedUntil };
        }),
      recordIntentPillFired: (window, dayKey) =>
        set((state) => ({
          intentPillLastFired: { ...state.intentPillLastFired, [window]: dayKey },
        })),
      clearIntentPillLearning: () =>
        set({ intentPillDismissals: [], intentPillSuppressedUntil: null }),
      incrementPrimerPillPresentationCount: () =>
        set((state) => ({ primerPillPresentationCount: (state.primerPillPresentationCount || 0) + 1 })),
      recordPrimerPillDismissal: () =>
        set((state) => ({
          primerPillPresentationCount: (state.primerPillPresentationCount || 0) + 1,
          primerPillLastDismissedAt: Date.now(),
          primerDismissalSessionCount: state.sessionCount ?? 0,
        })),
      recordPrimerShown: (key: string, at?: number) =>
        set({ primerLastShown: { key, at: at ?? Date.now() } }),
      clearPrimerShown: () => set({ primerLastShown: null }),
      setTflAccountStatus: (status) => {
        // Single writer for the Radar v2 tri-state; the legacy boolean stays
        // in lockstep so every existing boolean consumer keeps working.
        set({ tflAccountStatus: status, tflRegistered: status === 'REGISTERED_28_DAY' });
      },
      markClaimSubmittedLocally: (claimId, filedAtMs) => {
        set((state) => ({
          submittedClaims: {
            ...(state.submittedClaims || {}),
            [String(claimId)]: filedAtMs ?? Date.now(),
          },
        }));
      },
      dismissClaimLocally: (claimId) => {
        set((state) => {
          const key = String(claimId);
          if ((state.dismissedClaims || []).includes(key)) return state;
          return { dismissedClaims: [...(state.dismissedClaims || []), key] };
        });
      },
      // FORGET the given claim ids from the optimistic local mirrors.
      // Called after each server sync with (a) ids whose claims the server now
      // reports as filed/received (local mirror obsolete) and (b) ids that
      // vanished from the server (expired/purged). Never called with ids that
      // are merely hidden — dismissedClaims persist until the claim itself is
      // gone or resolved, so a dismissed claim cannot silently resurrect.
      pruneLocalClaimRecords: (idsToForget) => {
        set((state) => {
          const forget = new Set(idsToForget.map(String));
          const submittedEntries = Object.entries(state.submittedClaims || {});
          const dismissedBefore = (state.dismissedClaims || []).length;
          const submitted = Object.fromEntries(
            submittedEntries.filter(([id]) => !forget.has(id))
          );
          const dismissed = (state.dismissedClaims || []).filter((id) => !forget.has(id));
          if (
            Object.keys(submitted).length === submittedEntries.length &&
            dismissed.length === dismissedBefore
          ) {
            return state;
          }
          return { submittedClaims: submitted, dismissedClaims: dismissed };
        });
      },
      setSimulatedClaimActive: (active) => set({ simulatedClaimActive: active }),
      setAlertHoursMode: (mode: 'custom' | '24h') => set({ alertHoursMode: mode }),
      setAlertHours: (start: string, end: string) => set({ alertWindowStart: start, alertWindowEnd: end }),
      setSevereBypassAlertHours: (bypass: boolean) => set({ severeBypassAlertHours: bypass }),
      setAlertDeliveryMode: (mode) => {
        set((state) => ({ shushPreferences: { ...state.shushPreferences, alertDeliveryMode: mode } }));
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const mod = require('../modules/my-commute-live-activity').default;
          if (typeof mod?.setAlertDeliveryMode === 'function') {
            void mod.setAlertDeliveryMode(mode).catch(() => {});
          }
        } catch {
          // Non-fatal in pure unit tests without native bridge.
        }
      },
      setShushActivation: (activation) => set((state) => ({ shushPreferences: { ...state.shushPreferences, shushActivation: activation } })),
      setShushSchedule: (schedule) => set((state) => ({ shushPreferences: { ...state.shushPreferences, shushSchedule: schedule } })),
      setTimeSensitiveGranted: (granted) =>
        set((state) => ({
          shushPreferences: {
            ...state.shushPreferences,
            timeSensitiveGranted: granted,
            timeSensitiveStatus: granted ? 'enabled' : state.shushPreferences.timeSensitiveStatus,
          },
        })),
      setTimeSensitiveStatus: (status) =>
        set((state) => ({
          shushPreferences: {
            ...state.shushPreferences,
            timeSensitiveStatus: status,
            timeSensitiveGranted: status === 'enabled',
          },
        })),
      setHasCompletedShushOnboarding: (completed) => set((state) => ({ shushPreferences: { ...state.shushPreferences, hasCompletedShushOnboarding: completed } })),
      updateShushRuntimeState: (patch) => set((state) => ({ shushRuntimeState: { ...state.shushRuntimeState, ...patch } })),
      setDeviceCapabilities: (caps) => set((state) => ({ deviceCapabilities: { ...state.deviceCapabilities, ...caps } })),
      // Manual shush (WORKER 3). Records the exact set moment as an ISO
      // timestamp; isShushActiveForToday() derives the lift boundary from it.
      // Also mirrors to the App Group so the widget toggle stays in sync
      // (last-writer-wins with the widget intent).
      setManualShushToday: () => {
        set({ manualShushDate: new Date().toISOString() });
        writeShushKeyToAppGroup(Date.now() / 1000);
      },
      clearManualShush: () => {
        set({ manualShushDate: null });
        writeShushKeyToAppGroup(null);
      },
      silenceLineToday: (lineId: string) => {
        if (!lineId) return;
        const normalized = lineId.toLowerCase().trim();
        const todayKey = dayKeyFor(new Date());
        set((state) => ({
          silencedLinesToday: {
            ...(state.silencedLinesToday || {}),
            [normalized]: todayKey,
          },
        }));
      },
      isLineSilencedToday: (lineId: string) => {
        if (!lineId) return false;
        const normalized = lineId.toLowerCase().trim();
        const state = get();
        const storedDate = state.silencedLinesToday?.[normalized];
        if (!storedDate) return false;
        return storedDate === dayKeyFor(new Date());
      },
      unsilenceLineToday: (lineId: string) => {
        if (!lineId) return;
        const normalized = lineId.toLowerCase().trim();
        set((state) => {
          const copy = { ...(state.silencedLinesToday || {}) };
          delete copy[normalized];
          return { silencedLinesToday: copy };
        });
      },
      isShushActiveForToday: () => {
        const state = get();
        const prefs = state.shushPreferences;
        // 'off' subsumes shush: alert delivery is fully suppressed.
        if (prefs?.alertDeliveryMode === 'off') return true;
        const nowMs = Date.now();
        if (isManualShushActiveAt(state.manualShushDate, state.alertWindowStart, nowMs)) return true;
        return evaluateShushActivationAt(prefs, nowMs);
      },
      recordShushPillShown: () => set({ shushPillLastShownDay: dayKeyFor(new Date()) }),
      // Assumption reveal: one-shot by design — the pill UI calls this on
      // dismiss and the sheet host calls it on close. Persisted, so the
      // reveal retires forever once seen.
      setAssumptionRevealed: (v: boolean) => set({ assumptionRevealed: v }),
    }),
    {
      name: 'user-preferences',
      version: STORE_VERSION,
      migrate: (persistedState, version) => runMigrations(persistedState, version, STORE_VERSION),
      storage: createJSONStorage(() => mmkvStorageAdapter),
      partialize: (state) => {
        const { _hasHydrated, setHasHydrated, setCalendarGranted, setNotificationsGranted, setLocationGranted, setEntitlementActive, setLastHandledColdBootNotificationId, toggleStationFilter, setHapticsEnabled, toggleLineNotification, toggleStationNotification, confirmLabels, dismissConfirmationCard, setStationRole, setArrivalNotificationsEnabled, setArrivalSnoozeExpiry, setTflAccountStatus, markClaimSubmittedLocally, dismissClaimLocally, pruneLocalClaimRecords, setAlertHoursMode, setAlertHours, setSevereBypassAlertHours, recordIntentPillDismissal, recordIntentPillFired, clearIntentPillLearning, setManualShushToday, clearManualShush, silenceLineToday, isLineSilencedToday, unsilenceLineToday, isShushActiveForToday, recordShushPillShown, recordPrimerShown, clearPrimerShown, ...persisted } = state;
        return persisted;
      },
      onRehydrateStorage: () => (state) => {
        try {
          if (state) {
            const hasChanged = validateStationZoneCache(state);
            if (hasChanged) {
              setTimeout(() => {
                useUserPreferencesStore.setState({ pinnedStations: state.pinnedStations });
              }, 0);
            }
            // Radar v2 backfill: legacy installs persist only the boolean.
            // Derive the tri-state once so the new UI branches correctly.
            if (state.tflAccountStatus === 'NOT_SET' && state.tflRegistered) {
              setTimeout(() => {
                useUserPreferencesStore.setState({ tflAccountStatus: 'REGISTERED_28_DAY' });
              }, 0);
            }
            // Backfill alertHoursMode for existing stores
            if (!state.alertHoursMode) {
              const inferredMode = (state.alertWindowStart === '00:00' && state.alertWindowEnd === '23:59') ? '24h' : 'custom';
              setTimeout(() => {
                useUserPreferencesStore.setState({ alertHoursMode: inferredMode });
              }, 0);
            }
          }
        } catch (e) {
          console.error("Hydration validation failed:", e);
        } finally {
          if (state) {
            state.setHasHydrated(true);
            const cbs = hydrationReadyCbs.splice(0, hydrationReadyCbs.length);
            cbs.forEach((cb) => cb());
            void syncToWidget(state.selectedLines);
          } else {
            setTimeout(() => {
              useUserPreferencesStore.setState({ _hasHydrated: true });
              // Fresh installs have no persisted state, but callbacks queued
              // before hydration must still drain exactly like the state branch.
              const cbs = hydrationReadyCbs.splice(0, hydrationReadyCbs.length);
              cbs.forEach((cb) => cb());
              const curr = useUserPreferencesStore.getState().selectedLines;
              if (curr) void syncToWidget(curr);
            }, 0);
          }
        }
      },
    }
  )
);

/** Run `cb` once the store has hydrated, or immediately if already hydrated. */
export function onFinishHydration(cb: () => void): void {
  if (useUserPreferencesStore.getState()._hasHydrated) {
    cb();
  } else {
    hydrationReadyCbs.push(cb);
  }
}

let prevSelectedLines: string[] = [];
useUserPreferencesStore.subscribe((state) => {
  if (state.selectedLines && state.selectedLines !== prevSelectedLines) {
    prevSelectedLines = state.selectedLines;
    void syncToWidget(state.selectedLines);
  }
});
