// store/permissionOrchestrator.ts
// THE permission state machine (locked by AGENTS.md §0).
// THE ONE RULE: nothing in the app calls Location.requestForegroundPermissionsAsync(),
// requestBackgroundPermissionsAsync(), Calendar.requestCalendarPermissionsAsync() or
// Notifications.requestPermissionsAsync() directly. Everything routes through
// requestPermission(key, trigger).
//
// Locked by the remediation plan Phase 4 (#1, #2, #12, #13):
//  - NO session-count triggers (that was the bug — removed).
//  - Post-onboarding asks are feature-triggered only.
//  - Never two permission dialogs in the same session (in-flight guard).
//  - Custom primer screen FIRST, OS dialog only if the user proceeds.
//  - Always-location: onboarding asks While-Using only; the Always upgrade
//    primer fires ONLY after the first real Tier 1 geofence hit, 7-day
//    cooldown after decline, max 2 lifetime re-asks, then silent degrade
//    to While-Using mode + settings nudge (non-dialog).
//  - Calendar: removed from the ask-flow (feature dormant — no activation
//    point exists). Kept in the state machine with its primer copy ready
//    for when the named feature activates.

import { create } from 'zustand';
import { persist, createJSONStorage, StateStorage } from 'zustand/middleware';
import { createMMKV } from 'react-native-mmkv';
import { Alert, AppState, Linking } from 'react-native';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import { track } from '../services/analyticsService';
import { useUserPreferencesStore } from './userPreferencesStore';

const storage = createMMKV({ id: 'permission-orchestrator' });

const mmkvStorageAdapter: StateStorage = {
  setItem: (name, value) => {
    storage.set(name, value);
  },
  getItem: (name) => {
    const value = storage.getString(name);
    return value ?? null;
  },
  removeItem: (name) => {
    storage.remove(name);
  },
};

export type PermissionKey =
  | 'locationWhenInUse'
  | 'locationAlways'
  | 'notifications'
  | 'calendar';

/** All permission keys, in display order (Settings analytics readout). */
export const PERMISSION_KEYS: PermissionKey[] = [
  'locationWhenInUse',
  'locationAlways',
  'notifications',
  'calendar',
];

export type PermissionDecision = 'granted' | 'denied' | 'not_asked' | 'deferred';

export interface PermissionEntry {
  decision: PermissionDecision;
  lastAskedAt: number | null;
  askCount: number;
  osBlocked?: boolean;
}

export const COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // 7-day cooldown after decline
export const MAX_ALWAYS_REASKS = 2; // lifetime cap for the Always-location upgrade

const DEFAULT_ENTRY: PermissionEntry = {
  decision: 'not_asked',
  lastAskedAt: null,
  askCount: 0,
  osBlocked: false,
};

export const PRIMER_COPY: Record<PermissionKey, { title: string; body: string; button: string }> = {
  locationWhenInUse: {
    title: 'Home turf, locked.',
    body: "We'll keep your station front and centre so you're not hunting for it every morning like it's a personality test.",
    button: 'Lock My Station',
  },
  locationAlways: {
    title: 'Show trains on your Lock Screen.',
    body: 'Apple requires "Always Allow" so your iPhone can wake up at your station and track your train in your pocket without opening the app.',
    button: 'Allow in Background',
  },
  notifications: {
    title: 'Tube drama moves fast.',
    body: "We'll tell you before you're standing on a dead platform wondering why.",
    button: 'Turn On Alerts',
  },
  calendar: {
    title: 'We peek, we don\u2019t pry.',
    body: "Just the start time of your next thing — enough to time your alert right. Not your meetings, not your plans, not your business.",
    button: 'Sync My Next Event',
  },
};

interface PermissionOrchestratorState {
  permissions: Record<PermissionKey, PermissionEntry>;
  tier1HitCount: number;
  upgradePrimerShownAt: number | null;
  settingsNudgeDismissedAt: number | null;
  recordDecision: (
    key: PermissionKey,
    decision: PermissionDecision,
    opts?: { osBlocked?: boolean; fromPrompt?: boolean }
  ) => void;
  recordTier1Hit: () => number;
  dismissSettingsNudge: () => void;
}

