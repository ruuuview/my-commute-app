// Vendored from rit3zh/expo-dynamic-notifications @ 5de059a (MIT License). Imports rewritten from @/ alias to relative paths.
import { useDynamicNotifications } from '../../hooks/use-dynamic-notifications';
import type { INotificationOverlay } from '../../interfaces/notification-overlay.interface';
import { memo } from "react";
import { StyleSheet, View } from "react-native";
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

    // Keep the Skia chassis, native glass surface, and single LiquidGlassRim
    // mounted inside Content while idle. If the first pill is the first mount,
    // Metal surface creation, shader compile, and UIVisualEffectView allocation
    // block the entry spring, so the droplet appears mid-flight. Prewarming
    // at 96pt/30pt inside the hidden overlay makes Pill 1 enter on a ready surface.
    const hidden = !isVisible && !notification;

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

