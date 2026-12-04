import React from 'react';
import { Linking, type StyleProp, type ViewStyle } from 'react-native';
import { render, renderHook, act } from '@testing-library/react-native';
import { PillContent } from '../components/DynamicIslandBanner/PillContent';
import { PRIMER_PILL_COPY, usePillStore } from '../store/pillStore';
import { usePermissionOrchestrator } from '../store/permissionOrchestrator';
import {
  evaluate,
  _resetBootGrace,
  _resetForegroundClock,
} from '../hooks/usePrimerPill';
import * as analyticsService from '../services/analyticsService';
import * as useReduceTransparencyModule from '../hooks/useReduceTransparency';
import type { DerivedValue, SharedValue } from 'react-native-reanimated';
import type { IDynamicNotificationsContext } from '../components/DynamicIslandBanner/interfaces/dynamic-notifications-context.interface';
import type { INotificationGeometry } from '../components/DynamicIslandBanner/interfaces/notification-geometry.interface';
import { DynamicNotificationsContext } from '../components/DynamicIslandBanner/context';
import { Content } from '../components/DynamicIslandBanner/components/dynamic-notifications/content';
import { useNotificationTimeline } from '../components/DynamicIslandBanner/hooks/use-notification-timeline';

jest.mock('expo-location', () => ({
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

jest.mock('@shopify/react-native-skia', () => ({
  Blur: () => null,
  Canvas: () => null,
  ColorMatrix: () => null,
  Fill: () => null,
  Group: () => null,
  Paint: () => null,
  RoundedRect: () => null,
  Shader: () => null,
  Shadow: () => null,
  Skia: { RuntimeEffect: { Make: jest.fn(() => null) } },
}));

jest.mock('expo-symbols', () => {
  const ReactLib = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    SymbolView: (props: { name: string; size?: number; tintColor?: string }) =>
      ReactLib.createElement(View, {
        testID: `symbol-${props.name}`,
        accessibilityLabel: `symbol:${props.name}:${props.size}:${props.tintColor}`,
      }),
  };
});

jest.mock('expo-blur', () => {
  const ReactLib = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    BlurView: (props: { tint?: string; intensity?: number; style?: StyleProp<ViewStyle> }) =>
      ReactLib.createElement(View, {
        testID: 'morph-pill-blur-view',
        accessibilityLabel: `blur:${props.tint}:${props.intensity}`,
        style: props.style,
      }),
  };
});

function flattenStyles(styleProp: unknown): Record<string, unknown> {
  if (!styleProp) return {};
  if (Array.isArray(styleProp)) {
    return styleProp.reduce<Record<string, unknown>>(
      (acc, item) => ({ ...acc, ...flattenStyles(item) }),
      {},
    );
  }
  if (typeof styleProp === 'object') {
    const record: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(styleProp)) {
      record[key] = val;
    }
    return record;
  }
  return {};
}

