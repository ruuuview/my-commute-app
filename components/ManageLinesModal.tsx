import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Modal,
  View,
  Text,
  StyleSheet,
  FlatList,
  Pressable,
  useWindowDimensions,
  PanResponder,
} from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSpring,
  withTiming,
  runOnJS,
} from 'react-native-reanimated';
import { BlurView } from 'expo-blur';
import * as Haptics from 'expo-haptics';
import { playSound } from '../utils/sound';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useUserPreferencesStore } from '../store/userPreferencesStore';
import { LineCard } from './LineCard';
import { LINE_IDENTITY_COLORS } from '../constants/lineColors';
import { SCREEN_PADDING, COLUMN_GAP, ONBOARDING_CARD_HEIGHT } from '../constants/layout';
import { getSeverityLabel, getSeverityRank } from '../utils/getSeverityColor';



import { APP_CONFIG } from '../config/app.config';
import { GLASS } from '../theme/colors';
import { useReduceTransparency } from '../hooks/useReduceTransparency';
import { usePillSuppression } from '../hooks/usePillSuppression';
import { syncWatchedLinesToProfile } from '../services/notificationRegistrationService';
import { useLineDataStore } from '../store/lineDataStore';

const OVERGROUND_BRANCH_IDS = ['liberty', 'lioness', 'mildmay', 'suffragette', 'weaver', 'windrush'];

function getSeededLineStatuses(): Record<string, { severity: number; description: string }> {
  const mapped: Record<string, { severity: number; description: string }> = {};
  const lastKnown = useUserPreferencesStore.getState().lastKnownData;
  if (Array.isArray(lastKnown)) {
    lastKnown.forEach((line: any) => {
      if (line?.id) {
        mapped[line.id] = {
          severity: line.status_severity ?? line.statusSeverity ?? 10,
          description: line.status ?? line.reason ?? 'Good Service',
        };
      }
    });
  }
  const storeLines = useLineDataStore.getState().lines;
  if (storeLines) {
    Object.values(storeLines).forEach((line) => {
      if (line?.id) {
        mapped[line.id] = {
          severity: line.status_severity ?? 10,
          description: line.status || line.reason || 'Good Service',
        };
      }
    });
  }
  return mapped;
}

const TFL_LINES = [
  { id: 'bakerloo',         name: 'Bakerloo',           color: LINE_IDENTITY_COLORS.bakerloo },
  { id: 'central',          name: 'Central',            color: LINE_IDENTITY_COLORS.central },
  { id: 'circle',           name: 'Circle',             color: LINE_IDENTITY_COLORS.circle },
  { id: 'district',         name: 'District',           color: LINE_IDENTITY_COLORS.district },
  { id: 'dlr',              name: 'DLR',                color: LINE_IDENTITY_COLORS.dlr },
  { id: 'elizabeth',        name: 'Elizabeth',          color: LINE_IDENTITY_COLORS.elizabeth },
  { id: 'hammersmith-city', name: 'Hammersmith & City', color: LINE_IDENTITY_COLORS['hammersmith-city'] },
  { id: 'jubilee',          name: 'Jubilee',            color: LINE_IDENTITY_COLORS.jubilee },
  { id: 'metropolitan',     name: 'Metropolitan',       color: LINE_IDENTITY_COLORS.metropolitan },
  { id: 'northern',         name: 'Northern',           color: LINE_IDENTITY_COLORS.northern },
  { id: 'overground',       name: 'Overground',         color: LINE_IDENTITY_COLORS.overground },
  { id: 'piccadilly',       name: 'Piccadilly',         color: LINE_IDENTITY_COLORS.piccadilly },
  { id: 'victoria',         name: 'Victoria',           color: LINE_IDENTITY_COLORS.victoria },
  { id: 'waterloo-city',    name: 'Waterloo & City',    color: LINE_IDENTITY_COLORS['waterloo-city'] },
];

// Fallback label text per canonical severity tier (preserves the previous
// label output for good/minor/severe; suspended codes collapse into
// 'severe' per the remediation plan).
const STATUS_LABEL_FALLBACKS: Record<'good' | 'minor' | 'severe', string> = {
  good: 'Good service',
  minor: 'Minor delays',
  severe: 'Severe delays',
};

// Code→statusType mapping delegated to the single source of truth
// (utils/getSeverityColor.ts, AGENTS.md §0). Suspended/closure codes
// collapse into 'severe'; the user-visible label text is preserved.
const getLineStatus = (severity: number, desc: string) => {
  const statusType = getSeverityLabel(severity, desc);
  return { statusType, label: desc || STATUS_LABEL_FALLBACKS[statusType] };
};

interface ManageLinesModalProps {
  visible: boolean;
  onClose: () => void;
}

