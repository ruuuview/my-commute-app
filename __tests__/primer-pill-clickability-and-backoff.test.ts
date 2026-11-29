import fs from 'fs';
import path from 'path';
import { AppState, Linking } from 'react-native';
import { usePillStore, showMorphPill } from '../store/pillStore';
import { useUserPreferencesStore } from '../store/userPreferencesStore';
import { useLineDataStore } from '../store/lineDataStore';
import { usePermissionOrchestrator } from '../store/permissionOrchestrator';
import {
  _resetForegroundClock,
  FIRST_DISMISSAL_COOLDOWN_MS,
} from '../hooks/usePrimerPill';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

describe('Primer Pill Clickability, Persistence & Smart Trigger', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    _resetForegroundClock();
    usePillStore.getState().clearPill();
    usePillStore.setState({ primerLastShown: null });
    useUserPreferencesStore.setState({
      primerPillPresentationCount: 0,
      primerPillLastDismissedAt: null,
      primerLastShown: null,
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

        // eslint-disable-next-line @typescript-eslint/no-require-imports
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

  describe('C. Settings test primer pills', () => {
    it('wires onAction, onPress, and durationMs: null on both test primer handlers in settings.tsx', () => {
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
      expect(disruptionBlock).toContain('Linking.openSettings');

      expect(trackingBlock).toContain('durationMs: null');
      expect(trackingBlock).toContain('onAction');
      expect(trackingBlock).toContain('onPress');
      expect(trackingBlock).toContain('requestPermission');
      expect(trackingBlock).toContain('Linking.openSettings');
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

    it('enforces 1h backoff after 1st dismissal, 7d after 2nd, and permanent stop at 3rd', () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { evaluate, MAX_PRIMER_DISMISSALS } = require('../hooks/usePrimerPill');
      expect(MAX_PRIMER_DISMISSALS).toBe(3);
      expect(FIRST_DISMISSAL_COOLDOWN_MS).toBe(HOUR_MS);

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

      // count = 2, dismissed 6d ago -> blocked
      useUserPreferencesStore.setState({
        primerPillPresentationCount: 2,
        primerPillLastDismissedAt: now - 6 * DAY_MS,
      } as any);
      evaluate();
      expect(usePillStore.getState().active).toBeNull();

      // count = 2, dismissed 7d + 1s ago -> allowed
      useUserPreferencesStore.setState({
        primerPillPresentationCount: 2,
        primerPillLastDismissedAt: now - 7 * DAY_MS - 1000,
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
      // eslint-disable-next-line @typescript-eslint/no-require-imports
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

    it('does not let a new app open bypass the 7d window after the 2nd dismissal', () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { evaluate, noteAppForeground } = require('../hooks/usePrimerPill');
      const now = Date.now();

      noteAppForeground(now - 10 * 60 * 1000);
      useUserPreferencesStore.setState({
        primerPillPresentationCount: 2,
        primerPillLastDismissedAt: now - 5 * 60 * 1000,
      } as any);
      evaluate();
      expect(usePillStore.getState().active).toBeNull();

      noteAppForeground(now);
      evaluate();
      expect(usePillStore.getState().active).toBeNull();
    });

    it('stamps the launch boundary once per process, so a PillTriggers remount cannot clear the cooldown', () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const {
        noteLaunchForeground,
        _getForegroundClockForTests,
      } = require('../hooks/usePrimerPill');

      noteLaunchForeground(1000);
      noteLaunchForeground(5000);
      expect(_getForegroundClockForTests()).toBe(1000);
    });

    it('re-arms only on a real background -> active return, never on inactive (Control Center / system dialog)', () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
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
      // eslint-disable-next-line @typescript-eslint/no-require-imports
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
      // eslint-disable-next-line @typescript-eslint/no-require-imports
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
      // eslint-disable-next-line @typescript-eslint/no-require-imports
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

    it('falls back to Linking.openSettings() on tap when requestPermission returns deferred or denied', async () => {
      const openSettingsSpy = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
      const orchestrator = require('../store/permissionOrchestrator');
      const reqSpy = jest.spyOn(orchestrator, 'requestPermission').mockResolvedValueOnce('deferred');

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { evaluate } = require('../hooks/usePrimerPill');
      evaluate();
      const pill = usePillStore.getState().active;
      expect(pill).not.toBeNull();

      pill?.onAction?.();
      await new Promise((r) => setTimeout(r, 0));

      expect(reqSpy).toHaveBeenCalledWith(
        'notifications',
        expect.any(String),
        expect.objectContaining({ primer: false })
      );
      expect(openSettingsSpy).toHaveBeenCalledTimes(1);

      reqSpy.mockResolvedValueOnce('denied');
      pill?.onPress?.();
      await new Promise((r) => setTimeout(r, 0));
      expect(openSettingsSpy).toHaveBeenCalledTimes(2);
    });

    it('subscribes to useLineDataStore in usePrimerPill hook', () => {
      const hookSrc = fs.readFileSync(
        path.resolve(__dirname, '../hooks/usePrimerPill.ts'),
        'utf8'
      );
      expect(hookSrc).toContain('useLineDataStore.subscribe');
    });

    it('invokes active.onDismiss on swipe-up of persistent (durationMs: null) pill without clobbering preempting pills', () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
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
      // eslint-disable-next-line @typescript-eslint/no-require-imports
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
      // eslint-disable-next-line @typescript-eslint/no-require-imports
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
      // eslint-disable-next-line @typescript-eslint/no-require-imports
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
      // eslint-disable-next-line @typescript-eslint/no-require-imports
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
      // eslint-disable-next-line @typescript-eslint/no-require-imports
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
      // eslint-disable-next-line @typescript-eslint/no-require-imports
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
});
