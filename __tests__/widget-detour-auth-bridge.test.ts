import fs from 'node:fs';
import path from 'node:path';
import { Platform } from 'react-native';
import { LiveActivityService } from '../services/LiveActivityService';
import { ensureDeviceIdentity } from '../services/deviceIdentity';

jest.mock('../services/deviceIdentity', () => ({
  ensureDeviceIdentity: jest.fn(),
}));

describe('Widget Detour Auth Bridge (Rule 11 safe)', () => {
  const originalOS = Platform.OS;
  let startCommuteActivityMock: jest.Mock;
  let updateCommuteActivityMock: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    Platform.OS = 'ios';
    startCommuteActivityMock = jest.fn().mockResolvedValue('activity-auth-1');
    updateCommuteActivityMock = jest.fn().mockResolvedValue(undefined);
    LiveActivityService._setNativeModuleForTesting({
      startCommuteActivity: startCommuteActivityMock,
      updateCommuteActivity: updateCommuteActivityMock,
      areActivitiesEnabled: jest.fn().mockResolvedValue(true),
    });
    LiveActivityService._resetThrottleForTesting();
    (ensureDeviceIdentity as jest.Mock).mockResolvedValue({
      userId: 'user-widget-1',
      apiKey: 'api-key-widget-1',
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    LiveActivityService._setNativeModuleForTesting(null);
  });

  afterAll(() => {
    Platform.OS = originalOS;
  });

  it('bridges userId and apiKey into startCommuteActivity payload without dropping existing fields', async () => {
    jest.spyOn(LiveActivityService, 'buildPayload').mockReturnValue({
      journeyId: 'j_123',
      backendUrl: 'https://backend-iota-eight-21.vercel.app',
      stationId: '940GZZLUEUS',
      lineId: 'victoria',
      lineName: 'Victoria',
      branchKnown: false,
      arrivals: [{ destinationName: 'Brixton', timeToStationSeconds: 120 }],
      statusText: 'Good Service',
      isDisrupted: false,
      signalState: 'ok',
    });

    const id = await LiveActivityService.start('940GZZLUEUS', 'victoria');
    expect(id).toBe('activity-auth-1');
    expect(startCommuteActivityMock).toHaveBeenCalledWith(
      expect.objectContaining({
        journeyId: 'j_123',
        userId: 'user-widget-1',
        apiKey: 'api-key-widget-1',
      })
    );
  });

  it('starts Live Activity cleanly if ensureDeviceIdentity fails', async () => {
    (ensureDeviceIdentity as jest.Mock).mockRejectedValue(new Error('offline'));
    jest.spyOn(LiveActivityService, 'buildPayload').mockReturnValue({
      journeyId: 'j_offline',
      backendUrl: 'https://backend-iota-eight-21.vercel.app',
      stationId: '940GZZLUEUS',
      lineId: 'victoria',
      lineName: 'Victoria',
      branchKnown: false,
      arrivals: [{ destinationName: 'Brixton', timeToStationSeconds: 120 }],
      statusText: 'Good Service',
      isDisrupted: false,
      signalState: 'ok',
    });

    const id = await LiveActivityService.start('940GZZLUEUS', 'victoria');
    expect(id).toBe('activity-auth-1');
    expect(startCommuteActivityMock).toHaveBeenCalledTimes(1);
  });

  it('persists deviceUserId and deviceApiKey in MyCommuteLiveActivityModule writeMirror', () => {
    const swiftModulePath = path.resolve(
      __dirname,
      '../modules/my-commute-live-activity/ios/MyCommuteLiveActivityModule.swift'
    );
    const swiftSrc = fs.readFileSync(swiftModulePath, 'utf8');
    expect(swiftSrc).toContain('deviceUserId');
    expect(swiftSrc).toContain('deviceApiKey');
  });

  it('sends x-user-id and x-api-key headers from SwitchCommuteRouteIntent to /api/sessions/detour', () => {
    const intentPath = path.resolve(
      __dirname,
      '../targets/MyCommuteWidget/SwitchCommuteRouteIntent.swift'
    );
    const intentSrc = fs.readFileSync(intentPath, 'utf8');
    expect(intentSrc).toContain('forHTTPHeaderField: "x-user-id"');
    expect(intentSrc).toContain('forHTTPHeaderField: "x-api-key"');
    expect(intentSrc).toContain('deviceUserId');
    expect(intentSrc).toContain('deviceApiKey');
  });
});
