import fs from 'fs';
import path from 'path';
import { AppState, Linking } from 'react-native';
import { usePillStore, showMorphPill } from '../store/pillStore';
import { useUserPreferencesStore } from '../store/userPreferencesStore';
import { useLineDataStore } from '../store/lineDataStore';
import { usePermissionOrchestrator } from '../store/permissionOrchestrator';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('Primer Pill Clickability, Persistence & Smart Trigger', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    usePillStore.getState().clearPill();
    usePillStore.setState({ primerLastShown: null });
    useUserPreferencesStore.setState({
      primerPillPresentationCount: 0,
      primerPillLastDismissedAt: null,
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

    it('enforces 24h backoff after 1st dismissal, 7d after 2nd, and permanent stop at 3rd', () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { evaluate, MAX_PRIMER_DISMISSALS } = require('../hooks/usePrimerPill');
      expect(MAX_PRIMER_DISMISSALS).toBe(3);

      const now = Date.now();

      // count = 1, dismissed 23h ago -> blocked
      useUserPreferencesStore.setState({
        primerPillPresentationCount: 1,
        primerPillLastDismissedAt: now - 23 * 60 * 60 * 1000,
      } as any);
      evaluate();
      expect(usePillStore.getState().active).toBeNull();

      // count = 1, dismissed 24h + 1s ago -> allowed
      useUserPreferencesStore.setState({
        primerPillPresentationCount: 1,
        primerPillLastDismissedAt: now - DAY_MS - 1000,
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

    it('bypasses 24h/7d cooldown on watched line disruption when count < 3, but NEVER bypasses count >= 3 or granted state', () => {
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

      expect(reqSpy).toHaveBeenCalled();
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
});