export const usePermissionOrchestrator = create<PermissionOrchestratorState>()(
  persist(
    (set) => ({
      permissions: {
        locationWhenInUse: { ...DEFAULT_ENTRY },
        locationAlways: { ...DEFAULT_ENTRY },
        notifications: { ...DEFAULT_ENTRY },
        calendar: { ...DEFAULT_ENTRY },
      },
      tier1HitCount: 0,
      upgradePrimerShownAt: null,
      settingsNudgeDismissedAt: null,

      recordDecision: (key, decision, opts) => {
        // Mirror granted/denied into the legacy preferences store so
        // existing consumers (geofence sync, dashboard switches) stay in
        // sync without touching them.
        const prefs = useUserPreferencesStore.getState();
        if (decision === 'granted' || decision === 'denied') {
          const granted = decision === 'granted';
          if (key === 'locationWhenInUse' || key === 'locationAlways') {
            prefs.setLocationGranted(granted);
          } else if (key === 'notifications') {
            prefs.setNotificationsGranted(granted);
          } else if (key === 'calendar') {
            prefs.setCalendarGranted(granted);
          }
        }
        set((state) => {
          const prev = state.permissions[key] ?? { ...DEFAULT_ENTRY };
          const nextOsBlocked =
            decision === 'granted'
              ? false
              : opts?.osBlocked !== undefined
                ? opts.osBlocked
                : prev.osBlocked;

          if (opts?.fromPrompt) {
            return {
              permissions: {
                ...state.permissions,
                [key]: {
                  decision,
                  lastAskedAt: Date.now(),
                  askCount: (prev.askCount ?? 0) + 1,
                  osBlocked: nextOsBlocked ?? false,
                },
              },
            };
          }

          if (prev.decision === decision && prev.osBlocked === nextOsBlocked) {
            return state;
          }

          return {
            permissions: {
              ...state.permissions,
              [key]: {
                decision,
                lastAskedAt:
                  prev.decision !== decision && (decision === 'granted' || decision === 'denied')
                    ? Date.now()
                    : prev.lastAskedAt ?? null,
                askCount: prev.askCount ?? 0,
                osBlocked: nextOsBlocked ?? false,
              },
            },
          };
        });
      },

      recordTier1Hit: () => {
        let next = 0;
        set((state) => {
          next = state.tier1HitCount + 1;
          return { tier1HitCount: next };
        });
        return next;
      },

      dismissSettingsNudge: () => set({ settingsNudgeDismissedAt: Date.now() }),
    }),
    {
      name: 'permission-orchestrator',
      storage: createJSONStorage(() => mmkvStorageAdapter),
    }
  )
);

// ── In-flight guard: NEVER two permission dialogs at once ───────────
let dialogInFlight = false;

export function isAnyPermissionDialogActive(): boolean {
  return dialogInFlight;
}

export function getPermissionEntry(key: PermissionKey): PermissionEntry {
  return usePermissionOrchestrator.getState().permissions[key] ?? { ...DEFAULT_ENTRY };
}

export function isPrimerSettingsOnly(key: PermissionKey): boolean {
  const entry = getPermissionEntry(key);
  if (entry.decision === 'granted') return false;
  if (key === 'locationAlways' && getPermissionEntry('locationWhenInUse').decision === 'not_asked') {
    return false;
  }
  if (entry.osBlocked === true) return true;
  return key === 'locationAlways' && entry.decision === 'denied';
}

/**
 * Custom primer UI. The mounted PermissionPrimerModal consumes this promise
 * pair — exactly ONE primer can be visible at a time.
 */
interface PrimerRequest {
  key: PermissionKey;
  trigger: string;
  copy?: { title: string; body: string; button: string }; // dynamic override (e.g. the £X.XX money line)
  resolve: (proceed: boolean) => void;
}
let primerRequest: PrimerRequest | null = null;

