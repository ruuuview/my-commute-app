import React from 'react';
import { AccessibilityInfo } from 'react-native';
import { act, render } from '@testing-library/react-native';
import type { DerivedValue, SharedValue } from 'react-native-reanimated';
import { DynamicNotificationsContext } from '../components/DynamicIslandBanner/context';
import { Overlay } from '../components/DynamicIslandBanner/components/dynamic-notifications/overlay';
import {
  Root,
  tierRadius,
} from '../components/DynamicIslandBanner/components/dynamic-notifications/root';
import { CARD_MAX_HEIGHT } from '../components/DynamicIslandBanner/helpers/get-notification-layout';
import { useDynamicNotifications } from '../components/DynamicIslandBanner/hooks/use-dynamic-notifications';
import type { IDynamicNotification } from '../components/DynamicIslandBanner/interfaces/dynamic-notification.interface';
import type { IDynamicNotificationsContext } from '../components/DynamicIslandBanner/interfaces/dynamic-notifications-context.interface';
import type { INotificationGeometry } from '../components/DynamicIslandBanner/interfaces/notification-geometry.interface';
import { PillContent } from '../components/DynamicIslandBanner/PillContent';
import { PRIMER_PILL_COPY, PRIMER_PILL_HEIGHT } from '../store/pillStore';

const mockRimState = {
  mountCount: 0,
  unmountCount: 0,
  propsLog: [] as { width: number; height: number; radius: number }[],
};

const mockGlassState = {
  mountCount: 0,
  unmountCount: 0,
  propsLog: [] as { style: unknown; glassEffectStyle?: string; colorScheme?: string }[],
};

// The gooey Skia canvas must exist before the first pill enters. Mounting it
// inside the first trigger means Metal surface creation and shader compile
// block the entry spring, so the droplet starts mid-flight on a cold app.
jest.mock(
  '../components/DynamicIslandBanner/components/dynamic-notifications/gooey',
  () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ReactLib = require('react');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { View } = require('react-native');
    return {
      Gooey: () => ReactLib.createElement(View, { testID: 'gooey-prewarm' }),
    };
  },
);

jest.mock('../components/LiquidGlassRim', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactLib = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native');
  return {
    LiquidGlassRim: (props: { width: number; height: number; radius: number }) => {
      mockRimState.propsLog.push({ width: props.width, height: props.height, radius: props.radius });
      ReactLib.useEffect(() => {
        mockRimState.mountCount += 1;
        return () => {
          mockRimState.unmountCount += 1;
        };
      }, []);
      return ReactLib.createElement(View, {
        testID: 'liquid-glass-rim',
        accessibilityLabel: `${props.width}x${props.height}:${props.radius}`,
      });
    },
  };
});

jest.mock('expo-glass-effect', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactLib = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native');
  return {
    GlassView: (props: {
      testID?: string;
      style?: unknown;
      glassEffectStyle?: string;
      colorScheme?: string;
    }) => {
      mockGlassState.propsLog.push({
        style: props.style,
        glassEffectStyle: props.glassEffectStyle,
        colorScheme: props.colorScheme,
      });
      ReactLib.useEffect(() => {
        mockGlassState.mountCount += 1;
        return () => {
          mockGlassState.unmountCount += 1;
        };
      }, []);
      return ReactLib.createElement(View, {
        ...props,
        testID: props.testID || 'mock-glass-view',
      });
    },
    GlassContainer: (props: { testID?: string }) =>
      ReactLib.createElement(View, {
        ...props,
        testID: props.testID || 'mock-glass-container',
      }),
    isLiquidGlassAvailable: jest.fn(() => true),
    isGlassEffectAPIAvailable: jest.fn(() => true),
  };
});

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 59, bottom: 34, left: 0, right: 0 }),
}));

jest.mock('../hooks/useReducedMotion', () => ({
  useLiveReducedMotion: () => false,
}));

jest.mock('../hooks/useReduceTransparency', () => ({
  useReduceTransparency: () => false,
}));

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

