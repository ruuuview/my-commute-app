// frontend/__tests__/widget-real-sync-invariants.test.ts
// ==============================================================================
// Wave 1.2 — Widget real-sync invariants.
//
// Locks the seams that let a Lock Screen widget show a stale or fabricated
// status:
//   1. Multi-status lines resolve by canonical rank, never array order.
//   2. syncWidgetCache never fabricates 'Good Service' when no live statuses
//      are supplied, and never stamps its debounce before the native write.
//   3. backgroundTask bridges through the real Expo module, not the dead
//      NativeModules.WidgetModule.saveWidgetStatusCache path.
//   4. prefetchLineStatuses picks the worst status per line, not [0].
//   5. Dashboard normalises selected line ids to strings and never invents a
//      'Good service' snapshot for a line it could not resolve.
//   6. Onboarding prefers the backend aggregate and resolves worst status.
//   7. Swift widget severity rank matches the canonical contract.
// ==============================================================================

import fs from 'fs';
import path from 'path';
import { pickWorstStatus } from '../utils/worstLineStatus';

describe('Widget real-sync invariants', () => {
  const rootDir = path.resolve(__dirname, '..');
  const read = (relativePath: string) => fs.readFileSync(path.join(rootDir, relativePath), 'utf8');

  test('1. pickWorstStatus resolves by canonical rank, not array order', () => {
    expect(pickWorstStatus([])).toBeNull();

    expect(
      pickWorstStatus([
        { statusSeverity: 19, statusSeverityDescription: 'Information' },
        { statusSeverity: 10, statusSeverityDescription: 'Good Service' },
      ])?.statusSeverity
    ).toBe(19);

    expect(
      pickWorstStatus([
        { statusSeverity: 8, statusSeverityDescription: 'Bus Service' },
        { statusSeverity: 6, statusSeverityDescription: 'Severe Delays' },
      ])?.statusSeverity
    ).toBe(8);

    expect(
      pickWorstStatus([
        { statusSeverity: 17, statusSeverityDescription: 'Issues Reported', reason: 'Signal failure' },
        { statusSeverity: 9, statusSeverityDescription: 'Minor Delays' },
      ])?.reason
    ).toBe('Signal failure');

    expect(
      pickWorstStatus([
        { statusSeverity: 10, statusSeverityDescription: 'Good Service' },
        { statusSeverity: 10, statusSeverityDescription: 'Good Service', reason: 'Lift works' },
      ])?.reason
    ).toBe('Lift works');
  });

  test('2. syncWidgetCache never fabricates Good Service and stamps after write', () => {
    const source = read('services/LiveActivityService.ts');
    const start = source.indexOf('static async syncWidgetCache');
    const end = source.indexOf('private static journeyIdSeq', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);

    const body = source.slice(start, end);
    expect(body).not.toContain('baselineStatuses');
    expect(body).not.toContain("status: 'Good Service'");
    expect(body).toMatch(/let statusesJson = ''/);

    const nativeWrite = body.indexOf('await nativeModule.syncWidgetCache');
    const stamp = body.indexOf('this.lastWidgetSyncAt = now');
    expect(nativeWrite).toBeGreaterThan(-1);
    expect(stamp).toBeGreaterThan(nativeWrite);
  });

  test('3. backgroundTask bridges through the real Expo module, not WidgetModule', () => {
    const source = read('services/backgroundTask.ts');
    expect(source).not.toContain('WidgetModule');
    expect(source).not.toContain('saveWidgetStatusCache');
    expect(source).toContain('syncWidgetCache(');
  });

  test('4. prefetchLineStatuses picks worst status per line, not lineStatuses[0]', () => {
    const source = read('services/prefetchService.ts');
    expect(source).not.toContain('lineStatuses?.[0]');
    expect(source).not.toContain('lineStatuses[0]');
    expect(source).toContain('pickWorstStatus');
  });

  test('5. dashboard normalises selected line ids and never invents a Good service snapshot', () => {
    const source = read('components/MyCommuteDashboard.tsx');
    expect(source).not.toContain('l.id === norm');
    expect(source).toContain('normaliseLineId(id).cleanLineId');
    expect(source).not.toContain("status: lineObj?.status || 'Good service'");
  });

  test('6. onboarding prefers backend aggregate and resolves worst status', () => {
    const source = read('app/onboarding/lines.tsx');
    expect(source).not.toContain('lineStatuses?.[0]');
    expect(source).toContain('pickWorstStatus');
    expect(source).toContain('/api/lines');
  });

  test('7. Swift widget severity rank matches the canonical contract', () => {
    const source = read('targets/MyCommuteWidget/CommuteWidget.swift');
    expect(source).toContain('case 10, 18, 14:');
    expect(source).toContain('case 9, 7:');
    expect(source).toContain('case 6:');
    expect(source).toContain('case 0, 1, 2, 3, 4, 5, 8, 11, 16, 17, 19, 20:');
  });
});
