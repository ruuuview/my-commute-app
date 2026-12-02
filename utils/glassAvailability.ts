import { Platform } from 'react-native';
import {
  GlassView,
  isGlassEffectAPIAvailable,
  isLiquidGlassAvailable,
} from 'expo-glass-effect';

export { GlassView };

let available = false;
try {
  if (
    Platform.OS === 'ios' &&
    typeof isLiquidGlassAvailable === 'function' &&
    typeof isGlassEffectAPIAvailable === 'function'
  ) {
    available = isLiquidGlassAvailable() && isGlassEffectAPIAvailable();
  }
} catch {
  available = false;
}

export const isNativeGlassAvailable = available;

export type MorphPillSurfaceMode =
  | 'opaque-a11y'
  | 'native-clear-glass'
  | 'blur-fallback';

export function resolveMorphPillSurfaceMode({
  reduceTransparency,
  nativeGlassAvailable,
}: {
  reduceTransparency: boolean;
  nativeGlassAvailable: boolean;
}): MorphPillSurfaceMode {
  if (reduceTransparency) return 'opaque-a11y';
  if (nativeGlassAvailable) return 'native-clear-glass';
  return 'blur-fallback';
}