function makeContextValue(
  overrides?: Partial<IDynamicNotificationsContext>,
): IDynamicNotificationsContext {
  const geometryVal: INotificationGeometry = {
    x: 16,
    y: 83.33,
    width: 361,
    height: CARD_MAX_HEIGHT,
    radius: tierRadius(CARD_MAX_HEIGHT),
    neckX: 166.5,
    neckY: 30.66,
    neckWidth: 0,
    neckHeight: 0,
    neckRadius: 0,
    shadowOpacity: 0,
    offsetY: 0,
    widthRatio: 0,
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
    notifyEntryLayout: jest.fn(),
    isVisible: false,
    interactive: false,
    notification: null,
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
      cardHeight: CARD_MAX_HEIGHT,
      cardRadius: tierRadius(CARD_MAX_HEIGHT),
      cardTop: 83.33,
      cardLeft: 16,
      cardCenterY: 131.33,
      dropSize: 52,
      neckWidth: 60,
      canvasHeight: 305,
    },
    geometry,
    drop: makeSharedVal(0),
    expand: makeSharedVal(0),
    reveal: makeSharedVal(0),
    tint: makeSharedVal(1),
    dragY: makeSharedVal(0),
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

function makePrimerNotification(): IDynamicNotification {
  return {
    id: 'primer-notifications',
    title: PRIMER_PILL_COPY.notifications.title,
    message: PRIMER_PILL_COPY.notifications.message,
    actionLabel: PRIMER_PILL_COPY.notifications.actionLabel,
    tier: 'standard',
    cardHeight: PRIMER_PILL_HEIGHT.notifications,
    render: (n) => (
      <PillContent
        title={n.title}
        message={n.message ?? ''}
        accent="#38BDF8"
        tier={n.tier}
        actionLabel={n.actionLabel}
        shortLine="ALERTS"
        primerKey="notifications"
      />
    ),
  };
}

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

describe('Dynamic notification overlay prewarm', () => {
  beforeEach(() => {
    mockRimState.mountCount = 0;
    mockRimState.unmountCount = 0;
    mockRimState.propsLog = [];
    mockGlassState.mountCount = 0;
    mockGlassState.unmountCount = 0;
    mockGlassState.propsLog = [];
    jest.restoreAllMocks();
  });

  it('keeps the gooey canvas mounted while no pill is visible', async () => {
    const screen = await render(
      <DynamicNotificationsContext.Provider value={makeContextValue()}>
        <Overlay />
      </DynamicNotificationsContext.Provider>,
    );

    expect(
      screen.getByTestId('gooey-prewarm', { includeHiddenElements: true }),
    ).toBeTruthy();
  });

  it('hides the prewarmed overlay from hit testing, pixels, accessibility, announcements, and warnings when idle', async () => {
    const announceSpy = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => {});
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    const screen = await render(
      <DynamicNotificationsContext.Provider value={makeContextValue()}>
        <Overlay />
      </DynamicNotificationsContext.Provider>,
    );

    const overlay = screen.getByTestId('dynamic-notifications-overlay', {
      includeHiddenElements: true,
    });
    expect(overlay.props.pointerEvents).toBe('none');
    expect(overlay.props.accessibilityElementsHidden).toBe(true);
    expect(overlay.props.importantForAccessibility).toBe('no-hide-descendants');
    expect(overlay.props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ opacity: 0 })]),
    );
    expect(announceSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('keeps GlassView mounted inside the prewarmed overlay at opacity 0 while idle and reuses the same surface when active', async () => {
    const announceSpy = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => {});

    const idleCtx = makeContextValue();
    const screen = await render(
      <DynamicNotificationsContext.Provider value={idleCtx}>
        <Overlay />
      </DynamicNotificationsContext.Provider>,
    );

    // Idle: GlassView is already mounted inside the opacity: 0 overlay with explicit Yoga frame bounds
    const idleGlassViews = screen.getAllByTestId('mock-glass-view', {
      includeHiddenElements: true,
    });
    expect(idleGlassViews).toHaveLength(1);
    expect(mockGlassState.mountCount).toBe(1);
    expect(mockGlassState.unmountCount).toBe(0);
    const idleGlassStyle = flattenStyles(mockGlassState.propsLog[0].style);
    expect(idleGlassStyle.width).toBe(361);
    expect(idleGlassStyle.height).toBe(96);
    expect(announceSpy).not.toHaveBeenCalled();

    // Active Pill 1: same GlassView instance is reused without unmounting/remounting
    const activeCtx = makeContextValue({
      isVisible: true,
      interactive: true,
      notification: makePrimerNotification(),
    });
    await screen.rerender(
      <DynamicNotificationsContext.Provider value={activeCtx}>
        <Overlay />
      </DynamicNotificationsContext.Provider>,
    );

    const activeGlassViews = screen.getAllByTestId('mock-glass-view', {
      includeHiddenElements: true,
    });
    expect(activeGlassViews).toHaveLength(1);
    expect(mockGlassState.mountCount).toBe(1);
    expect(mockGlassState.unmountCount).toBe(0);
    expect(announceSpy).toHaveBeenCalledTimes(1);

    const overlay = screen.getByTestId('dynamic-notifications-overlay', {
      includeHiddenElements: true,
    });
    expect(overlay.props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ opacity: 1 })]),
    );
  });

  it('maintains strictly 1 LiquidGlassRim instance across idle prewarm, active drop, and dismissal (explicit spec change: no separate prewarm rim unmount)', async () => {
    const screen = await render(
      <DynamicNotificationsContext.Provider value={makeContextValue()}>
        <Overlay />
      </DynamicNotificationsContext.Provider>,
    );

    // Idle: exactly 1 LiquidGlassRim mounted inside Content
    expect(
      screen.getAllByTestId('liquid-glass-rim', { includeHiddenElements: true }),
    ).toHaveLength(1);
    expect(mockRimState.mountCount).toBe(1);
    expect(mockRimState.unmountCount).toBe(0);

    // Active Pill 1: still strictly 1 LiquidGlassRim, zero unmounts or second mount
    await screen.rerender(
      <DynamicNotificationsContext.Provider
        value={makeContextValue({
          isVisible: true,
          interactive: true,
          notification: makePrimerNotification(),
        })}
      >
        <Overlay />
      </DynamicNotificationsContext.Provider>,
    );
    expect(
      screen.getAllByTestId('liquid-glass-rim', { includeHiddenElements: true }),
    ).toHaveLength(1);
    expect(mockRimState.mountCount).toBe(1);
    expect(mockRimState.unmountCount).toBe(0);

    // Dismiss back to idle: still strictly 1 LiquidGlassRim, never destroyed
    await screen.rerender(
      <DynamicNotificationsContext.Provider value={makeContextValue()}>
        <Overlay />
      </DynamicNotificationsContext.Provider>,
    );
    expect(
      screen.getAllByTestId('liquid-glass-rim', { includeHiddenElements: true }),
    ).toHaveLength(1);
    expect(mockRimState.mountCount).toBe(1);
    expect(mockRimState.unmountCount).toBe(0);
  });

  it('prewarms Root at canonical 96pt primer height and radius 30 instead of 74pt/26pt, with zero cold jump on Pill 1', async () => {
    let triggerRef: ((n: IDynamicNotification) => void) | null = null;
    function TriggerProbe() {
      const { trigger } = useDynamicNotifications();
      triggerRef = trigger;
      return null;
    }

    await render(
      <Root>
        <TriggerProbe />
      </Root>,
    );

    expect(mockRimState.propsLog.length).toBeGreaterThanOrEqual(1);
    const idleRim = mockRimState.propsLog[0];
    expect(idleRim.height).toBe(CARD_MAX_HEIGHT);
    expect(idleRim.height).toBe(PRIMER_PILL_HEIGHT.notifications);
    expect(idleRim.height).toBe(96);
    expect(idleRim.radius).toBe(tierRadius(96));
    expect(idleRim.radius).toBe(30);

    const idleGlassStyle = flattenStyles(mockGlassState.propsLog[0]?.style);
    expect(idleGlassStyle.height).toBe(96);
    expect(idleGlassStyle.borderRadius).toBe(30);

    expect(mockRimState.mountCount).toBe(1);
    expect(mockGlassState.mountCount).toBe(1);

    // Trigger Pill 1 primer: dimensions stay 96pt / 30pt with zero rim or GlassView remount
    await act(async () => {
      triggerRef?.(makePrimerNotification());
    });

    const latestRim = mockRimState.propsLog[mockRimState.propsLog.length - 1];
    expect(latestRim.height).toBe(96);
    expect(latestRim.radius).toBe(30);
    expect(mockRimState.mountCount).toBe(1);
    expect(mockRimState.unmountCount).toBe(0);
    expect(mockGlassState.mountCount).toBe(1);
    expect(mockGlassState.unmountCount).toBe(0);
  });

  it('keeps Content hidden from accessibility at idle and triggers layout gate on Pill 1 and Pill 2 across dismissal without remounting GlassView', async () => {
    const notifyEntryLayout = jest.fn();
    const idleCtx = makeContextValue({ notifyEntryLayout });
    const screen = await render(
      <DynamicNotificationsContext.Provider value={idleCtx}>
        <Overlay />
      </DynamicNotificationsContext.Provider>,
    );

    const idleContent = screen.getByTestId('dynamic-notifications-content', {
      includeHiddenElements: true,
    });
    expect(idleContent.props.accessible).toBe(false);
    expect(idleContent.props.accessibilityElementsHidden).toBe(true);
    expect(idleContent.props.importantForAccessibility).toBe('no-hide-descendants');
    expect(idleContent.props.pointerEvents).toBe('none');
    expect(flattenStyles(idleContent.props.style).opacity).toBe(0);
    expect(
      screen.queryByTestId('dynamic-notifications-body-slot', {
        includeHiddenElements: true,
      }),
    ).toBeNull();
    expect(notifyEntryLayout).not.toHaveBeenCalled();

    // Pill 1 mounts bodySlot and fires onLayout once laid out
    await screen.rerender(
      <DynamicNotificationsContext.Provider
        value={makeContextValue({
          notifyEntryLayout,
          isVisible: true,
          interactive: true,
          notification: makePrimerNotification(),
        })}
      >
        <Overlay />
      </DynamicNotificationsContext.Provider>,
    );
    const activeContent = screen.getByTestId('dynamic-notifications-content', {
      includeHiddenElements: true,
    });
    expect(activeContent.props.accessible).toBe(true);
    expect(activeContent.props.accessibilityElementsHidden).toBe(false);
    expect(activeContent.props.importantForAccessibility).toBe('auto');
    expect(activeContent.props.pointerEvents).toBe('auto');
    expect(flattenStyles(activeContent.props.style).opacity).toBeUndefined();

    const bodySlot1 = screen.getByTestId('dynamic-notifications-body-slot', {
      includeHiddenElements: true,
    });
    await act(async () => {
      bodySlot1.props.onLayout?.({ nativeEvent: { layout: { width: 361, height: 96, x: 0, y: 0 } } });
    });
    expect(notifyEntryLayout).toHaveBeenCalledTimes(1);

    // Dismiss back to idle: bodySlot unmounts, GlassView & rim remain mounted
    await screen.rerender(
      <DynamicNotificationsContext.Provider value={makeContextValue({ notifyEntryLayout })}>
        <Overlay />
      </DynamicNotificationsContext.Provider>,
    );
    expect(
      screen.queryByTestId('dynamic-notifications-body-slot', {
        includeHiddenElements: true,
      }),
    ).toBeNull();
    expect(mockGlassState.mountCount).toBe(1);
    expect(mockGlassState.unmountCount).toBe(0);
    expect(mockRimState.mountCount).toBe(1);
    expect(mockRimState.unmountCount).toBe(0);

    // Pill 2 mounts bodySlot fresh and fires onLayout again without remounting GlassView or rim
    await screen.rerender(
      <DynamicNotificationsContext.Provider
        value={makeContextValue({
          notifyEntryLayout,
          isVisible: true,
          interactive: true,
          notification: makePrimerNotification(),
        })}
      >
        <Overlay />
      </DynamicNotificationsContext.Provider>,
    );
    const bodySlot2 = screen.getByTestId('dynamic-notifications-body-slot', {
      includeHiddenElements: true,
    });
    await act(async () => {
      bodySlot2.props.onLayout?.({ nativeEvent: { layout: { width: 361, height: 96, x: 0, y: 0 } } });
    });
    expect(notifyEntryLayout).toHaveBeenCalledTimes(2);
    expect(mockGlassState.mountCount).toBe(1);
    expect(mockGlassState.unmountCount).toBe(0);
    expect(mockRimState.mountCount).toBe(1);
    expect(mockRimState.unmountCount).toBe(0);
  });
});
