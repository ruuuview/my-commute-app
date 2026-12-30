import { createMMKV } from 'react-native-mmkv';
import { LiveActivityService } from '../services/LiveActivityService';
import { SessionManager } from '../services/SessionManager';
import { useUserPreferencesStore, deriveWatchedLineIds } from '../store/userPreferencesStore';
import * as tier2Cache from '../services/tier2Cache';

const backgroundStorage = createMMKV({ id: 'background-storage' });
const tier2Storage = createMMKV({ id: 'tier2-cache' });

jest.mock('../modules/my-commute-live-activity', () => ({
  startCommuteActivity: jest.fn().mockResolvedValue('act-1'),
  updateCommuteActivity: jest.fn().mockResolvedValue(undefined),
  endCommuteActivity: jest.fn().mockResolvedValue(undefined),
  isActivityActive: jest.fn().mockResolvedValue(false),
  setAlertDeliveryMode: jest.fn().mockResolvedValue(undefined),
  getAlertDeliveryMode: jest.fn().mockResolvedValue(null),
  getSelectedTrainEndpoint: jest.fn().mockResolvedValue(null),
}));

describe('Pre-build 732 — dashboard-lines-only endpoints & bug-hunt fixes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    backgroundStorage.clearAll();
    tier2Storage.clearAll();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('deriveWatchedLineIds includes selectedLines union pinnedStations[].lines', () => {
    const watched = deriveWatchedLineIds({
      selectedLines: ['dlr'],
      pinnedStations: [
        { lines: ['jubilee', 'elizabeth'] },
        { lines: ['dlr'] },
      ],
    });
    expect(watched).toEqual(['dlr', 'elizabeth', 'jubilee']);
  });

  it('filters Live Activity arrivals & endpoints strictly to dashboard lines', () => {
    useUserPreferencesStore.setState({ selectedLines: ['dlr'] });
    const nowIso = new Date().toISOString();
    jest.spyOn(tier2Cache, 'getTier2Cache').mockReturnValue({
      stationId: '940GZZDLCAN',
      lineId: 'dlr',
      disruption: null,
      platforms: [
        { lineId: 'jubilee', platformName: 'P1', destinationName: 'Stratford', expectedArrival: nowIso, timeToStation: 30 },
        { lineId: 'dlr', platformName: 'P2', destinationName: 'Bank DLR Station', expectedArrival: nowIso, timeToStation: 120 },
        { lineId: 'dlr', platformName: 'P3', destinationName: 'Lewisham DLR Station', expectedArrival: nowIso, timeToStation: 180 },
      ],
      grabbedAt: nowIso,
      arrivalsLastUpdated: nowIso,
    });

    const payload = LiveActivityService.buildPayload('940GZZDLCAN', 'dlr');
    expect(payload).not.toBeNull();
    expect(payload!.approachingEndpoints?.map((e) => e.destinationName)).toEqual(['Bank', 'Lewisham']);
    expect(payload!.availableEndpoints).not.toContain('Stratford');
  });

  it('returns top 3 approachingEndpoints + full availableEndpoints when 5+ endpoints exist', () => {
    useUserPreferencesStore.setState({ selectedLines: ['dlr'] });
    backgroundStorage.set('commute_destination_name', 'Woolwich Arsenal');
    const nowIso = new Date().toISOString();
    jest.spyOn(tier2Cache, 'getTier2Cache').mockReturnValue({
      stationId: '940GZZDLCAN',
      lineId: 'dlr',
      disruption: null,
      platforms: [
        { lineId: 'dlr', platformName: 'P1', destinationName: 'Bank', expectedArrival: nowIso, timeToStation: 60 },
        { lineId: 'dlr', platformName: 'P2', destinationName: 'Lewisham', expectedArrival: nowIso, timeToStation: 120 },
        { lineId: 'dlr', platformName: 'P3', destinationName: 'Beckton', expectedArrival: nowIso, timeToStation: 180 },
        { lineId: 'dlr', platformName: 'P4', destinationName: 'Stratford', expectedArrival: nowIso, timeToStation: 240 },
        { lineId: 'dlr', platformName: 'P5', destinationName: 'Woolwich Arsenal', expectedArrival: nowIso, timeToStation: 300 },
      ],
      grabbedAt: nowIso,
      arrivalsLastUpdated: nowIso,
    });

    const payload = LiveActivityService.buildPayload('940GZZDLCAN', 'dlr');
    expect(payload).not.toBeNull();
    expect(payload!.approachingEndpoints).toHaveLength(3);
    expect(payload!.approachingEndpoints![0].destinationName).toBe('Woolwich Arsenal');
    expect(payload!.availableEndpoints).toHaveLength(5);
  });

  it('queues failed offline session POST and flushes it on reconnect', async () => {
    const fetchMock = jest.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ sessionId: 's-1', claimsCreated: 0, notificationsSent: 0 }),
      });
    global.fetch = fetchMock as any;

    const ensureSpy = jest
      .spyOn(require('../services/deviceIdentity'), 'ensureDeviceIdentity')
      .mockResolvedValue({ userId: 'u1', apiKey: 'k1' });

    backgroundStorage.set('session_state', 'active');
    backgroundStorage.set('commute_origin_id', '940GZZDLCAN');
    backgroundStorage.set('commute_destination_id', '940GZZDLLEW');
    backgroundStorage.set('commute_line_id', 'dlr');
    backgroundStorage.set('commute_start_time', String(Date.now() - 10 * 60 * 1000));

    await SessionManager.closeSession(false);
    await new Promise((r) => setTimeout(r, 20));
    expect(backgroundStorage.getString('pending_sessions_queue')).toBeTruthy();

    const flushed = await SessionManager.flushPendingSessions();
    expect(flushed).toBe(1);
    expect(backgroundStorage.getString('pending_sessions_queue')).toBeFalsy();
    ensureSpy.mockRestore();
  });
});
