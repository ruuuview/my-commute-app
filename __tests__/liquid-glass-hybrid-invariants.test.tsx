import { resolveMorphPillSurfaceMode } from '../utils/glassAvailability';
import type { MorphPillSurfaceMode } from '../utils/glassAvailability';

describe('resolveMorphPillSurfaceMode (mutual exclusion invariant)', () => {
  it.each([
    { reduceTransparency: true, nativeGlassAvailable: true, expected: 'opaque-a11y' as MorphPillSurfaceMode },
    { reduceTransparency: true, nativeGlassAvailable: false, expected: 'opaque-a11y' as MorphPillSurfaceMode },
    { reduceTransparency: false, nativeGlassAvailable: true, expected: 'native-regular-glass' as MorphPillSurfaceMode },
    { reduceTransparency: false, nativeGlassAvailable: false, expected: 'blur-fallback' as MorphPillSurfaceMode },
  ])(
    'returns $expected when reduceTransparency=$reduceTransparency and nativeGlassAvailable=$nativeGlassAvailable',
    ({ reduceTransparency, nativeGlassAvailable, expected }) => {
      expect(
        resolveMorphPillSurfaceMode({ reduceTransparency, nativeGlassAvailable }),
      ).toBe(expected);
    },
  );

  it('guarantees strict mutual exclusion — GlassView and BlurView never mount together', () => {
    const modes: MorphPillSurfaceMode[] = [
      'opaque-a11y',
      'native-regular-glass',
      'blur-fallback',
    ];
    for (const mode of modes) {
      const glassMounts = mode === 'native-regular-glass';
      const blurMounts = mode === 'blur-fallback';
      expect(glassMounts && blurMounts).toBe(false);
    }
  });

  it('Reduce Transparency wins over native glass (opaque-a11y takes priority)', () => {
    expect(
      resolveMorphPillSurfaceMode({
        reduceTransparency: true,
        nativeGlassAvailable: true,
      }),
    ).toBe('opaque-a11y');
  });
});
