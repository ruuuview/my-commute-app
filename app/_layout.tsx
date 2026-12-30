import { useEffect, useRef, useState } from 'react';
import { StyleSheet, AccessibilityInfo, AppState, LogBox, Platform } from 'react-native';
import { Stack, useRouter, useSegments } from 'expo-router';
import { GestureHandlerRootView, GestureDetector, Gesture } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import * as SplashScreen from 'expo-splash-screen';
import Animated, { useSharedValue, useAnimatedStyle, withTiming, Easing } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import {
  useUserPreferencesStore,
  UserPreferencesState,
  deriveWatchedLineIds,
} from '../store/userPreferencesStore';
import { useOnboardingStore } from '../store/onboardingStore';
import { runMigrations } from '../utils/runMigrations';
import {
  useFonts,
  SpaceGrotesk_400Regular,
  SpaceGrotesk_500Medium,
  SpaceGrotesk_600SemiBold,
  SpaceGrotesk_700Bold,
} from '@expo-google-fonts/space-grotesk';
import { registerBackgroundFetchAsync, syncGeofencesAsync } from '../services/backgroundTask';
import { syncToWidget } from '../utils/widgetSync';
import {
  syncPushTokenWithBackend,
  syncWatchedLinesToProfile,
  flushPendingWatchedLinesSync,
} from '../services/notificationRegistrationService';
import { scheduleCalendarCommuteAlerts } from '../services/calendarScheduler';
import * as Notifications from 'expo-notifications';
import { SessionManager } from '../services/SessionManager';
import { installDirectionNotification } from '../services/directionNotification';
import { resolveRerouteTarget } from '../services/notifications/payload';
import { parseNotificationIntent, navigateToIntent } from '../services/notifications/intent';
import {
  REROUTE_ONLY_ACTIONS,
  CLAIM_REMINDER_ACTIONS,
  ARRIVED_ALERT_ACTIONS,
} from '../services/notifications/categories';
import MyCommuteLiveActivityModule from '../modules/my-commute-live-activity';
import { LiveActivityService } from '../services/LiveActivityService';
import { setupAuthCallbackListener } from '../services/authSession';
import * as Linking from 'expo-linking';
import { PermissionPrimerModal } from '../components/PermissionPrimerModal';
import { DiagnosticsModal } from '../components/DiagnosticsModal';
import { useDiagnosticsStore } from '../store/diagnosticsStore';
import { useDiagnosticsTriggers } from '../hooks/useDiagnosticsTriggers';
import { PillBridge } from '../components/DynamicIslandBanner/PillBridge';
import { HomeWorkSheetHost } from '../components/HomeWorkSheetHost';
import { DynamicNotifications } from '../components/DynamicIslandBanner/components';
import { getOnboardingRedirectPath } from '../utils/onboardingRouting';
import { dismissActivePillIfMatching } from '../store/pillStore';
import { prefetchLineStatuses } from '../services/prefetchService';
import { prefetchClaims } from '../services/claimsCache';
import FlashMessage from 'react-native-flash-message';

SplashScreen.preventAutoHideAsync();

if (Platform.OS !== 'web') {
  Notifications.setNotificationHandler({
    handleNotification: async (notification) => {
      const data = notification?.request?.content?.data as Record<string, any> | undefined;
      const lineId = (typeof data?.lineId === 'string' ? data.lineId : undefined) || resolveRerouteTarget(data);
      const deliveryMode = useUserPreferencesStore.getState().shushPreferences?.alertDeliveryMode || 'shush';

      if (deliveryMode === 'off') {
        console.log(`[NotificationHandler] Remote/foreground alert suppressed (mode: ${deliveryMode}, line: ${lineId}).`);
        return {
          shouldShowAlert: false,
          shouldPlaySound: false,
          shouldSetBadge: false,
          shouldShowBanner: false,
          shouldShowList: false,
        };
      }

      if (lineId && useUserPreferencesStore.getState().isLineSilencedToday(lineId)) {
        console.log(`[NotificationHandler] Line silenced today — quiet banner (mode: ${deliveryMode}, line: ${lineId}).`);
        return {
          shouldShowAlert: true,
          shouldPlaySound: false,
          shouldSetBadge: true,
          shouldShowBanner: true,
          shouldShowList: true,
        };
      }

      // Shush Mode Invariant: Never audible, never vibrating. Only 'loud' plays sound and vibrates.
      const shouldPlaySound = deliveryMode === 'loud' && !data?.silent;

      return {
        shouldShowAlert: true,
        shouldPlaySound,
        shouldSetBadge: true,
        shouldShowBanner: true,
        shouldShowList: true,
      };
    },
  });
}

