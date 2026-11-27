// app/(tabs)/_layout.tsx
import React, { useEffect } from 'react';
import { View, StyleSheet } from 'react-native';
import * as SplashScreen from 'expo-splash-screen';
import { Tabs, useRouter, usePathname } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import Animated, { useSharedValue, useAnimatedStyle, withSpring, withDelay, useReducedMotion } from 'react-native-reanimated';
import FractalGlassTabBar from '../../components/FractalGlassTabBar';

import { House, Broadcast } from 'phosphor-react-native';
import { DEMO_MODE } from '../../config/demoMode';

const allTabs: { key: string; icon: React.ComponentType<{size?: number; color?: string}>; label: string }[] = [
  { key: 'dashboard', icon: House, label: 'Commute' },
  { key: 'refunds', icon: Broadcast, label: 'Radar' },
];

// Phase 7 #14: a DEMO_MODE build must have ZERO Refund Radar surface.
const tabs = DEMO_MODE ? allTabs.filter((t) => t.key !== 'refunds') : allTabs;

const TabsLayout = () => {
  const router = useRouter();
  const pathname = usePathname();
  
  // Calculate activeKey dynamically using pathname prefixes to support nested routes
  const activeKey = pathname.startsWith('/refunds') || pathname.startsWith('/(tabs)/refunds')
    ? 'refunds'
    : 'dashboard';

  // Dismiss native splash now that the dashboard has fully painted
  useEffect(() => {
    SplashScreen.hideAsync().catch(() => {});
  }, []);

  const tabBarTranslateY = useSharedValue(40);
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    if (reducedMotion) {
      tabBarTranslateY.value = 0;
      return;
    }
    tabBarTranslateY.value = withDelay(60, withSpring(0, { damping: 20, stiffness: 180 }));
  }, [reducedMotion, tabBarTranslateY]);

  const tabBarStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: tabBarTranslateY.value }],
  }));

  return (
    <View style={styles.container}>
      <StatusBar style="light" />
      <View style={styles.flex1}>
        <Tabs
          screenOptions={{
            headerShown: false,
            lazy: false,
            sceneStyle: { backgroundColor: '#0A0A0F' },
          }}
          tabBar={() => null}
        >
          <Tabs.Screen name="index" />
          <Tabs.Screen
            name="refunds"
            options={DEMO_MODE ? { href: null } : undefined}
          />
        </Tabs>
      </View>
      <Animated.View pointerEvents="box-none" style={[styles.tabBarContainer, tabBarStyle]}>
        <FractalGlassTabBar 
          tabs={tabs} 
          activeKey={activeKey} 
          onPress={(key: string) => {
            if (key === 'refunds') {
              if (DEMO_MODE) return; // demo build: Radar is unreachable
              router.push('/(tabs)/refunds');
            } else if (key === 'dashboard') {
              router.push('/(tabs)');
            }
          }} 
        />
      </Animated.View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0A0A0F',
  },
  tabBarContainer: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 10,
    elevation: 10,
    pointerEvents: 'box-none',
  },
  flex1: { flex: 1 },
});

export default TabsLayout;


