import * as Notifications from 'expo-notifications';
import { createMMKV } from 'react-native-mmkv';
import {
  LineId,
  DisruptionNotificationPayload,
  NOTIFICATION_CATEGORIES,
  disruptionThreadId,
} from './payload';
import { getSeverityRank } from '../../utils/getSeverityColor';
import { formatDisruptionNotificationBody } from './disruptionCopy';
import { useUserPreferencesStore } from '../../store/userPreferencesStore';

const notifStorage = createMMKV({ id: 'background-storage' });

/**
 * Type-safe notification dispatch layer.
 * Enforces that every disruption notification emitted locally carries a strictly
 * validated LineId, eliminating silent undefined data and hardcoded fallback bugs.
 */

export interface PresentDisruptionOptions {
  lineId: LineId;
  lineName: string;
  statusDescription: string;
  reason?: string;
  severity?: number;
}

export interface DismissDisruptionOptions {
  lineId: LineId | string;
  lineName?: string;
}

export interface PresentServiceImprovingOptions {
  lineId: LineId;
  lineName: string;
  statusDescription: string;
  reason?: string;
  severity?: number;
}

/**
 * Dispatches an actionable disruption notification with a 'View Reroute' action.
 * Guaranteed to attach the exact disrupted LineId to both `data.lineId` and the payload.
 */
// 10-minute anti-flap suppression window matching in-app pill bucket
const DEDUP_BUCKET_MS = 10 * 60 * 1000;

export async function presentDisruptionNotification(
  opts: PresentDisruptionOptions
): Promise<string> {
  const { lineId, lineName, statusDescription, reason, severity } = opts;

  // 3-mode contract: OFF is absolute silence — no banner, no dedup stamp.
  // Must run before the dedup bucket so re-enabling a mode is never
  // suppressed by a stale entry from an off-mode evaluation.
  const deliveryMode = useUserPreferencesStore.getState().shushPreferences?.alertDeliveryMode || 'shush';
  if (deliveryMode === 'off') {
    console.log(
      `[dispatch] Delivery mode OFF — suppressing ${lineName} (${lineId}) disruption banner entirely (zero notices).`
    );
    return `suppressed_mode_off_${lineId}`;
  }

  // Defensive guard: never dispatch a disruption notification for healthy status
  const rank = getSeverityRank(severity, statusDescription);
  if (rank === 0 || statusDescription.toLowerCase().includes('good service')) {
    console.warn(
      `[dispatch] Suppressed disruption notification for healthy status "${statusDescription}" on ${lineName} line (${lineId})`
    );
    return `suppressed_healthy_${lineId}`;
  }

  // 1-Tap Silence Today: the line is silenced — the notification is STILL
  // DELIVERED (truthful banner) but strictly without sound. No audible output
  // from the app for silenced lines; delivery itself is never suppressed.
  const isSilencedToday = useUserPreferencesStore.getState().isLineSilencedToday(lineId);
  if (isSilencedToday) {
    console.log(
      `[dispatch] Delivering disruption notification for ${lineName} (${lineId}) silently — line silenced today (sound: false).`
    );
  }

  // Symmetric cross-system dedup: suppress if in-app pill or local notification already fired recently
  try {
    const lastNotified = notifStorage.getNumber(`notified_disruption_${lineId}`);
    if (lastNotified && Date.now() - lastNotified < DEDUP_BUCKET_MS) {
      return `suppressed_duplicate_${lineId}`;
    }
    notifStorage.set(`notified_disruption_${lineId}`, Date.now());
  } catch {
    // MMKV fallback in test environments
  }

  const data: DisruptionNotificationPayload & {
    action: 'show-disruption';
    statusAsOf: number;
  } = {
    type: 'COMMUTE_DISRUPTION',
    action: 'show-disruption',
    lineId,
    lineName,
    severity,
    status: statusDescription,
    reason,
    statusAsOf: Date.now(),
    timestamp: Date.now(),
  };

  const bodyText = formatDisruptionNotificationBody({
    statusDescription,
    cause: reason,
  });

  // Mode was already read at the entry gate (off early-return).
  // Silenced-today lines never play sound, even in loud delivery mode.
  const shouldPlaySound = deliveryMode === 'loud' && !isSilencedToday;

  return Notifications.scheduleNotificationAsync({
    identifier: disruptionThreadId(lineId),
    content: {
      title: `Disruption on ${lineName} line`,
      body: bodyText,
      categoryIdentifier: NOTIFICATION_CATEGORIES.REROUTE_ONLY,
      data: data as unknown as Record<string, any>,
      sound: shouldPlaySound,
      interruptionLevel:
        deliveryMode === 'shush'
          ? 'passive'
          : rank >= 2
            ? 'timeSensitive'
            : 'active',
    },
    trigger: null,
  });
}

