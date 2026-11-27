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
import { showMorphPill, usePillStore } from '../store/pillStore';
import { useUserPreferencesStore } from '../store/userPreferencesStore';
import { useLineDataStore } from '../store/lineDataStore';
import { getSeverityLabel } from '../utils/getSeverityColor';
import {
  getPermissionEntry,
  getPrimerRequest,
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
const ROTATION_COOLDOWN_MS = 60 * 60 * 1000;

/** Payoff-carrying copy, zero jargon, zero emoji — one entry per primer. */
const PRIMER_COPY: Record<PrimerKey, { title: string; message: string; actionLabel: string }> = {
  notifications: {
    title: 'Disruption alerts',
    message: 'Get notified before delays hit your commute',
    actionLabel: 'Enable',
  },
  locationAlways: {
    title: 'Live commute tracking',
    message: 'Auto-track your train on Lock Screen at the station',
    actionLabel: 'Enable',
  },
};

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
 * Which primer to show for the current missing set, or null to stay quiet
 * this tick. Single missing key → that primer. Both missing → alternate,
 * never showing the two within the same hour.
 */
function pickPrimerKey(missing: PrimerKey[]): PrimerKey | null {
  if (missing.length === 0) return null;
  if (missing.length === 1) return missing[0];
  const last = usePillStore.getState().primerLastShown;
  if (last && Date.now() - last.at < ROTATION_COOLDOWN_MS) return null;
  // Alternate: show the one that wasn't shown last.
  return last?.key === missing[0] ? missing[1] : missing[0];
}

/** Maximum active primer dismissals before permanently stopping. */
export const MAX_PRIMER_DISMISSALS = 3;

/** Escalating backoff windows after 1st and 2nd dismissals. */
export const FIRST_DISMISSAL_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const SECOND_DISMISSAL_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * True when any watched line (`selectedLines`) has an active delay or closure.
 * Used to wake up a primer early during the 24h / 7d cooldown windows.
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

  // Disruption wake-up: bypass 24h/7d cooldown if any watched line is disrupted
  if (hasActiveWatchedDisruption()) {
    return true;
  }

  const lastDismissedAt = userPrefs.primerPillLastDismissedAt;
  if (lastDismissedAt == null) {
    return true;
  }

  const cooldownMs =
    count === 1 ? FIRST_DISMISSAL_COOLDOWN_MS : SECOND_DISMISSAL_COOLDOWN_MS;
  return nowMs - lastDismissedAt >= cooldownMs;
}

export function evaluate(): void {
  const pillStore = usePillStore.getState();
  const missing = missingKeys();

  // Nothing missing: retire a stale primer pill so it disappears once granted.
  if (missing.length === 0) {
    if (pillStore.active?.kind === 'primer') {
      pillStore.clearPill();
    }
    return;
  }

  if (!canShowPrimerNow()) {
    return;
  }

  const key = getPrimerRequest() === null ? pickPrimerKey(missing) : null;
  if (key) {
    const pillId = `primer-${key}`;
    const reason = key === 'locationAlways' ? 'location' : 'notifications';
    const handleTap = () => {
      useUserPreferencesStore.getState().incrementPrimerPillPresentationCount();
      if (getPrimerRequest() !== null) return;
      void requestPermission(key, PILL_TRIGGER).then((decision) => {
        if (decision === 'deferred' || decision === 'denied') {
          void Linking.openSettings();
        }
      });
    };
    showMorphPill(reason, {
      onAction: handleTap,
      onPress: handleTap,
      onDismiss: () => {
        // Foreground-only accounting: only record dismissal while app is active
        if (AppState.currentState === 'active') {
          useUserPreferencesStore.getState().recordPrimerPillDismissal();
        }
      },
    });
    // Record only if the request actually landed
    if (usePillStore.getState().active?.id === pillId) {
      pillStore.recordPrimerShown(key);
    }
  }
}

/** Initial grace period on app launch before evaluating ambient primer pills. */
export const APP_LAUNCH_GRACE_DELAY_MS = 20_000;

/**
 * Module-level boot timestamp. Set once when PillTriggers mounts (after
 * onboarding completes). The 20s grace period is enforced inside evaluate()
 * so that store subscriptions (lineDataStore, permissionOrchestrator) that
 * fire during early boot cannot bypass the timer.
 */
let bootTimestampMs = 0;

/** True once the 20s grace timer has explicitly fired. */
let graceElapsed = false;

/** Reset boot state — exported for tests. */
export function _resetBootGrace(): void {
  bootTimestampMs = 0;
  graceElapsed = false;
}

export function usePrimerPill(): void {
  useEffect(() => {
    // Record mount time and reset grace flag for this cold start
    bootTimestampMs = Date.now();
    graceElapsed = false;

    // Let the app open and settle cleanly — 20 seconds dashboard presence
    const timer = setTimeout(() => {
      graceElapsed = true;
      evaluate();
    }, APP_LAUNCH_GRACE_DELAY_MS);

    const unsubscribeStatus = usePermissionOrchestrator.subscribe(() => {
      if (!graceElapsed) return; // Enforce 20s grace
      evaluate();
    });
    const unsubscribePrimer = subscribePrimer(() => {
      if (!graceElapsed) return; // Enforce 20s grace
      evaluate();
    });
    const unsubscribeLines = useLineDataStore.subscribe(() => {
      if (!graceElapsed) return; // Enforce 20s grace
      evaluate();
    });

    return () => {
      clearTimeout(timer);
      graceElapsed = false;
      unsubscribeStatus();
      unsubscribePrimer();
      unsubscribeLines();
    };
  }, []);
}
