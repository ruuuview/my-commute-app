import React from 'react';
import { StyleSheet } from 'react-native';
import { act, render, waitFor } from '@testing-library/react-native';
import * as Notifications from 'expo-notifications';
import * as ExpoLocation from 'expo-location';
import * as Calendar from 'expo-calendar';
import SettingsScreen from '../app/settings';
import { ProStatusCard } from '../components/ProStatusCard';
import { GLASS } from '../theme/colors';
import { useUserPreferencesStore } from '../store/userPreferencesStore';
import { usePermissionOrchestrator } from '../store/permissionOrchestrator';
import * as useReduceTransparencyModule from '../hooks/useReduceTransparency';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
}));

jest.mock('expo-linear-gradient', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactActual = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native');
  return {
    LinearGradient: (props: any) => ReactActual.createElement(View, props),
  };
});

jest.mock('expo-status-bar', () => ({
  StatusBar: () => null,
}));

jest.mock('expo-notifications', () => ({
  PermissionStatus: {
    GRANTED: 'granted',
    DENIED: 'denied',
    UNDETERMINED: 'undetermined',
  },
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  addPushTokenListener: jest.fn(),
  getExpoPushTokenAsync: jest.fn().mockResolvedValue({ data: 'mock-token' }),
  setNotificationCategoryAsync: jest.fn(),
  scheduleNotificationAsync: jest.fn().mockResolvedValue('mock-id'),
  cancelScheduledNotificationAsync: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('expo-location', () => ({
  PermissionStatus: {
    GRANTED: 'granted',
    DENIED: 'denied',
    UNDETERMINED: 'undetermined',
  },
  getForegroundPermissionsAsync: jest.fn(),
  getBackgroundPermissionsAsync: jest.fn(),
}));

jest.mock('expo-calendar', () => ({
  PermissionStatus: {
    GRANTED: 'granted',
    DENIED: 'denied',
    UNDETERMINED: 'undetermined',
  },
  getCalendarPermissionsAsync: jest.fn(),
}));

jest.mock('../services/LiveActivityService', () => ({
  LiveActivityService: {
    getTimeSensitiveStatus: jest.fn().mockResolvedValue('enabled'),
    getActivityAuthorizationInfo: jest.fn().mockResolvedValue({ supported: true, enabled: true }),
    requestTimeSensitivePermission: jest.fn().mockResolvedValue(undefined),
    end: jest.fn().mockResolvedValue(undefined),
  },
}));

jest.mock('../services/backgroundTask', () => ({
  syncGeofencesAsync: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../services/notificationRegistrationService', () => ({
  syncPushTokenWithBackend: jest.fn().mockResolvedValue(undefined),
  syncAlertDeliveryMode: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../services/calendarScheduler', () => ({
  scheduleCalendarCommuteAlerts: jest.fn().mockResolvedValue(undefined),
  cancelCalendarCommuteAlerts: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../components/FixItSheet', () => ({
  FixItSheet: () => null,
}));

jest.mock('../components/AlertHoursSheet', () => ({
  AlertHoursSheet: () => null,
}));

jest.mock('../components/refunds/TfLConnectSheet', () => () => null);

describe('SettingsScreen attentionRow LiquidGlassView runtime rendering', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(useReduceTransparencyModule, 'useReduceTransparency').mockReturnValue(false);

    usePermissionOrchestrator.setState({
      permissions: {
        locationWhenInUse: { decision: 'not_asked', lastAskedAt: null, askCount: 0, osBlocked: false },
        locationAlways: { decision: 'not_asked', lastAskedAt: null, askCount: 0, osBlocked: false },
        notifications: { decision: 'not_asked', lastAskedAt: null, askCount: 0, osBlocked: false },
        calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0, osBlocked: false },
      },
    });

    useUserPreferencesStore.setState({
      pinnedStations: [
        {
          id: '940GZZLUKSX',
          name: "King's Cross St. Pancras",
          lines: ['victoria'],
          role: 'home',
        },
      ],
      locationGranted: false,
      calendarGranted: false,
      shushPreferences: {
        alertDeliveryMode: 'shush',
        timeSensitiveStatus: 'enabled',
        timeSensitiveGranted: true,
        shushMode: true,
        lastUpdatedAt: 0,
      },
    } as any);

    (Calendar.getCalendarPermissionsAsync as jest.Mock).mockResolvedValue({
      status: Calendar.PermissionStatus.UNDETERMINED,
    });
  });

  function extractGlassBodyAndBorder(cardNode: any) {
    const innerGlassBody = cardNode.children[0];
    const bodyStyle = StyleSheet.flatten(innerGlassBody.props.style);
    const borderOverlay = innerGlassBody.children.find(
      (child: any) =>
        child &&
        typeof child === 'object' &&
        child.props?.pointerEvents === 'none' &&
        StyleSheet.flatten(child.props.style)?.borderWidth !== undefined
    );
    const borderOverlayStyle = StyleSheet.flatten(borderOverlay.props.style);
    return { bodyStyle, borderOverlayStyle };
  }

  test('loc_blocked renders clear LiquidGlassView matching ProStatusCard with zero amber/grey tint or colored borders', async () => {
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({
      granted: true,
      status: 'granted',
      canAskAgain: true,
    });
    (ExpoLocation.getForegroundPermissionsAsync as jest.Mock).mockResolvedValue({
      granted: true,
      status: 'granted',
      canAskAgain: true,
    });
    (ExpoLocation.getBackgroundPermissionsAsync as jest.Mock).mockResolvedValue({
      granted: false,
      status: 'denied',
      canAskAgain: false,
    });

    const screen = await render(<SettingsScreen />);
    await waitFor(() => {
      expect(screen.getByText('Nearby detection needs Always location')).toBeTruthy();
    });
    await act(async () => {});

    const attentionCard = screen.getByTestId('settings-attention-card');
    const { bodyStyle, borderOverlayStyle } = extractGlassBodyAndBorder(attentionCard);

    // Must match LiquidGlassView clear glass defaults (no amber/grey tint, no yellow side borders)
    expect(bodyStyle.backgroundColor).toBe(GLASS.background);
    expect(bodyStyle.backgroundColor).toBe('transparent');
    expect(bodyStyle.borderColor).toBe(GLASS.borderColor);
    expect(bodyStyle.borderTopColor).toBe(GLASS.borderTop);
    expect(bodyStyle.borderBottomColor).toBe(GLASS.borderBottom);

    expect(borderOverlayStyle.borderColor).toBe(GLASS.borderColor);
    expect(borderOverlayStyle.borderTopColor).toBe(GLASS.borderTop);
    expect(borderOverlayStyle.borderBottomColor).toBe(GLASS.borderBottom);

    // Verify exact parity with ProStatusCard
    const proRender = await render(
      <ProStatusCard isPro={false} trialCommutesRemaining={10} onUpgrade={() => {}} />
    );
    const proGlass = extractGlassBodyAndBorder(proRender.toJSON());
    expect(bodyStyle.backgroundColor).toBe(proGlass.bodyStyle.backgroundColor);
    expect(bodyStyle.borderColor).toBe(proGlass.bodyStyle.borderColor);
    expect(bodyStyle.borderTopColor).toBe(proGlass.bodyStyle.borderTopColor);
    expect(bodyStyle.borderBottomColor).toBe(proGlass.bodyStyle.borderBottomColor);
    expect(borderOverlayStyle.borderColor).toBe(proGlass.borderOverlayStyle.borderColor);
  });

  test.each([
    {
      name: 'notif_blocked',
      notif: { granted: false, status: 'denied', canAskAgain: false },
      locFg: { granted: true, status: 'granted', canAskAgain: true },
      locBg: { granted: true, status: 'granted', canAskAgain: true },
      pinnedStations: [{ id: '940GZZLUKSX', name: "King's Cross", lines: ['victoria'], role: 'home' }],
      locationGranted: false,
      expectedTitle: 'Disruption alerts are blocked',
    },
    {
      name: 'notif_enable',
      notif: { granted: false, status: 'undetermined', canAskAgain: true },
      locFg: { granted: true, status: 'granted', canAskAgain: true },
      locBg: { granted: true, status: 'granted', canAskAgain: true },
      pinnedStations: [{ id: '940GZZLUKSX', name: "King's Cross", lines: ['victoria'], role: 'home' }],
      locationGranted: false,
      expectedTitle: 'Enable disruption alerts',
    },
    {
      name: 'stations_missing',
      notif: { granted: true, status: 'granted', canAskAgain: true },
      locFg: { granted: true, status: 'granted', canAskAgain: true },
      locBg: { granted: true, status: 'granted', canAskAgain: true },
      pinnedStations: [],
      locationGranted: true,
      expectedTitle: 'Set Home & Work stations to track',
    },
  ])('$name renders with clear GLASS background and uniform white borders', async (scenario) => {
    useUserPreferencesStore.setState({
      pinnedStations: scenario.pinnedStations,
      locationGranted: scenario.locationGranted,
    } as any);
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue(scenario.notif);
    (ExpoLocation.getForegroundPermissionsAsync as jest.Mock).mockResolvedValue(scenario.locFg);
    (ExpoLocation.getBackgroundPermissionsAsync as jest.Mock).mockResolvedValue(scenario.locBg);

    const screen = await render(<SettingsScreen />);
    await waitFor(() => {
      expect(screen.getByText(scenario.expectedTitle)).toBeTruthy();
    });
    await act(async () => {});

    const attentionCard = screen.getByTestId('settings-attention-card');
    const { bodyStyle, borderOverlayStyle } = extractGlassBodyAndBorder(attentionCard);
    expect(bodyStyle.backgroundColor).toBe('transparent');
    expect(bodyStyle.borderColor).toBe(GLASS.borderColor);
    expect(borderOverlayStyle.borderColor).toBe(GLASS.borderColor);
  });

  test('loc_blocked respects Reduce Transparency ON (#1C1C1E slate and 0.20 white border)', async () => {
    jest.spyOn(useReduceTransparencyModule, 'useReduceTransparency').mockReturnValue(true);
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({
      granted: true,
      status: 'granted',
      canAskAgain: true,
    });
    (ExpoLocation.getForegroundPermissionsAsync as jest.Mock).mockResolvedValue({
      granted: true,
      status: 'granted',
      canAskAgain: true,
    });
    (ExpoLocation.getBackgroundPermissionsAsync as jest.Mock).mockResolvedValue({
      granted: false,
      status: 'denied',
      canAskAgain: false,
    });

    const screen = await render(<SettingsScreen />);
    await waitFor(() => {
      expect(screen.getByText('Nearby detection needs Always location')).toBeTruthy();
    });
    await act(async () => {});

    const attentionCard = screen.getByTestId('settings-attention-card');
    const { bodyStyle, borderOverlayStyle } = extractGlassBodyAndBorder(attentionCard);
    expect(bodyStyle.backgroundColor).toBe('#1C1C1E');
    expect(bodyStyle.borderColor).toBe('rgba(255, 255, 255, 0.20)');
    expect(borderOverlayStyle.borderColor).toBe('rgba(255, 255, 255, 0.20)');
    expect(JSON.stringify(screen.toJSON())).not.toContain('BlurView');
  });

  test('does NOT render loc_blocked before Always location has been asked or rejected (undetermined)', async () => {
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({
      granted: true,
      status: 'granted',
      canAskAgain: true,
    });
    (ExpoLocation.getForegroundPermissionsAsync as jest.Mock).mockResolvedValue({
      granted: false,
      status: 'undetermined',
      canAskAgain: true,
    });
    (ExpoLocation.getBackgroundPermissionsAsync as jest.Mock).mockResolvedValue({
      granted: false,
      status: 'undetermined',
      canAskAgain: true,
    });

    const screen = await render(<SettingsScreen />);
    await waitFor(() => {
      expect(ExpoLocation.getBackgroundPermissionsAsync).toHaveBeenCalled();
    });
    await act(async () => {});

    expect(screen.queryByText('Nearby detection needs Always location')).toBeNull();
    expect(screen.queryByTestId('settings-attention-card')).toBeNull();
  });

  test('renders loc_blocked when user was asked and stuck on While Using (locationAlways denied)', async () => {
    usePermissionOrchestrator.setState({
      permissions: {
        locationWhenInUse: { decision: 'granted', lastAskedAt: 1, askCount: 1, osBlocked: false },
        locationAlways: { decision: 'denied', lastAskedAt: 1, askCount: 1, osBlocked: false },
        notifications: { decision: 'granted', lastAskedAt: 1, askCount: 1, osBlocked: false },
        calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0, osBlocked: false },
      },
    });
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({
      granted: true,
      status: 'granted',
      canAskAgain: true,
    });
    (ExpoLocation.getForegroundPermissionsAsync as jest.Mock).mockResolvedValue({
      granted: true,
      status: 'granted',
      canAskAgain: true,
    });
    (ExpoLocation.getBackgroundPermissionsAsync as jest.Mock).mockResolvedValue({
      granted: false,
      status: 'undetermined',
      canAskAgain: true,
    });

    const screen = await render(<SettingsScreen />);
    await waitFor(() => {
      expect(screen.getByText('Nearby detection needs Always location')).toBeTruthy();
    });
  });

  test('shows only notification blocked card when both notifications and location are rejected', async () => {
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({
      granted: false,
      status: 'denied',
      canAskAgain: false,
    });
    (ExpoLocation.getForegroundPermissionsAsync as jest.Mock).mockResolvedValue({
      granted: false,
      status: 'denied',
      canAskAgain: false,
    });
    (ExpoLocation.getBackgroundPermissionsAsync as jest.Mock).mockResolvedValue({
      granted: false,
      status: 'denied',
      canAskAgain: false,
    });

    const screen = await render(<SettingsScreen />);
    await waitFor(() => {
      expect(screen.getByText('Disruption alerts are blocked')).toBeTruthy();
    });
    await act(async () => {});

    expect(screen.queryByText('Nearby detection needs Always location')).toBeNull();
  });
});