export function requestPrimer(
  key: PermissionKey,
  trigger: string,
  copy?: { title: string; body: string; button: string }
): Promise<boolean> {
  return new Promise((resolve) => {
    primerRequest = { key, trigger, copy, resolve };
    primerListeners.forEach((l) => l(primerRequest));
  });
}

export function resolvePrimer(proceed: boolean): void {
  if (primerRequest) {
    primerRequest.resolve(proceed);
    primerRequest = null;
    primerListeners.forEach((l) => l(null));
  }
}

export function getPrimerRequest(): PrimerRequest | null {
  return primerRequest;
}

type PrimerListener = (request: PrimerRequest | null) => void;
const primerListeners = new Set<PrimerListener>();

export function subscribePrimer(listener: PrimerListener): () => void {
  primerListeners.add(listener);
  return () => primerListeners.delete(listener);
}

export type OsBlockedReason = 'services_disabled' | 'already_blocked';

export interface RequestPermissionOptions {
  primer?: boolean;
  bypassCooldown?: boolean;
  copy?: { title: string; body: string; button: string };
  onOsBlockedBeforePrompt?: (reason: OsBlockedReason) => void;
}

export function handleBlockedPrimerBeforePrompt(reason: OsBlockedReason): void {
  if (reason === 'services_disabled') {
    Alert.alert(
      'Location Services Off',
      'Turn on Location Services in Settings > Privacy & Security > Location Services so My Commute can detect your station.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Open Settings', onPress: () => void Linking.openSettings().catch(() => {}) },
      ]
    );
    return;
  }
  void Linking.openSettings().catch(() => {});
}

function isNotificationPermissionGranted(res: any): boolean {
  return Boolean(
    res?.granted ||
    res?.status === 'granted' ||
    (res?.ios && (res.ios.status === 2 || res.ios.status === 3 || res.ios.allowsAlert))
  );
}

// ── The ONE entry point for every permission ask ────────────────────

async function osPrompt(
  key: PermissionKey
): Promise<{ granted: boolean; osBlocked: boolean; blockedReason?: OsBlockedReason }> {
  switch (key) {
    case 'locationWhenInUse': {
      if (typeof Location.hasServicesEnabledAsync === 'function') {
        const servicesEnabled = await Location.hasServicesEnabledAsync();
        if (servicesEnabled === false) {
          return { granted: false, osBlocked: true, blockedReason: 'services_disabled' };
        }
      }
      const pre = await Location.getForegroundPermissionsAsync();
      const preGranted = Boolean(pre?.granted || pre?.status === 'granted');
      if (preGranted) {
        return { granted: true, osBlocked: false };
      }
      if (pre?.status === 'denied' || pre?.canAskAgain === false) {
        return { granted: false, osBlocked: true, blockedReason: 'already_blocked' };
      }
      const fg = await Location.requestForegroundPermissionsAsync();
      const granted = Boolean(fg?.granted || fg?.status === 'granted');
      return {
        granted,
        osBlocked: !granted && (fg?.canAskAgain === false || fg?.status === 'denied'),
      };
    }
    case 'locationAlways': {
      if (typeof Location.hasServicesEnabledAsync === 'function') {
        const servicesEnabled = await Location.hasServicesEnabledAsync();
        if (servicesEnabled === false) {
          return { granted: false, osBlocked: true, blockedReason: 'services_disabled' };
        }
      }
      // 2-step progressive authorization: ensure While-Using (foreground) is
      // granted first before prompting the native background (Always) dialog.
      let fg = await Location.getForegroundPermissionsAsync();
      let fgGranted = Boolean(fg?.granted || fg?.status === 'granted');
      if (!fgGranted) {
        if (fg?.status === 'denied' || fg?.canAskAgain === false) {
          return { granted: false, osBlocked: true, blockedReason: 'already_blocked' };
        }
        fg = await Location.requestForegroundPermissionsAsync();
        fgGranted = Boolean(fg?.granted || fg?.status === 'granted');
        if (!fgGranted) {
          return {
            granted: false,
            osBlocked: fg?.canAskAgain === false || fg?.status === 'denied',
          };
        }
      }
      if (typeof Location.getBackgroundPermissionsAsync === 'function') {
        const bgPre = await Location.getBackgroundPermissionsAsync();
        if (bgPre?.granted || bgPre?.status === 'granted') {
          return { granted: true, osBlocked: false };
        }
        if (bgPre?.status === 'denied' || bgPre?.canAskAgain === false) {
          return { granted: false, osBlocked: true, blockedReason: 'already_blocked' };
        }
      }
      const bg = await Location.requestBackgroundPermissionsAsync();
      const bgGranted = Boolean(bg?.granted || bg?.status === 'granted');
      return {
        granted: bgGranted,
        osBlocked: !bgGranted && (bg?.canAskAgain === false || bg?.status === 'denied'),
      };
    }
    case 'notifications': {
      if (typeof Notifications.getPermissionsAsync === 'function') {
        const pre = await Notifications.getPermissionsAsync();
        if (isNotificationPermissionGranted(pre)) {
          return { granted: true, osBlocked: false };
        }
        if (pre?.status === 'denied' || pre?.canAskAgain === false) {
          return { granted: false, osBlocked: true, blockedReason: 'already_blocked' };
        }
      }
      const res = await Notifications.requestPermissionsAsync({
        ios: { allowAlert: true, allowBadge: true, allowSound: true },
      });
      const granted = isNotificationPermissionGranted(res);
      return {
        granted,
        osBlocked: !granted && res?.canAskAgain === false,
      };
    }
    case 'calendar': {
      const cal = await import('expo-calendar');
      const res = await cal.requestCalendarPermissionsAsync();
      const granted = res?.status === cal.PermissionStatus.GRANTED;
      return {
        granted,
        osBlocked: !granted && res?.canAskAgain === false,
      };
    }
    default:
      return { granted: false, osBlocked: false };
  }
}

