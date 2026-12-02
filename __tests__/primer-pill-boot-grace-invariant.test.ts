/**
 * Primer pill boot-grace invariant.
 *
 * Verifies that store subscriptions (lineDataStore, permissionOrchestrator)
 * that fire during the 6s APP_LAUNCH_GRACE_DELAY_MS cannot trigger an early
 * primer pill. Only after the 6_000ms grace timer fires (and OS refresh completes)
 * may evaluate() drop a primer pill.
 */

import React from 'react';
import { AccessibilityInfo } from 'react-native';
import { render, renderHook, act } from '@testing-library/react-native';
import {
  evaluate,
  canShowPrimerNow,
  usePrimerPill,
  APP_LAUNCH_GRACE_DELAY_MS,
  _resetBootGrace,
  _resetForegroundClock,
} from '../hooks/usePrimerPill';
import { PillBridge } from '../components/DynamicIslandBanner/PillBridge';
import { usePillStore } from '../store/pillStore';
import { usePillSuppressionStore } from '../store/pillSuppressionStore';
import { useUserPreferencesStore } from '../store/userPreferencesStore';
import { useLineDataStore } from '../store/lineDataStore';

const mockTrigger = jest.fn();
const mockDismiss = jest.fn();

jest.mock('expo-router', () => ({
  useSegments: () => ['(tabs)'],
}));

jest.mock('react-native-reanimated', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mock = require('react-native-reanimated/mock');
  return {
    ...mock,
    useAnimatedReaction: jest.fn(),
    runOnJS: (fn: (...args: unknown[]) => unknown) => fn,
  };
});

jest.mock('../components/DynamicIslandBanner/hooks', () => ({
  useDynamicNotifications: () => ({
    trigger: mockTrigger,
    dismiss: mockDismiss,
    reveal: { value: 0 },
  }),
}));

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
    jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(false);
    usePillStore.getState().clearPill();
    usePillStore.setState({ primerLastShown: null });
    usePillSuppressionStore.getState().resetForTests();
    _resetBootGrace();
    _resetForegroundClock();
    useLineDataStore.getState().clearStore();
    useUserPreferencesStore.setState({
      hasCompletedOnboarding: true,
      primerPillPresentationCount: 0,
      primerPillLastDismissedAt: null,
      primerLastShown: null,
      primerDismissalSessionCount: null,
    });
  });

  it('exports APP_LAUNCH_GRACE_DELAY_MS as 6_000', () => {
    expect(APP_LAUNCH_GRACE_DELAY_MS).toBe(6_000);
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

  it('keeps the launch grace elapsed across PillTriggers remounts', async () => {
    jest.useFakeTimers();
    try {
      const first = await renderHook(() => usePrimerPill());
      await act(async () => {
        jest.advanceTimersByTime(APP_LAUNCH_GRACE_DELAY_MS);
        await Promise.resolve();
      });
      expect(usePillStore.getState().active).not.toBeNull();

      usePillStore.getState().clearPill();
      usePillStore.setState({ primerLastShown: null });
      await act(async () => {
        first.unmount();
      });

      // Remount inside the same process: grace must not restart the 6s silence.
      const second = await renderHook(() => usePrimerPill());
      await act(async () => {
        mockOrchestratorListeners.forEach((l) => l());
      });
      expect(usePillStore.getState().active).not.toBeNull();

      await act(async () => {
        second.unmount();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('blocks early lineDataStore and orchestrator writes until the 6_000ms grace elapses', async () => {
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

      // Still blocked at 5_999ms
      await act(async () => {
        jest.advanceTimersByTime(4_999);
      });
      expect(usePillStore.getState().active).toBeNull();

      // Unblocked once the 6_000ms timer fires and OS refresh resolves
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

  it('restarts the 6_000ms Dashboard grace after resetOnboarding() even if grace already elapsed in the process', async () => {
    jest.useFakeTimers();
    try {
      const first = await renderHook(() => usePrimerPill());
      await act(async () => {
        jest.advanceTimersByTime(APP_LAUNCH_GRACE_DELAY_MS);
        await Promise.resolve();
      });
      expect(usePillStore.getState().active?.id).toBe('primer-notifications');

      await act(async () => {
        first.unmount();
        useUserPreferencesStore.getState().resetOnboarding();
        useUserPreferencesStore.getState().completeOnboarding();
      });
      expect(usePillStore.getState().active).toBeNull();

      // Re-mount after onboarding completes: early data updates must wait a full 6_000ms.
      const postOnboarding = await renderHook(() => usePrimerPill());
      await act(async () => {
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
        jest.advanceTimersByTime(APP_LAUNCH_GRACE_DELAY_MS - 1);
      });
      expect(usePillStore.getState().active).toBeNull();

      await act(async () => {
        jest.advanceTimersByTime(1);
        await Promise.resolve();
      });
      expect(usePillStore.getState().active?.id).toBe('primer-notifications');

      await act(async () => {
        postOnboarding.unmount();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not start the 6_000ms timer behind SplashScreen before PillBridge ready=true', async () => {
    jest.useFakeTimers();
    try {
      const view = await render(React.createElement(PillBridge, { ready: false }));

      // Even after waiting longer than 6s behind SplashScreen, nothing starts or drops.
      await act(async () => {
        jest.advanceTimersByTime(APP_LAUNCH_GRACE_DELAY_MS + 4_000);
        await Promise.resolve();
      });
      expect(mockRefreshPermissionStateFromOs).not.toHaveBeenCalled();
      expect(usePillStore.getState().active).toBeNull();

      // Dashboard appears (ready flips true): full 6_000ms clock begins now.
      await view.rerender(React.createElement(PillBridge, { ready: true }));
      expect(mockRefreshPermissionStateFromOs).toHaveBeenCalledTimes(1);

      await act(async () => {
        jest.advanceTimersByTime(APP_LAUNCH_GRACE_DELAY_MS - 1);
      });
      expect(usePillStore.getState().active).toBeNull();

      await act(async () => {
        jest.advanceTimersByTime(1);
        await Promise.resolve();
      });
      expect(usePillStore.getState().active?.id).toBe('primer-notifications');

      await view.unmount();
    } finally {
      jest.useRealTimers();
    }
  });
});
