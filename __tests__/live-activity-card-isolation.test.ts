// frontend/__tests__/live-activity-card-isolation.test.ts
// Release A: journey cards and Shush disruption cards must coexist.
// These invariants prevent a journey start/update/end from killing a Shush card
// and prevent any Intent from mutating the wrong card kind.

import fs from 'fs';
import path from 'path';
import { Platform } from 'react-native';
import { createMMKV } from 'react-native-mmkv';
import { LiveActivityService } from '../services/LiveActivityService';

jest.mock('../modules/my-commute-live-activity', () => ({
  __esModule: true,
  default: {
    startCommuteActivity: jest.fn().mockResolvedValue('activity-journey'),
    updateCommuteActivity: jest.fn().mockResolvedValue(undefined),
    endCommuteActivity: jest.fn().mockResolvedValue(undefined),
  },
  addPushToStartListener: jest.fn(() => ({ remove: jest.fn() })),
  addLiveActivityPushTokenListener: jest.fn(() => ({ remove: jest.fn() })),
  addActivityUpdateListener: jest.fn(() => ({ remove: jest.fn() })),
  getPushToStartToken: jest.fn().mockResolvedValue(null),
  getActiveLiveActivityTokens: jest.fn().mockResolvedValue([]),
}));

jest.mock('../services/deviceIdentity', () => ({
  ensureDeviceIdentity: jest.fn().mockResolvedValue({
    userId: 'mock-user',
    apiKey: 'mock-key',
  }),
}));

const rootDir = path.resolve(__dirname, '..');
const swiftPath = path.resolve(
  rootDir,
  'modules/my-commute-live-activity/ios/MyCommuteLiveActivityModule.swift'
);
const bridgeIndexPath = path.resolve(rootDir, 'modules/my-commute-live-activity/index.ts');
const servicePath = path.resolve(rootDir, 'services/LiveActivityService.ts');
const intentPaths = {
  select: path.resolve(rootDir, 'targets/MyCommuteWidget/SelectLineIntent.swift'),
  endpoint: path.resolve(rootDir, 'targets/MyCommuteWidget/SwitchEndpointIntent.swift'),
  route: path.resolve(rootDir, 'targets/MyCommuteWidget/SwitchCommuteRouteIntent.swift'),
  toggle: path.resolve(rootDir, 'targets/MyCommuteWidget/ToggleShushIntent.swift'),
};

const backgroundStorage = createMMKV({ id: 'background-storage' });
const tier2Storage = createMMKV({ id: 'tier2-cache' });

function read(filePath: string): string {
  return fs.readFileSync(filePath, 'utf8');
}