export function ManageLinesModal({ visible, onClose }: ManageLinesModalProps) {
  usePillSuppression('modal', visible);
  const insets = useSafeAreaInsets();
  const reduceTransparency = useReduceTransparency();
  const { width, height: screenHeight } = useWindowDimensions();
  const selectedLines = useUserPreferencesStore(s => s.selectedLines);
  const toggleLine = useUserPreferencesStore(s => s.toggleLine);

  const selectedLinesRef = useRef(selectedLines);
  selectedLinesRef.current = selectedLines;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const handleClose = useCallback(() => {
    void syncWatchedLinesToProfile(selectedLinesRef.current, { force: true });
    onCloseRef.current();
  }, []);

  const [apiStatuses, setApiStatuses] = useState<Record<string, { severity: number; description: string }>>(() =>
    getSeededLineStatuses()
  );
  const [loadingStatuses, setLoadingStatuses] = useState(() =>
    Object.keys(getSeededLineStatuses()).length === 0
  );

  // No fixed height on the sheet — it sizes to content up to maxHeight
  // (85% cap, safe-area aware) so the inner list scrolls instead of clipping.
  const sheetMaxHeight = Math.min(
    screenHeight * 0.85,
    Math.max(screenHeight - insets.top - insets.bottom, screenHeight * 0.5)
  );
  const cardWidth = (width - SCREEN_PADDING * 2 - COLUMN_GAP) / 2;

  useEffect(() => {
    if (!visible) return;
    let active = true;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3500);

    const seeded = getSeededLineStatuses();
    if (Object.keys(seeded).length > 0) {
      setApiStatuses(prev => ({ ...prev, ...seeded }));
      setLoadingStatuses(false);
    } else if (Object.keys(apiStatuses).length === 0) {
      setLoadingStatuses(true);
    }

    const fetchStatuses = async () => {
      try {
        const res = await fetch(`${APP_CONFIG.BACKEND_URL}/api/lines`, {
          signal: controller.signal,
        });
        clearTimeout(timeoutId);
        if (!res.ok) throw new Error('Failed to fetch line status');
        const data = await res.json();
        if (!active) return;

        const mapped: Record<string, { severity: number; description: string }> = {};
        data.forEach((line: any) => {
          const sev = line.status_severity ?? line.statusSeverity ?? 10;
          const desc = line.status ?? line.reason ?? 'Good Service';
          mapped[line.id] = { severity: sev, description: desc };
        });
        setApiStatuses(mapped);
        setLoadingStatuses(false);
      } catch (err) {
        console.log('Error fetching manage lines statuses:', err);
        if (active) {
          setLoadingStatuses(false);
        }
      }
    };
    fetchStatuses();
    return () => {
      active = false;
      clearTimeout(timeoutId);
      controller.abort();
    };
  }, [visible]);

  const resolveLineStatus = (lineId: string): { statusType: 'good' | 'minor' | 'severe' | 'error' | 'loading'; statusLabel: string } => {
    if (loadingStatuses) {
      return { statusType: 'loading', statusLabel: 'Loading status...' };
    }
    let statusType: 'good' | 'minor' | 'severe' | 'error' = 'good';
    let statusLabel = 'Good Service';

    if (apiStatuses && Object.keys(apiStatuses).length > 0) {
      if (lineId === 'overground') {
        let worstSeverity = 10;
        let worstDescription = 'Good Service';
        let foundAny = false;

        OVERGROUND_BRANCH_IDS.forEach(branchId => {
          if (apiStatuses[branchId]) {
            foundAny = true;
            const statusData = apiStatuses[branchId];
            if (getSeverityRank(statusData.severity, statusData.description) > getSeverityRank(worstSeverity, worstDescription)) {
              worstSeverity = statusData.severity;
              worstDescription = statusData.description;
            }
          }
        });

        if (foundAny) {
          const resolved = getLineStatus(worstSeverity, worstDescription);
          statusType = resolved.statusType as any;
          statusLabel = resolved.label;
        } else {
          statusType = 'error';
          statusLabel = 'Status unknown';
        }
      } else if (apiStatuses[lineId]) {
        const statusData = apiStatuses[lineId];
        const resolved = getLineStatus(statusData.severity, statusData.description);
        statusType = resolved.statusType;
        statusLabel = resolved.label;
      } else {
        statusType = 'error';
        statusLabel = 'Status unknown';
      }
    }
    return { statusType, statusLabel };
  };

  const handleToggleLine = useCallback(
    async (id: string) => {
      const isSelected = selectedLines.includes(id);
      
      if (isSelected) {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        playSound('deselect', 0.35);
      } else {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        playSound('select', 0.45);
      }

      // Saves immediately — store persists via MMKV
      toggleLine(id);
    },
    [selectedLines, toggleLine]
  );

  const renderItem = ({ item }: { item: typeof TFL_LINES[0] }) => {
    const isSelected = selectedLines.includes(item.id);
    const { statusType, statusLabel } = resolveLineStatus(item.id);
    return (
      <View style={{ width: cardWidth, height: ONBOARDING_CARD_HEIGHT }}>
        <LineCard
          line={item}
          selected={isSelected}
          onPress={() => handleToggleLine(item.id)}
          statusType={statusType}
          statusLabel={statusLabel}
          cardHeight={ONBOARDING_CARD_HEIGHT}
        />
      </View>
    );
  };

  const translateY = useSharedValue(0);

  useEffect(() => {
    if (visible) {
      translateY.value = 0;
    }
  }, [visible, translateY]);

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, gestureState) => Math.abs(gestureState.dy) > 2,
      onPanResponderMove: (_, gestureState) => {
        if (gestureState.dy > 0) {
          translateY.value = gestureState.dy;
        } else {
          translateY.value = gestureState.dy * 0.15;
        }
      },
      onPanResponderRelease: (_, gestureState) => {
        if (gestureState.dy > 90 || gestureState.vy > 0.4) {
          translateY.value = withTiming(sheetMaxHeight || 600, { duration: 180 }, (finished) => {
            if (finished) {
              runOnJS(handleClose)();
            }
          });
        } else {
          translateY.value = withSpring(0, { damping: 22, stiffness: 300, mass: 0.8 });
        }
      },
    })
  ).current;

  const sheetAnimStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
  }));

  return (
    <Modal
      visible={visible}
      transparent={true}
      presentationStyle="overFullScreen"
      animationType="slide"
      onRequestClose={handleClose}
    >
      <View style={styles.root}>
        {/* Transparent dismissible backdrop — covers the area above the sheet */}
        <Pressable
          style={styles.backdrop}
          onPress={handleClose}
          accessibilityRole="button"
          accessibilityLabel="Dismiss manage lines"
        />

        {/* Bottom sheet — sizes to content, capped at 85% of screen height */}
        <Animated.View
          style={[styles.sheet, { maxHeight: sheetMaxHeight }, reduceTransparency && { backgroundColor: '#1C1C1E' }, sheetAnimStyle]}
        >
          {!reduceTransparency && (
            <BlurView
              intensity={GLASS.blurIntensity}
              tint={GLASS.blurTint}
              pointerEvents="none"
              style={StyleSheet.absoluteFillObject}
            />
          )}
          {/* Drag handle */}
          <View style={styles.dragHandleWrap} {...panResponder.panHandlers}>
            <View style={styles.dragHandle} />
          </View>

          {/* Header */}
          <View style={styles.header} {...panResponder.panHandlers}>
            <Text style={styles.title} allowFontScaling maxFontSizeMultiplier={1.3}>
              Manage lines
              {selectedLines.length > 0 && (
                <Text style={styles.counterInline}> · {selectedLines.length} selected</Text>
              )}
            </Text>
            <Pressable
              onPress={handleClose}
              style={({ pressed }) => [styles.donePill, pressed && { opacity: 0.65 }]}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              accessibilityRole="button"
              accessibilityLabel="Done, close manage lines"
            >
              <Text style={styles.doneText}>Done</Text>
            </Pressable>
          </View>

          {/* 2-column line grid */}
          <FlatList
            data={TFL_LINES}
            renderItem={renderItem}
            keyExtractor={item => item.id}
            numColumns={2}
            columnWrapperStyle={{ gap: COLUMN_GAP }}
            ItemSeparatorComponent={() => <View style={{ height: COLUMN_GAP }} />}
            initialNumToRender={14}
            scrollEnabled={true}
            contentContainerStyle={[
              styles.listContainer,
              { flexGrow: 1, paddingBottom: insets.bottom + 24 },
            ]}
            showsVerticalScrollIndicator={false}
          />
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  backdrop: {
    flex: 1,
  },
  sheet: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    overflow: 'hidden',
    borderTopWidth: GLASS.borderWidth,
    borderLeftWidth: GLASS.borderWidth,
    borderRightWidth: GLASS.borderWidth,
    borderColor: GLASS.borderColor,
    borderTopColor: GLASS.borderTop,
    backgroundColor: GLASS.background,
  },
  dragHandleWrap: {
    alignItems: 'center',
    paddingTop: 10,
    paddingBottom: 12,
  },
  dragHandle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255, 255, 255, 0.25)',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: SCREEN_PADDING,
    paddingBottom: 12,
  },
  title: {
    fontSize: 22,
    fontFamily: 'SpaceGrotesk_700Bold',
    color: '#FFFFFF',
    letterSpacing: -0.8,
  },
  counterInline: {
    fontSize: 22,
    fontFamily: 'SpaceGrotesk_500Medium',
    color: 'rgba(255, 255, 255, 0.6)',
    letterSpacing: -0.8,
  },
  // Frosted tint pill — matches dashboard Edit button spec
  donePill: {
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
    borderWidth: GLASS.borderWidth,
    borderColor: GLASS.borderColor,
    borderTopColor: GLASS.borderTop,
    borderBottomColor: GLASS.borderBottom,
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  doneText: {
    fontSize: 14,
    fontFamily: 'SpaceGrotesk_700Bold',
    color: 'rgba(255, 255, 255, 0.80)',
  },
  listContainer: {
    paddingHorizontal: SCREEN_PADDING,
    paddingTop: 4,
  },
  maxLinesToast: {
    backgroundColor: 'rgba(220, 38, 38, 0.12)',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginBottom: 10,
    marginHorizontal: SCREEN_PADDING,
    alignSelf: 'flex-start',
  },
  maxLinesToastText: {
    fontSize: 11,
    fontFamily: 'SpaceGrotesk_700Bold',
    color: '#DC2626',
  },
});
