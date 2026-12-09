// Vendored from rit3zh/expo-dynamic-notifications @ 5de059a (MIT License). Imports rewritten from @/ alias to relative paths.
import { useDynamicNotifications } from '../../hooks/use-dynamic-notifications';
import type { INotificationOverlay } from '../../interfaces/notification-overlay.interface';
import { memo } from "react";
import { StyleSheet, View } from "react-native";
import { useSharedValue } from "react-native-reanimated";
import { LiquidGlassRim } from '../../../LiquidGlassRim';
import { Content } from "./content";
import { Gooey } from "./gooey";

const Overlay: React.FC<INotificationOverlay> &
  React.FunctionComponent<INotificationOverlay> = memo<INotificationOverlay>(
  ({
    style,
  }: INotificationOverlay):
    | (React.ReactNode & React.ReactElement & React.JSX.Element)
    | null => {
    const { layout, reduceMotion, isVisible, notification } = useDynamicNotifications();

    // Keep the Skia chassis mounted while idle. If the first pill is the first
    // mount, Metal surface creation and shader compile block the entry spring,
    // so the droplet appears already part-way through its drop. Prewarming the
    // canvas at app start makes every pill enter on a ready surface.
    const hidden = !isVisible && !notification;

    // The rim is a second Skia canvas with its own runtime-effect pipeline. It
    // otherwise mounts with the first pill and pays its GPU pipeline cost in
    // the same frame the drop spring starts. A parked reveal (0) keeps it
    // static while it warms; the real rim then reuses the cached pipeline.
    const warmReveal = useSharedValue(0);

    return (
      <View
        testID="dynamic-notifications-overlay"
        pointerEvents={hidden ? 'none' : 'box-none'}
        accessibilityElementsHidden={hidden}
        importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}
        style={[
          styles.overlay,
          { height: layout.canvasHeight, opacity: hidden ? 0 : 1 },
          style,
        ]}
      >
        {!reduceMotion && <Gooey />}
        {hidden && !reduceMotion && (
          <LiquidGlassRim
            width={layout.cardWidth}
            height={layout.cardHeight}
            radius={layout.cardRadius}
            reveal={warmReveal}
          />
        )}
        <Content />
      </View>
    );
  },
);
Overlay.displayName = 'Overlay';

const styles = StyleSheet.create({
  overlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
  },
});

export { Overlay };

