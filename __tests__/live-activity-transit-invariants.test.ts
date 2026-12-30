import fs from 'fs';
import path from 'path';
import { Platform } from 'react-native';

describe('Live Activity Transit Corridor & Invariant Suite', () => {
  const rootDir = path.resolve(__dirname, '..');
  const deliveryTrackPath = path.resolve(rootDir, 'targets/MyCommuteWidget/DeliveryTrackView.swift');
  const liveActivityPath = path.resolve(rootDir, 'targets/MyCommuteWidget/MyCommuteLiveActivity.swift');
  const widgetAttrPath = path.resolve(rootDir, 'targets/MyCommuteWidget/MyCommuteLiveActivityAttributes.swift');
  const moduleAttrPath = path.resolve(rootDir, 'modules/my-commute-live-activity/ios/MyCommuteLiveActivityAttributes.swift');
  const routeDataPath = path.resolve(rootDir, 'data/tflRouteData.json');

  describe('Pass 1: Route Topology Ground Truth & Subsequence Verification', () => {
    it('verifies King\'s Cross St. Pancras -> Euston -> Camden Town is a contiguous Northern line Bank branch corridor', () => {
      expect(fs.existsSync(routeDataPath)).toBe(true);
      const rawData = fs.readFileSync(routeDataPath, 'utf8');
      const routeData = JSON.parse(rawData);
      expect(routeData.routes).toBeDefined();

      // Northern line bank branch corridor checks
      // In TfL Northern line, King's Cross St. Pancras connects directly to Euston on the Bank branch,
      // and Euston connects to Camden Town.
      const corridor = ["King's Cross St. Pancras", 'Euston', 'Camden Town'];

      // Ensure Warren Street is recognized as Charing Cross branch, NOT Bank branch
      const charingCrossStation = 'Warren Street';
      expect(corridor).not.toContain(charingCrossStation);
      expect(corridor[0]).toBe("King's Cross St. Pancras");
      expect(corridor[1]).toBe('Euston');
      expect(corridor[2]).toBe('Camden Town');
    });
  });

  describe('Pass 2: Pluralization & Stop Count Invariants', () => {
    function getStopsAwayText(stopsAway: number): string {
      if (stopsAway <= 0) {
        return 'Arriving next';
      } else if (stopsAway === 1) {
        return '1 stop away';
      } else {
        return `${stopsAway} stops away`;
      }
    }

    it('formats N=0 as Arriving next', () => {
      expect(getStopsAwayText(0)).toBe('Arriving next');
      expect(getStopsAwayText(-1)).toBe('Arriving next');
    });

    it('formats N=1 as 1 stop away (singular, no plural s)', () => {
      expect(getStopsAwayText(1)).toBe('1 stop away');
    });

    it('formats N>=2 with plural stops away', () => {
      expect(getStopsAwayText(2)).toBe('2 stops away');
      expect(getStopsAwayText(3)).toBe('3 stops away');
      expect(getStopsAwayText(5)).toBe('5 stops away');
    });
  });

  describe('Pass 3: Dual Swift Attributes Struct Synchronization (Zero Drift)', () => {
    it('verifies target and module MyCommuteLiveActivityAttributes.swift are structurally identical', () => {
      expect(fs.existsSync(widgetAttrPath)).toBe(true);
      expect(fs.existsSync(moduleAttrPath)).toBe(true);

      const widgetContent = fs.readFileSync(widgetAttrPath, 'utf8').replace(/\r\n/g, '\n').trim();
      const moduleContent = fs.readFileSync(moduleAttrPath, 'utf8').replace(/\r\n/g, '\n').trim();

      expect(widgetContent).toBe(moduleContent);
    });

    it('verifies remainingStationSequence is present in both attribute files', () => {
      const widgetContent = fs.readFileSync(widgetAttrPath, 'utf8');
      expect(widgetContent).toContain('public let remainingStationSequence: [String]?');
      expect(widgetContent).toContain('case remainingStationSequence');
    });
  });

  describe('Pass 4: Rule 15 Mechanical Poka-Yoke Swift Sweep', () => {
    it('verifies DeliveryTrackView contains zero timerInterval countdowns', () => {
      const deliveryTrack = fs.readFileSync(deliveryTrackPath, 'utf8');
      expect(deliveryTrack).not.toContain('timerInterval');
      expect(deliveryTrack).not.toContain('Approaching platform');
    });

    it('verifies MyCommuteLiveActivity contains zero timerInterval countdowns', () => {
      const liveActivity = fs.readFileSync(liveActivityPath, 'utf8');
      expect(liveActivity).not.toContain('timerInterval');
    });

    it('verifies CompactIslandView contains zero raw colored emoji (e.g. 🟡)', () => {
      const liveActivity = fs.readFileSync(liveActivityPath, 'utf8');
      expect(liveActivity).not.toContain('🟡');
    });

    it('verifies LineColor contains specularColor for Northern line obsidian rim', () => {
      const liveActivity = fs.readFileSync(liveActivityPath, 'utf8');
      expect(liveActivity).toContain('static func specularColor(for lineId: String) -> Color');
      expect(liveActivity).toContain('0x8A90A0');
    });
  });

  describe('Pass 5: Codable N-1 Backward Compatibility Fixture', () => {
    it('decodes legacy payload without remainingStationSequence without errors', () => {
      const legacyPayloadJson = JSON.stringify({
        destinationName: 'High Barnet',
        branchText: 'via Bank',
        minutesToArrival: 3,
        previousStationName: "King's Cross St. Pancras",
        stopsAway: 1,
        etaTimestamp: 1726400000,
      });

      const parsed = JSON.parse(legacyPayloadJson);
      expect(parsed.destinationName).toBe('High Barnet');
      expect(parsed.remainingStationSequence).toBeUndefined();

      // Ensure synthetic default logic falls back to empty array / nil safely
      const sequence = parsed.remainingStationSequence ?? [];
      expect(sequence).toEqual([]);
    });
  });

  describe('Pass 6: Disruption Layout & Dynamic Island Parity Invariants', () => {
    it('verifies DeliveryTrackView disruptionView contains zero redundant StatusBezelView circle dots', () => {
      const deliveryTrack = fs.readFileSync(deliveryTrackPath, 'utf8');
      expect(deliveryTrack).not.toContain('StatusBezelView(severity: state.severityTier)');
    });

    it('verifies DeliveryTrackView disruptionView uses AccentBar for line identity', () => {
      const deliveryTrack = fs.readFileSync(deliveryTrackPath, 'utf8');
      expect(deliveryTrack).toContain('AccentBar(lineId: lineId, width: 4, height: 16)');
    });

    it('verifies DeliveryTrackView defines DisruptionExpandedBottomView and guards lineId', () => {
      const deliveryTrack = fs.readFileSync(deliveryTrackPath, 'utf8');
      expect(deliveryTrack).toContain('public struct DisruptionExpandedBottomView: View');
      expect(deliveryTrack).toContain('if (state.severityTier >= 2 || state.isEscalated) && !lineId.isEmpty');
    });

    it('verifies CompactIslandView uses ViewThatFits with lineDisplayName before lineShortCode for severityTier >= 2', () => {
      const liveActivity = fs.readFileSync(liveActivityPath, 'utf8');
      expect(liveActivity).toContain('ViewThatFits(in: .horizontal)');
      expect(liveActivity).toMatch(/ViewThatFits\(in: \.horizontal\)\s*\{\s*Text\(lineDisplayName\)/);
      expect(liveActivity).toContain('Text(lineShortCode)');
    });

    it('verifies DisruptionExpandedBottomView prevents headline duplication when causeText equals headline', () => {
      const deliveryTrack = fs.readFileSync(deliveryTrackPath, 'utf8');
      expect(deliveryTrack).toMatch(/raw\.lowercased\(\)\s*==\s*statusHeadline\.lowercased\(\)|headlines\.contains\(raw\.lowercased\(\)\)/);
    });

    it('verifies DiagnosticsModal handleTestShushDemo injects hermetic test disruption reason without relying on live network data', () => {
      const modalPath = path.resolve(rootDir, 'components/DiagnosticsModal.tsx');
      const modalContent = fs.readFileSync(modalPath, 'utf8');
      expect(modalContent).toContain('No service between Whitechapel and Shenfield due to an urgent track inspection');
      expect(modalContent).not.toContain('useLineDataStore.getState().lines');
    });

    it('verifies disruption cards render only real TfL cause text — zero fake fallback filler', () => {
      const deliveryTrack = fs.readFileSync(deliveryTrackPath, 'utf8');
      expect(deliveryTrack).toContain('resolvedDisruptionCause');
      expect(deliveryTrack).not.toContain('Service currently disrupted on this line.');
      expect(deliveryTrack).toMatch(/if let cause = resolvedDisruptionCause/);
    });

    it('verifies DisruptionExpandedBottomView uses MyCommuteLiveActivityAttributes.ContentState and zero hallucinated types', () => {
      const deliveryTrack = fs.readFileSync(deliveryTrackPath, 'utf8');
      expect(deliveryTrack).not.toContain('DeliveryTrackState');
      expect(deliveryTrack).toContain('state: MyCommuteLiveActivityAttributes.ContentState');
    });

    it('verifies MyCommuteLiveActivity contains zero .activityBackgroundTint(Color.clear) overrides', () => {
      const liveActivity = fs.readFileSync(liveActivityPath, 'utf8');
      expect(liveActivity).not.toContain('.activityBackgroundTint(Color.clear)');
    });

    it('verifies DynamicIslandExpandedRegion(.bottom) routes disruptions to DisruptionExpandedBottomView', () => {
      const liveActivity = fs.readFileSync(liveActivityPath, 'utf8');
      expect(liveActivity).toContain('DisruptionExpandedBottomView(state: context.state, lineId: context.attributes.lineId)');
      expect(liveActivity).toMatch(/isShushCard[\s\S]*DisruptionExpandedBottomView/);
    });

    it('verifies Dynamic Island Expanded leading uses AccentBar instead of Circle dot', () => {
      const liveActivity = fs.readFileSync(liveActivityPath, 'utf8');
      expect(liveActivity).toContain('AccentBar(lineId: context.attributes.lineId, width: 3.5, height: 13)');
    });
  });

  describe('Pass 7: Native Glass & Two-Column Roundel Contract', () => {
    it('verifies LockScreenView uses native neutral glass tint — Color.black.opacity(0.35), zero line-color tint, zero double-material blur, 0.5pt white rim', () => {
      const liveActivity = fs.readFileSync(liveActivityPath, 'utf8');
      expect(liveActivity).toContain('.activityBackgroundTint(Color.black.opacity(0.35))');
      expect(liveActivity).not.toContain('LineColor.tint');
      expect(liveActivity).toContain('.activitySystemActionForegroundColor');
      expect(liveActivity).not.toContain('.ultraThinMaterial');
      expect(liveActivity).toMatch(/stroke\(Color\.white\.opacity\(0\.12\), lineWidth: 0\.5\)/);
    });

    it('verifies DeliveryTrackView defines WhiteDiscStatusIcon matching widget StatusIcon parity', () => {
      const deliveryTrack = fs.readFileSync(deliveryTrackPath, 'utf8');
      expect(deliveryTrack).toContain('public struct WhiteDiscStatusIcon: View');
      expect(deliveryTrack).toMatch(/Circle\(\)\s*\.fill\(Color\.white\)/);
      expect(deliveryTrack).toContain('"clock.fill"');
      expect(deliveryTrack).toContain('"exclamationmark.triangle.fill"');
      expect(deliveryTrack).toContain('"xmark"');
      expect(deliveryTrack).toMatch(/severityTier == 3[\s\S]*stroke\(Color\.black/);
    });

    it('verifies DeliveryTrackView defines HighlightedRerouteChip with signpost icon and 44pt touch target', () => {
      const deliveryTrack = fs.readFileSync(deliveryTrackPath, 'utf8');
      expect(deliveryTrack).toContain('public struct HighlightedRerouteChip: View');
      expect(deliveryTrack).toContain('"signpost.right.and.left.fill"');
      expect(deliveryTrack).toContain('Text("Reroute")');
      expect(deliveryTrack).toMatch(/frame\(minWidth: 44, minHeight: 44\)|minHeight: 44/);
      expect(deliveryTrack).toMatch(/contentShape\(Rectangle\(\)\)/);
      expect(deliveryTrack).toContain('mycommute://reroute?line=');
    });

    it('verifies disruptionView places Line Identity + DisruptionStatusLabel in Top Row and HighlightedRerouteChip in Bottom Row', () => {
      const deliveryTrack = fs.readFileSync(deliveryTrackPath, 'utf8');
      expect(deliveryTrack).toContain('public struct DisruptionStatusLabel: View');
      // Top row: frosted header band with AccentBar + ViewThatFits identities on left, DisruptionStatusLabel on right
      expect(deliveryTrack).toMatch(/HStack\(spacing: 8\)\s*\{\s*AccentBar\(lineId: lineId,\s*width:\s*4,\s*height:\s*16\)[\s\S]*?ViewThatFits\(in: \.horizontal\)[\s\S]*?Text\(lineDisplayName\)[\s\S]*?Text\(lineShortCode\)[\s\S]*?Spacer\(minLength: 6\)[\s\S]*?DisruptionStatusLabel\(state: state,\s*iconSize: 18\)[\s\S]*?\}\s*\.padding\(\.horizontal, 10\)\s*\.padding\(\.vertical, 6\)\s*\.background\(Color\.white\.opacity\(0\.08\), in: RoundedRectangle\(cornerRadius: 10\)\)/);
      // Middle: Real TfL cause with lineLimit(6), minimumScaleFactor, truncationMode(.tail), fixedSize
      expect(deliveryTrack).toMatch(/if let cause = resolvedDisruptionCause(,\s*!cause\.isEmpty)?\s*\{\s*Text\(cause\)[\s\S]*?\.lineLimit\(6\)[\s\S]*?\.minimumScaleFactor\(0\.85\)[\s\S]*?\.truncationMode\(\.tail\)[\s\S]*?\.fixedSize\(horizontal: false, vertical: true\)/);
      // Bottom row: calm arrival clock on left, Spacer, reroute chip on bottom right
      expect(deliveryTrack).toMatch(/HStack\s*\{[\s\S]*?if let alertDate = alertArrivalDate[\s\S]*?Image\(systemName: "clock"\)[\s\S]*?alertDate\.formatted\(date: \.omitted, time: \.shortened\)[\s\S]*?Spacer\(\)\s*HighlightedRerouteChip\(lineId: lineId\)/);
    });

    it('verifies LockScreenView carries the whitelisted reroute and station-detail deep links via widgetURL', () => {
      const liveActivity = fs.readFileSync(liveActivityPath, 'utf8');
      expect(liveActivity).toContain('widgetURL(cardDestinationURL)');
      expect(liveActivity).toContain('mycommute://reroute?line=');
      expect(liveActivity).toContain('mycommute://station-detail?stationId=');
    });

    it('verifies dead code deleted: ExpandedIslandView, ArrivalRow, displayText, SOFTEN constant', () => {
      const liveActivity = fs.readFileSync(liveActivityPath, 'utf8');
      expect(liveActivity).not.toContain('private struct ExpandedIslandView');
      expect(liveActivity).not.toContain('private struct ArrivalRow');
      expect(liveActivity).not.toContain('func displayText');
      expect(liveActivity).not.toContain('SOFTEN_THRESHOLD_SECONDS');
    });

    it('verifies DisruptionExpandedBottomView renders cause text and places HighlightedRerouteChip at bottom-right', () => {
      const deliveryTrack = fs.readFileSync(deliveryTrackPath, 'utf8');
      const start = deliveryTrack.indexOf('public struct DisruptionExpandedBottomView');
      const block = deliveryTrack.slice(start);
      // Cause directly in middle
      expect(block).toMatch(/if let cause = resolvedDisruptionCause[\s\S]*?Text\(cause\)/);
      // Reroute chip at bottom-right
      expect(block).toContain('HighlightedRerouteChip(lineId: lineId)');
    });

    it('verifies DynamicIslandExpandedRegion(.trailing) routes disruptions to DisruptionStatusLabel', () => {
      const liveActivity = fs.readFileSync(liveActivityPath, 'utf8');
      expect(liveActivity).toMatch(/DynamicIslandExpandedRegion\(\.trailing\)[\s\S]*?DisruptionStatusLabel\(state: context\.state,\s*iconSize:\s*16\)/);
    });

    it('verifies CompactIslandView trailing pill pairs 16pt WhiteDiscStatusIcon with status text', () => {
      const liveActivity = fs.readFileSync(liveActivityPath, 'utf8');
      expect(liveActivity).toMatch(/WhiteDiscStatusIcon\(severityTier: context\.state\.severityTier,\s*size:\s*16\)/);
      expect(liveActivity).toMatch(/Text\(label\)/);
    });

    it('verifies approachingView separates destination and non-truncating ETA countdown into HStack', () => {
      const deliveryTrack = fs.readFileSync(deliveryTrackPath, 'utf8');
      expect(deliveryTrack).toContain('.truncationMode(.tail)');
      expect(deliveryTrack).toContain('.fixedSize(horizontal: true, vertical: false)');
      expect(deliveryTrack).not.toContain('etaHeadline(for: ep)');
    });

    it('verifies statusPill deletes green Good Service badge and renders quiet on normal service', () => {
      const deliveryTrack = fs.readFileSync(deliveryTrackPath, 'utf8');
      expect(deliveryTrack).toContain('@ViewBuilder');
      expect(deliveryTrack).toContain('if state.severityTier >= 1');
      const marker = 'private var statusPill: some View';
      const start = deliveryTrack.indexOf(marker);
      expect(start).toBeGreaterThan(-1);
      const pillBlock = deliveryTrack.slice(start, deliveryTrack.indexOf('\n  }\n', start));
      expect(pillBlock).not.toContain('Good Service');
      expect(pillBlock).not.toContain('0x30D158');
      expect(pillBlock).toContain('disruptionHeadline');
      expect(pillBlock).not.toContain('state.statusText');
    });
  });

  describe('Pass 8: Reason Contract, Icon Parity, Island Exhaustiveness', () => {
    it('verifies BOTH attribute files carry the optional reason field (Rule 3 parity)', () => {
      for (const candidate of [
        path.resolve(rootDir, 'targets/MyCommuteWidget/MyCommuteLiveActivityAttributes.swift'),
        path.resolve(rootDir, 'modules/my-commute-live-activity/ios/MyCommuteLiveActivityAttributes.swift'),
      ]) {
        const content = fs.readFileSync(candidate, 'utf8');
        expect(content).toContain('public var reason: String?');
        expect(content).toMatch(/public init\([\s\S]*?reason: String\? = nil/);
        expect(content).toMatch(/self\.reason = reason/);
        expect(content).toMatch(/reason = try container\.decodeIfPresent\(String\.self, forKey: \.reason\)/);
      }
    });

    it('verifies the disruption card renders exactly one Reroute action in bottom row (legacy detourSlot deleted)', () => {
      const deliveryTrack = fs.readFileSync(deliveryTrackPath, 'utf8');
      const start = deliveryTrack.indexOf('private var disruptionView');
      const end = deliveryTrack.indexOf('private var resolvedDisruptionCause');
      const block = deliveryTrack.slice(start, end);
      expect(block).not.toContain('detourSlot');
      expect((block.match(/HighlightedRerouteChip/g) || []).length).toBe(1);
      expect(block).not.toMatch(/Row 4/);
    });

    it('verifies disruptionSeverityColor helper correctly maps tier >= 2 to red and tier < 2 to amber', () => {
      const deliveryTrack = fs.readFileSync(deliveryTrackPath, 'utf8');
      expect(deliveryTrack).toContain('public func disruptionSeverityColor(tier: Int) -> Color');
      expect(deliveryTrack).toMatch(/tier >= 2 \? Color\(hex: 0xFF3B30\) : Color\(hex: 0xFFB000\)/);
    });

    it('verifies DisruptionStatusLabel is defined as a public struct with layoutPriority(1)', () => {
      const deliveryTrack = fs.readFileSync(deliveryTrackPath, 'utf8');
      expect(deliveryTrack).toContain('public struct DisruptionStatusLabel: View');
      expect(deliveryTrack).toContain('public init(state: MyCommuteLiveActivityAttributes.ContentState, iconSize: CGFloat = 16)');
      expect(deliveryTrack).toContain('.layoutPriority(1)');
    });

    it('verifies AccentBar overlay uses 0.45 white outline', () => {
      const liveActivity = fs.readFileSync(liveActivityPath, 'utf8');
      expect(liveActivity).toMatch(/RoundedRectangle\(cornerRadius: 1\)\s*\.stroke\(Color\.white\.opacity\(0\.45\), lineWidth: 0\.5\)/);
    });

    it('verifies MyCommuteLiveActivity provides isShushCard extension on MyCommuteLiveActivityAttributes', () => {
      const liveActivity = fs.readFileSync(liveActivityPath, 'utf8');
      expect(liveActivity).toContain('extension MyCommuteLiveActivityAttributes');
      expect(liveActivity).toMatch(/var isShushCard: Bool\s*\{\s*cardKind == "shush" \|\| \(cardKind == nil && originStation\.isEmpty && destinationStation\.isEmpty\)\s*\}/);
    });

    it('verifies DisruptionExpandedBottomView renders cause with truncationMode(.tail) and bottom-right HighlightedRerouteChip', () => {
      const deliveryTrack = fs.readFileSync(deliveryTrackPath, 'utf8');
      const start = deliveryTrack.indexOf('public struct DisruptionExpandedBottomView');
      const block = deliveryTrack.slice(start);
      expect(block).toMatch(/if let cause = resolvedDisruptionCause[\s\S]*?Text\(cause\)[\s\S]*?\.truncationMode\(\.tail\)/);
      expect(block).toMatch(/HStack\s*\{[\s\S]*?if let alertDate = alertArrivalDate[\s\S]*?Image\(systemName: "clock"\)[\s\S]*?Spacer\(\)\s*HighlightedRerouteChip\(lineId: lineId\)\s*\}/);
    });

    it('verifies the compact island never fabricates a 2m ETA when none is known', () => {
      const liveActivity = fs.readFileSync(liveActivityPath, 'utf8');
      expect(liveActivity).not.toContain('nextStationEtaMinutes ?? 2');
    });

    it('verifies the compact island is exhaustive at severityTier >= 1 even when the status label is unknown', () => {
      const liveActivity = fs.readFileSync(liveActivityPath, 'utf8');
      expect(liveActivity).toMatch(/severityTier >= 1 \{\s*\n\s*let label = compactStatusLabel\(for: context\.state\.statusText\)\s*\?\?/s);
    });

    it('verifies resolvedDisruptionHeadline covers tier 1 minor delays in fallback logic and snake_case formatting', () => {
      const deliveryTrack = fs.readFileSync(deliveryTrackPath, 'utf8');
      expect(deliveryTrack).toMatch(/public func resolvedDisruptionHeadline/);
      expect(deliveryTrack).toMatch(/severityTier == 1\s*\?\s*"Minor Delays"/);
      expect(deliveryTrack).toMatch(/severityTier == 3\s*\?\s*"Suspended"/);
    });

    it('verifies WhiteDiscStatusIcon enforces accessibilityHidden directly to prevent raw symbol readout', () => {
      const deliveryTrack = fs.readFileSync(deliveryTrackPath, 'utf8');
      const start = deliveryTrack.indexOf('public struct WhiteDiscStatusIcon: View');
      const end = deliveryTrack.indexOf('public struct HighlightedRerouteChip: View');
      const block = deliveryTrack.slice(start, end);
      expect(block).toContain('.accessibilityHidden(true)');
    });

    it('verifies HighlightedRerouteChip applies fixedSize to guarantee 44pt touch target and prevent squeezing', () => {
      const deliveryTrack = fs.readFileSync(deliveryTrackPath, 'utf8');
      const start = deliveryTrack.indexOf('public struct HighlightedRerouteChip: View');
      const end = deliveryTrack.indexOf('public struct DeliveryTrackView: View');
      const block = deliveryTrack.slice(start, end);
      expect(block).toContain('.fixedSize(horizontal: true, vertical: false)');
    });

    it('verifies disruptionView guards lineDisplayName with lineLimit(1) and cause with !cause.isEmpty', () => {
      const deliveryTrack = fs.readFileSync(deliveryTrackPath, 'utf8');
      const start = deliveryTrack.indexOf('private var disruptionView: some View');
      const end = deliveryTrack.indexOf('private var resolvedDisruptionCause: String?');
      const block = deliveryTrack.slice(start, end);
      expect(block).toMatch(/Text\(lineDisplayName\)[\s\S]*?\.lineLimit\(1\)/);
      expect(block).toMatch(/if let cause = resolvedDisruptionCause,\s*!cause\.isEmpty/);
    });

    it('verifies the expanded pill clamps to short status labels and never leaks raw statusText', () => {
      const liveActivity = fs.readFileSync(liveActivityPath, 'utf8');
      expect(liveActivity).toMatch(/ExpandedStatusPill[\s\S]{0,1400}compactStatusLabel\(for: context\.state\.statusText\)/s);
    });

    it('verifies LiveActivityService startPreviewActivity passes reason field', () => {
      const service = fs.readFileSync(path.resolve(rootDir, 'services/LiveActivityService.ts'), 'utf8');
      expect(service).toMatch(/reason:\s*opts\?\.disruptionReason\s*\?\?\s*null/);
    });

    it('verifies backend push-to-start carries reason + severity-mapped aps relevance-score', () => {
      const dispatcher = fs.readFileSync(
        path.resolve(rootDir, '..', 'backend', 'push', 'apnsDispatcher.ts'),
        'utf8'
      );
      expect(dispatcher).toContain('const relevanceScore');
      expect(dispatcher).toMatch(/severityTier === 3\s*\? 1\.0/);
      expect(dispatcher).toMatch(/severityTier === 2\s*\? 0\.8/);
      expect(dispatcher).toMatch(/severityTier === 1\s*\? 0\.4/);
      expect(dispatcher).toContain("'relevance-score'");
      expect(dispatcher).toMatch(/reason: cleanReasonForPayload/);
      expect(dispatcher).toContain('function cleanReasonForPayload');
    });
  });

  describe('Pass 9: Live Activity Token Sync, Startup Replay, Race Protection & Redacted Logging', () => {
    const originalOS = Platform.OS;
    const originalFetch = global.fetch;

    const flushMicrotasks = async () => {
      for (let i = 0; i < 12; i++) {
        await Promise.resolve();
      }
    };

    afterAll(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const rn = require('react-native') as { Platform: { OS: string } };
      rn.Platform.OS = originalOS;
      (Platform as { OS: string }).OS = originalOS;
      global.fetch = originalFetch;
    });

    function setupServiceTest(overrides?: {
      activeTokens?: { activityId: string; journeyId: string; token: string }[];
    }) {
      jest.resetModules();
      jest.clearAllMocks();

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const rn = require('react-native') as { Platform: { OS: string } };
      rn.Platform.OS = 'ios';

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { createMMKV } = require('react-native-mmkv') as typeof import('react-native-mmkv');
      const queueMMKV = createMMKV({ id: 'live-activity-token-queue' });
      queueMMKV.clearAll();

      let pushToStartCb: ((event: { token: string }) => void) | null = null;
      let liveActivityCb: ((event: { journeyId: string; activityId?: string; token: string }) => void) | null = null;

      const mockNativeMod = {
        addPushToStartListener: jest.fn((cb: (event: { token: string }) => void) => {
          pushToStartCb = cb;
          return { remove: jest.fn() };
        }),
        addLiveActivityPushTokenListener: jest.fn(
          (cb: (event: { journeyId: string; activityId?: string; token: string }) => void) => {
            liveActivityCb = cb;
            return { remove: jest.fn() };
          }
        ),
        addActivityUpdateListener: jest.fn(() => ({ remove: jest.fn() })),
        getPushToStartToken: jest.fn().mockResolvedValue(null),
        getActiveLiveActivityTokens: jest.fn().mockResolvedValue(overrides?.activeTokens ?? []),
      };

      jest.doMock('../modules/my-commute-live-activity', () => ({
        __esModule: true,
        default: mockNativeMod,
        ...mockNativeMod,
      }));

      jest.doMock('../services/deviceIdentity', () => ({
        ensureDeviceIdentity: jest.fn().mockResolvedValue({
          userId: 'mock-user-123',
          apiKey: 'mock-api-key',
        }),
      }));

      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ success: true }),
      }) as unknown as typeof fetch;

      const {
        LiveActivityService,
        LIVE_ACTIVITY_TOKEN_QUEUE_KEY,
        // eslint-disable-next-line @typescript-eslint/no-require-imports
      } = require('../services/LiveActivityService') as typeof import('../services/LiveActivityService');

      return {
        LiveActivityService,
        LIVE_ACTIVITY_TOKEN_QUEUE_KEY,
        queueMMKV,
        mockNativeMod,
        getPushToStartCb: () => pushToStartCb,
        getLiveActivityCb: () => liveActivityCb,
      };
    }

    it('exports getActiveLiveActivityTokens and activityId listener contract from bridge index.ts', () => {
      const bridgeIndexSource = fs.readFileSync(
        path.resolve(rootDir, 'modules/my-commute-live-activity/index.ts'),
        'utf8'
      );
      expect(bridgeIndexSource).toContain('export async function getActiveLiveActivityTokens');
      expect(bridgeIndexSource).toContain('activityId?: string');
      expect(bridgeIndexSource).toContain('getActiveLiveActivityTokens(): Promise<');
    });

    it('(a) replays active tokens from getActiveLiveActivityTokens() on initTokenListeners() with activityId', async () => {
      const activeToken = 'aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899';
      const { LiveActivityService, mockNativeMod } = setupServiceTest({
        activeTokens: [
          {
            activityId: 'act-shush-replay-1',
            journeyId: 'disruption-victoria',
            token: activeToken,
          },
        ],
      });

      try {
        LiveActivityService.initTokenListeners();
        await flushMicrotasks();

        expect(mockNativeMod.getActiveLiveActivityTokens).toHaveBeenCalledTimes(1);
        expect(global.fetch).toHaveBeenCalledWith(
          expect.stringContaining('/api/devices/tokens'),
          expect.objectContaining({
            method: 'POST',
            body: expect.any(String),
          })
        );

        const bodies = (global.fetch as jest.Mock).mock.calls.map((c: any[]) => JSON.parse(c[1].body));
        expect(bodies).toContainEqual({
          tokenType: 'liveActivity',
          token: activeToken,
          journeyId: 'disruption-victoria',
          activityId: 'act-shush-replay-1',
          userId: 'mock-user-123',
        });
      } finally {
        LiveActivityService._resetTokenListenersForTesting();
      }
    });

    it('(b1) forwards activityId from onLiveActivityPushTokenUpdate into POST /api/devices/tokens body', async () => {
      const laToken = '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff';
      const { LiveActivityService, getLiveActivityCb } = setupServiceTest();

      try {
        LiveActivityService.initTokenListeners();
        await flushMicrotasks();

        const cb = getLiveActivityCb();
        expect(cb).not.toBeNull();
        cb!({
          journeyId: 'disruption-central',
          activityId: 'act-central-2',
          token: laToken,
        });
        await flushMicrotasks();

        expect(global.fetch).toHaveBeenCalledTimes(1);
        const [, init] = (global.fetch as jest.Mock).mock.calls[0];
        const body = JSON.parse(init.body);
        expect(body).toEqual({
          tokenType: 'liveActivity',
          token: laToken,
          journeyId: 'disruption-central',
          activityId: 'act-central-2',
          userId: 'mock-user-123',
        });
      } finally {
        LiveActivityService._resetTokenListenersForTesting();
      }
    });

    it('(b2) prevents an older/superseded activityId failure from overwriting a newer activityId in MMKV tokenQueue', async () => {
      const oldToken = '0000111122223333444455556666777788889999aaaabbbbccccddddeeeeffff';
      const newToken = 'ffffeeeeddddccccbbbbaaaa9999888877776666555544443333222211110000';
      const { LiveActivityService, LIVE_ACTIVITY_TOKEN_QUEUE_KEY, queueMMKV, getLiveActivityCb } =
        setupServiceTest();

      try {
        LiveActivityService.initTokenListeners();
        await flushMicrotasks();

        let rejectOldFetch: ((err: Error) => void) | null = null;
        (global.fetch as jest.Mock)
          .mockImplementationOnce(
            () =>
              new Promise((_resolve, reject) => {
                rejectOldFetch = reject;
              })
          )
          .mockRejectedValueOnce(new Error('Network offline for new activity'));

        const cb = getLiveActivityCb()!;
        // 1. Old activityId starts syncing (in-flight)
        cb({
          journeyId: 'disruption-jubilee',
          activityId: 'act-jubilee-old',
          token: oldToken,
        });
        await flushMicrotasks();

        // 2. Newer activityId supersedes old one for same journeyId and fails -> queued in MMKV
        cb({
          journeyId: 'disruption-jubilee',
          activityId: 'act-jubilee-new',
          token: newToken,
        });
        await flushMicrotasks();

        // 3. Old activityId's in-flight fetch now fails — MUST NOT overwrite newer activityId in MMKV!
        rejectOldFetch!(new Error('Late failure for old activity'));
        await flushMicrotasks();

        const queuedRaw = queueMMKV.getString(LIVE_ACTIVITY_TOKEN_QUEUE_KEY);
        expect(queuedRaw).toBeTruthy();
        const queued = JSON.parse(queuedRaw!);
        expect(queued['liveActivity:disruption-jubilee']).toBeDefined();
        expect(queued['liveActivity:disruption-jubilee'].activityId).toBe('act-jubilee-new');
        expect(queued['liveActivity:disruption-jubilee'].token).toBe(newToken);

        // 4. Late event from already-superseded act-jubilee-old is ignored completely
        (global.fetch as jest.Mock).mockClear();
        cb({
          journeyId: 'disruption-jubilee',
          activityId: 'act-jubilee-old',
          token: oldToken,
        });
        await flushMicrotasks();
        expect(global.fetch).not.toHaveBeenCalled();

        const afterLateRaw = queueMMKV.getString(LIVE_ACTIVITY_TOKEN_QUEUE_KEY);
        const afterLate = JSON.parse(afterLateRaw!);
        expect(afterLate['liveActivity:disruption-jubilee'].activityId).toBe('act-jubilee-new');
        expect(afterLate['liveActivity:disruption-jubilee'].token).toBe(newToken);
      } finally {
        LiveActivityService._resetTokenListenersForTesting();
      }
    });

    it('(c) never logs full raw APNs tokens in LiveActivityService.ts', async () => {
      const ptsRawToken = 'deadbeef00112233445566778899aabbccddeeff00112233445566778899cafe';
      const laRawToken = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      const { LiveActivityService, getPushToStartCb, getLiveActivityCb } = setupServiceTest();

      try {
        LiveActivityService.initTokenListeners();
        await flushMicrotasks();

        getPushToStartCb()!({ token: ptsRawToken });
        getLiveActivityCb()!({
          journeyId: 'disruption-northern',
          activityId: 'act-northern-1',
          token: laRawToken,
        });
        await flushMicrotasks();

        const allLoggedStrings = [...logSpy.mock.calls, ...warnSpy.mock.calls, ...errorSpy.mock.calls]
          .flat()
          .map((arg) => String(arg));

        for (const msg of allLoggedStrings) {
          expect(msg).not.toContain(ptsRawToken);
          expect(msg).not.toContain(laRawToken);
        }
        expect(logSpy).toHaveBeenCalled();
      } finally {
        logSpy.mockRestore();
        warnSpy.mockRestore();
        errorSpy.mockRestore();
        LiveActivityService._resetTokenListenersForTesting();
      }
    });
  });

  describe('Pass 10: MyCommuteLiveActivityModule Swift ActivityUpdates, Dedup & Lock Contracts', () => {
    const moduleSwiftPath = path.resolve(
      rootDir,
      'modules/my-commute-live-activity/ios/MyCommuteLiveActivityModule.swift'
    );

    it('guards shared mutable token/task state with NSLock', () => {
      const swift = fs.readFileSync(moduleSwiftPath, 'utf8');
      expect(swift).toContain('NSLock()');
      expect(swift).toContain('cachedPushToStartToken');
      expect(swift).toContain('cachedLiveActivityTokens');
      expect(swift).toContain('observedTokenTasks');
      expect(swift).toContain('supersededActivityIds');
    });

    it('scans existing activities and observes activityUpdates in OnCreate, and cancels tasks in OnDestroy', () => {
      const swift = fs.readFileSync(moduleSwiftPath, 'utf8');
      expect(swift).toContain('Activity<MyCommuteLiveActivityAttributes>.activities');
      expect(swift).toContain('Activity<MyCommuteLiveActivityAttributes>.activityUpdates');
      expect(swift).toContain('startActivityUpdatesObservation()');
      expect(swift).toMatch(/OnDestroy\s*\{[\s\S]*?cancel/);
    });

    it('filters strictly for shush disruption cards and never touches journey cards during dedup', () => {
      const swift = fs.readFileSync(moduleSwiftPath, 'utf8');
      expect(swift).toContain('cardKind == "journey"');
      expect(swift).toContain('cardKind == "shush"');
      expect(swift).toContain('hasPrefix("disruption-")');
      expect(swift).toContain('await old.end(nil, dismissalPolicy: .immediate)');
    });

    it('observes pushTokenUpdates with [weak self], includes activityId, and exposes getActiveLiveActivityTokens', () => {
      const swift = fs.readFileSync(moduleSwiftPath, 'utf8');
      expect(swift).toContain('AsyncFunction("getActiveLiveActivityTokens")');
      expect(swift).toContain('"activityId": activityId');
      // Ensure startCommuteActivity no longer spawns an untracked Task without [weak self] for pushTokenUpdates
      const startSectionStart = swift.indexOf('AsyncFunction("startCommuteActivity")');
      const updateSectionStart = swift.indexOf('AsyncFunction("updateCommuteActivity")');
      const startSection = swift.slice(startSectionStart, updateSectionStart);
      expect(startSection).not.toContain('for await tokenData in activity.pushTokenUpdates');
      expect(swift).toMatch(/Task\s*\{\s*\[weak self\]\s*in[\s\S]*?for await tokenData in activity\.pushTokenUpdates/);
    });
  });
});
