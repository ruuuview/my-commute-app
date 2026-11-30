// Vendored from rit3zh/expo-dynamic-notifications @ 5de059a (MIT License). Imports rewritten from @/ alias to relative paths.
import { EXIT_DURATION_MS } from '../constants/notification.consts';
import type { WithSpringConfig } from "react-native-reanimated";

// Entry drop: a spring that matches the organic exit feel. The old timing
// curve (cubic bezier 0.6, 0, 0.3, 1) spread motion evenly but felt
// mechanical compared to the spring-driven exit. This spring has max velocity
// at t=0 and settles organically, creating a symmetrical enter/exit feel.
//
// Paired with ENTER_DROP_DELAY = 60ms and ENTER_EXPAND_DELAY = 390ms in notification.consts.ts
// to decouple vertical droplet plunge from horizontal card bloom.
const ENTER_DROP_SPRING: WithSpringConfig = {
  duration: 780,
  dampingRatio: 0.78,
};

// Legacy exports kept for reference / downstream consumers.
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
  ENTER_DROP_SPRING,
  EXPAND_SPRING,
  FADE_SPRING,
  RETURN_SPRING,
  REVEAL_SPRING,
  TINT_SPRING,
};