LogBox.ignoreLogs([
  'ref.measureLayout must be called with a ref to a native component',
]);

// Suppress the upstream react-native-draggable-flatlist measureLayout warning
// from flooding the Metro console. This is a known library bug with no upstream fix.
// React 19 sends these as format strings ("Warning: %s") so we must check ALL args.
const MEASURE_MSG = 'ref.measureLayout must be called with a ref to a native component';
const _origConsoleError = console.error;
const _origConsoleWarn = console.warn;
const _isMeasureLayoutWarning = (...args: any[]) =>
  args.some((a) => typeof a === 'string' && a.includes(MEASURE_MSG));
console.error = (...args: any[]) => {
  if (_isMeasureLayoutWarning(...args)) return;
  _origConsoleError(...args);
};
console.warn = (...args: any[]) => {
  if (_isMeasureLayoutWarning(...args)) return;
  _origConsoleWarn(...args);
};

export default function RootLayout() {
  const router = useRouter();
  const segments = useSegments();
  const hasCompletedOnboarding = useUserPreferencesStore(s => s.hasCompletedOnboarding);
  const onboardingStep = useUserPreferencesStore(s => s.onboardingStep);
  const _hasHydrated = useUserPreferencesStore((state) => state._hasHydrated);
  const pinnedStations = useUserPreferencesStore(s => s.pinnedStations);
  const locationGranted = useUserPreferencesStore(s => s.locationGranted);

  const [fontsLoaded, fontError] = useFonts({
    SpaceGrotesk_400Regular,
    SpaceGrotesk_500Medium,
    SpaceGrotesk_600SemiBold,
    SpaceGrotesk_700Bold,
  });

  const [timedOut, setTimedOut] = useState(false);

  const diagnosticsOpen = useDiagnosticsStore((s) => s.isOpen);
  const closeDiagnostics = useDiagnosticsStore((s) => s.close);
  useDiagnosticsTriggers();

  // Dev-only global gesture: 3-finger double-tap anywhere opens Diagnostics.
  // (RNGH LongPress is single-pointer; Tap is the only multi-pointer gesture.)
  const openDiagnosticsGesture = Gesture.Tap()
    .minPointers(3)
    .numberOfTaps(2)
    .enabled(__DEV__)
    .runOnJS(true)
    .onStart(() => {
      useDiagnosticsStore.getState().open();
    });

  useEffect(() => {
    if (__DEV__) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { requireOptionalNativeModule } = require('expo-modules-core');
        const devMenuPrefs = requireOptionalNativeModule('DevMenuPreferences');
        if (devMenuPrefs && typeof devMenuPrefs.setPreferencesAsync === 'function') {
          void devMenuPrefs.setPreferencesAsync({
            motionGestureEnabled: true,
            touchGestureEnabled: true,
            keyCommandsEnabled: true,
          });
        }
      } catch {
        // Safe dev fallback
      }
    }
  }, []);

  useEffect(() => {
    void prefetchLineStatuses();
    const timer = setTimeout(() => {
      setTimedOut(true);
    }, 1500);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (_hasHydrated && hasCompletedOnboarding) {
      void prefetchClaims();
    }
  }, [_hasHydrated, hasCompletedOnboarding]);

  const isReady = _hasHydrated && (fontsLoaded || fontError != null || timedOut);

  useEffect(() => {
    if (isReady) {
      SplashScreen.hideAsync().catch(() => {});
    }
  }, [isReady]);

  const hasIncrementedSession = useRef(false);

  // Increment session statistics once per cold start when store hydrates
  useEffect(() => {
    if (_hasHydrated && !hasIncrementedSession.current) {
      hasIncrementedSession.current = true;
      const store = useUserPreferencesStore.getState();
      const updates: Partial<UserPreferencesState> = {
        sessionCount: (store.sessionCount || 0) + 1
      };
      if (!store.firstOpenTimestamp) {
        updates.firstOpenTimestamp = Date.now();
      }
      useUserPreferencesStore.setState(updates);
    }
  }, [_hasHydrated]);

  // Run database migrations post-hydration
  useEffect(() => {
    if (_hasHydrated) {
      const checkAndMigrate = () => {
        if (useOnboardingStore.persist.hasHydrated()) {
          runMigrations();
        } else {
          setTimeout(checkAndMigrate, 50);
        }
      };
      checkAndMigrate();
    }
  }, [_hasHydrated]);

  // Register background task once store hydrates
  useEffect(() => {
    if (_hasHydrated) {
      void registerBackgroundFetchAsync().catch(() => {
        console.warn('Failed to register background fetch');
      });
      void flushPendingWatchedLinesSync().catch(() => {
        console.warn('Failed to flush pending watched lines sync on boot');
      });
    }
  }, [_hasHydrated]);

  // Initialize Live Activity APNs dual-token listeners once store hydrates.
  // Also recovers the Push-to-Start token cached by the native bridge when it
  // was emitted before JS attached (startup race fix). Idempotent by design.
  useEffect(() => {
    if (_hasHydrated) {
      try {
        LiveActivityService.initTokenListeners();
        void LiveActivityService.flushPendingTokenSync().catch(() => {
          console.warn('Failed to flush pending Live Activity token sync');
        });
      } catch (e) {
        console.warn('Failed to initialize Live Activity token listeners:', e);
      }
    }
  }, [_hasHydrated]);

  // Synchronize geofences whenever hydration is complete, location permissions change, or pinned stations change
  useEffect(() => {
    if (_hasHydrated) {
      void syncGeofencesAsync(pinnedStations).catch(() => {
        console.warn('Failed to synchronize geofences');
      });
    }
  }, [_hasHydrated, locationGranted, pinnedStations]);

  // Synchronize calendar commute leave-by alerts if calendar auto-detect is enabled
  const calendarGranted = useUserPreferencesStore(s => s.calendarGranted);
  useEffect(() => {
    if (_hasHydrated && calendarGranted) {
      void scheduleCalendarCommuteAlerts().catch(() => {
        console.warn('Failed to schedule calendar commute alerts');
      });
    }
  }, [_hasHydrated, calendarGranted, pinnedStations]);

  // Synchronize with iOS Widget when selectedLines changes
  const selectedLines = useUserPreferencesStore(s => s.selectedLines);
  useEffect(() => {
    if (_hasHydrated) {
      void syncToWidget(selectedLines).catch(() => {
        console.warn('Failed to synchronize widget state');
      });
    }
  }, [_hasHydrated, selectedLines]);

  // Synchronize push token and lines preferences with backend (selectedLines ∪ pinnedStations[].lines)
  useEffect(() => {
    if (_hasHydrated) {
      const watchedLines = deriveWatchedLineIds({ selectedLines, pinnedStations });
      void syncPushTokenWithBackend(watchedLines).catch(() => {
        console.warn('Failed to synchronize push token');
      });
    }
  }, [_hasHydrated, selectedLines, pinnedStations]);

  // Synchronize watched lines directly to POST /api/profile (Poka-Yoke Invariant, zero banner permission dependency)
  useEffect(() => {
    if (_hasHydrated) {
      const watchedLines = deriveWatchedLineIds({ selectedLines, pinnedStations });
      void syncWatchedLinesToProfile(watchedLines).catch(() => {
        console.warn('Failed to synchronize watched lines to profile');
      });
    }
  }, [_hasHydrated, selectedLines, pinnedStations]);

  // Track active background-to-foreground transitions to increment sessionCount
  useEffect(() => {
    let lastBackgroundTime = 0;
    
    const subscription = AppState.addEventListener('change', (nextAppState) => {
      if (nextAppState === 'background') {
        lastBackgroundTime = Date.now();
      } else if (nextAppState === 'active') {
        void flushPendingWatchedLinesSync().catch(() => {
          console.warn('Failed to flush pending watched lines sync');
        });
        void SessionManager.checkSessionStatus().catch(() => {
          console.warn('Failed to check session status');
        });
        // Pull iOS 18 Control Center Shush Mode toggle changes into app + backend state.
        if (Platform.OS === 'ios' && typeof MyCommuteLiveActivityModule?.getAlertDeliveryMode === 'function') {
          void MyCommuteLiveActivityModule.getAlertDeliveryMode()
            .then((nativeMode) => {
              if (nativeMode === 'loud' || nativeMode === 'shush' || nativeMode === 'off') {
                const store = useUserPreferencesStore.getState();
                const current = store.shushPreferences?.alertDeliveryMode || 'shush';
                if (nativeMode !== current) {
                  store.setAlertDeliveryMode(nativeMode);
                  const watched = deriveWatchedLineIds(store);
                  void syncPushTokenWithBackend(watched).catch(() => {});
                  void syncWatchedLinesToProfile(watched).catch(() => {});
                }
              }
            })
            .catch(() => {});
        }

        // True app open from background (if backgrounded for > 60 seconds to prevent notification check noise)
        if (hasIncrementedSession.current && lastBackgroundTime > 0 && Date.now() - lastBackgroundTime > 60000) {
          const store = useUserPreferencesStore.getState();
          useUserPreferencesStore.setState({
            sessionCount: (store.sessionCount || 0) + 1
          });
        }
        lastBackgroundTime = 0;
      }
    });

    return () => {
      subscription.remove();
    };
  }, []);

  // Auth callback return-path routing (Phase 1 #3/#11): listens for
  // mycommute://auth/callback warm + cold start, persists the token to
  // Keychain, and router.replace()s back to the recorded origin screen.
  useEffect(() => {
    return setupAuthCallbackListener({ replace: (href) => router.replace(href as never) });
  }, [router]);

  // Widget deep links (cold + warm start): mycommute://reroute?line=<id> opens the
  // in-app reroute flow for the escalated line the widget was displaying.
  // Poka-yoke: an unrecognized or missing line degrades to the overview, never a guess.
  useEffect(() => {
    const handleWidgetUrl = (url: string | null) => {
      if (!url) return;
      if (url.startsWith('mycommute://station-detail')) {
        let stationId = '';
        let stationName = '';
        try {
          const query = url.split('?')[1];
          const params = new URLSearchParams(query ?? '');
          stationId = params.get('stationId') ?? '';
          stationName = params.get('stationName') ?? '';
        } catch {
          stationId = '';
          stationName = '';
        }
        const timer = setTimeout(() => {
          if (stationId) {
            const pinned = useUserPreferencesStore
              .getState()
              .pinnedStations.find((s) => s.id === stationId);
            router.push({
              pathname: '/station-detail',
              params: {
                stationId,
                stationName: stationName || pinned?.name || stationId,
              },
            });
          } else {
            navigateToIntent(router, { action: 'overview' });
          }
        }, 150);
        return () => clearTimeout(timer);
      }
      if (!url.startsWith('mycommute://reroute')) return;
      let data: Record<string, string> | null = null;
      try {
        const query = url.split('?')[1];
        const lineParam = new URLSearchParams(query ?? '').get('line');
        if (lineParam) data = { lineId: lineParam };
      } catch {
        data = null;
      }
      const lineId = resolveRerouteTarget(data);
      if (lineId) {
        void LiveActivityService.end('shush_tapped', 'shush', `disruption-${lineId}`).catch(() => {});
      }
      const timer = setTimeout(() => {
        if (lineId) {
          navigateToIntent(router, {
            action: 'show-reroute',
            lineId,
            initialSection: 'alternatives',
            statusAsOf: Date.now(),
          });
        } else {
          navigateToIntent(router, { action: 'overview' });
        }
      }, 150);
      return () => clearTimeout(timer);
    };
    const subscription = Linking.addEventListener('url', ({ url }) => handleWidgetUrl(url));
    Linking.getInitialURL().then((url) => handleWidgetUrl(url)).catch(() => {});
    return () => subscription.remove();
  }, [router]);

  // Run session check once store has hydrated
  useEffect(() => {
    if (_hasHydrated) {
      void SessionManager.checkSessionStatus().catch(() => {
        console.warn('Failed to check session status');
      });
    }
  }, [_hasHydrated]);

  const handledNotificationIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    async function setupNotificationCategories() {
      try {
        // Install the Type B direction-notification (Priority 1) category +
        // response listener. Binary chips, on-device, zero network.
        installDirectionNotification();
      } catch (e) {
        console.warn('[NotificationCategory] direction install failed:', e);
      }
      try {
        await Notifications.setNotificationCategoryAsync('ARRIVED_ALERT', ARRIVED_ALERT_ACTIONS);
        await Notifications.setNotificationCategoryAsync('CLAIM_REMINDER', CLAIM_REMINDER_ACTIONS);
        if (Platform.OS === 'ios' && typeof MyCommuteLiveActivityModule?.registerNotificationCategories === 'function') {
          try {
            await MyCommuteLiveActivityModule.registerNotificationCategories();
          } catch {
            await Notifications.setNotificationCategoryAsync('REROUTE_ONLY', REROUTE_ONLY_ACTIONS);
          }
        } else {
          await Notifications.setNotificationCategoryAsync('REROUTE_ONLY', REROUTE_ONLY_ACTIONS);
        }
        console.log('[NotificationCategory] Registered ARRIVED_ALERT & REROUTE_ONLY categories');
      } catch (e) {
        console.warn('Failed to set notification category:', e);
      }
    }
    
    setupNotificationCategories();

    const handleNotificationResponse = (response: Notifications.NotificationResponse) => {
      const responseId = response.notification.request.identifier;
      const dedupKey = responseId
        ? `${responseId}:${String(response.notification.date ?? '')}`
        : '';
      if (dedupKey) {
        if (handledNotificationIdsRef.current.has(dedupKey)) {
          console.log(`[NotificationResponse] Skipping duplicate notification response: ${dedupKey}`);
          return;
        }
        handledNotificationIdsRef.current.add(dedupKey);
      }

      const actionId = response.actionIdentifier;
      const categoryId = response.notification.request.content.categoryIdentifier;
      
      console.log(`[NotificationResponse] Processing action: ${actionId} for category: ${categoryId}`);
      
      const data = response.notification.request.content.data as Record<string, any> | undefined;
      const title = (response.notification.request.content.title || '').toLowerCase();
      const body = (response.notification.request.content.body || '').toLowerCase();
      const effectiveCategory = categoryId || data?.category || data?.type;

      const isClaimPush =
        effectiveCategory === 'CLAIM_REMINDER' ||
        data?.type === 'CLAIM_REMINDER' ||
        data?.claimId != null ||
        title.includes('refund') ||
        title.includes('claim') ||
        title.includes('coffee') ||
        title.includes('repay') ||
        body.includes('refund') ||
        body.includes('delay repay') ||
        body.includes('claim') ||
        body.includes('repay');

      if (isClaimPush) {
        // Radar v2: Only activate mock claim if this push was explicitly a test/simulation
        if (data?.isSimulated === true || data?.claimId === 99999) {
          useUserPreferencesStore.getState().setSimulatedClaimActive(true);
        }
        setTimeout(() => {
          router.navigate('/(tabs)/refunds');
        }, 150);
      } else if (
        effectiveCategory === 'REROUTE_ONLY' ||
        effectiveCategory === 'COMMUTE_DISRUPTION_V2' ||
        effectiveCategory === 'COMMUTE_DISRUPTION' ||
        actionId === 'view_reroute' ||
        data?.action === 'show-disruption' ||
        data?.action === 'show-reroute' ||
        Boolean(data?.lineId && !isClaimPush)
      ) {
        // Notification action: shush alerts for the rest of today. The user
        // asked for quiet, not for the app — set the flag and stop here
        // (no navigation, unlike view_reroute).
        if (actionId === 'shush_today') {
          const resolvedLine = resolveRerouteTarget(data);
          if (resolvedLine) {
            useUserPreferencesStore.getState().silenceLineToday(resolvedLine);
            console.log(`[NotificationResponse] shush_today action: silenced line "${resolvedLine}" for today`);
          } else {
            console.warn('[NotificationResponse] shush_today action: line resolution failed, ignoring tap without global muting.', data);
          }
          return;
        }
        if (!data || Object.keys(data).length === 0) {
          setTimeout(() => {
            navigateToIntent(router, { action: 'overview' });
          }, 150);
          return;
        }

        let intent = parseNotificationIntent(data);
        if (!intent) {
          const resolvedLine = resolveRerouteTarget(data);
          if (resolvedLine) {
            intent = {
              action: 'show-disruption',
              lineId: resolvedLine,
              initialSection: 'overview',
              statusAsOf: Date.now(),
            };
          }
        }

        // Action button explicitly says "view reroute" → anchor directly to alternatives section
        if (actionId === 'view_reroute' && intent && intent.action === 'show-disruption') {
          intent = {
            ...intent,
            action: 'show-reroute',
            initialSection: 'alternatives',
          };
        }

        setTimeout(() => {
          if (intent) {
            navigateToIntent(router, intent);
          } else {
            console.warn('[NotificationReceiver] Disruption notification tapped without valid lineId. Landing user on dashboard overview.');
            navigateToIntent(router, { action: 'overview' });
          }
        }, 150);
      } else if (effectiveCategory === 'ARRIVED_ALERT') {
        const prefs = useUserPreferencesStore.getState();
        if (actionId === 'snooze4h') {
          prefs.setArrivalSnoozeExpiry(Date.now() + 4 * 60 * 60 * 1000);
          void SessionManager.closeSession(true).catch(() => {
            console.warn('Failed to close session');
          });
        } else if (actionId === 'snooze8h') {
          prefs.setArrivalSnoozeExpiry(Date.now() + 8 * 60 * 60 * 1000);
          void SessionManager.closeSession(true).catch(() => {
            console.warn('Failed to close session');
          });
        } else if (actionId === 'snooze12h') {
          prefs.setArrivalSnoozeExpiry(Date.now() + 12 * 60 * 60 * 1000);
          void SessionManager.closeSession(true).catch(() => {
            console.warn('Failed to close session');
          });
        }
      }
    };

    // Cold launch notification check: wait until hydration/fonts are ready before navigating
    // Rule 20 Partition: Gated by MMKV-persisted ID + 30m disruption staleness window.
    // Live listener below remains UNFILTERED so real-time user taps always fire.
    if (isReady) {
      void Notifications.getLastNotificationResponseAsync().then((response) => {
        if (response) {
          const notifId = response.notification?.request?.identifier;
          const prefs = useUserPreferencesStore.getState();
          if (notifId && notifId === prefs.lastHandledColdBootNotificationId) {
            return;
          }
          const notifDate = response.notification?.date;
          const DISRUPTION_STALENESS_WINDOW_MS = 30 * 60 * 1000;
          if (typeof notifDate === 'number') {
            const ageMs = Date.now() - (notifDate < 1e12 ? notifDate * 1000 : notifDate);
            if (ageMs > DISRUPTION_STALENESS_WINDOW_MS) {
              return;
            }
          }
          if (notifId) {
            prefs.setLastHandledColdBootNotificationId(notifId);
          }
          handleNotificationResponse(response);
        }
      });
    }

    const subscription = Notifications.addNotificationResponseReceivedListener(handleNotificationResponse);

    return () => {
      subscription.remove();
    };
  }, [router, isReady]);
  
  const whiteOverlayOpacity = useSharedValue(0);
  
  // Guard: Initialize with current state to prevent cold-start animations
  const hasAnimatedReveal = useRef(hasCompletedOnboarding);

  // Snapshot hasCompletedOnboarding at the exact moment hydration finishes to prevent cold-start race condition flashes
  const atHydrationCompletedOnboarding = useRef<boolean | null>(null);

  useEffect(() => {
    if (_hasHydrated && atHydrationCompletedOnboarding.current === null) {
      atHydrationCompletedOnboarding.current = hasCompletedOnboarding;
    }
  }, [_hasHydrated, hasCompletedOnboarding]);

  useEffect(() => {
    // Only fire if they just completed it in this session (i.e. they were not completed at hydration)
    if (_hasHydrated && hasCompletedOnboarding) {
      if (atHydrationCompletedOnboarding.current === false) {
        if (!hasAnimatedReveal.current) {
          hasAnimatedReveal.current = true;
          
          // Success haptics
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          AccessibilityInfo.announceForAccessibility("Welcome to your dashboard");

          // 1-frame pure white flash sequence
          whiteOverlayOpacity.value = 1;
          whiteOverlayOpacity.value = withTiming(0, {
            duration: 350,
            easing: Easing.out(Easing.poly(3)),
          });
        }
      } else {
        // If they completed it in a prior session, mark as revealed instantly without animations
        hasAnimatedReveal.current = true;
      }
    }
  }, [_hasHydrated, hasCompletedOnboarding, whiteOverlayOpacity]);

  useEffect(() => {
    if (_hasHydrated && !hasCompletedOnboarding) {
      hasAnimatedReveal.current = false;
      atHydrationCompletedOnboarding.current = false;
      
      const pathSegments = segments as string[];
      const onRootIndex = pathSegments.length === 0 || pathSegments[0] === 'index';
      const targetPath = getOnboardingRedirectPath(onboardingStep);

      // Strip route-group segments like (onboarding) before comparing —
      // useSegments() includes them but targetPath hrefs do not, causing a
      // permanent mismatch that triggers a redirect loop every 100 ms.
      const normalize = (parts: string[]) =>
        parts.filter((p) => p && !p.startsWith('(')).join('/');
      const currentPath = normalize(pathSegments);
      const wantedPath = normalize(targetPath.split('/').filter(Boolean));

      if (!onRootIndex && currentPath !== wantedPath) {
        const t = setTimeout(() => {
          router.replace(targetPath as any);
        }, 100);
        return () => clearTimeout(t);
      }
    }
  }, [_hasHydrated, hasCompletedOnboarding, onboardingStep, router, segments]);

  const whiteOverlayStyle = useAnimatedStyle(() => ({
    opacity: whiteOverlayOpacity.value,
    zIndex: whiteOverlayOpacity.value > 0 ? 1000 : -1,
  }));

  return (
    <GestureHandlerRootView style={styles.root}>
      <GestureDetector gesture={openDiagnosticsGesture}>
      <SafeAreaProvider style={styles.root}>
        <DynamicNotifications
          duration={null}
          onDismiss={(dismissed) => dismissActivePillIfMatching(dismissed?.id)}
        >
          <PillBridge ready={isReady} />
          <HomeWorkSheetHost />
          {isReady ? (
            <Stack
              screenOptions={{
                headerShown: false,
                contentStyle: { backgroundColor: '#0A0A0F' },
              }}
            />
          ) : null}
          <Animated.View style={[StyleSheet.absoluteFillObject, styles.whiteOverlay, whiteOverlayStyle]} pointerEvents="none" />
          <PermissionPrimerModal />
          <DiagnosticsModal
            visible={diagnosticsOpen}
            onClose={closeDiagnostics}
            onResetOnboarding={() => {
              closeDiagnostics();
              useUserPreferencesStore.getState().resetOnboarding();
            }}
          />
          <FlashMessage position="top" />
        </DynamicNotifications>
      </SafeAreaProvider>
      </GestureDetector>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0A0A0F' },
  whiteOverlay: { backgroundColor: '#FFFFFF' },
});