/**
 * THE ONE permission entry point (plan Phase 4 spec).
 * Returns the resulting PermissionDecision for the caller.
 *
 * Flow: granted/denied short-circuit → 7-day cooldown after decline →
 * in-flight guard (defer rather than stack) → custom primer first →
 * OS dialog only if the user proceeds. Analytics events fire per state
 * transition (Phase 7 #15).
 */
export async function requestPermission(
  key: PermissionKey,
  trigger: string,
  opts?: RequestPermissionOptions
): Promise<PermissionDecision> {
  const entry = getPermissionEntry(key);

  // Short-circuit granted.
  if (entry.decision === 'granted') return 'granted';

  // Denied: lifetime cap for Always, 7-day cooldown for automatic triggers.
  // Explicit user CTA taps pass bypassCooldown so the button never becomes inert.
  if (entry.decision === 'denied' && !opts?.bypassCooldown) {
    if (key === 'locationAlways' && entry.askCount >= MAX_ALWAYS_REASKS) {
      return 'denied'; // silent degrade — caller shows the settings nudge, never a dialog
    }
    if (entry.lastAskedAt && Date.now() - entry.lastAskedAt < COOLDOWN_MS) {
      return 'deferred';
    }
  }

  // NEVER STACK dialogs.
  if (dialogInFlight) return 'deferred';

  dialogInFlight = true;
  try {
    track('permission_requested', { key, trigger });
    if (key === 'locationAlways') {
      track('permission_upgrade_primer_shown', { key });
      usePermissionOrchestrator.setState({ upgradePrimerShownAt: Date.now() });
    }

    // Custom primer FIRST; OS dialog only if the user proceeds.
    const showPrimer = opts?.primer !== false;
    if (showPrimer) {
      const proceed = await requestPrimer(key, trigger, opts?.copy);
      if (!proceed) {
        // User declined at the primer: record deferred (not a hard deny —
        // cooldown logic still applies via lastAskedAt semantics below).
        usePermissionOrchestrator.getState().recordDecision(key, 'deferred');
        return 'deferred';
      }
    }

    const { granted, osBlocked, blockedReason } = await osPrompt(key);
    const decision: PermissionDecision = granted ? 'granted' : 'denied';
    usePermissionOrchestrator
      .getState()
      .recordDecision(key, decision, { osBlocked, fromPrompt: true });
    track(granted ? 'permission_granted' : 'permission_denied', { key });
    if (blockedReason) {
      opts?.onOsBlockedBeforePrompt?.(blockedReason);
    }
    return decision;
  } finally {
    dialogInFlight = false;
  }
}

