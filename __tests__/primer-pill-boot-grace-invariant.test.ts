/**
 * Primer pill boot-grace invariant.
 *
 * Verifies that store subscriptions (lineDataStore, permissionOrchestrator)
 * that fire during the 4s APP_LAUNCH_GRACE_DELAY_MS cannot trigger an early
 * primer pill. Only after the 4_000ms grace timer fires (and OS refresh completes)
 * may evaluate() drop a primer pill.
 */

import { renderHook, act } from '@testing-library/react-native';
import {
  evaluate,
  canShowPrimerNow,
  usePrimerPill,
  APP_LAUNCH_GRACE_DELAY_MS,
  _resetBootGrace,
  _resetForegroundClock,
} from '../hooks/usePrimerPill';
import { usePillStore } from '../store/pillStore';
import { useUserPreferencesStore } from '../store/userPreferencesStore';
import { useLineDataStore } from '../store/lineDataStore';

const mockOrchestratorListeners = new Set<() => void>();
const mockRefreshPermissionStateFromOs = jest.fn().mockResolvedValue(undefined);
const mockIsPrimerSettingsOnly = jest.fn().mockReturnValue(false);

// Mock the permission orchestrator to report notifications as not granted
jest.mock('../store/permissionOrchestrator', () => ({
  getPermissionEntry: () => ({ decision: 'not_asked', lastAskedAt: null, askCount: 0, osBlocked: false }),
  getPrimerRequest: () => null,
  subscribePrimer: () => () => {},
  usePermissionOrchestrator: {
    subscribe: (listener: () => void) => {
      mockOrchestratorListeners.add(listener);
      return () => {
        mockOrchestratorListeners.delete(listener);
      };
    },
  },
  requestPermission: jest.fn().mockResolvedValue('granted'),
  refreshPermissionStateFromOs: () => mockRefreshPermissionStateFromOs(),
  isPrimerSettingsOnly: (key: string) => mockIsPrimerSettingsOnly(key),
}));

// Mock getSeverityColor to avoid import issues
jest.mock('../utils/getSeverityColor', () => ({
  getSeverityLabel: () => 'good',
}));

describe('Primer pill boot-grace invariant', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockOrchestratorListeners.clear();
    usePillStore.getState().clearPill();
    usePillStore.setState({ primerLastShown: null });
    _resetBootGrace();
    _resetForegroundClock();
    useLineDataStore.getState().clearStore();
    useUserPreferencesStore.setState({
      primerPillPresentationCount: 0,
      primerPillLastDismissedAt: null,
      primerLastShown: null,
    } as any);
  });

  it('exports APP_LAUNCH_GRACE_DELAY_MS as 4_000', () => {
    expect(APP_LAUNCH_GRACE_DELAY_MS).toBe(4_000);
  });

  it('canShowPrimerNow returns true when no prior dismissals', () => {
    expect(canShowPrimerNow()).toBe(true);
  });

  it('evaluate() fires a primer pill when permissions are missing and grace is not active', () => {
    evaluate();
    const active = usePillStore.getState().active;
    expect(active).not.toBeNull();
    expect(active?.id).toMatch(/^primer-/);
  });

  it('blocks early 1_000ms lineDataStore and orchestrator writes until 4_000ms grace elapses', async () => {
    jest.useFakeTimers();
    try {
      const { unmount } = await renderHook(() => usePrimerPill());

      expect(mockRefreshPermissionStateFromOs).toHaveBeenCalledTimes(1);
      expect(usePillStore.getState().active).toBeNull();

      // Advance 1_000ms and simulate early prefetchLineStatuses + permissionOrchestrator writes
      await act(async () => {
        jest.advanceTimersByTime(1_000);
        useLineDataStore.getState().setLines([
          {
            id: 'victoria',
            name: 'Victoria',
            color: '#0098D4',
            status: 'Good Service',
            status_severity: 10,
          },
        ]);
        mockOrchestratorListeners.forEach((l) => l());
      });
      expect(usePillStore.getState().active).toBeNull();

      // Still blocked at 3_999ms
      await act(async () => {
        jest.advanceTimersByTime(2_999);
      });
      expect(usePillStore.getState().active).toBeNull();

      // Unblocked once 4_000ms timer fires and OS refresh resolves
      await act(async () => {
        jest.advanceTimersByTime(1);
        await Promise.resolve();
      });

      const active = usePillStore.getState().active;
      expect(active).not.toBeNull();
      expect(active?.id).toBe('primer-notifications');

      await act(async () => {
        unmount();
      });
    } finally {
      jest.useRealTimers();
    }
  });
});
