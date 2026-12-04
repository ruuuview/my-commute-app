// hooks/usePrimerPill.ts
// Worker C — Phase 2 pill integration: the auto-track permission primer pill.
//
// Wires the transient pill system (store/pillStore) to the permission state
// machine (store/permissionOrchestrator). Shows one ambient primer pill while
// a wanted permission is still missing, and clears a stale primer pill once
// everything wanted is granted.
//
// Rules honored:
//  - Never triggers an OS permission prompt directly. The pill's onPress
//    routes through requestPermission(), the orchestrator's single entry
//    point: custom primer modal first, OS dialog only if the user presses
//    Continue, with the in-flight guard, 7-day cooldown and Always re-ask cap
//    enforced inside.
//  - Never nag-stacks with the PermissionPrimerModal: the pill is requested
//    only while getPrimerRequest() === null.
//  - Read-only status checks only: getPermissionEntry(key).decision.
//  - Stable pill id (`primer-<key>`) so requestPill dedupes — no nag loop.
//  - Rotation: when BOTH location and notifications are missing, the primers
//    alternate — never both within the same hour. Last-shown is tracked in
//    the pill store (session-scoped) and only recorded when the request
//    actually lands (a request dropped because a higher-priority pill is
//    active does not count as shown).

import { useEffect } from 'react';
import { AppState, Linking } from 'react-native';
import type { AppStateStatus } from 'react-native';
import { showMorphPill, usePillStore } from '../store/pillStore';
import { useUserPreferencesStore, onFinishHydration } from '../store/userPreferencesStore';
import { useLineDataStore } from '../store/lineDataStore';
import { getSeverityLabel } from '../utils/getSeverityColor';
import { track } from '../services/analyticsService';
import {
  getPermissionEntry,
  getPrimerRequest,
  handleBlockedPrimerBeforePrompt,
  isPrimerSettingsOnly,
  refreshPermissionStateFromOs,
  requestPermission,
  subscribePrimer,
  usePermissionOrchestrator,
} from '../store/permissionOrchestrator';

/**
 * Wanted permissions, in priority order. 'location' from the pill plan maps to
 * 'locationAlways': background location powers geofence-enter →
 * SessionManager → Live Activity live tracking (Lock Screen / Dynamic
 * Island), and the orchestrator's Always flow already performs the 2-step
 * progressive authorization (foreground first) when foreground was never
 * granted. The notifications primer unlocks disruption push alerts.
 */
type PrimerKey = 'locationAlways' | 'notifications';
const WANTED_KEYS: PrimerKey[] = ['notifications', 'locationAlways'];

/** Analytics trigger recorded with permission_requested / permission_granted. */
const PILL_TRIGGER = 'primer_pill';

/** Minimum gap between the two primers when both permissions are missing. */
export const ROTATION_COOLDOWN_MS = 60 * 60 * 1000;

/**
 * Wanted permissions that are definitively not granted.
 * PermissionDecision = 'granted' | 'denied' | 'not_asked' | 'deferred' — the
 * enum has no unknown/error member, so anything other than 'granted' counts
 * as missing.
 */
function missingKeys(): PrimerKey[] {
  return WANTED_KEYS.filter(
    (key) => getPermissionEntry(key).decision !== 'granted',
  );
}

/**
 * Returns the last primer shown across memory and persistence. Recovers
 * state across cold starts via userPreferencesStore.
 */
export function getLastPrimerShown(): { key: string; at: number } | null {
  return (
    usePillStore.getState().primerLastShown ??
    useUserPreferencesStore.getState().primerLastShown ??
    null
  );
}

/**
 * Which primer to show for the current missing set, or null to stay quiet
 * this tick. Single missing key → that primer. Both missing → alternate.
 * The second permission triggers after 1 hour OR on the next app open
 * (cold start / new session), whichever comes first.
 */
