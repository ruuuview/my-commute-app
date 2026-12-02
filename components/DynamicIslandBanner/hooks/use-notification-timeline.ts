// Vendored from rit3zh/expo-dynamic-notifications @ 5de059a (MIT License). Imports rewritten from @/ alias to relative paths.
import {
  COLLAPSE_SPRING,
  ENTER_DROP_SPRING,
  EXPAND_SPRING,
  RETURN_SPRING,
  TINT_SPRING,
} from '../conf/springs';
import {
  AUTO_DISMISS,
  ENTER_DROP_DELAY,
  ENTER_EXPAND_DELAY,
  ENTER_REVEAL_DELAY,
  ENTER_TINT_DELAY,
  EXIT_COLLAPSE_DELAY,
  EXIT_DROP_DELAY,
  EXIT_DURATION_MS,
} from '../constants/notification.consts';
import type { IDynamicNotification } from '../interfaces/dynamic-notification.interface';
import type {
  INotificationTimeline,
  INotificationTimelineOptions,
} from '../interfaces/notification-timeline.interface';
import { useCallback, useEffect, useRef, useState } from "react";
import {
  cancelAnimation,
  runOnJS,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from "react-native-reanimated";

const ENTER_SETTLE_MS = Math.max(
  ENTER_EXPAND_DELAY + (EXPAND_SPRING.duration ?? 0),
  ENTER_REVEAL_DELAY + 280,
);

const useNotificationTimeline = ({
  onDismiss,
  duration,
  reduceMotion = false,
}: INotificationTimelineOptions = {}): INotificationTimeline => {
  const drop = useSharedValue(0);
  const expand = useSharedValue(0);
  const reveal = useSharedValue(0);
  const tint = useSharedValue(1);
  const dragY = useSharedValue(0);

  const [notification, setNotification] = useState<IDynamicNotification | null>(
    null,
  );
  const [isVisible, setIsVisible] = useState(false);
  const [interactive, setInteractive] = useState(false);
  const [session, setSession] = useState(0);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timerStart = useRef<number>(0);
  const currentLifetime = useRef<number | null>(null);
  const remainingTime = useRef<number | null>(null);

  const current = useRef<IDynamicNotification | null>(null);
  const queued = useRef<IDynamicNotification | null>(null);
  const exiting = useRef(false);
  const exitRef = useRef<() => void>(() => {});
  const dismissHandler = useRef(onDismiss);

  dismissHandler.current = onDismiss;

  const clearTimer = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  const enter = useCallback(
    (next: IDynamicNotification) => {
      // Drop expired notifications immediately on dequeue
      if (next.expiresAt && next.expiresAt <= Date.now()) {
        const queuedNext = queued.current;
        queued.current = null;
        if (queuedNext) {
          enter(queuedNext);
        } else {
          setIsVisible(false);
          setNotification(null);
        }
        return;
      }

      clearTimer();
      remainingTime.current = null;
      current.current = next;
      exiting.current = false;
      setNotification(next);
      setIsVisible(true);
      setSession((value) => value + 1);

      cancelAnimation(drop);
      cancelAnimation(expand);
      cancelAnimation(reveal);
      cancelAnimation(tint);

      drop.value = 0;
      expand.value = 0;
      reveal.value = 0;
      tint.value = 0;
      dragY.value = 0;
      setInteractive(false);

      const fallback = duration === undefined ? AUTO_DISMISS : duration;
      const lifetime = next.duration === undefined ? fallback : next.duration;
      currentLifetime.current = lifetime;
      timerStart.current = Date.now();

      if (lifetime !== null) {
        timer.current = setTimeout(
          () => exitRef.current(),
          ENTER_SETTLE_MS + lifetime,
        );
      }
    },
    [clearTimer, dragY, drop, duration, expand, reveal, tint],
  );

  useEffect(() => {
    if (session === 0) {
      return;
    }

    if (reduceMotion) {
      drop.value = withTiming(1, { duration: 200 });
      expand.value = withTiming(1, { duration: 200 });
      tint.value = withTiming(1, { duration: 200 });
      reveal.value = withTiming(1, { duration: 200 }, (finished?: boolean) => {
        'worklet';
        if (finished) runOnJS(setInteractive)(true);
      });
      return;
    }

    drop.value = withDelay(ENTER_DROP_DELAY, withSpring(1, ENTER_DROP_SPRING));
    tint.value = withDelay(ENTER_TINT_DELAY, withSpring(1, TINT_SPRING));
    expand.value = withDelay(
      ENTER_EXPAND_DELAY,
      withSpring(1, EXPAND_SPRING),
    );
    reveal.value = withDelay(
      ENTER_REVEAL_DELAY,
      withTiming(1, { duration: 280 }, (finished) => {
        'worklet';
        if (finished) runOnJS(setInteractive)(true);
      }),
    );
  }, [session, drop, expand, reveal, tint, reduceMotion]);

  const settle = useCallback(() => {
    if (!exiting.current) {
      return;
    }

    const dismissed = current.current;
    const next = queued.current;

    clearTimer();
    current.current = null;
    queued.current = null;
    exiting.current = false;
    setIsVisible(false);
    setInteractive(false);

    if (next) {
      enter(next);
    } else {
      setNotification(null);
    }

    if (dismissed) {
      dismissHandler.current?.(dismissed);
    }
  }, [clearTimer, enter]);

  const exit = useCallback(() => {
    if (!current.current || exiting.current) {
      return;
    }

    exiting.current = true;
    setInteractive(false);
    clearTimer();

    if (reduceMotion) {
      reveal.value = withTiming(0, { duration: 140 });
      dragY.value = withTiming(0, { duration: 140 });
      expand.value = withTiming(0, { duration: 140 });
      tint.value = withTiming(0, { duration: 140 });
      drop.value = withTiming(0, { duration: 140 }, (finished?: boolean) => {
        "worklet";
        if (finished) {
          runOnJS(settle)();
        }
      });
      timer.current = setTimeout(() => {
        settle();
      }, 180);
      return;
    }

    // Instant hand-off from frosted glass back to solid Skia chassis
    reveal.value = withTiming(0, { duration: 140 });
    dragY.value = withTiming(0, { duration: 140 });

    expand.value = withDelay(
      EXIT_COLLAPSE_DELAY,
      withSpring(0, COLLAPSE_SPRING),
    );

    tint.value = withDelay(EXIT_DROP_DELAY, withSpring(0, RETURN_SPRING));
    drop.value = withDelay(
      EXIT_DROP_DELAY,
      withSpring(0, RETURN_SPRING, (finished?: boolean) => {
        "worklet";

        if (finished) {
          runOnJS(settle)();
        }
      }),
    );

    // Guaranteed safety timeout: if Reanimated worklet drops the callback, settle anyway
    timer.current = setTimeout(() => {
      settle();
    }, EXIT_DURATION_MS + EXIT_DROP_DELAY + 80);
  }, [clearTimer, dragY, drop, expand, reduceMotion, reveal, settle, tint]);

  exitRef.current = exit;

  const pause = useCallback(() => {
    if (timer.current && remainingTime.current === null && currentLifetime.current !== null) {
      const elapsed = Date.now() - timerStart.current;
      const total = ENTER_SETTLE_MS + currentLifetime.current;
      remainingTime.current = Math.max(total - elapsed, 1000);
      clearTimer();
    }
  }, [clearTimer]);

  const resume = useCallback(() => {
    if (remainingTime.current !== null && !exiting.current) {
      const rem = remainingTime.current;
      remainingTime.current = null;
      timerStart.current = Date.now();
      timer.current = setTimeout(() => exitRef.current(), rem);
    }
  }, []);

  const trigger = useCallback(
    (next: IDynamicNotification) => {
      if (next.expiresAt && next.expiresAt <= Date.now()) {
        return;
      }

      if (current.current) {
        if (current.current.id && next.id === current.current.id && !exiting.current) {
          current.current = next;
          setNotification(next);
          return;
        }
        const currentPriority = current.current.priority ?? 0;
        const nextPriority = next.priority ?? 0;
        const queuedPriority = queued.current?.priority ?? -1;

        if (nextPriority >= currentPriority) {
          queued.current = next;
          exit();
        } else if (nextPriority >= queuedPriority) {
          queued.current = next;
        }
        return;
      }

      enter(next);
    },
    [enter, exit],
  );

  const dismiss = useCallback(() => {
    queued.current = null;
    exit();
  }, [exit]);

  const dismissAll = useCallback(() => {
    queued.current = null;
    exit();
  }, [exit]);

  useEffect(() => {
    return () => {
      if (timer.current) {
        clearTimeout(timer.current);
      }
      cancelAnimation(drop);
      cancelAnimation(expand);
      cancelAnimation(reveal);
      cancelAnimation(tint);
      cancelAnimation(dragY);
    };
  }, [dragY, drop, expand, reveal, tint]);

  return {
    drop,
    expand,
    reveal,
    tint,
    dragY,
    notification,
    isVisible,
    interactive,
    trigger,
    dismiss,
    dismissAll,
    pause,
    resume,
  };
};

export { useNotificationTimeline };

