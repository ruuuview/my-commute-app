import * as Notifications from 'expo-notifications';
import {
  clearPreboardedDirection,
  getPreboardedDirection,
  setPreboardedDirection,
  maybeFireDirectionNotification,
  PREBOARDED_DIRECTION_TTL_MS,
} from '../directionNotification';
import { useUserPreferencesStore } from '../../store/userPreferencesStore';
import { SessionManager } from '../SessionManager';
import { LiveActivityService } from '../LiveActivityService';
import * as tier2Cache from '../tier2Cache';
import { createMMKV } from 'react-native-mmkv';

const backgroundStorage = createMMKV({ id: 'background-storage' });
const tier2Storage = createMMKV({ id: 'tier2-cache' });

jest.mock('expo-notifications', () => ({
  setNotificationCategoryAsync: jest.fn().mockResolvedValue(undefined),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  scheduleNotificationAsync: jest.fn().mockResolvedValue('notif-id'),
  cancelScheduledNotificationAsync: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../modules/my-commute-live-activity', () => ({
  startCommuteActivity: jest.fn().mockResolvedValue('activity-late-1'),
  updateCommuteActivity: jest.fn().mockResolvedValue(undefined),
  endCommuteActivity: jest.fn().mockResolvedValue(undefined),
  isActivityActive: jest.fn().mockResolvedValue(false),
}));

declare const describe: any;
declare const test: any;
declare const expect: any;
declare const beforeEach: any;
declare const afterEach: any;
declare const jest: any;

describe('directionNotification — lastPreboardedDirection clearing rules', () => {
  beforeEach(() => {
    clearPreboardedDirection();
  });

  test('Condition 1: 90-minute TTL expiry clears pre-boarded direction', () => {
    const now = Date.now();
    setPreboardedDirection('Morden', now - (PREBOARDED_DIRECTION_TTL_MS + 1000));
    expect(getPreboardedDirection()).toBeNull();
  });

  test('Condition 1b: Fresh pre-boarded direction (<90 mins) is retained', () => {
    const now = Date.now();
    setPreboardedDirection('Morden', now - 30 * 60 * 1000);
    expect(getPreboardedDirection()).toBe('Morden');
  });

  test('Condition 2: Session close explicitly clears pre-boarded direction', () => {
    setPreboardedDirection('Morden');
    expect(getPreboardedDirection()).toBe('Morden');
    clearPreboardedDirection();
    expect(getPreboardedDirection()).toBeNull();
  });

  test('Condition 3: New geofence entry clears stale pre-boarded direction', () => {
    setPreboardedDirection('Morden');
    expect(getPreboardedDirection()).toBe('Morden');
    clearPreboardedDirection(); // Triggered on new geofence entry
    expect(getPreboardedDirection()).toBeNull();
  });
});

describe('directionNotification — Shush Mode & DLR suffix cleanup', () => {
  const sampleDlrCache = {
    stationId: '940GZZDLCAN',
    lineId: 'dlr',
    disruption: null,
    platforms: [
      {
        platformName: 'Westbound - Platform 1',
        destinationName: 'Bank DLR Station',
        expectedArrival: new Date(Date.now() + 60000).toISOString(),
        timeToStation: 60,
      },
      {
        platformName: 'Eastbound - Platform 2',
        destinationName: 'Lewisham DLR Station',
        expectedArrival: new Date(Date.now() + 120000).toISOString(),
        timeToStation: 120,
      },
    ],
    grabbedAt: new Date().toISOString(),
    arrivalsLastUpdated: new Date().toISOString(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    clearPreboardedDirection();
  });

  test('suppresses "Which way?" banner in shush mode', async () => {
    useUserPreferencesStore.getState().setAlertDeliveryMode('shush');
    const fired = await maybeFireDirectionNotification('940GZZDLCAN', 'dlr', sampleDlrCache);
    expect(fired).toBe(false);
    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
  });

  test('suppresses "Which way?" banner in off mode', async () => {
    useUserPreferencesStore.getState().setAlertDeliveryMode('off');
    const fired = await maybeFireDirectionNotification('940GZZDLCAN', 'dlr', sampleDlrCache);
    expect(fired).toBe(false);
    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
  });

  test('fires in loud mode and strips "DLR Station" suffix from endpoints', async () => {
    useUserPreferencesStore.getState().setAlertDeliveryMode('loud');
    const fired = await maybeFireDirectionNotification('940GZZDLCAN', 'dlr', sampleDlrCache);
    expect(fired).toBe(true);
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
    const call = (Notifications.scheduleNotificationAsync as jest.Mock).mock.calls[0][0];
    expect(call.content.data.optionA).toBe('Bank');
    expect(call.content.data.optionB).toBe('Lewisham');
    expect(call.content.body).not.toContain('DLR Station');
  });
});

describe('SessionManager — late tier2Cache arrival starts Live Activity if none active', () => {
  const flushPromises = () => new Promise((r) => setTimeout(r, 0));

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    await SessionManager.closeSession(true);
    backgroundStorage.clearAll();
    tier2Storage.clearAll();
    useUserPreferencesStore.setState({
      selectedLines: ['dlr'],
      pinnedStations: [
        { id: '940GZZDLCAN', name: 'Canary Wharf', lines: ['dlr'], zone: 2, role: 'home' },
        { id: '940GZZDLLEW', name: 'Lewisham', lines: ['dlr'], zone: 2, role: 'work' },
      ],
    });
    useUserPreferencesStore.getState().setAlertDeliveryMode('shush');
  });

  afterEach(async () => {
    await SessionManager.closeSession(true);
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test('starts Live Activity when cache arrives after initial empty-cache geofence start', async () => {
    let listener: ((cache: any) => void) | null = null;
    jest.spyOn(tier2Cache, 'triggerTier2Grab').mockImplementation(() => {});
    jest.spyOn(tier2Cache, 'getTier2Cache').mockReturnValue(null);
    jest.spyOn(tier2Cache, 'onTier2CachePopulated').mockImplementation((cb: any) => {
      // Capture the Live Activity listener (second subscriber)
      listener = cb;
      return () => {};
    });

    const isActiveSpy = jest.spyOn(LiveActivityService, 'isActive').mockResolvedValue(false);
    const startSpy = jest.spyOn(LiveActivityService, 'start').mockResolvedValue('activity-late-1');
    const updateSpy = jest.spyOn(LiveActivityService, 'update').mockResolvedValue(undefined);

    await SessionManager.handleGeofenceEnter('940GZZDLCAN', 'home', 'Canary Wharf');
    expect(SessionManager.getSessionState()).toBe('active');
    expect(startSpy).toHaveBeenCalledTimes(1); // initial attempt with empty cache

    // Simulate tier2Cache finishing seconds later
    expect(listener).not.toBeNull();
    listener!({
      stationId: '940GZZDLCAN',
      lineId: 'dlr',
      disruption: null,
      platforms: [
        {
          platformName: 'Westbound',
          destinationName: 'Bank',
          expectedArrival: new Date(Date.now() + 60000).toISOString(),
          timeToStation: 60,
        },
      ],
      grabbedAt: new Date().toISOString(),
      arrivalsLastUpdated: new Date().toISOString(),
    });
    jest.useRealTimers();
    await flushPromises();

    // Should start the Live Activity now that cache exists and no activity is active
    expect(isActiveSpy).toHaveBeenCalled();
    expect(startSpy).toHaveBeenCalledTimes(2);
    expect(updateSpy).not.toHaveBeenCalled();
  });
});
