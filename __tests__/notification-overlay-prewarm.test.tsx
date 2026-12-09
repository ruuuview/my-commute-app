import React from 'react';
import { render } from '@testing-library/react-native';
import { DynamicNotificationsContext } from '../components/DynamicIslandBanner/context';
import { Overlay } from '../components/DynamicIslandBanner/components/dynamic-notifications/overlay';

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

jest.mock(
  '../components/DynamicIslandBanner/components/dynamic-notifications/content',
  () => ({ Content: () => null }),
);

jest.mock('../components/LiquidGlassRim', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactLib = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native');
  return {
    LiquidGlassRim: () =>
      ReactLib.createElement(View, { testID: 'liquid-glass-rim-prewarm' }),
  };
});

function contextValue(isVisible: boolean) {
  return {
    layout: { canvasHeight: 305 },
    reduceMotion: false,
    isVisible,
    notification: null,
  } as never;
}

describe('Dynamic notification overlay prewarm', () => {
  it('keeps the gooey canvas mounted while no pill is visible', async () => {
    const screen = await render(
      <DynamicNotificationsContext.Provider value={contextValue(false)}>
        <Overlay />
      </DynamicNotificationsContext.Provider>,
    );

    expect(
      screen.getByTestId('gooey-prewarm', { includeHiddenElements: true }),
    ).toBeTruthy();
  });

  it('hides the prewarmed overlay from hit testing and pixels when idle', async () => {
    const screen = await render(
      <DynamicNotificationsContext.Provider value={contextValue(false)}>
        <Overlay />
      </DynamicNotificationsContext.Provider>,
    );

    const overlay = screen.getByTestId('dynamic-notifications-overlay', {
      includeHiddenElements: true,
    });
    expect(overlay.props.pointerEvents).toBe('none');
    expect(overlay.props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ opacity: 0 })]),
    );
  });

  it('warms the liquid glass rim shader while idle', async () => {
    const screen = await render(
      <DynamicNotificationsContext.Provider value={contextValue(false)}>
        <Overlay />
      </DynamicNotificationsContext.Provider>,
    );

    expect(
      screen.getByTestId('liquid-glass-rim-prewarm', {
        includeHiddenElements: true,
      }),
    ).toBeTruthy();
  });

  it('drops the rim prewarm once a pill owns the overlay', async () => {
    const screen = await render(
      <DynamicNotificationsContext.Provider value={contextValue(true)}>
        <Overlay />
      </DynamicNotificationsContext.Provider>,
    );

    expect(
      screen.queryByTestId('liquid-glass-rim-prewarm', {
        includeHiddenElements: true,
      }),
    ).toBeNull();
  });
});
