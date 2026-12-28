import fs from 'fs';
import path from 'path';
import { Platform, AppState } from 'react-native';
import * as Notifications from 'expo-notifications';
import { createMMKV } from 'react-native-mmkv';
import { useUserPreferencesStore } from '../store/userPreferencesStore';
import {
  presentDisruptionNotification,
  presentServiceImprovingNotification,
} from '../services/notifications/dispatch';
import {
  syncAlertDeliveryMode,
  registerDevicePushToken,
} from '../services/notificationRegistrationService';
import { APP_CONFIG } from '../config/app.config';
import { ensureDeviceIdentity } from '../services/deviceIdentity';

jest.mock('expo-notifications', () => ({
  scheduleNotificationAsync: jest.fn().mockResolvedValue('notif-id-1'),
  dismissNotificationAsync: jest.fn().mockResolvedValue(undefined),
  getPresentedNotificationsAsync: jest.fn().mockResolvedValue([]),
  dismissAllNotificationsAsync: jest.fn().mockResolvedValue(undefined),
  setNotificationCategoryAsync: jest.fn().mockResolvedValue(undefined),
  getPermissionsAsync: jest.fn().mockResolvedValue({ granted: true, status: 'granted' }),
}));

jest.mock('../services/deviceIdentity', () => ({
  ensureDeviceIdentity: jest.fn().mockResolvedValue({
    userId: 'wave1-user-123',
    apiKey: 'wave1-api-key-456',
  }),
}));

jest.mock('../modules/my-commute-live-activity', () => ({
  __esModule: true,
  default: {
    startCommuteActivity: jest.fn().mockResolvedValue('act-1'),
    updateCommuteActivity: jest.fn().mockResolvedValue(undefined),
    endCommuteActivity: jest.fn().mockResolvedValue(undefined),
    reconcileShushDisruptionActivities: jest.fn().mockResolvedValue(undefined),
  },
  addPushToStartListener: jest.fn(() => ({ remove: jest.fn() })),
  addLiveActivityPushTokenListener: jest.fn(() => ({ remove: jest.fn() })),
  addActivityUpdateListener: jest.fn(() => ({ remove: jest.fn() })),
  getPushToStartToken: jest.fn().mockResolvedValue(null),
  getActiveLiveActivityTokens: jest.fn().mockResolvedValue([]),
}));

const mockedIdentity = ensureDeviceIdentity as jest.Mock;
const flushMicrotasks = async (rounds = 12) => {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
};

function setDeliveryMode(mode: 'loud' | 'shush' | 'off') {
  useUserPreferencesStore.setState({
    silencedLinesToday: {},
    shushPreferences: {
      alertDeliveryMode: mode,
      shushActivation: 'always',
      shushSchedule: { weekdays: [1, 2, 3, 4, 5], windows: [] },
      hasCompletedShushOnboarding: true,
      timeSensitiveGranted: false,
      timeSensitiveStatus: 'disabled',
    },
  });
}