export function pickPrimerKey(
  missing: PrimerKey[],
  nowMs: number = Date.now(),
): PrimerKey | null {
  if (missing.length === 0) return null;
  const last = usePillStore.getState().primerLastShown;
  if (last) {
    if (nowMs < last.at) {
      // Clock moved backwards: do not lock user out
      return last.key === missing[0] ? (missing[1] ?? missing[0]) : missing[0];
    }
    const expiredByTime = nowMs - last.at >= ROTATION_COOLDOWN_MS;
    const expiredBySession = lastForegroundAtMs > last.at;
    if (!expiredByTime && !expiredBySession) return null;
  }
  if (missing.length === 1) return missing[0];
  // Alternate: show the one that wasn't shown last.
  return last?.key === missing[0] ? missing[1] : missing[0];
}

/** Maximum active primer dismissals before permanently stopping. */
export const MAX_PRIMER_DISMISSALS = 3;

/**
 * Escalating backoff windows after the 1st and 2nd dismissals.
 *
 * First dismissal: 1 hour OR the next app open, whichever comes first. A
 * 24-hour lockout killed Day 1 conversion (a commuter who denied alerts never
 * saw Lock Screen tracking for the rest of the day), while an hour still
 * keeps the pill quiet through the session in which it was dismissed.
 * Second dismissal: 24 hours OR the 4th real app open, whichever comes first —
 * long enough to respect an explicit second "no", short enough that the primer
 * still re-arms for a commuter who keeps opening the app on a later day.
 */
export const FIRST_DISMISSAL_COOLDOWN_MS = 60 * 60 * 1000;
export const SECOND_DISMISSAL_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/** Second dismissal also re-arms on the 4th real app open (sessionCount delta). */
export const SECOND_DISMISSAL_MIN_OPENS = 4;

/**
 * Session boundary for the first-dismissal cooldown: the last time the app
 * became active. Stamped once at cold start and on every real
 * background -> active transition. A dismissal recorded before this timestamp
 * belongs to an earlier app session, so the "next app open" half of the rule
 * has fired.
 */
let lastForegroundAtMs = 0;

/** True between a background transition and the next return to active. */
let backgroundedSinceForeground = false;

/** True once the cold-start boundary has been stamped for this process. */
let launchForegroundStamped = false;

/** Records an app-open / return-to-foreground boundary. */
export function noteAppForeground(nowMs: number = Date.now()): void {
  lastForegroundAtMs = nowMs;
}

/**
 * AppState bridge. Only a real background -> active return counts as an app
 * open. `inactive` (Control Center, a system dialog, the permission sheet) is
 * still the same session, so it must not re-arm the pill.
 */
export function noteAppStateChange(next: AppStateStatus): void {
  if (next === 'background') {
    backgroundedSinceForeground = true;
    return;
  }
  if (next === 'active' && backgroundedSinceForeground) {
    backgroundedSinceForeground = false;
    noteAppForeground();
    // The re-arm must surface the pill on its own; waiting for an unrelated
    // store tick would make the next-app-open rule feel inert.
    if (graceElapsed) {
      void Promise.resolve()
        .then(() => refreshPermissionStateFromOs?.())
        .then(() => {
          // Guard again after the async hop: a remount may have restarted the
          // grace window while the OS refresh was in flight.
          if (graceElapsed) evaluate();
        })
        .catch(() => {
          // A rejected OS refresh must never surface as an unhandled rejection;
          // the next store tick or app open will retry the evaluation.
        });
    }
  }
}

/**
 * Installs the process-wide AppState bridge exactly once. PillTriggers
 * unmounts whenever a modal or card drag suppresses pills, so an effect-scoped
 * listener would miss a background -> active return during that window.
 */
let appStateSubscription: ReturnType<typeof AppState.addEventListener> | null = null;

export function ensureAppStateTracking(): void {
  if (appStateSubscription) {
    return;
  }
  appStateSubscription = AppState.addEventListener('change', noteAppStateChange);
}

/**
 * Stamps the cold-start boundary once per process. PillTriggers unmounts and
 * remounts whenever a modal or card drag suppresses pills; a remount is not a
 * new app open and must not clear the cooldown.
 */
export function noteLaunchForeground(nowMs: number = Date.now()): void {
  if (launchForegroundStamped) {
    return;
  }
  launchForegroundStamped = true;
  noteAppForeground(nowMs);
  const syncPrimerLastShown = () => {
    const persistedLast = useUserPreferencesStore.getState().primerLastShown;
    if (persistedLast && !usePillStore.getState().primerLastShown) {
      usePillStore.setState({ primerLastShown: persistedLast });
    }
  };
  // Hydration fallback: if the store isn't hydrated yet, defer the primerLastShown
  // sync until persisted state is available (cold-start recovery).
  if (useUserPreferencesStore.getState()._hasHydrated) {
    syncPrimerLastShown();
  } else {
    onFinishHydration(syncPrimerLastShown);
  }
}