describe('Primer Pill 2-Row Redesign, Reduce Transparency & Telemetry', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    _resetBootGrace();
    _resetForegroundClock();
    usePillStore.getState().clearPill();
    usePillStore.setState({ primerLastShown: null });
    usePermissionOrchestrator.setState({
      permissions: {
        locationWhenInUse: { decision: 'granted', lastAskedAt: null, askCount: 1 },
        locationAlways: { decision: 'not_asked', lastAskedAt: null, askCount: 0, osBlocked: false },
        notifications: { decision: 'not_asked', lastAskedAt: null, askCount: 0, osBlocked: false },
        calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
      },
    });
  });

  describe('PillContent 2-row primer layout', () => {
    it.each([
      {
        primerKey: 'locationAlways' as const,
        emoji: '📍',
        actionLabel: 'Allow Location',
        expectedCta: 'Allow Location →',
      },
      {
        primerKey: 'locationAlways' as const,
        emoji: '📍',
        actionLabel: 'Open Settings',
        expectedCta: 'Open Settings →',
      },
      {
        primerKey: 'notifications' as const,
        emoji: '🔔',
        actionLabel: 'Allow Notifications',
        expectedCta: 'Allow Notifications →',
      },
      {
        primerKey: 'notifications' as const,
        emoji: '🔔',
        actionLabel: 'Open Settings',
        expectedCta: 'Open Settings →',
      },
    ])(
      'renders $primerKey ($actionLabel) with 36x36 frosted squircle, emoji icon, single arrow, single-line copy, no grabber, and zero clutter',
      async ({ primerKey, emoji, actionLabel, expectedCta }) => {
        const copy = PRIMER_PILL_COPY[primerKey];
        const screen = await render(
          <PillContent
            title={copy.title}
            message={copy.message}
            accent="#38BDF8"
            tier="standard"
            shortLine="ALERTS"
            actionLabel={actionLabel}
            primerKey={primerKey}
          />,
        );

        expect(screen.getByText(copy.title)).toBeTruthy();
        expect(screen.getByText(copy.message)).toBeTruthy();
        expect(screen.getByText(expectedCta)).toBeTruthy();

        const titleNode = screen.getByText(copy.title);
        const subtitleNode = screen.getByText(copy.message);
        expect(titleNode.props.maxFontSizeMultiplier).toBe(1.2);
        expect(subtitleNode.props.maxFontSizeMultiplier).toBe(1.15);
        // 96pt capsule: one line only, rendered at its declared size. Auto-shrink
        // was removed because `adjustsFontSizeToFit` collapsed the subtitle to
        // near-illegible glyphs on New Architecture; the copy now measures inside
        // the 263pt text column at 375pt width, so no shrink is needed.
        expect(subtitleNode.props.numberOfLines).toBe(1);
        expect(subtitleNode.props.adjustsFontSizeToFit).toBeUndefined();
        expect(subtitleNode.props.minimumFontScale).toBeUndefined();
        expect(titleNode.props.adjustsFontSizeToFit).toBeUndefined();
        expect(titleNode.props.minimumFontScale).toBeUndefined();

        // 36x36 frosted glass squircle + 20pt native Apple emoji
        const squircle = screen.getByTestId('primer-squircle');
        const squircleStyle = flattenStyles(squircle.props.style);
        expect(squircleStyle.width).toBe(36);
        expect(squircleStyle.height).toBe(36);
        expect(squircleStyle.backgroundColor).toBe('rgba(255, 255, 255, 0.12)');
        expect(squircleStyle.borderColor).toBe('rgba(255, 255, 255, 0.28)');

        const emojiNode = screen.getByTestId('primer-emoji');
        const emojiStyle = flattenStyles(emojiNode.props.style);
        expect(emojiNode.props.children).toBe(emoji);
        expect(emojiStyle.fontSize).toBe(20);
        expect(emojiStyle.includeFontPadding).toBe(false);

        const subtitleStyle = flattenStyles(subtitleNode.props.style);
        expect(subtitleStyle.color).toBe('rgba(255, 255, 255, 0.92)');
        expect(subtitleStyle.fontSize).toBe(13);
        expect(subtitleStyle.lineHeight).toBe(18);

        // Compact specular white bottom-right CTA (non-Pressable View inside card GestureDetector)
        const cta = screen.getByTestId('primer-cta');
        const ctaStyle = flattenStyles(cta.props.style);
        const ctaTextStyle = flattenStyles(screen.getByText(expectedCta).props.style);
        expect(cta.type).toBe('View');
        expect(ctaStyle.alignSelf).toBe('flex-end');
        expect(ctaStyle.width).toBeUndefined();
        expect(ctaStyle.height).toBe(28);
        expect(ctaStyle.borderRadius).toBe(14);
        expect(ctaStyle.backgroundColor).toBe('rgba(255, 255, 255, 0.92)');
        expect(ctaStyle.backgroundColor).not.toBe('#38BDF8');
        expect(ctaTextStyle.color).toBe('#07103a');

        // No grabber: the 96pt capsule drops the 32x3 affordance entirely.
        expect(screen.queryByTestId('primer-grabber')).toBeNull();

        // Zero legacy primerDot, zero "Not now", zero close "×"
        const treeJson = JSON.stringify(screen.toJSON());
        expect(screen.queryByTestId('primer-dot')).toBeNull();
        expect(treeJson).not.toContain('Not now');
        expect(treeJson).not.toContain('×');
        // Never duplicate arrows
        expect(treeJson).not.toContain('→ →');
      },
    );

    it('renders only a single → arrow even if actionLabel already ends with →', async () => {
      const screen = await render(
        <PillContent
          title={PRIMER_PILL_COPY.locationAlways.title}
          message={PRIMER_PILL_COPY.locationAlways.message}
          accent="#38BDF8"
          tier="standard"
          shortLine="ALERTS"
          actionLabel="Open Settings →"
          primerKey="locationAlways"
        />,
      );
      expect(screen.getByText('Open Settings →')).toBeTruthy();
      expect(JSON.stringify(screen.toJSON())).not.toContain('→ →');
    });
  });

  describe('Content glass surface & VoiceOver accessibility', () => {
    function makeSharedVal<T>(initial: T): SharedValue<T> {
      let current = initial;
      return {
        get value() {
          return current;
        },
        set value(next: T) {
          current = next;
        },
        get: () => current,
        set: (next: T | ((val: T) => T)) => {
          current = typeof next === 'function' ? (next as (val: T) => T)(current) : next;
        },
        addListener: jest.fn(),
        removeListener: jest.fn(),
        modify: jest.fn(),
      };
    }

    function makeContext(
      overrides?: Partial<IDynamicNotificationsContext>,
    ): IDynamicNotificationsContext {
      const geometryVal: INotificationGeometry = {
        x: 16,
        y: 83.33,
        width: 361,
        height: 126,
        radius: 30,
        neckX: 166.5,
        neckY: 30.66,
        neckWidth: 0,
        neckHeight: 0,
        neckRadius: 0,
        shadowOpacity: 1,
        offsetY: 0,
        widthRatio: 1,
      };
      const geometry: DerivedValue<INotificationGeometry> = {
        ...makeSharedVal(geometryVal),
      };
      return {
        trigger: jest.fn(),
        dismiss: jest.fn(),
        dismissAll: jest.fn(),
        pause: jest.fn(),
        resume: jest.fn(),
        isVisible: true,
        interactive: true,
        notification: {
          id: 'primer-notifications',
          title: PRIMER_PILL_COPY.notifications.title,
          message: PRIMER_PILL_COPY.notifications.message,
          actionLabel: 'Allow Notifications',
          onPress: jest.fn(),
        },
        drop: makeSharedVal(1),
        expand: makeSharedVal(1),
        reveal: makeSharedVal(1),
        tint: makeSharedVal(1),
        dragY: makeSharedVal(0),
        layout: {
          width: 393,
          centerX: 196.5,
          islandWidth: 126,
          islandHeight: 37.33,
          islandTop: 12,
          islandBottom: 49.33,
          islandCenterY: 30.66,
          islandRadius: 18.66,
          cardWidth: 361,
          cardHeight: 126,
          cardRadius: 30,
          cardTop: 83.33,
          cardLeft: 16,
          cardCenterY: 146.33,
          dropSize: 52,
          neckWidth: 60,
          canvasHeight: 305,
        },
        geometry,
        reduceMotion: false,
        islandColor: '#000000',
        cardColor: '#000000',
        shadowColor: '#000000',
        accent: '#38BDF8',
        blur: 16,
        gain: 24,
        threshold: 0.42,
        ...overrides,
      };
    }

    it('renders native GlassView glassEffectStyle="regular" with dark colorScheme and zero dark wash when Reduce Transparency is OFF and native glass is ready', async () => {
      jest.spyOn(useReduceTransparencyModule, 'useReduceTransparency').mockReturnValue(false);
      const ctx = makeContext();
      const screen = await render(
        <DynamicNotificationsContext.Provider value={ctx}>
          <Content />
        </DynamicNotificationsContext.Provider>,
      );

      // Native regular frosted glass mounts (iOS 26+ matching FractalGlassTabBar), no BlurView fallback
      const glass = screen.getByTestId('mock-glass-view');
      expect(glass.props.glassEffectStyle).toBe('regular');
      expect(glass.props.colorScheme).toBe('dark');
      expect(glass.props.tintColor).toBeUndefined();
      expect(screen.queryByTestId('morph-pill-blur-view')).toBeNull();

      const tree = JSON.stringify(screen.toJSON());
      expect(tree).toContain('Allow Notifications');
      expect(tree).toContain('swipe up to dismiss');
      expect(tree).not.toContain('tintOverlay');
    });

    it('omits BlurView and GlassView and renders solid #1C1C1E when Reduce Transparency is ON', async () => {
      jest.spyOn(useReduceTransparencyModule, 'useReduceTransparency').mockReturnValue(true);
      const ctx = makeContext();
      const screen = await render(
        <DynamicNotificationsContext.Provider value={ctx}>
          <Content />
        </DynamicNotificationsContext.Provider>,
      );

      expect(screen.queryByTestId('morph-pill-blur-view')).toBeNull();
      expect(screen.queryByTestId('mock-glass-view')).toBeNull();
      expect(JSON.stringify(screen.toJSON())).toContain('#1C1C1E');
    });
  });

  describe('Zero-PII Primer Telemetry (analyticsService)', () => {
    it('emits primer_pill_shown, primer_pill_tapped, primer_pill_dismissed, and primer_pill_settings_opened', async () => {
      const trackSpy = jest.spyOn(analyticsService, 'track').mockImplementation(() => {});
      jest.spyOn(Linking, 'openSettings').mockResolvedValue();

      // 1. Promptable notifications primer shown -> tapped -> dismissed
      evaluate();
      expect(trackSpy).toHaveBeenCalledWith('primer_pill_shown', {
        key: 'notifications',
        osState: 'not_asked',
      });

      const pill = usePillStore.getState().active;
      pill?.onAction?.();
      expect(trackSpy).toHaveBeenCalledWith('primer_pill_tapped', {
        key: 'notifications',
        osState: 'not_asked',
      });
      expect(trackSpy).not.toHaveBeenCalledWith('primer_pill_settings_opened', expect.anything());

      pill?.onDismiss?.();
      expect(trackSpy).toHaveBeenCalledWith('primer_pill_dismissed', {
        key: 'notifications',
        osState: 'not_asked',
      });

      // 2. OS-blocked locationAlways primer emits primer_pill_settings_opened on tap
      trackSpy.mockClear();
      usePillStore.getState().clearPill();
      usePillStore.setState({ primerLastShown: null });
      usePermissionOrchestrator.setState({
        permissions: {
          locationWhenInUse: { decision: 'granted', lastAskedAt: null, askCount: 1 },
          locationAlways: { decision: 'denied', lastAskedAt: null, askCount: 1, osBlocked: true },
          notifications: { decision: 'granted', lastAskedAt: null, askCount: 1 },
          calendar: { decision: 'not_asked', lastAskedAt: null, askCount: 0 },
        },
      });

      evaluate();
      const locPill = usePillStore.getState().active;
      expect(trackSpy).toHaveBeenCalledWith('primer_pill_shown', {
        key: 'locationAlways',
        osState: 'denied',
      });

      locPill?.onPress?.();
      expect(trackSpy).toHaveBeenCalledWith('primer_pill_tapped', {
        key: 'locationAlways',
        osState: 'denied',
      });
      expect(trackSpy).toHaveBeenCalledWith('primer_pill_settings_opened', {
        key: 'locationAlways',
        osState: 'denied',
      });
    });

    it('updates same-ID pill in useNotificationTimeline without exit/re-enter flicker', async () => {
      const onDismiss = jest.fn();
      const { result } = await renderHook(() =>
        useNotificationTimeline({ duration: null, reduceMotion: true, onDismiss }),
      );

      await act(async () => {
        result.current.trigger({
          id: 'primer-locationAlways',
          title: PRIMER_PILL_COPY.locationAlways.title,
          message: PRIMER_PILL_COPY.locationAlways.message,
          actionLabel: 'Allow Location',
          cardHeight: 112,
          duration: null,
        });
      });
      expect(result.current.notification?.actionLabel).toBe('Allow Location');

      await act(async () => {
        result.current.trigger({
          id: 'primer-locationAlways',
          title: PRIMER_PILL_COPY.locationAlways.title,
          message: PRIMER_PILL_COPY.locationAlways.message,
          actionLabel: 'Open Settings',
          cardHeight: 112,
          duration: null,
        });
      });

      expect(result.current.notification?.actionLabel).toBe('Open Settings');
      expect(result.current.isVisible).toBe(true);
      expect(onDismiss).not.toHaveBeenCalled();
    });
  });
});