/**
 * Tier 1 geofence hit — the "user has seen real value once" signal.
 * Returns the updated hit count. Callers show the Always-location upgrade
 * primer via requestPermission('locationAlways', 'tier1_upgrade') when the
 * returned count === 1 (first real hit).
 */
export function notifyTier1GeofenceHit(): number {
  return usePermissionOrchestrator.getState().recordTier1Hit();
}

/** Returns true when a persisted entry reflects an OS decision or block that cannot hold while OS status is undetermined. */
export function shouldResetUndeterminedEntry(entry?: PermissionEntry): boolean {
  if (!entry) return false;
  return entry.decision === 'granted' || entry.decision === 'denied' || entry.osBlocked === true;
}

/**
 * Opportunistic foreground refresh: Queries live OS permission states
 * and synchronizes the store without incurring syscall overhead on every render.
 */
export async function refreshPermissionStateFromOs(): Promise<void> {
  try {
    const store = usePermissionOrchestrator.getState();

    const locFg = await Location.getForegroundPermissionsAsync();
    const isLocFgGranted = Boolean(locFg?.granted || locFg?.status === 'granted');
    const isLocFgDenied = !isLocFgGranted && (locFg?.status === 'denied' || locFg?.canAskAgain === false);
    if (isLocFgGranted) {
      store.recordDecision('locationWhenInUse', 'granted', { osBlocked: false });
    } else if (isLocFgDenied) {
      store.recordDecision('locationWhenInUse', 'denied', {
        osBlocked: locFg?.canAskAgain === false || locFg?.status === 'denied',
      });
    } else if (shouldResetUndeterminedEntry(getPermissionEntry('locationWhenInUse'))) {
      store.recordDecision('locationWhenInUse', 'not_asked', { osBlocked: false });
    }

    const locBg = await Location.getBackgroundPermissionsAsync();
    const isLocBgGranted = Boolean(locBg?.granted || locBg?.status === 'granted');
    const isLocBgDenied = !isLocBgGranted && (locBg?.status === 'denied' || locBg?.canAskAgain === false);
    const locBgEntry = getPermissionEntry('locationAlways');
    if (isLocBgGranted) {
      store.recordDecision('locationAlways', 'granted', { osBlocked: false });
    } else if (isLocBgDenied || isLocFgDenied) {
      store.recordDecision('locationAlways', 'denied', { osBlocked: true });
    } else if (!isLocFgGranted ? shouldResetUndeterminedEntry(locBgEntry) : locBgEntry.decision === 'granted') {
      store.recordDecision('locationAlways', 'not_asked', { osBlocked: false });
    }

    const notif = await Notifications.getPermissionsAsync();
    const isNotifGranted = isNotificationPermissionGranted(notif);
    if (isNotifGranted) {
      store.recordDecision('notifications', 'granted', { osBlocked: false });
    } else if (notif?.status === 'denied' || notif?.canAskAgain === false) {
      store.recordDecision('notifications', 'denied', {
        osBlocked: notif?.canAskAgain === false,
      });
    } else if (shouldResetUndeterminedEntry(getPermissionEntry('notifications'))) {
      store.recordDecision('notifications', 'not_asked', { osBlocked: false });
    }
  } catch (err) {
    console.warn('[permissionOrchestrator] Error refreshing OS permission states:', err);
  }
}

let _isForegroundListenerSubscribed = false;
if (typeof AppState !== 'undefined' && AppState.addEventListener && !_isForegroundListenerSubscribed) {
  _isForegroundListenerSubscribed = true;
  AppState.addEventListener('change', (nextState) => {
    if (nextState === 'active') {
      void refreshPermissionStateFromOs();
    }
  });
}


