/* eslint-disable @typescript-eslint/no-require-imports -- Jest module spies need lazy requires */
import fs from 'fs';
import path from 'path';
import { Alert, AppState, Linking, type AppStateStatus } from 'react-native';
import { renderHook } from '@testing-library/react-native';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import { usePillStore, showMorphPill } from '../store/pillStore';
import {
  useUserPreferencesStore,
  onFinishHydration,
} from '../store/userPreferencesStore';
import { useLineDataStore } from '../store/lineDataStore';
import { usePermissionOrchestrator } from '../store/permissionOrchestrator';
import {
  _resetForegroundClock,
  _getForegroundClockForTests,
  FIRST_DISMISSAL_COOLDOWN_MS,
  SECOND_DISMISSAL_COOLDOWN_MS,
} from '../hooks/usePrimerPill';

jest.mock('expo-location', () => ({
  hasServicesEnabledAsync: jest.fn().mockResolvedValue(true),
  getForegroundPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted', canAskAgain: true }),
  requestForegroundPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted', canAskAgain: true }),
  getBackgroundPermissionsAsync: jest.fn().mockResolvedValue({ status: 'undetermined', canAskAgain: true }),
  requestBackgroundPermissionsAsync: jest.fn().mockResolvedValue({ status: 'denied', canAskAgain: false }),
}));

jest.mock('expo-notifications', () => ({
  getPermissionsAsync: jest.fn().mockResolvedValue({ status: 'undetermined', canAskAgain: true }),
  requestPermissionsAsync: jest.fn().mockResolvedValue({ status: 'denied', canAskAgain: false }),
  addPushTokenListener: jest.fn(),
  getExpoPushTokenAsync: jest.fn().mockResolvedValue({ data: 'mock-token' }),
  setNotificationCategoryAsync: jest.fn(),
  scheduleNotificationAsync: jest.fn().mockResolvedValue('mock-id'),
  cancelScheduledNotificationAsync: jest.fn().mockResolvedValue(undefined),
}));

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

