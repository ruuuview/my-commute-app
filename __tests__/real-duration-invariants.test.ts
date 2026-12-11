import fs from 'fs';
import path from 'path';
import { createMMKV } from 'react-native-mmkv';
import * as Calendar from 'expo-calendar';
import * as Notifications from 'expo-notifications';
import { LiveActivityService } from '../services/LiveActivityService';
import * as liveJourney from '../services/liveJourneyService';
import { scheduleCalendarCommuteAlerts } from '../services/calendarScheduler';
import { useUserPreferencesStore } from '../store/userPreferencesStore';

jest.mock('expo-calendar', () => ({
  PermissionStatus: { GRANTED: 'granted', DENIED: 'denied' },
  EntityTypes: { EVENT: 'event' },
  getCalendarPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }),
  getCalendarsAsync: jest.fn().mockResolvedValue([{ id: 'cal-1' }]),
  getEventsAsync: jest.fn().mockResolvedValue([]),
}));

jest.mock('expo-notifications', () => ({
  SchedulableTriggerInputTypes: { DATE: 'date' },
  getPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }),
  getAllScheduledNotificationsAsync: jest.fn().mockResolvedValue([]),
  cancelScheduledNotificationAsync: jest.fn().mockResolvedValue(undefined),
  scheduleNotificationAsync: jest.fn().mockResolvedValue('id-1'),
}));

jest.mock('@react-native-community/netinfo', () => ({
  fetch: jest.fn().mockResolvedValue({ isConnected: true }),
}));

const backgroundStorage = createMMKV({ id: 'background-storage' });
const tier2Storage = createMMKV({ id: 'tier2-cache' });
const durationCache = createMMKV({ id: 'commute-durations' });
const penaltyCache = createMMKV({ id: 'live-journey-penalty-cache' });

describe('Wave 2.2 — Real Journey Duration & Zero Fake ETA Invariants', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    backgroundStorage.clearAll();
    tier2Storage.clearAll();
    durationCache.clearAll();
    penaltyCache.clearAll();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  test('1. liveJourneyService persists standardMinutes & liveMinutes and rejects missing standardDuration', async () => {
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ journeys: [{ duration: 24, standardDuration: 15 }] }),
    }) as jest.Mock;

    const penalty = await liveJourney.fetchLiveJourneyPenalty({
      originStationId: '940GZZLUKSX',
      destinationTerminus: '940GZZLUOXC',
      lineId: 'victoria',
    });
    expect(penalty).toEqual({ extraTimeMinutes: 9, isLive: true });

    const getter = (liveJourney as any).getCachedJourneyDurations;
    expect(typeof getter).toBe('function');
    const cached = getter('940GZZLUKSX', '940GZZLUOXC');
    expect(cached).toMatchObject({ standardMinutes: 15, liveMinutes: 24 });

    // Missing standardDuration must NOT fall back to liveDuration - 7
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ journeys: [{ duration: 24, standardDuration: null }] }),
    }) as jest.Mock;

    const unknownPenalty = await liveJourney.fetchLiveJourneyPenalty({
      originStationId: '940GZZLUBKG',
      destinationTerminus: '940GZZLUSTD',
      lineId: 'district',
    });
    expect(unknownPenalty).toBeNull();
  });

  test('2. LiveActivityService.buildPayload uses cached real durations and never invents +4/+10/+20 or 12m', () => {
    tier2Storage.set(
      'tier2:940GZZLUKSX',
      JSON.stringify({
        stationId: '940GZZLUKSX',
        lineId: 'victoria',
        disruption: {
          isDisrupted: true,
          severity: 6,
          description: 'Severe Delays',
          reason: 'Signal failure',
        },
        platforms: [
          {
            platformName: 'Southbound',
            destinationName: 'Brixton',
            expectedArrival: new Date(Date.now() + 120_000).toISOString(),
            timeToStation: 120,
          },
        ],
        grabbedAt: new Date().toISOString(),
        arrivalsLastUpdated: new Date().toISOString(),
      })
    );

    // Without cached duration: must NOT invent 20m delay or 12m leg
    const beforeUnix = Math.floor(Date.now() / 1000);
    const uncached = LiveActivityService.buildPayload('940GZZLUKSX', 'victoria');
    expect(uncached).not.toBeNull();
    expect(uncached!.delayMinutes).toBe(0);
    expect(uncached!.etaDelta).toBe('N/A');
    expect(uncached!.etaTimestamp).toBeLessThanOrEqual(beforeUnix + 125);

    // With cached real duration (standard=4m, live=11m -> +7m): must use real delta
    backgroundStorage.set('commute_destination_id', '940GZZLUOXC');
    backgroundStorage.set(
      'journey_durations_940GZZLUKSX_940GZZLUOXC',
      JSON.stringify({ standardMinutes: 4, liveMinutes: 11, updatedAt: Date.now() })
    );
    const withReal = LiveActivityService.buildPayload('940GZZLUKSX', 'victoria');
    expect(withReal).not.toBeNull();
    expect(withReal!.delayMinutes).toBe(7);
    expect(withReal!.etaDelta).toBe('+7m');
    expect(withReal!.etaTimestamp).toBeGreaterThanOrEqual(beforeUnix + 120 + 11 * 60 - 2);
  });

  test('3. calendarScheduler skips event instead of guessing 30 mins when planner fails', async () => {
    useUserPreferencesStore.setState({
      pinnedStations: [{ id: '940GZZLUVIC', name: 'Victoria', lines: ['victoria'], zone: 1, role: 'home' }],
      calendarGranted: true,
    });
    (Calendar.getEventsAsync as jest.Mock).mockResolvedValueOnce([
      {
        id: 'evt-fail',
        title: 'Meeting at Canary Wharf',
        location: 'Canary Wharf Underground Station',
        startDate: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
      },
    ]);
    global.fetch = jest.fn().mockResolvedValueOnce({ ok: false, status: 502 }) as jest.Mock;

    const result = await scheduleCalendarCommuteAlerts();
    expect(result.scheduledCount).toBe(0);
    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
  });

  test('4. detourComputer dead fake files are removed', () => {
    expect(fs.existsSync(path.resolve(__dirname, '../services/detourComputer.ts'))).toBe(false);
    expect(fs.existsSync(path.resolve(__dirname, '../../backend/tfl/detourComputer.ts'))).toBe(false);
  });
});