/**
 * Dispatches service recovery silently by dismissing the disruption notification.
 * ZERO-NAG INVARIANT: Good Service recovery NEVER schedules noisy lockscreen banners with sound.
 * AUTOMATIC ISOLATED DISMISSAL: Clears ONLY the stale disruption notification for this line.
 */
export async function dismissDisruptionNotification(
  opts: DismissDisruptionOptions
): Promise<string> {
  const { lineId, lineName } = opts;

  console.log(`[dispatch] Good service recovery on ${lineName ?? lineId} line (${lineId}) — silent transition (dismissing lockscreen alert).`);

  if (typeof Notifications.dismissNotificationAsync === 'function') {
    try {
      await Notifications.dismissNotificationAsync(disruptionThreadId(lineId));
    } catch {
      // Graceful fallback
    }
  }

  return `silent_recovery_${lineId}`;
}

/**
 * Dispatches a notification informing the user that conditions are improving.
 * Overwrites previous disruption notification in place using the same line identifier.
 */
export async function presentServiceImprovingNotification(
  opts: PresentServiceImprovingOptions
): Promise<string> {
  const { lineId, lineName, statusDescription, reason, severity } = opts;

  // 3-mode contract: OFF = zero notices, including improving transitions.
  const deliveryMode = useUserPreferencesStore.getState().shushPreferences?.alertDeliveryMode || 'shush';
  if (deliveryMode === 'off') {
    console.log(
      `[dispatch] Delivery mode OFF — suppressing ${lineName} (${lineId}) service-improving banner entirely.`
    );
    return `suppressed_mode_off_${lineId}`;
  }

  // 1-Tap Silence Today: the line is silenced — the notification is STILL
  // DELIVERED but strictly without sound (no audible output from the app).
  const isSilencedToday = useUserPreferencesStore.getState().isLineSilencedToday(lineId);
  if (isSilencedToday) {
    console.log(
      `[dispatch] Delivering service-improving notification for ${lineName} (${lineId}) silently — line silenced today (sound: false).`
    );
  }

  const data: DisruptionNotificationPayload = {
    type: 'SERVICE_IMPROVING',
    lineId,
    lineName,
    status: statusDescription,
    reason,
    timestamp: Date.now(),
  };

  const bodyText = formatDisruptionNotificationBody({
    statusDescription,
    cause: reason,
  });

  // Mode already read at the entry gate (off early-return).
  // Silenced-today lines never play sound, even in loud delivery mode.
  const shouldPlaySound = deliveryMode === 'loud' && !isSilencedToday;
  const interruptionLevel =
    deliveryMode === 'shush'
      ? 'passive'
      : severity !== undefined && getSeverityRank(severity, statusDescription) >= 2
        ? 'timeSensitive'
        : 'active';

  return Notifications.scheduleNotificationAsync({
    identifier: disruptionThreadId(lineId),
    content: {
      title: `Service improving on ${lineName} line`,
      body: bodyText,
      categoryIdentifier: NOTIFICATION_CATEGORIES.COMMUTE_STATUS,
      data: data as unknown as Record<string, any>,
      sound: shouldPlaySound,
      interruptionLevel,
    },
    trigger: null,
  });
}
