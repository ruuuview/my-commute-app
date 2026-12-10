import React, { memo } from "react";
import { StyleSheet, View } from "react-native";
import { BlurView } from 'expo-blur';
import { GestureDetector } from "react-native-gesture-handler";
import Animated from "react-native-reanimated";

import { GLASS } from '../../../../theme/colors';
import { useReduceTransparency } from '../../../../hooks/useReduceTransparency';
import {
  GlassView,
  isNativeGlassAvailable,
  resolveMorphPillSurfaceMode,
} from '../../../../utils/glassAvailability';
import { NotificationBody } from '../ui/notification-body';
import { useDismissGesture } from '../../hooks/use-dismiss-gesture';
import { useDynamicNotifications } from '../../hooks/use-dynamic-notifications';
import { useNotificationContentStyle } from '../../hooks/use-notification-content-style';
import type { INotificationContent } from '../../interfaces/notification-content.interface';
import { LiquidGlassRim } from '../../../LiquidGlassRim';

const Content: React.FC<INotificationContent> &
  React.FunctionComponent<INotificationContent> = memo<INotificationContent>(
  ({
    style,
  }: INotificationContent):
    | (React.ReactNode & React.ReactElement & React.JSX.Element)
    | null => {
    const {
      layout,
      geometry,
      notification,
      isVisible,
      reveal,
      dragY,
      dismiss,
      pause,
      resume,
      islandColor,
      reduceMotion,
      interactive,
      notifyEntryLayout,
    } = useDynamicNotifications();

    const reduceTransparency = useReduceTransparency();

    const surfaceMode = resolveMorphPillSurfaceMode({
      reduceTransparency,
      nativeGlassAvailable: isNativeGlassAvailable,
    });

    const s = useNotificationContentStyle({
      geometry,
      reveal,
      offset: dragY,
      layout,
      reduceMotion,
    });

    const gesture = useDismissGesture({
      offset: dragY,
      onDismiss: dismiss,
      onPress: notification?.onPress,
      onPause: pause,
      onResume: resume,
    });

    const hasNotification = notification !== null;
    const accessibilityLabel = notification
      ? `${notification.title}${
          notification.message ? `. ${notification.message}` : ''
        }${notification.actionLabel ? `. ${notification.actionLabel}` : ''}`
      : undefined;
    const accessibilityHint = notification
      ? notification.onPress || notification.actionLabel
        ? 'Double-tap to activate, or swipe up to dismiss'
        : 'Swipe up to dismiss'
      : undefined;

    return (
      <GestureDetector gesture={gesture}>
        <Animated.View
          testID="dynamic-notifications-content"
          accessible={hasNotification}
          accessibilityRole={hasNotification ? 'alert' : undefined}
          accessibilityLabel={accessibilityLabel}
          accessibilityHint={accessibilityHint}
          accessibilityElementsHidden={!hasNotification}
          importantForAccessibility={hasNotification ? 'auto' : 'no-hide-descendants'}
          pointerEvents={interactive && isVisible ? 'auto' : 'none'}
          accessibilityActions={
            hasNotification ? [{ name: 'escape', label: 'Dismiss notification' }] : undefined
          }
          onAccessibilityAction={(event) => {
            if (hasNotification && event.nativeEvent.actionName === 'escape') {
              dismiss();
            }
          }}
          style={[
            styles.box,
            {
              top: layout.cardTop,
              left: layout.cardLeft,
              width: layout.cardWidth,
              height: layout.cardHeight,
            },
            !hasNotification && styles.idleHidden,
            s.card,
            style,
          ]}
        >
          {/* Layer 1: Morph pill surface — exactly one of native regular dark glass / blur / opaque */}
          <Animated.View
            style={[
              styles.surface,
              { width: layout.cardWidth, height: layout.cardHeight },
              surfaceMode === 'opaque-a11y' && { backgroundColor: '#1C1C1E' },
              s.surface,
            ]}
          >
            {surfaceMode === 'native-regular-glass' && (
              <GlassView
                glassEffectStyle="regular"
                colorScheme="dark"
                style={[
                  StyleSheet.absoluteFillObject,
                  {
                    width: layout.cardWidth,
                    height: layout.cardHeight,
                    borderRadius: layout.cardRadius,
                  },
                ]}
                pointerEvents="none"
              />
            )}
            {surfaceMode === 'blur-fallback' && (
              <BlurView
                intensity={GLASS.blurIntensity}
                tint={GLASS.blurTint}
                style={[
                  StyleSheet.absoluteFillObject,
                  { width: layout.cardWidth, height: layout.cardHeight },
                ]}
                pointerEvents="none"
              />
            )}
            <Animated.View
              style={[
                StyleSheet.absoluteFillObject,
                { backgroundColor: islandColor },
                s.ink,
              ]}
              pointerEvents="none"
            />
          </Animated.View>

          {/* Layer 2: Gated body with content and rainbow specular caustic rim */}
          <Animated.View
            style={[
              StyleSheet.absoluteFillObject,
              { width: layout.cardWidth, height: layout.cardHeight },
              s.body,
            ]}
          >
            {notification ? (
              <View
                testID="dynamic-notifications-body-slot"
                style={styles.bodySlot}
                onLayout={notifyEntryLayout}
              >
                {notification.render ? (
                  notification.render(notification)
                ) : (
                  <NotificationBody notification={notification} />
                )}
              </View>
            ) : null}
            <LiquidGlassRim
              width={layout.cardWidth}
              height={layout.cardHeight}
              radius={layout.cardRadius}
              reveal={reveal}
            />
          </Animated.View>
        </Animated.View>
      </GestureDetector>
    );
  },
);
Content.displayName = 'Content';

const styles = StyleSheet.create({
  box: {
    position: 'absolute',
    backgroundColor: 'transparent',
  },
  idleHidden: {
    opacity: 0,
  },
  bodySlot: {
    width: '100%',
    height: '100%',
  },
  surface: {
    position: 'absolute',
    overflow: 'hidden',
    borderCurve: 'continuous',
    borderWidth: GLASS.borderWidth,
    borderColor: GLASS.borderColor,
    borderTopColor: GLASS.borderTop,
    borderBottomColor: GLASS.borderBottom,
    backgroundColor: GLASS.background,
  },
});

export { Content };