describe('Primer Pill Clickability, Persistence & Smart Trigger', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    (Location.hasServicesEnabledAsync as jest.Mock).mockResolvedValue(true);
    _resetForegroundClock();
    usePillStore.getState().clearPill();
    usePillStore.setState({ primerLastShown: null });
    useUserPreferencesStore.setState({
      primerPillPresentationCount: 0,
      primerPillLastDismissedAt: null,
      primerLastShown: null,
      primerDismissalSessionCount: null,
      sessionCount: 0,
      selectedLines: ['victoria'],
    } as any);
    useLineDataStore.getState().clearStore();
    usePermissionOrchestrator.setState({
      permissions: {
        locationWhenInUse: { decision: 'granted', lastAskedAt: null, askCount: 1 },
        locationAlways: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
        notifications: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
        calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
      },
    });
  });

  describe('A. Tap handling in use-dismiss-gesture.ts', () => {
    it('configures .minDistance(10) on Gesture.Pan() so micro-movement taps are not stolen', () => {
      const minDistanceCalls: number[] = [];
      const panChain: any = {
        minDistance: jest.fn((d: number) => {
          minDistanceCalls.push(d);
          return panChain;
        }),
        onBegin: jest.fn(() => panChain),
        onChange: jest.fn(() => panChain),
        onEnd: jest.fn(() => panChain),
        onFinalize: jest.fn(() => panChain),
      };
      const tapChain: any = {
        onEnd: jest.fn(() => tapChain),
      };

      jest.isolateModules(() => {
        jest.doMock('react', () => ({
          useMemo: (fn: () => unknown) => fn(),
        }));
        jest.doMock('react-native-gesture-handler', () => ({
          Gesture: {
            Pan: jest.fn(() => panChain),
            Tap: jest.fn(() => tapChain),
            Exclusive: jest.fn((...args: unknown[]) => ({ exclusive: args })),
          },
        }));
        jest.doMock('react-native-reanimated', () => ({
          withSpring: jest.fn((v: unknown) => v),
          runOnJS: jest.fn((fn: unknown) => fn),
        }));

                const { useDismissGesture } = require('../components/DynamicIslandBanner/hooks/use-dismiss-gesture');
        useDismissGesture({
          offset: { value: 0 },
          onDismiss: jest.fn(),
          onPress: jest.fn(),
        });
      });

      expect(minDistanceCalls).toContain(10);
    });
  });

  describe('B. Persistent primer display in pillStore.ts', () => {
    it('sets durationMs: null in showMorphPill for both notifications and location', () => {
      showMorphPill('notifications');
      expect(usePillStore.getState().active?.durationMs).toBeNull();

      usePillStore.getState().clearPill();

      showMorphPill('location');
      expect(usePillStore.getState().active?.durationMs).toBeNull();
    });
  });

  describe('C. Settings test primer pills & iOS usage strings', () => {
    it('wires { primer: false }, PRIMER_PILL_COPY, PRIMER_PILL_HEIGHT, and dynamic isPrimerSettingsOnly on both test primer handlers in settings.tsx', () => {
      const settingsSrc = fs.readFileSync(
        path.resolve(__dirname, '../app/settings.tsx'),
        'utf8'
      );

      const disruptionBlock = settingsSrc.slice(
        settingsSrc.indexOf('handleTriggerTestDisruptionPrimer'),
        settingsSrc.indexOf('handleTriggerTestTrackingPrimer')
      );
      const trackingBlock = settingsSrc.slice(
        settingsSrc.indexOf('handleTriggerTestTrackingPrimer'),
        settingsSrc.indexOf('handleTriggerTestGoodServiceRecovery')
      );

      expect(disruptionBlock).toContain('durationMs: null');
      expect(disruptionBlock).toContain('onAction');
      expect(disruptionBlock).toContain('onPress');
      expect(disruptionBlock).toContain('requestPermission');
      expect(disruptionBlock).toContain('primer: false');
      expect(disruptionBlock).toContain('PRIMER_PILL_COPY');
      expect(disruptionBlock).toContain('PRIMER_PILL_HEIGHT');
      expect(disruptionBlock).toContain('isPrimerSettingsOnly');
      expect(disruptionBlock).toContain('Linking.openSettings');

      expect(trackingBlock).toContain('durationMs: null');
      expect(trackingBlock).toContain('onAction');
      expect(trackingBlock).toContain('onPress');
      expect(trackingBlock).toContain('requestPermission');
      expect(trackingBlock).toContain('primer: false');
      expect(trackingBlock).toContain('PRIMER_PILL_COPY');
      expect(trackingBlock).toContain('PRIMER_PILL_HEIGHT');
      expect(trackingBlock).toContain('isPrimerSettingsOnly');
      expect(trackingBlock).toContain('Linking.openSettings');
    });

    it('updates settings.tsx primer QA row labels and preserves undetermined locationAlways in checkOsPermissions', () => {
      const settingsSrc = fs.readFileSync(
        path.resolve(__dirname, '../app/settings.tsx'),
        'utf8'
      );

      expect(settingsSrc).not.toContain('(84pt)');
      expect(settingsSrc).not.toContain('Auto-dismisses in 5s');
      expect(settingsSrc).not.toContain('(126pt)');
      expect(settingsSrc).not.toContain('(112pt)');
      expect(settingsSrc).toContain('(96pt)');
      expect(settingsSrc).toContain('Swipe up to dismiss');

      const checkOsBlock = settingsSrc.slice(
        settingsSrc.indexOf('const checkOsPermissions'),
        settingsSrc.indexOf('const handleRequestNotificationPermission')
      );
      expect(checkOsBlock).toContain("locBg.status === 'denied' || locBg.canAskAgain === false");
    });

    it('aligns Always location usage descriptions in app.json and Info.plist with Lock Screen departures at stations', () => {
      const appJson = JSON.parse(
        fs.readFileSync(path.resolve(__dirname, '../app.json'), 'utf8')
      );
      const plistSrc = fs.readFileSync(
        path.resolve(__dirname, '../ios/MyCommute/Info.plist'),
        'utf8'
      );

      const alwaysInUse = appJson.expo.ios.infoPlist.NSLocationAlwaysAndWhenInUseUsageDescription;
      const alwaysOnly = appJson.expo.ios.infoPlist.NSLocationAlwaysUsageDescription;
      const locPlugin = appJson.expo.plugins.find(
        (p: unknown) => Array.isArray(p) && p[0] === 'expo-location'
      );

      expect(alwaysInUse).toBe(alwaysOnly);
      expect(alwaysInUse.toLowerCase()).toContain('station');
      expect(alwaysInUse.toLowerCase()).toContain('lock screen');
      expect(locPlugin[1].locationAlwaysAndWhenInUsePermission).toBe(alwaysInUse);
      expect(locPlugin[1].locationAlwaysPermission).toBe(alwaysInUse);

      expect(plistSrc).toContain(
        `<key>NSLocationAlwaysAndWhenInUseUsageDescription</key>\n    <string>${alwaysInUse}</string>`
      );
      expect(plistSrc).toContain(
        `<key>NSLocationAlwaysUsageDescription</key>\n    <string>${alwaysOnly}</string>`
      );
    });
  });

  describe('D. Escalating backoff + disruption wake-up', () => {
    it('adds primerPillLastDismissedAt (default null) and recordPrimerPillDismissal() to userPreferencesStore', () => {
      const state = useUserPreferencesStore.getState() as any;
      expect(state.primerPillLastDismissedAt).toBeNull();
      expect(typeof state.recordPrimerPillDismissal).toBe('function');

      const before = Date.now();
      state.recordPrimerPillDismissal();
      const after = Date.now();

      const updated = useUserPreferencesStore.getState() as any;
      expect(updated.primerPillPresentationCount).toBe(1);
      expect(updated.primerPillLastDismissedAt).toBeGreaterThanOrEqual(before);
      expect(updated.primerPillLastDismissedAt).toBeLessThanOrEqual(after);
    });

    it('enforces 1h after 1st, 24h OR the 4th real open after 2nd, and permanent stop at 3rd', () => {
            const { evaluate, MAX_PRIMER_DISMISSALS } = require('../hooks/usePrimerPill');
      expect(MAX_PRIMER_DISMISSALS).toBe(3);
      expect(FIRST_DISMISSAL_COOLDOWN_MS).toBe(HOUR_MS);
      expect(SECOND_DISMISSAL_COOLDOWN_MS).toBe(DAY_MS);

      const now = Date.now();

      // count = 1, dismissed 59m ago -> blocked
      useUserPreferencesStore.setState({
        primerPillPresentationCount: 1,
        primerPillLastDismissedAt: now - 59 * 60 * 1000,
      } as any);
      evaluate();
      expect(usePillStore.getState().active).toBeNull();

      // count = 1, dismissed 61m ago -> allowed
      useUserPreferencesStore.setState({
        primerPillPresentationCount: 1,
        primerPillLastDismissedAt: now - HOUR_MS - 60 * 1000,
      } as any);
      evaluate();
      expect(usePillStore.getState().active?.kind).toBe('primer');

      usePillStore.getState().clearPill();
      usePillStore.setState({ primerLastShown: null });

      // count = 2, 23h ago and only 3 real opens since -> still blocked
      useUserPreferencesStore.setState({
        primerPillPresentationCount: 2,
        primerPillLastDismissedAt: now - 23 * HOUR_MS,
        sessionCount: 12,
        primerDismissalSessionCount: 9,
      } as any);
      evaluate();
      expect(usePillStore.getState().active).toBeNull();

      // count = 2, same 23h window but the 4th real open has landed -> allowed
      useUserPreferencesStore.setState({
        primerPillPresentationCount: 2,
        primerPillLastDismissedAt: now - 23 * HOUR_MS,
        sessionCount: 13,
        primerDismissalSessionCount: 9,
      } as any);
      evaluate();
      expect(usePillStore.getState().active?.kind).toBe('primer');

      usePillStore.getState().clearPill();
      usePillStore.setState({ primerLastShown: null });

      // count = 2, 24h + 1s ago with zero new opens -> allowed by the clock
      useUserPreferencesStore.setState({
        primerPillPresentationCount: 2,
        primerPillLastDismissedAt: now - DAY_MS - 1000,
        sessionCount: 9,
        primerDismissalSessionCount: 9,
      } as any);
      evaluate();
      expect(usePillStore.getState().active?.kind).toBe('primer');

      usePillStore.getState().clearPill();
      usePillStore.setState({ primerLastShown: null });

      // count = 3, dismissed 30d ago -> permanently blocked
      useUserPreferencesStore.setState({
        primerPillPresentationCount: 3,
        primerPillLastDismissedAt: now - 30 * DAY_MS,
      } as any);
      evaluate();
      expect(usePillStore.getState().active).toBeNull();
    });

    it('re-arms the first primer on the next app open, even inside the hour', () => {
            const { evaluate, noteAppForeground } = require('../hooks/usePrimerPill');
      const now = Date.now();

      // Same session: foreground clock is older than the dismissal -> still cooling down.
      noteAppForeground(now - 10 * 60 * 1000);
      useUserPreferencesStore.setState({
        primerPillPresentationCount: 1,
        primerPillLastDismissedAt: now - 5 * 60 * 1000,
      } as any);
      evaluate();
      expect(usePillStore.getState().active).toBeNull();

      // User closed and reopened the app -> new foreground boundary wins over the 1h window.
      noteAppForeground(now);
      evaluate();
      expect(usePillStore.getState().active?.kind).toBe('primer');
    });

    it('keeps the second dismissal quiet on a new app open inside 24h, then re-arms at the 4th real open', () => {
            const { evaluate, noteAppForeground } = require('../hooks/usePrimerPill');
      const now = Date.now();
      const dismissedAt = now - 5 * 60 * 1000;

      useUserPreferencesStore.setState({
        primerPillPresentationCount: 2,
        primerPillLastDismissedAt: dismissedAt,
        sessionCount: 10,
        primerDismissalSessionCount: 10,
      } as any);

      noteAppForeground(now - 10 * 60 * 1000);
      evaluate();
      expect(usePillStore.getState().active).toBeNull();

      // A single new app open does NOT bypass the 24h window after strike two.
      noteAppForeground(now);
      evaluate();
      expect(usePillStore.getState().active).toBeNull();

      // The 4th real open after the dismissal re-arms the pill.
      useUserPreferencesStore.setState({
        primerPillPresentationCount: 2,
        primerPillLastDismissedAt: dismissedAt,
        sessionCount: 14,
        primerDismissalSessionCount: 10,
      } as any);
      evaluate();
      expect(usePillStore.getState().active?.kind).toBe('primer');
    });

    it('does not let a legacy null dismissal snapshot bypass the 24h window', () => {
      const { evaluate } = require('../hooks/usePrimerPill');
      const now = Date.now();

      // Legacy row: two strikes, no session snapshot, many sessions elapsed.
      useUserPreferencesStore.setState({
        primerPillPresentationCount: 2,
        primerPillLastDismissedAt: now - 5 * 60 * 1000,
        primerDismissalSessionCount: null,
        sessionCount: 40,
      } as any);
      evaluate();
      expect(usePillStore.getState().active).toBeNull();

      // The 24h clock still re-arms it.
      useUserPreferencesStore.setState({
        primerPillPresentationCount: 2,
        primerPillLastDismissedAt: now - DAY_MS - 1000,
        primerDismissalSessionCount: null,
        sessionCount: 40,
      } as any);
      evaluate();
      expect(usePillStore.getState().active?.kind).toBe('primer');
    });

    it('stamps the launch boundary once per process, so a PillTriggers remount cannot clear the cooldown', () => {
            const {
        noteLaunchForeground,
        _getForegroundClockForTests,
      } = require('../hooks/usePrimerPill');

      noteLaunchForeground(1000);
      noteLaunchForeground(5000);
      expect(_getForegroundClockForTests()).toBe(1000);
    });

    it('re-arms only on a real background -> active return, never on inactive (Control Center / system dialog)', () => {
            const {
        noteAppForeground,
        noteAppStateChange,
        _getForegroundClockForTests,
      } = require('../hooks/usePrimerPill');

      noteAppForeground(1000);
      noteAppStateChange('inactive');
      noteAppStateChange('active');
      expect(_getForegroundClockForTests()).toBe(1000);

      noteAppStateChange('background');
      noteAppStateChange('active');
      expect(_getForegroundClockForTests()).toBeGreaterThan(1000);
    });

    it('wires the AppState listener and the launch latch inside the hook', () => {
      const hookSrc = fs.readFileSync(
        path.resolve(__dirname, '../hooks/usePrimerPill.ts'),
        'utf8'
      );
      expect(hookSrc).toMatch(
        /AppState\.addEventListener\(\s*'change',\s*noteAppStateChange,?\s*\)/
      );
      expect(hookSrc).toContain('noteLaunchForeground();');
    });

    it('never locks the commuter out when the wall clock moves backwards', () => {
            const { evaluate } = require('../hooks/usePrimerPill');
      const now = Date.now();

      useUserPreferencesStore.setState({
        primerPillPresentationCount: 1,
        primerPillLastDismissedAt: now + HOUR_MS,
      } as any);
      evaluate();
      expect(usePillStore.getState().active?.kind).toBe('primer');
    });

    it('bypasses 1h/7d cooldown on watched line disruption when count < 3, but NEVER bypasses count >= 3 or granted state', () => {
            const { evaluate } = require('../hooks/usePrimerPill');
      const now = Date.now();

      // Watched line 'victoria' has Minor Delays (severity 9 !== good)
      useLineDataStore.getState().setLines([
        {
          id: 'victoria',
          name: 'Victoria',
          color: '#0098D4',
          status: 'Minor Delays',
          status_severity: 9,
        },
      ]);

      // count = 2, dismissed 1 minute ago -> bypassed because watched line is disrupted
      useUserPreferencesStore.setState({
        primerPillPresentationCount: 2,
        primerPillLastDismissedAt: now - 60_000,
        selectedLines: ['victoria'],
      } as any);
      evaluate();
      expect(usePillStore.getState().active?.kind).toBe('primer');

      usePillStore.getState().clearPill();
      usePillStore.setState({ primerLastShown: null });

      // count = 3 -> NEVER bypassed even with severe delays
      useLineDataStore.getState().setLines([
        {
          id: 'victoria',
          name: 'Victoria',
          color: '#0098D4',
          status: 'Severe Delays',
          status_severity: 6,
        },
      ]);
      useUserPreferencesStore.setState({
        primerPillPresentationCount: 3,
        primerPillLastDismissedAt: now - 60_000,
        selectedLines: ['victoria'],
      } as any);
      evaluate();
      expect(usePillStore.getState().active).toBeNull();

      // Granted state -> NEVER bypassed even with count = 0 and severe delays
      useUserPreferencesStore.setState({
        primerPillPresentationCount: 0,
        primerPillLastDismissedAt: null,
        selectedLines: ['victoria'],
      } as any);
      usePermissionOrchestrator.setState({
        permissions: {
          locationWhenInUse: { decision: 'granted', lastAskedAt: null, askCount: 1 },
          locationAlways: { decision: 'granted', lastAskedAt: null, askCount: 1 },
          notifications: { decision: 'granted', lastAskedAt: null, askCount: 1 },
          calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
        },
      });
      evaluate();
      expect(usePillStore.getState().active).toBeNull();
    });

    it('records dismissal only when AppState.currentState === active', () => {
            const { evaluate } = require('../hooks/usePrimerPill');
      evaluate();
      const pill = usePillStore.getState().active;
      expect(pill).not.toBeNull();

      const originalCurrentState = AppState.currentState;
      try {
        Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true });
        pill?.onDismiss?.();
        expect(useUserPreferencesStore.getState().primerPillPresentationCount).toBe(0);
        expect((useUserPreferencesStore.getState() as any).primerPillLastDismissedAt).toBeNull();

        Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
        pill?.onDismiss?.();
        expect(useUserPreferencesStore.getState().primerPillPresentationCount).toBe(1);
        expect((useUserPreferencesStore.getState() as any).primerPillLastDismissedAt).not.toBeNull();
      } finally {
        Object.defineProperty(AppState, 'currentState', { value: originalCurrentState, configurable: true });
      }
    });

    it('keeps user in-app after fresh prompt Don\'t Allow, and opens Linking.openSettings() only when OS was already blocked', async () => {
      const openSettingsSpy = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
      const orchestrator = require('../store/permissionOrchestrator');
      const reqSpy = jest.spyOn(orchestrator, 'requestPermission').mockResolvedValueOnce('denied');

            const { evaluate } = require('../hooks/usePrimerPill');
      evaluate();
      const pill = usePillStore.getState().active;
      expect(pill).not.toBeNull();
      expect(pill?.actionLabel).toBe('Turn on');

      pill?.onAction?.();
      await new Promise((r) => setTimeout(r, 0));

      expect(reqSpy).toHaveBeenCalledWith(
        'notifications',
        expect.any(String),
        expect.objectContaining({ primer: false })
      );
      expect(openSettingsSpy).not.toHaveBeenCalled();

      // Now mark OS as already blocked before tap -> CTA becomes Open Settings and opens Settings directly
      usePillStore.getState().clearPill();
      usePillStore.setState({ primerLastShown: null });
      usePermissionOrchestrator.setState({
        permissions: {
          locationWhenInUse: { decision: 'granted', lastAskedAt: null, askCount: 1 },
          locationAlways: { decision: 'not_asked', lastAskedAt: null, askCount: 0, osBlocked: false },
          notifications: { decision: 'denied', lastAskedAt: null, askCount: 1, osBlocked: true },
          calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
        },
      });
      reqSpy.mockClear();

      evaluate();
      const blockedPill = usePillStore.getState().active;
      expect(blockedPill?.actionLabel).toBe('Enable Notifications');
      blockedPill?.onPress?.();
      await new Promise((r) => setTimeout(r, 0));

      expect(reqSpy).not.toHaveBeenCalled();
      expect(openSettingsSpy).toHaveBeenCalledTimes(1);
    });

    it('subscribes to useLineDataStore in usePrimerPill hook', () => {
      const hookSrc = fs.readFileSync(
        path.resolve(__dirname, '../hooks/usePrimerPill.ts'),
        'utf8'
      );
      expect(hookSrc).toContain('useLineDataStore.subscribe');
    });

    it('invokes active.onDismiss on swipe-up of persistent (durationMs: null) pill without clobbering preempting pills', () => {
            const pillStoreModule = require('../store/pillStore');
      expect(typeof pillStoreModule.dismissActivePillIfMatching).toBe('function');

      const layoutSrc = fs.readFileSync(
        path.resolve(__dirname, '../app/_layout.tsx'),
        'utf8'
      );
      expect(layoutSrc).toContain('dismissActivePillIfMatching');

      const onDismiss = jest.fn();
      showMorphPill('notifications', { onDismiss });
      expect(usePillStore.getState().active?.durationMs).toBeNull();

      // Swipe-up dismissal of the active primer pill invokes its onDismiss and clears the store
      pillStoreModule.dismissActivePillIfMatching('primer-notifications');
      expect(onDismiss).toHaveBeenCalledTimes(1);
      expect(usePillStore.getState().active).toBeNull();

      // Preemption: if a higher-priority pill replaced the primer, dismissing the old primer
      // must NOT clobber the new active pill or fire its onDismiss
      const newOnDismiss = jest.fn();
      usePillStore.getState().requestPill({
        kind: 'disruption',
        id: 'disruption-victoria',
        title: 'Victoria',
        message: 'Severe Delays',
        accent: '#FF3B30',
        onDismiss: newOnDismiss,
      });
      pillStoreModule.dismissActivePillIfMatching('primer-notifications');
      expect(newOnDismiss).not.toHaveBeenCalled();
      expect(usePillStore.getState().active?.id).toBe('disruption-victoria');
    });
  });

  describe('E. Second permission rotation cooldown: 1h OR next app open', () => {
    it('blocks second permission within 1 hour in the same session', () => {
            const { evaluate, noteAppForeground } = require('../hooks/usePrimerPill');
      const now = Date.now();

      noteAppForeground(now);
      // Both permissions missing: notifications and locationAlways
      usePermissionOrchestrator.setState({
        permissions: {
          locationWhenInUse: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          locationAlways: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          notifications: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
        },
      });

      // First evaluation shows notifications primer
      evaluate();
      expect(usePillStore.getState().active?.id).toBe('primer-notifications');

      // Clear the visual pill (e.g. user dismissed or timed out without setting lockout)
      usePillStore.getState().clearPill();

      // Within 1 hour in same session (30 mins later)
      jest.spyOn(Date, 'now').mockReturnValue(now + 30 * 60 * 1000);
      evaluate();
      // Second permission must NOT show yet — quiet in same session
      expect(usePillStore.getState().active).toBeNull();
    });

    it('triggers second permission after 1 hour in the same session', () => {
            const { evaluate, noteAppForeground, ROTATION_COOLDOWN_MS } = require('../hooks/usePrimerPill');
      expect(ROTATION_COOLDOWN_MS).toBe(HOUR_MS);
      const now = Date.now();

      noteAppForeground(now);
      usePermissionOrchestrator.setState({
        permissions: {
          locationWhenInUse: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          locationAlways: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          notifications: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
        },
      });

      // First evaluation shows notifications
      evaluate();
      expect(usePillStore.getState().active?.id).toBe('primer-notifications');
      usePillStore.getState().clearPill();

      // 61 minutes later in the same session
      jest.spyOn(Date, 'now').mockReturnValue(now + 61 * 60 * 1000);
      evaluate();
      // Second permission (locationAlways) triggers!
      expect(usePillStore.getState().active?.id).toBe('primer-locationAlways');
    });

    it('triggers second permission on next app open even within the 1-hour window', () => {
            const { evaluate, noteAppForeground } = require('../hooks/usePrimerPill');
      const now = Date.now();

      noteAppForeground(now);
      usePermissionOrchestrator.setState({
        permissions: {
          locationWhenInUse: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          locationAlways: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          notifications: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
        },
      });

      // First evaluation shows notifications
      evaluate();
      expect(usePillStore.getState().active?.id).toBe('primer-notifications');
      usePillStore.getState().clearPill();

      // 5 minutes later, user returns to app (new app open / session)
      const reopenTime = now + 5 * 60 * 1000;
      jest.spyOn(Date, 'now').mockReturnValue(reopenTime);
      noteAppForeground(reopenTime);

      evaluate();
      // Next app open bypasses the 1h window and triggers the second permission!
      expect(usePillStore.getState().active?.id).toBe('primer-locationAlways');
    });

    it('persists primerLastShown in userPreferencesStore and triggers second permission on cold start', () => {
            const { evaluate, noteLaunchForeground, _resetForegroundClock } = require('../hooks/usePrimerPill');
      const pastTime = Date.now() - 10 * 60 * 1000;

      // Simulate state after previous session: userPreferencesStore persisted primerLastShown
      _resetForegroundClock();
      usePillStore.setState({ primerLastShown: null }); // In-memory pillStore was lost on process kill
      useUserPreferencesStore.setState({
        primerLastShown: { key: 'notifications', at: pastTime },
        primerPillPresentationCount: 0,
        primerPillLastDismissedAt: null,
      } as any);

      usePermissionOrchestrator.setState({
        permissions: {
          locationWhenInUse: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          locationAlways: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          notifications: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
        },
      });

      // Cold start: launch boundary stamped now
      const coldStartTime = Date.now();
      noteLaunchForeground(coldStartTime);

      evaluate();
      // On cold start, it recovers past shown key from userPreferencesStore and shows the second permission!
      expect(usePillStore.getState().active?.id).toBe('primer-locationAlways');
    });

    it('alternates back to first permission on subsequent app open', () => {
            const { evaluate, noteAppForeground } = require('../hooks/usePrimerPill');
      let currentTime = 100000;
      jest.spyOn(Date, 'now').mockImplementation(() => currentTime);

      noteAppForeground(currentTime);
      usePermissionOrchestrator.setState({
        permissions: {
          locationWhenInUse: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          locationAlways: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          notifications: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
        },
      });

      // Session 1: notifications shown
      evaluate();
      expect(usePillStore.getState().active?.id).toBe('primer-notifications');
      usePillStore.getState().clearPill();

      // Session 2: locationAlways shown
      currentTime += 2 * 60 * 1000;
      noteAppForeground(currentTime);
      evaluate();
      expect(usePillStore.getState().active?.id).toBe('primer-locationAlways');
      usePillStore.getState().clearPill();

      // Session 3: alternates back to notifications
      currentTime += 2 * 60 * 1000;
      noteAppForeground(currentTime);
      evaluate();
      expect(usePillStore.getState().active?.id).toBe('primer-notifications');
    });

    it('suppresses second permission in same session even after first permission is granted', () => {
            const { evaluate, noteAppForeground } = require('../hooks/usePrimerPill');
      const now = Date.now();
      noteAppForeground(now);

      usePermissionOrchestrator.setState({
        permissions: {
          locationWhenInUse: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          locationAlways: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          notifications: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
        },
      });

      // Session 1: notifications shown
      evaluate();
      expect(usePillStore.getState().active?.id).toBe('primer-notifications');

      // User grants notifications
      usePermissionOrchestrator.setState({
        permissions: {
          locationWhenInUse: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          locationAlways: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          notifications: { decision: 'granted', lastAskedAt: now, askCount: 1 },
          calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
        },
      });

      // 10 seconds later in the SAME session:
      jest.spyOn(Date, 'now').mockReturnValue(now + 10 * 1000);
      evaluate();

      // Second permission (locationAlways) must NOT drop immediately!
      expect(usePillStore.getState().active).toBeNull();

      // On next app open: second permission is allowed to show
      const nextOpen = now + 5 * 60 * 1000;
      jest.spyOn(Date, 'now').mockReturnValue(nextOpen);
      noteAppForeground(nextOpen);
      evaluate();
      expect(usePillStore.getState().active?.id).toBe('primer-locationAlways');
    });
  });

  describe('F. OS permission state, canAskAgain === false, and test-* isolation', () => {
    it('checks canAskAgain === false explicitly and preserves granted mocks without canAskAgain + provisional iOS flags', async () => {
      const { refreshPermissionStateFromOs, isPrimerSettingsOnly } = require('../store/permissionOrchestrator');

      (Location.getForegroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'granted' });
      (Location.getBackgroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'granted' });
      (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({
        status: 'undetermined',
        ios: { status: 3, allowsAlert: true },
      });

      await refreshPermissionStateFromOs();
      expect(usePermissionOrchestrator.getState().permissions.locationWhenInUse.decision).toBe('granted');
      expect(usePermissionOrchestrator.getState().permissions.locationAlways.decision).toBe('granted');
      expect(usePermissionOrchestrator.getState().permissions.notifications.decision).toBe('granted');
      expect(isPrimerSettingsOnly('locationAlways')).toBe(false);
      expect(isPrimerSettingsOnly('notifications')).toBe(false);

      // Denied with canAskAgain: true leaves osBlocked false; canAskAgain: false sets osBlocked true
      (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({
        status: 'denied',
        canAskAgain: true,
      });
      await refreshPermissionStateFromOs();
      expect((usePermissionOrchestrator.getState().permissions.notifications as any).osBlocked).toBe(false);
      expect(isPrimerSettingsOnly('notifications')).toBe(false);

      (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({
        status: 'denied',
        canAskAgain: false,
      });
      await refreshPermissionStateFromOs();
      expect((usePermissionOrchestrator.getState().permissions.notifications as any).osBlocked).toBe(true);
      expect(isPrimerSettingsOnly('notifications')).toBe(true);
    });

    it('preserves undetermined and prior osBlocked locationAlways across EXBackgroundLocation cold-start reset', async () => {
      const { refreshPermissionStateFromOs, isPrimerSettingsOnly } = require('../store/permissionOrchestrator');

      (Location.getForegroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'granted', canAskAgain: true });
      (Location.getBackgroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'undetermined', canAskAgain: true });
      (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'undetermined', canAskAgain: true });

      // Fresh user: undetermined must stay not_asked
      await refreshPermissionStateFromOs();
      expect(usePermissionOrchestrator.getState().permissions.locationAlways.decision).toBe('not_asked');
      expect(isPrimerSettingsOnly('locationAlways')).toBe(false);
      expect(usePermissionOrchestrator.getState().permissions.notifications.decision).toBe('not_asked');

      // Previously declined Always (osBlocked: true) on cold restart where EXBackgroundLocation reports undetermined
      (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'granted', canAskAgain: true });
      usePermissionOrchestrator.setState({
        permissions: {
          locationWhenInUse: { decision: 'granted', lastAskedAt: null, askCount: 1 },
          locationAlways: { decision: 'denied', lastAskedAt: Date.now() - DAY_MS, askCount: 1, osBlocked: true },
          notifications: { decision: 'granted', lastAskedAt: null, askCount: 1 },
          calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
        } as any,
      });
      await refreshPermissionStateFromOs();
      expect(usePermissionOrchestrator.getState().permissions.locationAlways.decision).toBe('denied');
      expect((usePermissionOrchestrator.getState().permissions.locationAlways as any).osBlocked).toBe(true);
      expect(isPrimerSettingsOnly('locationAlways')).toBe(true);

      // evaluate() renders Open Settings CTA for blocked locationAlways
      const { evaluate } = require('../hooks/usePrimerPill');
      evaluate();
      expect(usePillStore.getState().active?.id).toBe('primer-locationAlways');
      expect(usePillStore.getState().active?.actionLabel).toBe('Enable Location');
    });

    it('heals stale denied/osBlocked when live iOS reports foreground location or notifications undetermined (missing Settings rows)', async () => {
      const { refreshPermissionStateFromOs, isPrimerSettingsOnly } = require('../store/permissionOrchestrator');
      const { evaluate } = require('../hooks/usePrimerPill');

      // Simulate stale poisoned MMKV state while OS has never prompted Location or Notifications
      usePermissionOrchestrator.setState({
        permissions: {
          locationWhenInUse: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          locationAlways: { decision: 'denied', lastAskedAt: Date.now() - DAY_MS, askCount: 1, osBlocked: true },
          notifications: { decision: 'denied', lastAskedAt: Date.now() - DAY_MS, askCount: 1, osBlocked: true },
          calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
        } as any,
      });

      // Even before async OS refresh finishes, never route locationAlways to Settings when WhenInUse was never asked
      expect(isPrimerSettingsOnly('locationAlways')).toBe(false);

      (Location.getForegroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'undetermined', canAskAgain: true });
      (Location.getBackgroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'undetermined', canAskAgain: true });
      (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'undetermined', canAskAgain: true });

      await refreshPermissionStateFromOs();

      const perms = usePermissionOrchestrator.getState().permissions as any;
      expect(perms.locationWhenInUse.decision).toBe('not_asked');
      expect(perms.locationWhenInUse.osBlocked).not.toBe(true);
      expect(perms.locationAlways.decision).toBe('not_asked');
      expect(perms.locationAlways.osBlocked).toBe(false);
      expect(perms.notifications.decision).toBe('not_asked');
      expect(perms.notifications.osBlocked).toBe(false);
      expect(isPrimerSettingsOnly('locationAlways')).toBe(false);
      expect(isPrimerSettingsOnly('notifications')).toBe(false);

      // Notifications not yet granted/undetermined, so test locationAlways directly when notifications is granted
      usePermissionOrchestrator.setState((s: any) => ({
        permissions: {
          ...s.permissions,
          notifications: { decision: 'granted', lastAskedAt: null, askCount: 1, osBlocked: false },
        },
      }));
      evaluate();
      expect(usePillStore.getState().active?.id).toBe('primer-locationAlways');
      expect(usePillStore.getState().active?.actionLabel).toBe('Turn on');

      // Also heal when locationWhenInUse itself had stale denied/osBlocked (e.g. Reset Location & Privacy)
      usePermissionOrchestrator.setState((s: any) => ({
        permissions: {
          ...s.permissions,
          locationWhenInUse: { decision: 'denied', lastAskedAt: Date.now() - DAY_MS, askCount: 1, osBlocked: true },
          locationAlways: { decision: 'denied', lastAskedAt: Date.now() - DAY_MS, askCount: 1, osBlocked: true },
        },
      }));
      await refreshPermissionStateFromOs();
      const healed = usePermissionOrchestrator.getState().permissions as any;
      expect(healed.locationWhenInUse.decision).toBe('not_asked');
      expect(healed.locationWhenInUse.osBlocked).toBe(false);
      expect(healed.locationAlways.decision).toBe('not_asked');
      expect(healed.locationAlways.osBlocked).toBe(false);
      expect(isPrimerSettingsOnly('locationAlways')).toBe(false);
    });

    it('bypasses 7d cooldown and Always re-ask cap when user explicitly taps primer pill CTA (bypassCooldown)', async () => {
      const { requestPermission } = require('../store/permissionOrchestrator');

      (Location.hasServicesEnabledAsync as jest.Mock).mockResolvedValue(true);
      (Location.getForegroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'undetermined', canAskAgain: true });
      (Location.requestForegroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'granted', canAskAgain: true });
      (Location.getBackgroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'undetermined', canAskAgain: true });
      (Location.requestBackgroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'granted', canAskAgain: true });

      usePermissionOrchestrator.setState({
        permissions: {
          locationWhenInUse: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          locationAlways: { decision: 'denied', lastAskedAt: Date.now() - 60_000, askCount: 2, osBlocked: true },
          notifications: { decision: 'denied', lastAskedAt: Date.now() - 60_000, askCount: 1, osBlocked: false },
          calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
        } as any,
      });

      // Automatic background trigger still respects cap & 7d cooldown
      const autoDecision = await requestPermission('locationAlways', 'tier1_upgrade', { primer: false });
      expect(autoDecision).toBe('denied');
      expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();

      // Explicit user tap via pill CTA bypasses cooldown/cap and invokes OS prompt
      const tapDecision = await requestPermission('locationAlways', 'primer_pill', {
        primer: false,
        bypassCooldown: true,
      });
      expect(tapDecision).toBe('granted');
      expect(Location.requestForegroundPermissionsAsync).toHaveBeenCalledTimes(1);
    });

    it('alerts for disabled iOS Location Services and opens Settings when OS is already blocked before prompt', async () => {
      const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      const openSettingsSpy = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
      openSettingsSpy.mockClear();
      const { evaluate } = require('../hooks/usePrimerPill');

      // Case 1: Global iOS Location Services OFF -> never call requestForegroundPermissionsAsync, show actionable alert
      (Location.hasServicesEnabledAsync as jest.Mock).mockResolvedValue(false);
      (Location.getForegroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'undetermined', canAskAgain: true });
      (Location.getBackgroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'undetermined', canAskAgain: true });
      (Location.requestForegroundPermissionsAsync as jest.Mock).mockClear();

      usePermissionOrchestrator.setState({
        permissions: {
          locationWhenInUse: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          locationAlways: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          notifications: { decision: 'granted', lastAskedAt: null, askCount: 1 },
          calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
        },
      });

      evaluate();
      const locPill = usePillStore.getState().active;
      expect(locPill?.id).toBe('primer-locationAlways');
      locPill?.onAction?.();
      await new Promise((r) => setTimeout(r, 0));

      expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
      expect(alertSpy).toHaveBeenCalledTimes(1);

      // Case 2: Notifications already OS-blocked before prompt (e.g. canAskAgain: false discovered at tap time) -> opens Settings
      usePillStore.getState().clearPill();
      usePillStore.setState({ primerLastShown: null });
      (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'denied', canAskAgain: false });
      (Notifications.requestPermissionsAsync as jest.Mock).mockClear();

      usePermissionOrchestrator.setState({
        permissions: {
          locationWhenInUse: { decision: 'granted', lastAskedAt: null, askCount: 1 },
          locationAlways: { decision: 'granted', lastAskedAt: null, askCount: 1 },
          notifications: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
        },
      });

      evaluate();
      const notifPill = usePillStore.getState().active;
      expect(notifPill?.id).toBe('primer-notifications');
      notifPill?.onAction?.();
      await new Promise((r) => setTimeout(r, 0));

      expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
      expect(openSettingsSpy).toHaveBeenCalledTimes(1);
    });

    it('updates lastAskedAt and increments askCount whenever osPrompt runs even if decision stays denied', async () => {
      const { requestPermission } = require('../store/permissionOrchestrator');

      (Location.getForegroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'granted' });
      (Location.requestBackgroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'denied' });

      const eightDaysAgo = Date.now() - 8 * DAY_MS;
      usePermissionOrchestrator.setState({
        permissions: {
          locationWhenInUse: { decision: 'granted', lastAskedAt: null, askCount: 1 },
          locationAlways: { decision: 'denied', lastAskedAt: eightDaysAgo, askCount: 1, osBlocked: true },
          notifications: { decision: 'granted', lastAskedAt: null, askCount: 1 },
          calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
        } as any,
      });

      const decision = await requestPermission('locationAlways', 'tier1_upgrade', { primer: false });
      expect(decision).toBe('denied');

      const entry = usePermissionOrchestrator.getState().permissions.locationAlways;
      expect(entry.askCount).toBe(2);
      expect(entry.lastAskedAt).toBeGreaterThan(eightDaysAgo);
    });

    it('exempts test-primer-* pills from auto-clear and preemption in evaluate()', () => {
      const { evaluate } = require('../hooks/usePrimerPill');

      usePermissionOrchestrator.setState({
        permissions: {
          locationWhenInUse: { decision: 'granted', lastAskedAt: null, askCount: 1 },
          locationAlways: { decision: 'granted', lastAskedAt: null, askCount: 1 },
          notifications: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
        },
      });

      usePillStore.getState().requestPill({
        id: 'test-primer-locationAlways-12345',
        kind: 'primer',
        tier: 'standard',
        cardHeight: 96,
        shortLine: 'ALERTS',
        title: 'Let me watch your station for you.',
        message: 'Trains take over Lock Screen near your station.',
        actionLabel: 'Turn on',
        accent: '#38BDF8',
        durationMs: null,
      });

      evaluate();
      expect(usePillStore.getState().active?.id).toBe('test-primer-locationAlways-12345');
    });
  });

  describe('G. Second-open, hydration recovery & strike-quota invariants', () => {
    it('does not burn a dismissal strike when the CTA is tapped', () => {
      const orchestrator = require('../store/permissionOrchestrator');
      jest.spyOn(orchestrator, 'requestPermission').mockResolvedValue('denied');
            const { evaluate } = require('../hooks/usePrimerPill');

      evaluate();
      const pill = usePillStore.getState().active;
      expect(pill?.id).toBe('primer-notifications');

      pill?.onPress?.();

      const afterTap = useUserPreferencesStore.getState();
      expect(afterTap.primerPillPresentationCount).toBe(0);
      expect(afterTap.primerPillLastDismissedAt).toBeNull();
      expect(afterTap.primerDismissalSessionCount).toBeNull();

      // A real swipe-up still records exactly one strike and snapshots the session.
      Object.defineProperty(AppState, 'currentState', {
        value: 'active',
        configurable: true,
      });
      pill?.onDismiss?.();
      const afterDismiss = useUserPreferencesStore.getState();
      expect(afterDismiss.primerPillPresentationCount).toBe(1);
      expect(afterDismiss.primerDismissalSessionCount).toBe(afterDismiss.sessionCount);
    });

    it('shows the second permission on the 2nd app start after the first dismissal', () => {
            const { evaluate, noteLaunchForeground } = require('../hooks/usePrimerPill');
      _resetForegroundClock();
      const now = Date.now();
      const dismissedAt = now - 5 * 60 * 1000;

      usePillStore.setState({ primerLastShown: { key: 'notifications', at: dismissedAt } });
      useUserPreferencesStore.setState({
        primerPillPresentationCount: 1,
        primerPillLastDismissedAt: dismissedAt,
        primerLastShown: { key: 'notifications', at: dismissedAt },
        primerDismissalSessionCount: 1,
        sessionCount: 2,
      } as any);
      usePermissionOrchestrator.setState({
        permissions: {
          locationWhenInUse: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          locationAlways: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          notifications: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
        },
      });

      noteLaunchForeground(now);
      evaluate();

      expect(usePillStore.getState().active?.id).toBe('primer-locationAlways');
    });

    it('recovers primerLastShown when hydration finishes after the launch stamp', async () => {
            const { noteLaunchForeground, evaluate } = require('../hooks/usePrimerPill');
      _resetForegroundClock();
      usePillStore.setState({ primerLastShown: null });

      const pastAt = Date.now() - 10 * 60 * 1000;
      useUserPreferencesStore.setState({ _hasHydrated: false } as any);

      // Seed persisted state only after the setState above: zustand persist
      // writes on every state change and would otherwise clobber the seed.
      const storage = useUserPreferencesStore.persist.getOptions().storage;
      expect(storage).toBeDefined();
      const persistedPayload = {
        state: {
          primerLastShown: { key: 'notifications', at: pastAt },
          primerPillPresentationCount: 0,
          primerPillLastDismissedAt: null,
        },
        version: 3,
      } as unknown as Parameters<NonNullable<typeof storage>['setItem']>[1];
      await storage!.setItem('user-preferences', persistedPayload);

      noteLaunchForeground(Date.now());
      // Cold launch stamped before hydration completed: no persisted sync yet.
      expect(usePillStore.getState().primerLastShown).toBeNull();

      await useUserPreferencesStore.persist.rehydrate();

      // The deferred callback drained on hydration and recovered the prior key.
      expect(usePillStore.getState().primerLastShown).toEqual({
        key: 'notifications',
        at: pastAt,
      });

      const immediate = jest.fn();
      onFinishHydration(immediate);
      expect(immediate).toHaveBeenCalledTimes(1);

      usePermissionOrchestrator.setState({
        permissions: {
          locationWhenInUse: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          locationAlways: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          notifications: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
          calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
        },
      });
      evaluate();
      expect(usePillStore.getState().active?.id).toBe('primer-locationAlways');
    });

    it('resetOnboarding clears every primer backoff, rotation, and in-memory pill field', () => {
      const now = Date.now();
      useUserPreferencesStore.setState({
        primerPillPresentationCount: 2,
        primerPillLastDismissedAt: now,
        primerLastShown: { key: 'notifications', at: now },
        primerDismissalSessionCount: 7,
      } as any);
      showMorphPill('notifications');
      expect(usePillStore.getState().active).not.toBeNull();

      useUserPreferencesStore.getState().resetOnboarding();

      const prefs = useUserPreferencesStore.getState();
      expect(prefs.primerPillPresentationCount).toBe(0);
      expect(prefs.primerPillLastDismissedAt).toBeNull();
      expect(prefs.primerLastShown).toBeNull();
      expect(prefs.primerDismissalSessionCount).toBeNull();
      expect(usePillStore.getState().primerLastShown).toBeNull();
      expect(usePillStore.getState().active).toBeNull();
    });

    it('keeps the process-wide AppState bridge after PillTriggers unmounts', async () => {
            const { usePrimerPill } = require('../hooks/usePrimerPill');
      const addSpy = jest.spyOn(AppState, 'addEventListener');

      const { unmount } = await renderHook(() => usePrimerPill());
      const changeHandlers = addSpy.mock.calls
        .filter(([type]) => type === 'change')
        .map(([, handler]) => handler as (next: AppStateStatus) => void);
      expect(changeHandlers.length).toBeGreaterThan(0);

      unmount();

      const stampedAt = _getForegroundClockForTests();
      const returnAt = stampedAt + 60_000;
      jest.spyOn(Date, 'now').mockReturnValue(returnAt);
      for (const handler of changeHandlers) {
        try {
          handler('background');
          handler('active');
        } catch {
          // unrelated AppState listeners are irrelevant to this assertion
        }
      }

      // A background -> active return still stamps the app-open boundary.
      expect(_getForegroundClockForTests()).toBe(returnAt);
    });

    it('swallows rejected and synchronous OS refreshes on return to active', async () => {
      const orchestrator = require('../store/permissionOrchestrator');
      const refreshSpy = jest.spyOn(orchestrator, 'refreshPermissionStateFromOs');
      const {
        noteAppStateChange,
        _setGraceElapsedForTests,
        _resetBootGrace,
      } = require('../hooks/usePrimerPill');

      _setGraceElapsedForTests(true);
      try {
        refreshSpy.mockRejectedValueOnce(new Error('refresh failed'));
        expect(() => {
          noteAppStateChange('background');
          noteAppStateChange('active');
        }).not.toThrow();
        await Promise.resolve();
        await Promise.resolve();

        // A non-Promise implementation (legacy/mock) must not throw either.
        refreshSpy.mockImplementationOnce(() => undefined);
        expect(() => {
          noteAppStateChange('background');
          noteAppStateChange('active');
        }).not.toThrow();
        await Promise.resolve();
        await Promise.resolve();
      } finally {
        _resetBootGrace();
      }
    });

    it('drains queued hydration callbacks on a fresh install with no persisted state', async () => {
      const storage = useUserPreferencesStore.persist.getOptions().storage;
      await storage!.removeItem('user-preferences');
      useUserPreferencesStore.setState({ _hasHydrated: false } as any);

      const cb = jest.fn();
      onFinishHydration(cb);
      expect(cb).not.toHaveBeenCalled();

      await useUserPreferencesStore.persist.rehydrate();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(cb).toHaveBeenCalledTimes(1);
    });
  });
});