/** Read the foreground clock — exported for tests. */
export function _getForegroundClockForTests(): number {
  return lastForegroundAtMs;
}

/** Reset the foreground clock and launch latch — exported for tests. */
export function _resetForegroundClock(): void {
  lastForegroundAtMs = 0;
  backgroundedSinceForeground = false;
  launchForegroundStamped = false;
  appStateSubscription?.remove();
  appStateSubscription = null;
}

/**
 * True when any watched line (`selectedLines`) has an active delay or closure.
 * Used to wake up a primer early during the 1h / 24h cooldown windows.
 */
function hasActiveWatchedDisruption(): boolean {
  const selectedLines = useUserPreferencesStore.getState().selectedLines ?? [];
  if (selectedLines.length === 0) return false;
  const linesMap = useLineDataStore.getState().lines ?? {};
  return selectedLines.some((lineId) => {
    const line = linesMap[lineId] ?? linesMap[lineId.toLowerCase()];
    if (!line) return false;
    return getSeverityLabel(line.status_severity, line.status) !== 'good';
  });
}

export function canShowPrimerNow(nowMs: number = Date.now()): boolean {
  const userPrefs = useUserPreferencesStore.getState();
  const count = userPrefs.primerPillPresentationCount || 0;

  if (count >= MAX_PRIMER_DISMISSALS) {
    return false;
  }
  if (count === 0) {
    return true;
  }

  // Disruption wake-up: bypass 1h/7d cooldown if any watched line is disrupted
  if (hasActiveWatchedDisruption()) {
    return true;
  }

  const lastDismissedAt = userPrefs.primerPillLastDismissedAt;
  if (lastDismissedAt == null) {
    return true;
  }

  // Clock moved backwards (or a future persisted timestamp): never lock the
  // commuter out until the wall clock catches up.
  if (nowMs < lastDismissedAt) {
    return true;
  }

  // First dismissal: 1 hour OR the next app open, whichever comes first.
  // The foreground clock moves forward on mount and on every return to
  // active, so a dismissal recorded in an earlier session is already older
  // than the latest app-open boundary.
  if (count === 1) {
    if (lastForegroundAtMs > lastDismissedAt) {
      return true;
    }
    return nowMs - lastDismissedAt >= FIRST_DISMISSAL_COOLDOWN_MS;
  }

  // Second dismissal: 24h OR the 4th real open (sessionCount delta >= 4),
  // whichever comes first. sessionCount only increments on real opens
  // (>60s away), so the delta naturally ignores <60s app-switches.
  const sessionCount = userPrefs.sessionCount ?? 0;
  const dismissalSession = userPrefs.primerDismissalSessionCount;
  if (nowMs - lastDismissedAt >= SECOND_DISMISSAL_COOLDOWN_MS) {
    return true;
  }
  // Legacy rows predate the session snapshot. There is no strike boundary to
  // count from, so only the 24h clock may re-arm — never an assumed session 0.
  if (dismissalSession == null) {
    return false;
  }
  return sessionCount - dismissalSession >= SECOND_DISMISSAL_MIN_OPENS;
}

