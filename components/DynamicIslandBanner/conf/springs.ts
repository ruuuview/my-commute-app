// Vendored from rit3zh/expo-dynamic-notifications @ 5de059a (MIT License). Imports rewritten from @/ alias to relative paths.
import { EXIT_DURATION_MS } from '../constants/notification.consts';
import type { WithSpringConfig } from "react-native-reanimated";

// Entry drop: a timing curve, not a spring. The old spring
// (duration 1150, dampingRatio 0.92) covered ~67% of the distance in the
// first 250ms and then crawled for the rest, which read as a sudden plunge.
// This cubic is slow at the start, steady through the middle, and settles
// exactly on target at the end of the duration.
//
// Paired with ENTER_EXPAND_DELAY = 390ms in notification.consts.ts, which
// holds the horizontal expansion during the initial drop so the droplet pulls
// down the stretchy neck before blooming horizontally.
//
// The easing function itself is built in the consumer so this module stays
// free of reanimated value imports (partially mocked suites can import it).
export const DROP_DURATION_MS = 950;
export const DROP_CURVE: [number, number, number, number] = [0.6, 0, 0.3, 1];

const EXPAND_SPRING: WithSpringConfig = {
  duration: 800,
  dampingRatio: 0.90,
};

const REVEAL_SPRING: WithSpringConfig = {
  duration: 480,
  dampingRatio: 0.95,
};

const TINT_SPRING: WithSpringConfig = {
  duration: 650,
  dampingRatio: 0.90,
};

const COLLAPSE_SPRING: WithSpringConfig = {
  duration: 550,
  dampingRatio: 0.85,
};

const RETURN_SPRING: WithSpringConfig = {
  duration: EXIT_DURATION_MS,
  dampingRatio: 0.82,
};

const FADE_SPRING: WithSpringConfig = {
  duration: 220,
  dampingRatio: 1,
};

const DRAG_SPRING: WithSpringConfig = {
  duration: 520,
  dampingRatio: 0.75,
};

export {
  COLLAPSE_SPRING,
  DRAG_SPRING,
  EXPAND_SPRING,
  FADE_SPRING,
  RETURN_SPRING,
  REVEAL_SPRING,
  TINT_SPRING,
};
