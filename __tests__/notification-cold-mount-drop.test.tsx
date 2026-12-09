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

// Gate for the pill entry. A cold trigger mounts the native card, its glass
// surface, and the Skia rim from a null tree. The spring must wait for the
// card's real native bounds, then one more frame so the laid-out surface gets
// a paint. Warm replacements reuse the mounted card and spring immediately.
// A 400ms fallback protects render paths that never report layout and warns
// in dev so a missing callback cannot regress silently.

describe('Native-layout entry gate', () => {
  const originalRaf = global.requestAnimationFrame;
  const originalCancelRaf = global.cancelAnimationFrame;
  let frames: Map<number, FrameRequestCallback>;
  let nextFrameId: number;

  beforeEach(() => {
    frames = new Map();
    nextFrameId = 1;
    global.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      const id = nextFrameId;
      nextFrameId += 1;
      frames.set(id, cb);
      return id;
    }) as typeof global.requestAnimationFrame;
    global.cancelAnimationFrame = ((id: number) => {
      frames.delete(id);
    }) as typeof global.cancelAnimationFrame;

    (Reanimated.withSpring as jest.Mock).mockClear();
    (Reanimated.withTiming as jest.Mock).mockClear();
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    global.requestAnimationFrame = originalRaf;
    global.cancelAnimationFrame = originalCancelRaf;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const pill = (id: string, priority?: number) => ({
    id,
    title: 'Tube delayed? Stay in bed longer.',
    message: 'Live delay notifications for your lines',
    actionLabel: 'Allow Notifications',
    cardHeight: 96,
    priority,
    duration: null,
  });

  const entrySpringStarted = (springSpy: jest.Mock) =>
    springSpy.mock.calls.some(([value]) => value === 1);

  const flushFrame = async () => {
    const next = frames.entries().next();
    if (next.done) return;
    const [id, cb] = next.value;
    frames.delete(id);
    await act(async () => {
      cb(0);
    });
  };

  it('holds the first spring until native layout, surface warm, and a paint frame', async () => {
    const { result } = await renderHook(() =>
      useNotificationTimeline({ duration: null }),
    );

    const springSpy = Reanimated.withSpring as jest.Mock;

    await act(async () => {
      result.current.trigger(pill('cold-1'));
    });

    // Card is mounted, but no entry animation may run before native layout.
    expect(result.current.isVisible).toBe(true);
    expect(result.current.notification?.id).toBe('cold-1');
    expect(entrySpringStarted(springSpy)).toBe(false);

    // Layout arrives: the chassis renders one sub-pixel frame first.
    await act(async () => {
      result.current.notifyEntryLayout();
    });
    expect(frames.size).toBe(1);
    expect(entrySpringStarted(springSpy)).toBe(false);

    // Warm frame rendered: one more paint frame before motion.
    await flushFrame();
    expect(frames.size).toBe(1);
    expect(entrySpringStarted(springSpy)).toBe(false);

    // Paint frame elapses: the entry drop springs to 1.
    await flushFrame();
    expect(frames.size).toBe(0);
    expect(entrySpringStarted(springSpy)).toBe(true);
  });

  it('gates a fresh mount after a full dismissal', async () => {
    const { result } = await renderHook(() =>
      useNotificationTimeline({ duration: null }),
    );

    await act(async () => {
      result.current.trigger(pill('cold-1'));
    });
    await act(async () => {
      result.current.notifyEntryLayout();
    });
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

    // Card unmounted on dismissal: new native mount, new gate.
    expect(result.current.notification?.id).toBe('warm-2');
    expect(entrySpringStarted(springSpy)).toBe(false);

    await act(async () => {
      result.current.notifyEntryLayout();
    });
    expect(frames.size).toBe(1);
    await flushFrame();
    expect(entrySpringStarted(springSpy)).toBe(true);
  });

  it('springs immediately for a queued replacement on a warm card', async () => {
    const { result } = await renderHook(() =>
      useNotificationTimeline({ duration: null }),
    );

    await act(async () => {
      result.current.trigger(pill('low-1', 3));
    });
    await act(async () => {
      result.current.notifyEntryLayout();
    });
    await flushFrame();
    await flushFrame();

    const springSpy = Reanimated.withSpring as jest.Mock;
    springSpy.mockClear();

    await act(async () => {
      result.current.trigger(pill('high-2', 5));
    });

    // Exit settles into the queued pill without unmounting the card, so the
    // native surface is already warm: no gate, no extra frame.
    expect(result.current.notification?.id).toBe('high-2');
    expect(entrySpringStarted(springSpy)).toBe(true);
    expect(frames.size).toBe(0);
  });

  it('does not start the entry spring when dismissed before layout arrives', async () => {
    const { result } = await renderHook(() =>
      useNotificationTimeline({ duration: null }),
    );

    await act(async () => {
      result.current.trigger(pill('cold-1'));
    });
    const springSpy = Reanimated.withSpring as jest.Mock;
    springSpy.mockClear();

    await act(async () => {
      result.current.dismiss();
    });

    // A late layout signal must not start a dismissed entry.
    await act(async () => {
      result.current.notifyEntryLayout();
    });
    await flushFrame();
    expect(entrySpringStarted(springSpy)).toBe(false);
  });

  it('warns in dev and starts after the fallback when no layout reports', async () => {
    jest.useFakeTimers();
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { result } = await renderHook(() =>
      useNotificationTimeline({ duration: null }),
    );
    const springSpy = Reanimated.withSpring as jest.Mock;

    await act(async () => {
      result.current.trigger(pill('cold-1'));
    });
    expect(entrySpringStarted(springSpy)).toBe(false);

    await act(async () => {
      jest.advanceTimersByTime(400);
    });
    expect(entrySpringStarted(springSpy)).toBe(true);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('no native layout within 400ms'),
    );
  });

  it('skips the layout gate when Reduce Motion is on', async () => {
    const { result } = await renderHook(() =>
      useNotificationTimeline({ duration: null, reduceMotion: true }),
    );

    await act(async () => {
      result.current.trigger(pill('cold-1'));
    });

    expect(result.current.isVisible).toBe(true);
    expect(Reanimated.withSpring as jest.Mock).not.toHaveBeenCalled();
    expect(Reanimated.withTiming as jest.Mock).toHaveBeenCalledWith(
      1,
      expect.anything(),
    );
    expect(frames.size).toBe(0);
  });

  it('binds the layout callback without remounting the card per pill', () => {
    const content = fs.readFileSync(
      path.resolve(
        __dirname,
        '../components/DynamicIslandBanner/components/dynamic-notifications/content.tsx',
      ),
      'utf8',
    );
    expect(content).toMatch(/onLayout=\{notifyEntryLayout\}/);
    // A per-notification key would recreate the native glass surface on every
    // queued replacement, defeating the warm-card fast path.
    expect(content).not.toMatch(/key=\{notification\.id\}/);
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