describe('iOS JS Wave 1 invariants', () => {
  const originalFetch = global.fetch;
  const originalOS = Platform.OS;
  const originalVersion = Platform.Version;

  beforeEach(() => {
    jest.clearAllMocks();
    Platform.OS = 'ios';
    Object.defineProperty(Platform, 'Version', { value: '18.2', configurable: true });
    createMMKV({ id: 'background-storage' }).clearAll();
    createMMKV({ id: 'delivery-mode-queue' }).clearAll();
    createMMKV({ id: 'live-activity-token-queue' }).clearAll();
    createMMKV({ id: 'tier2-cache' }).clearAll();
    mockedIdentity.mockResolvedValue({
      userId: 'wave1-user-123',
      apiKey: 'wave1-api-key-456',
    });
    setDeliveryMode('shush');
  });

  afterEach(() => {
    global.fetch = originalFetch;
    Platform.OS = originalOS;
    Object.defineProperty(Platform, 'Version', { value: originalVersion, configurable: true });
  });

  describe('1. userPreferencesStore default alertHoursMode', () => {
    it('defaults fresh state to 24h / 00:00-23:59 in source', () => {
      const src = fs.readFileSync(
        path.resolve(__dirname, '../store/userPreferencesStore.ts'),
        'utf8'
      );
      expect(src).toMatch(/alertHoursMode:\s*'24h'/);
      expect(src).toMatch(/alertWindowStart:\s*'00:00'/);
      expect(src).toMatch(/alertWindowEnd:\s*'23:59'/);
    });
  });

  describe('2. backgroundTask severity rank parity', () => {
    it('uses getSeverityRank(currentSeverity, statusDescription) >= 2 instead of <= 6', () => {
      const src = fs.readFileSync(
        path.resolve(__dirname, '../services/backgroundTask.ts'),
        'utf8'
      );
      expect(src).toContain('getSeverityRank(currentSeverity, statusDescription) >= 2');
      expect(src).not.toContain('currentSeverity <= 6');
    });
  });

  describe('3. _layout.tsx foreground handler & duplicate AppState listener', () => {
    it('keeps off fully suppressed and shows silenced-today lines as quiet banners', () => {
      const src = fs.readFileSync(
        path.resolve(__dirname, '../app/_layout.tsx'),
        'utf8'
      );
      expect(src).not.toMatch(
        /if\s*\(\s*deliveryMode\s*===\s*'off'\s*\|\|\s*\(lineId\s*&&\s*useUserPreferencesStore\.getState\(\)\.isLineSilencedToday\(lineId\)\)/
      );
      expect(src).toMatch(
        /isLineSilencedToday\(lineId\)[\s\S]{0,300}shouldShowAlert:\s*true[\s\S]{0,120}shouldPlaySound:\s*false[\s\S]{0,120}shouldSetBadge:\s*true[\s\S]{0,120}shouldShowBanner:\s*true[\s\S]{0,120}shouldShowList:\s*true/
      );
    });

    it('removes duplicate AppState active flushPendingTokenSync call', () => {
      const src = fs.readFileSync(
        path.resolve(__dirname, '../app/_layout.tsx'),
        'utf8'
      );
      const appStateBlock = src.slice(src.indexOf("AppState.addEventListener('change'"));
      const endIdx = appStateBlock.indexOf('return () => {');
      expect(appStateBlock.slice(0, endIdx)).not.toContain('flushPendingTokenSync');
    });

    it('dismisses the matching Shush Live Activity card when tapping the card or Reroute deep link', () => {
      const src = fs.readFileSync(
        path.resolve(__dirname, '../app/_layout.tsx'),
        'utf8'
      );
      const handlerStart = src.indexOf('const handleWidgetUrl');
      const handlerEnd = src.indexOf('Linking.addEventListener', handlerStart);
      const block = src.slice(handlerStart, handlerEnd);
      expect(block).toContain("LiveActivityService.end('shush_tapped', 'shush', `disruption-${lineId}`)");
    });
  });

  describe('4. settings.tsx delivery mode transitions', () => {
    it('ends Live Activity when switching to loud mode', () => {
      const src = fs.readFileSync(
        path.resolve(__dirname, '../app/settings.tsx'),
        'utf8'
      );
      expect(src).toContain("LiveActivityService.end('switched_to_loud')");
    });

    it('dismisses only line-disruption notifications on switch to shush (never dismissAll)', () => {
      const src = fs.readFileSync(
        path.resolve(__dirname, '../app/settings.tsx'),
        'utf8'
      );
      expect(src).toContain('getPresentedNotificationsAsync');
      expect(src).toContain("line-disruption-");
      expect(src).toContain("show-disruption");
      expect(src).not.toContain('dismissAllNotificationsAsync');
      expect(src).toContain('CLAIM_REMINDER');
    });
  });

  describe('5. dispatch.ts interruptionLevel contract', () => {
    it('sets passive for shush, timeSensitive for severe in loud, active for minor in loud', async () => {
      setDeliveryMode('shush');
      await presentDisruptionNotification({
        lineId: 'victoria',
        lineName: 'Victoria',
        statusDescription: 'Severe Delays',
        severity: 6,
      });
      expect(
        (Notifications.scheduleNotificationAsync as jest.Mock).mock.calls[0][0].content
          .interruptionLevel
      ).toBe('passive');

      setDeliveryMode('loud');
      await presentDisruptionNotification({
        lineId: 'central',
        lineName: 'Central',
        statusDescription: 'Severe Delays',
        severity: 6,
      });
      expect(
        (Notifications.scheduleNotificationAsync as jest.Mock).mock.calls[1][0].content
          .interruptionLevel
      ).toBe('timeSensitive');

      await presentDisruptionNotification({
        lineId: 'jubilee',
        lineName: 'Jubilee',
        statusDescription: 'Minor Delays',
        severity: 9,
      });
      expect(
        (Notifications.scheduleNotificationAsync as jest.Mock).mock.calls[2][0].content
          .interruptionLevel
      ).toBe('active');
    });

    it('sets passive for shush and defaults active when severity is absent on service improving', async () => {
      setDeliveryMode('shush');
      await presentServiceImprovingNotification({
        lineId: 'northern',
        lineName: 'Northern',
        statusDescription: 'Severe Delays',
      });
      expect(
        (Notifications.scheduleNotificationAsync as jest.Mock).mock.calls[0][0].content
          .interruptionLevel
      ).toBe('passive');

      setDeliveryMode('loud');
      await presentServiceImprovingNotification({
        lineId: 'bakerloo',
        lineName: 'Bakerloo',
        statusDescription: 'Severe Delays',
      });
      expect(
        (Notifications.scheduleNotificationAsync as jest.Mock).mock.calls[1][0].content
          .interruptionLevel
      ).toBe('active');

      await presentServiceImprovingNotification({
        lineId: 'piccadilly',
        lineName: 'Piccadilly',
        statusDescription: 'Severe Delays',
        severity: 6,
      });
      expect(
        (Notifications.scheduleNotificationAsync as jest.Mock).mock.calls[2][0].content
          .interruptionLevel
      ).toBe('timeSensitive');
    });
  });

  describe('6. notificationRegistrationService.ts profile & version guards', () => {
    it('queues delivery mode instead of posting /api/profile when identity is missing', async () => {
      mockedIdentity.mockResolvedValue({ userId: undefined, apiKey: undefined });
      global.fetch = jest.fn();

      const res = await syncAlertDeliveryMode('off');
      expect(res).toEqual({ synced: false, queued: true });
      expect(global.fetch).not.toHaveBeenCalled();
      expect(
        createMMKV({ id: 'delivery-mode-queue' }).getString('pending_delivery_mode_sync')
      ).toBe('off');
    });

    it('discards stale pending delivery mode when newer mode already succeeded', async () => {
      createMMKV({ id: 'delivery-mode-queue' }).set('pending_delivery_mode_sync', 'loud');
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ ok: true }),
        text: async () => '',
      } as any);

      const res = await syncAlertDeliveryMode('shush');
      expect(res).toEqual({ synced: true, queued: false });
      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body).alertDeliveryMode).toBe(
        'shush'
      );
      expect(
        createMMKV({ id: 'delivery-mode-queue' }).getString('pending_delivery_mode_sync')
      ).toBeFalsy();
    });

    it('includes iosMajorVersion when registering device push token on iOS', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ success: true }),
        text: async () => '',
      } as any);

      const ok = await registerDevicePushToken('a'.repeat(64), ['victoria']);
      expect(ok).toBe(true);
      const body = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
      expect(body.iosMajorVersion).toBe(18);
    });

    it('omits iosMajorVersion when Platform.OS is not iOS or version is invalid', async () => {
      Platform.OS = 'android';
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ success: true }),
        text: async () => '',
      } as any);

      const ok = await registerDevicePushToken('b'.repeat(64), ['central']);
      expect(ok).toBe(true);
      const body = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
      expect(body.iosMajorVersion).toBeUndefined();
    });
  });

  describe('7. LiveActivityService Wave 1 invariants', () => {
    it('uses fetchWithTimeout (no bare fetch calls)', () => {
      const src = fs.readFileSync(
        path.resolve(__dirname, '../services/LiveActivityService.ts'),
        'utf8'
      );
      expect(src).toContain('fetchWithTimeout');
      expect(src).not.toMatch(/\bawait\s+fetch\s*\(/);
    });

    it('keeps buildPayload statusText <= 60 chars and reason populated cleanly', () => {
      const { LiveActivityService } = require('../services/LiveActivityService');
      const tier2 = createMMKV({ id: 'tier2-cache' });
      const nowIso = new Date().toISOString();
      tier2.set(
        'tier2:940GZZLUKSX',
        JSON.stringify({
          stationId: '940GZZLUKSX',
          lineId: 'piccadilly',
          grabbedAt: nowIso,
          arrivalsLastUpdated: nowIso,
          disruption: {
            isDisrupted: true,
            description: 'Part Suspended',
            reason:
              'Piccadilly Line: No service between Acton Town and Heathrow Terminals 2 & 3 while we fix a signal failure at Hatton Cross. SEVERE DELAYS on the rest of the line.',
          },
          platforms: [
            {
              platformName: 'Westbound',
              destinationName: 'Heathrow T5',
              expectedArrival: nowIso,
              timeToStation: 180,
            },
          ],
        })
      );

      const payload = LiveActivityService.buildPayload('940GZZLUKSX', 'piccadilly');
      expect(payload).not.toBeNull();
      expect(payload.statusText.length).toBeLessThanOrEqual(60);
      expect(payload.statusText).toBe('Part Suspended');
      expect(payload.reason).toContain('Acton Town');
    });

    it('dedupes recoverActiveLiveActivityTokens by (journeyId, activityId, token) and dismisses backup popup on live card token upload', async () => {
      jest.resetModules();
      const mod = require('../modules/my-commute-live-activity');
      const notifMock = require('expo-notifications');
      const appStateHook: { cb: ((state: string) => void) | null } = { cb: null };
      const appStateSpy = jest
        .spyOn(AppState, 'addEventListener')
        .mockImplementation((_evt: any, cb: any) => {
          appStateHook.cb = cb;
          return { remove: jest.fn() };
        });

      const tokenHex = 'a'.repeat(64);
      mod.getActiveLiveActivityTokens.mockResolvedValue([
        { journeyId: 'disruption-victoria', activityId: 'act-vic-1', token: tokenHex },
      ]);
      mod.getPushToStartToken.mockResolvedValue(null);
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ success: true }),
      } as any);

      const { LiveActivityService } = require('../services/LiveActivityService');
      try {
        LiveActivityService.initTokenListeners();
        await flushMicrotasks();

        expect(global.fetch).toHaveBeenCalledTimes(1);
        expect(notifMock.dismissNotificationAsync).toHaveBeenCalledWith(
          'line-disruption-victoria'
        );

        // Foreground again with the exact same (journeyId, activityId, token) — must dedupe!
        appStateHook.cb?.('active');
        await flushMicrotasks();

        const tokenPostCalls = (global.fetch as jest.Mock).mock.calls.filter(([u]) =>
          String(u).includes('/api/devices/tokens')
        );
        expect(tokenPostCalls).toHaveLength(1);

        // Foreground re-queries getPushToStartToken while unset and invokes reconcileShushDisruptionActivities
        expect(mod.getPushToStartToken.mock.calls.length).toBeGreaterThanOrEqual(2);
        expect(mod.default.reconcileShushDisruptionActivities).toHaveBeenCalledTimes(1);
      } finally {
        LiveActivityService._resetTokenListenersForTesting?.();
        appStateSpy.mockRestore();
      }
    });

    it('includes iosMajorVersion on pushToStart token upload and posts ended: true on local Shush end', async () => {
      jest.resetModules();
      const rn = require('react-native');
      rn.Platform.OS = 'ios';
      Object.defineProperty(rn.Platform, 'Version', { value: '18.2', configurable: true });
      const mod = require('../modules/my-commute-live-activity');
      const liveTokenHook: { cb: ((ev: any) => void) | null } = { cb: null };
      const activityUpdateHook: { cb: ((ev: any) => void) | null } = { cb: null };
      mod.addLiveActivityPushTokenListener.mockImplementation((cb: any) => {
        liveTokenHook.cb = cb;
        return { remove: jest.fn() };
      });
      mod.addActivityUpdateListener.mockImplementation((cb: any) => {
        activityUpdateHook.cb = cb;
        return { remove: jest.fn() };
      });
      const ptsHex = 'c'.repeat(64);
      const laHex = 'd'.repeat(64);
      const laHex2 = '1'.repeat(64);
      mod.getPushToStartToken.mockResolvedValue(ptsHex);
      mod.getActiveLiveActivityTokens.mockResolvedValue([]);
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ success: true }),
      } as any);

      const { LiveActivityService } = require('../services/LiveActivityService');
      try {
        LiveActivityService.initTokenListeners();
        await flushMicrotasks();

        const ptsCall = (global.fetch as jest.Mock).mock.calls.find(([u, init]) => {
          return (
            String(u).includes('/api/devices/tokens') &&
            JSON.parse(init.body).tokenType === 'pushToStart'
          );
        });
        expect(ptsCall).toBeDefined();
        expect(JSON.parse(ptsCall[1].body).iosMajorVersion).toBe(18);

        // Emit live activity token for disruption-central
        liveTokenHook.cb?.({
          journeyId: 'disruption-central',
          activityId: 'act-cen-1',
          token: laHex,
        });
        await flushMicrotasks();

        // Trigger supersede -> must POST ended: true with exact journeyId/activityId/token
        activityUpdateHook.cb?.({
          type: 'shush_superseded',
          journeyId: 'disruption-central',
          activityId: 'act-cen-1',
          lineId: 'central',
        });
        await flushMicrotasks();

        const endedCall = (global.fetch as jest.Mock).mock.calls.find(([u, init]) => {
          const b = JSON.parse(init.body);
          return String(u).includes('/api/devices/tokens') && b.ended === true && b.activityId === 'act-cen-1';
        });
        expect(endedCall).toBeDefined();
        expect(JSON.parse(endedCall[1].body)).toEqual(
          expect.objectContaining({
            tokenType: 'liveActivity',
            ended: true,
            journeyId: 'disruption-central',
            activityId: 'act-cen-1',
            token: laHex,
          })
        );

        // Emit another Shush card token and verify local end('switched_to_loud', 'shush') posts ended: true
        liveTokenHook.cb?.({
          journeyId: 'disruption-northern',
          activityId: 'act-nor-1',
          token: laHex2,
        });
        await flushMicrotasks();

        await LiveActivityService.end('switched_to_loud', 'shush');
        await flushMicrotasks();

        const localEndedCall = (global.fetch as jest.Mock).mock.calls.find(([u, init]) => {
          const b = JSON.parse(init.body);
          return String(u).includes('/api/devices/tokens') && b.ended === true && b.activityId === 'act-nor-1';
        });
        expect(localEndedCall).toBeDefined();
        expect(JSON.parse(localEndedCall[1].body)).toEqual(
          expect.objectContaining({
            tokenType: 'liveActivity',
            ended: true,
            journeyId: 'disruption-northern',
            activityId: 'act-nor-1',
            token: laHex2,
          })
        );
      } finally {
        LiveActivityService._resetTokenListenersForTesting?.();
      }
    });

    it('enforces monotonic guard in recordActiveActivityId so older sync never supersedes newer activity', async () => {
      jest.resetModules();
      const { createMMKV: mk } = require('react-native-mmkv');
      const queueMMKV = mk({ id: 'live-activity-token-queue' });
      queueMMKV.clearAll();

      const mod = require('../modules/my-commute-live-activity');
      const liveTokenHook: { cb: ((ev: any) => void) | null } = { cb: null };
      mod.addLiveActivityPushTokenListener.mockImplementation((cb: any) => {
        liveTokenHook.cb = cb;
        return { remove: jest.fn() };
      });
      mod.getPushToStartToken.mockResolvedValue(null);
      mod.getActiveLiveActivityTokens.mockResolvedValue([]);

      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ success: true }),
      } as any);

      const { LiveActivityService } = require('../services/LiveActivityService');
      try {
        LiveActivityService.initTokenListeners();

        // Newer activity arrives first
        liveTokenHook.cb?.({
          journeyId: 'disruption-jubilee',
          activityId: 'act-new',
          token: 'e'.repeat(64),
        });
        await flushMicrotasks();

        // Put an older queued item for the same journey with an earlier enqueuedAt
        queueMMKV.set(
          'pending_token_sync',
          JSON.stringify({
            'liveActivity:disruption-jubilee': {
              tokenType: 'liveActivity',
              token: 'f'.repeat(64),
              journeyId: 'disruption-jubilee',
              activityId: 'act-old',
              enqueuedAt: Date.now() - 60_000,
            },
          })
        );

        await LiveActivityService.flushPendingTokenSync();
        await flushMicrotasks();

        // Older activity must NOT have been uploaded over the newer one
        const oldPost = (global.fetch as jest.Mock).mock.calls.find(([_u, init]) => {
          const b = JSON.parse(init.body);
          return b.activityId === 'act-old';
        });
        expect(oldPost).toBeUndefined();
      } finally {
        LiveActivityService._resetTokenListenersForTesting?.();
      }
    });
  });

  describe('10. Shush-only App Group credential sync & early dedup', () => {
    it('syncs App Group credentials when resolveDeviceIdentity resolves without requiring a journey card', async () => {
      const mod = require('../modules/my-commute-live-activity').default;
      mod.syncDeviceCredentials = jest.fn().mockResolvedValue(undefined);
      const { LiveActivityService } = require('../services/LiveActivityService');
      try {
        LiveActivityService.initTokenListeners();
        await flushMicrotasks();
        expect(mod.syncDeviceCredentials).toHaveBeenCalledWith(
          APP_CONFIG.BACKEND_URL,
          'wave1-user-123',
          'wave1-api-key-456'
        );
      } finally {
        LiveActivityService._resetTokenListenersForTesting?.();
      }
    });

    it('wires reconcileShushDisruptionActivitiesEarly in startEarlyActivityTokenObserverIfNeeded and exposes syncDeviceCredentials', () => {
      const swift = fs.readFileSync(
        path.resolve(__dirname, '../modules/my-commute-live-activity/ios/MyCommuteLiveActivityModule.swift'),
        'utf8'
      );
      expect(swift).toContain('AsyncFunction("syncDeviceCredentials")');
      expect(swift).toContain('reconcileShushDisruptionActivitiesEarly()');
    });
  });

  // Sanity guard for unused import warning
  it('uses expected backend url', () => {
    expect(APP_CONFIG.BACKEND_URL).toBeTruthy();
  });
});