function swiftSection(startMarker: string, endMarker: string): string {
  const source = read(swiftPath);
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

function seedFreshTier2Cache(stationId: string, lineId: string): void {
  tier2Storage.set(
    `tier2:${stationId}`,
    JSON.stringify({
      stationId,
      lineId,
      grabbedAt: new Date().toISOString(),
      arrivalsLastUpdated: new Date().toISOString(),
      disruption: null,
      platforms: [
        {
          platformName: 'Northbound - Platform 1',
          destinationName: 'High Barnet',
          expectedArrival: new Date(Date.now() + 120000).toISOString(),
          timeToStation: 120,
        },
      ],
    })
  );
}

describe('Release A: journey and Shush Live Activity card isolation', () => {
  beforeEach(() => {
    Platform.OS = 'ios';
    backgroundStorage.clearAll();
    tier2Storage.clearAll();
    LiveActivityService._resetThrottleForTesting();
  });

  it('persists one commute journey id across buildPayload calls', () => {
    seedFreshTier2Cache('940GZZLUKSX', 'victoria');

    const first = LiveActivityService.buildPayload('940GZZLUKSX', 'victoria');
    const second = LiveActivityService.buildPayload('940GZZLUKSX', 'victoria');

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(first!.journeyId).toBeTruthy();
    expect(second!.journeyId).toBe(first!.journeyId);
    expect(backgroundStorage.getString('commute_journey_id')).toBe(first!.journeyId);
  });

  it('clears the persisted commute journey id on journey end()', async () => {
    backgroundStorage.set('commute_journey_id', 'j_test_seed');
    seedFreshTier2Cache('940GZZLUKSX', 'victoria');

    await LiveActivityService.end('test_end');

    expect(backgroundStorage.getString('commute_journey_id')).toBeNull();

    const next = LiveActivityService.buildPayload('940GZZLUKSX', 'victoria');
    expect(next!.journeyId).not.toBe('j_test_seed');
  });

  it('ends a Shush preview without clearing the journey session id', async () => {
    backgroundStorage.set('commute_journey_id', 'j_live_journey');

    await LiveActivityService.end('demo_timeout', 'shush');

    expect(backgroundStorage.getString('commute_journey_id')).toBe('j_live_journey');
    const bridge = jest.requireMock('../modules/my-commute-live-activity') as {
      default: { endCommuteActivity: jest.Mock };
    };
    expect(bridge.default.endCommuteActivity).toHaveBeenCalledWith('shush');
  });

  it('starts only the same card family and never tears down a Shush card', () => {
    const startSection = swiftSection(
      'AsyncFunction("startCommuteActivity")',
      'AsyncFunction("updateCommuteActivity")'
    );

    expect(startSection).toContain('sameCardFamily');
    expect(startSection).toContain('isShushDisruptionActivity(oldActivity)');
    expect(startSection).toContain('guard sameCardFamily else { continue }');
    expect(startSection).toContain('if !isShushPayload {');
    expect(startSection).not.toContain('// 1. Singleton Enforce: Atomic teardown of all pre-existing Live Activities');
  });

  it('updates the journey card that matches the payload journeyId, not just the first non-Shush card', () => {
    const updateSection = swiftSection(
      'AsyncFunction("updateCommuteActivity")',
      'AsyncFunction("endCommuteActivity")'
    );

    expect(updateSection).toContain('targetJourneyId');
    expect(updateSection).toContain('$0.attributes.journeyId == targetJourneyId');
    expect(updateSection).toContain('$0.attributes.stationId == targetStationId');
    expect(updateSection).not.toContain('activities.first else { return }');
  });

  it('ends only the requested card family and leaves the other running', () => {
    const endSection = swiftSection(
      'AsyncFunction("endCommuteActivity")',
      'AsyncFunction("isActivityActive")'
    );

    expect(endSection).toContain('(cardKind: String?)');
    expect(endSection).toContain('isShushScope');
    expect(endSection).toMatch(/return isShushScope \? isShush : !isShush/);
    expect(endSection).toContain('if !isShushScope {');
  });

  it('reports isActivityActive only for journey cards', () => {
    const activeSection = swiftSection(
      'AsyncFunction("isActivityActive")',
      'AsyncFunction("areActivitiesEnabled")'
    );

    expect(activeSection).toMatch(/contains\s*\{\s*!Self\.isShushDisruptionActivity\(\$0\)/);
  });

  it('auto-dissolves a Shush preview through the Shush end scope', async () => {
    jest.useFakeTimers();
    try {
      const bridge = jest.requireMock('../modules/my-commute-live-activity') as {
        default: {
          startCommuteActivity: jest.Mock;
          endCommuteActivity: jest.Mock;
        };
      };
      bridge.default.startCommuteActivity.mockResolvedValue('preview-shush-1');
      bridge.default.endCommuteActivity.mockClear();

      await LiveActivityService.startPreviewActivity({ isDisruption: true, durationSeconds: 45 });

      expect(bridge.default.startCommuteActivity).toHaveBeenCalledWith(
        expect.objectContaining({ cardKind: 'shush' })
      );

      jest.advanceTimersByTime(45_000);
      await Promise.resolve();
      await Promise.resolve();

      expect(bridge.default.endCommuteActivity).toHaveBeenCalledWith('shush');
    } finally {
      jest.useRealTimers();
    }
  });

  it('auto-dissolves the Shush demo with the Shush card scope', () => {
    const service = read(servicePath);
    expect(service).toContain("this.previewCardKind = isDisruption ? 'shush' : 'journey'");
    expect(service).toContain("this.end('demo_timeout', this.previewCardKind)");
    expect(service).toContain("this.end('manual_preview_stop', this.previewCardKind)");
    expect(service).toContain('await nativeModule.endCommuteActivity(cardKind)');
  });

  it('select/endpoint/route Intents target journey cards only', () => {
    for (const intentPath of [intentPaths.select, intentPaths.endpoint, intentPaths.route]) {
      const source = read(intentPath);
      expect(source).toContain('activities.first(where: { !$0.attributes.isShushCard })');
      expect(source).not.toContain('activities.first else');
    }
  });

  it('ToggleShushIntent updates every Shush card and never raw .first', () => {
    const source = read(intentPaths.toggle);
    expect(source).toContain('filter { $0.attributes.isShushCard }');
    expect(source).toContain('for activity in shushActivities');
    expect(source).not.toContain('activities.first');
  });

  it('exposes onActivityUpdate listener and consumes shush_superseded', () => {
    expect(read(bridgeIndexPath)).toContain('export function addActivityUpdateListener');
    expect(read(bridgeIndexPath)).toContain("addListener('onActivityUpdate'");

    const service = read(servicePath);
    expect(service).toContain('addActivityUpdateListener');
    expect(service).toContain('shush_superseded');
    expect(service).toContain('purgeSupersededTokenQueue');
  });

  it('keys the update throttle per card so one card cannot starve another', () => {
    const service = read(servicePath);
    expect(service).toContain('lastUpdateTimeByCard');
    expect(service).toContain('trailingFlushTimersByCard');
    expect(service).not.toContain('private static lastUpdateTime = 0');
  });
});
