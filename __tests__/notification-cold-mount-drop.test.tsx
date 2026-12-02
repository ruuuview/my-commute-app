import fs from 'fs';
import path from 'path';
import { act, renderHook } from '@testing-library/react-native';
import * as Reanimated from 'react-native-reanimated';
import { useNotificationTimeline } from '../components/DynamicIslandBanner/hooks/use-notification-timeline';

// Deterministic animation doubles: `withSpring`/`withTiming` apply the target
// value (and finish immediately) so the timeline's session wiring is observable
// without a native animation driver.
jest.mock('react-native-reanimated', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mock = require('react-native-reanimated/mock');
  return {
    ...mock,
    withDelay: jest.fn((_delay: number, animation: unknown) => animation),
    withSpring: jest.fn(
      (
        value: number,
        _config?: unknown,
        cb?: (finished: boolean) => void,
      ) => {
        cb?.(true);
        return value;
      },
    ),
    withTiming: jest.fn(
      (
        value: number,
        _config?: unknown,
        cb?: (finished: boolean) => void,
      ) => {
        cb?.(true);
        return value;
      },
    ),
    cancelAnimation: jest.fn(),
    runOnJS: (fn: (...args: unknown[]) => unknown) => fn,
  };
});

// Gate for the cold-mount droplet drop. The very first overlay mount creates
// its Skia/Metal chassis from a null tree, so the entry spring must wait two
// animation frames before it starts. Every later trigger fires immediately.
// Constants and the spring driver are pinned by notification-drop-curve.test.ts.

describe('Cold-mount drop warm-up', () => {
  const originalRaf = global.requestAnimationFrame;
  const originalCancelRaf = global.cancelAnimationFrame;
  let frameQueue: FrameRequestCallback[];

  beforeEach(() => {
    frameQueue = [];
    (Reanimated.withSpring as jest.Mock).mockClear();
    (Reanimated.withTiming as jest.Mock).mockClear();
  });

  afterEach(() => {
    global.requestAnimationFrame = originalRaf;
    global.cancelAnimationFrame = originalCancelRaf;
    jest.restoreAllMocks();
  });

  const installFrames = () => {
    global.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      frameQueue.push(cb);
      return frameQueue.length;
    }) as typeof global.requestAnimationFrame;
    global.cancelAnimationFrame = jest.fn() as typeof global.cancelAnimationFrame;
  };

  const flushFrame = async () => {
    const next = frameQueue.shift();
    if (next) {
      await act(async () => {
        next(0);
      });
    }
  };

  const pill = (id: string) => ({
    id,
    title: 'Tube delayed? Stay in bed longer.',
    message: 'Live delay notifications for your lines.',
    actionLabel: 'Allow Notifications',
    cardHeight: 126,
    duration: null,
  });

  it('defers the first cold-mount session spring until two animation frames commit', async () => {
    const { result } = await renderHook(() =>
      useNotificationTimeline({ duration: null }),
    );
    installFrames();

    const springSpy = Reanimated.withSpring as jest.Mock;

    await act(async () => {
      result.current.trigger(pill('cold-1'));
    });

    // Overlay body is mounted at drop = 0; the spring has not started yet.
    expect(result.current.isVisible).toBe(true);
    expect(result.current.notification?.id).toBe('cold-1');
    expect(result.current.drop.value).toBe(0);
    expect(frameQueue).toHaveLength(1);
    expect(springSpy).not.toHaveBeenCalled();

    // Frame 1: still warming up, the second frame is scheduled.
    await flushFrame();
    expect(result.current.drop.value).toBe(0);
    expect(frameQueue).toHaveLength(1);
    expect(springSpy).not.toHaveBeenCalled();

    // Frame 2: session increments, the entry drop springs to 1.
    await flushFrame();
    expect(frameQueue).toHaveLength(0);
    expect(result.current.drop.value).toBe(1);
    expect(springSpy).toHaveBeenCalled();
  });

  it('does not defer later triggers once the cold overlay is warm', async () => {
    const { result } = await renderHook(() =>
      useNotificationTimeline({ duration: null }),
    );
    installFrames();

    await act(async () => {
      result.current.trigger(pill('cold-1'));
    });
    await flushFrame();
    await flushFrame();

    await act(async () => {
      result.current.dismiss();
    });
    expect(result.current.isVisible).toBe(false);

    const springSpy = Reanimated.withSpring as jest.Mock;
    springSpy.mockClear();

    await act(async () => {
      result.current.trigger(pill('warm-2'));
    });

    // Warm trigger starts immediately: no frame warm-up needed.
    expect(result.current.notification?.id).toBe('warm-2');
    expect(frameQueue).toHaveLength(0);
    expect(result.current.drop.value).toBe(1);
    expect(springSpy).toHaveBeenCalled();
  });

  it('cancels a pending cold-mount frame on dismiss before it fires', async () => {
    const { result } = await renderHook(() =>
      useNotificationTimeline({ duration: null }),
    );
    installFrames();

    await act(async () => {
      result.current.trigger(pill('cold-1'));
    });
    expect(frameQueue).toHaveLength(1);
    const springSpy = Reanimated.withSpring as jest.Mock;
    springSpy.mockClear();

    await act(async () => {
      result.current.dismiss();
    });

    expect(global.cancelAnimationFrame).toHaveBeenCalled();

    // Drain the cancelled frame: no entry spring (target 1) may run.
    await flushFrame();
    expect(frameQueue).toHaveLength(0);
    expect(springSpy.mock.calls.filter(([value]) => value === 1)).toHaveLength(0);
  });

  it('skips the frame warm-up when Reduce Motion is on', async () => {
    const { result } = await renderHook(() =>
      useNotificationTimeline({ duration: null, reduceMotion: true }),
    );
    installFrames();

    await act(async () => {
      result.current.trigger(pill('cold-1'));
    });

    expect(result.current.isVisible).toBe(true);
    expect(frameQueue).toHaveLength(0);
    expect(result.current.drop.value).toBe(1);
  });

  it('keeps the ENTER_DROP_DELAY constant and spring driver untouched', () => {
    const consts = fs.readFileSync(
      path.resolve(
        __dirname,
        '../components/DynamicIslandBanner/constants/notification.consts.ts',
      ),
      'utf8',
    );
    expect(consts).toMatch(/ENTER_DROP_DELAY\s*=\s*60/);

    const timeline = fs.readFileSync(
      path.resolve(
        __dirname,
        '../components/DynamicIslandBanner/hooks/use-notification-timeline.ts',
      ),
      'utf8',
    );
    expect(timeline).toMatch(
      /drop\.value\s*=\s*withDelay\(\s*ENTER_DROP_DELAY,\s*withSpring\(1,\s*ENTER_DROP_SPRING\)\s*\)/,
    );
  });
});