export function evaluate(): void {
  const pillStore = usePillStore.getState();

  // Never overwrite or auto-clear Settings QA test pills
  if (pillStore.active?.id?.startsWith('test-')) {
    return;
  }

  const missing = missingKeys();

  // Retire a primer pill if its underlying permission was granted
  if (pillStore.active?.kind === 'primer') {
    const activeKey: PrimerKey | null =
      pillStore.active.id === 'primer-locationAlways'
        ? 'locationAlways'
        : pillStore.active.id === 'primer-notifications'
          ? 'notifications'
          : null;
    if (activeKey && !missing.includes(activeKey)) {
      pillStore.clearPill();
    }
  }

  // Nothing missing: nothing more to evaluate
  if (missing.length === 0) {
    return;
  }

  if (!canShowPrimerNow()) {
    return;
  }

  const key = getPrimerRequest() === null ? pickPrimerKey(missing) : null;
  if (key) {
    const pillId = `primer-${key}`;
    const reason = key === 'locationAlways' ? 'location' : 'notifications';
    const settingsOnly = isPrimerSettingsOnly(key);
    const osState = getPermissionEntry(key).decision;
    const hadActiveId = usePillStore.getState().active?.id;

    const handleTap = () => {
      track('primer_pill_tapped', { key, osState });
      if (settingsOnly) {
        track('primer_pill_settings_opened', { key, osState });
        void Linking.openSettings().catch(() => {});
        return;
      }
      if (getPrimerRequest() !== null) return;
      void requestPermission(key, PILL_TRIGGER, {
        primer: false,
        bypassCooldown: true,
        onOsBlockedBeforePrompt: handleBlockedPrimerBeforePrompt,
      });
    };

    showMorphPill(reason, {
      isDenied: settingsOnly,
      onAction: handleTap,
      onPress: handleTap,
      onDismiss: () => {
        track('primer_pill_dismissed', { key, osState });
        // Foreground-only accounting: only record dismissal while app is active
        if (AppState.currentState === 'active') {
          useUserPreferencesStore.getState().recordPrimerPillDismissal();
        }
      },
    });

    // Record only if the request actually landed
    if (usePillStore.getState().active?.id === pillId) {
      if (hadActiveId !== pillId) {
        track('primer_pill_shown', { key, osState });
      }
      pillStore.recordPrimerShown(key);
    }
  }
}

/** Initial grace period on app launch before evaluating ambient primer pills. */
export const APP_LAUNCH_GRACE_DELAY_MS = 6_000;

/** True once the 6s launch grace has fired for this process. */
let graceElapsed = false;

/** Reset boot state — exported for tests. */
export function _resetBootGrace(): void {
  graceElapsed = false;
}

/** Resets process-wide primer grace and foreground tracking when restarting onboarding. */
export function resetPrimerSession(): void {
  _resetBootGrace();
  _resetForegroundClock();
}

/** Force the grace flag — exported for tests that exercise the AppState path. */
export function _setGraceElapsedForTests(value: boolean): void {
  graceElapsed = value;
}

export function usePrimerPill(): void {
  useEffect(() => {
    let mounted = true;

    // Process-wide AppState bridge: installed once and never removed per-effect,
    // so background -> active returns are never dropped while Radar/modals/drag
    // unmount and remount PillTriggers.
    ensureAppStateTracking();

    // This cold start is an app-open boundary for the first-dismissal cooldown.
    // Latched once per process: PillTriggers remounts on every modal/drag
    // suppression toggle, and a remount is not a new app open.
    noteLaunchForeground();

    // Sync OS permission state (preserves 'undetermined' / persistent osBlocked)
    // before the initial pill drop.
    const refreshPromise = Promise.resolve(refreshPermissionStateFromOs?.()).catch(() => {});

    // Let the app open and settle cleanly — 6 seconds dashboard presence
    const timer = setTimeout(() => {
      graceElapsed = true;
      void refreshPromise.then(() => {
        if (mounted) {
          evaluate();
        }
      });
    }, APP_LAUNCH_GRACE_DELAY_MS);

    const unsubscribeStatus = usePermissionOrchestrator.subscribe(() => {
      if (!graceElapsed) return; // Enforce 6s grace
      evaluate();
    });
    const unsubscribePrimer = subscribePrimer(() => {
      if (!graceElapsed) return; // Enforce 6s grace
      evaluate();
    });
    const unsubscribeLines = useLineDataStore.subscribe(() => {
      if (!graceElapsed) return; // Enforce 6s grace
      evaluate();
    });

    return () => {
      mounted = false;
      clearTimeout(timer);
      // The launch grace is process-wide: it must stay elapsed across
      // PillTriggers remounts so a background -> active return during a modal
      // or card drag still evaluates with the process-wide AppState bridge.
      // NOTE: do NOT remove the process-wide AppState listener here — it outlives
      // this effect so background -> active returns are never lost.
      unsubscribeStatus();
      unsubscribePrimer();
      unsubscribeLines();
    };
  }, []);
}
