// frontend/__tests__/widget-prism-glass-invariants.test.ts
// ==============================================================================
// Widget Prism Glass & White-Disc Invariants.
//
// Static guards for the Home Screen widget chassis:
//   1. No opaque Color.black slab survives in the Home Screen content.
//   2. SeverityLevel.statusAccentColor is the single traffic-light source.
//   3. The single-material budget stays at <= 1 occurrence.
//   4. Background rendering is gated on widgetRenderingMode == .fullColor,
//      with an explicit iOS 16 fallback and a Color.clear Clear/Tinted mode.
//   5. StatusIcon keeps the crisp white enamel disc; accent mode uses
//      .widgetAccentable() inside a translucent ring.
//   6. Rule 11 geometry (1pt dividers), no minHeight: 44, no raw emoji.
//   7. Default mode locks .dark only for .fullColor content, so the shared
//      .primary/.secondary tokens render white ink on smoked glass while
//      Clear/Tinted keeps the system scheme.
//   8. Reduce Transparency falls back to opaque #1C1C1E slate.
//   9. The Default surface keeps the diagonal specular sheen, severity corner
//      glow, and prism rim, and never reintroduces the #12141A scrim.
// ==============================================================================

import fs from 'fs';
import path from 'path';

describe('Widget Prism Glass & White-Disc Invariants', () => {
  const widgetPath = path.resolve(__dirname, '../targets/MyCommuteWidget/CommuteWidget.swift');
  const source = fs.readFileSync(widgetPath, 'utf8');

  const slice = (startMarker: string, endMarker: string) => {
    const start = source.indexOf(startMarker);
    const end = source.indexOf(endMarker, start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return source.slice(start, end);
  };

  const premium = slice('struct CommutePremiumEntryView: View', 'struct DashboardView: View');
  const severity = slice('enum SeverityLevel', 'struct TfLLine: Decodable');
  const statusIcon = slice('struct StatusIcon: View', 'struct DebugView: View');
  const container = slice(
    'struct ContainerBackgroundModifier: ViewModifier',
    'struct PrismTextContrastModifier'
  );
  const clearMode = slice(
    'private struct ClearModePrismBackground: View',
    'struct PrismTextContrastModifier'
  );
  const fullColor = slice(
    'private struct FullColorPrismBackground: View',
    'private struct ClearModePrismBackground: View'
  );
  const darkProxy = slice(
    'private struct FullColorDarkContentProxy',
    'private var containerSurface'
  );
  const smallPriority = slice('struct SmallPriorityView: View', 'struct LineRowView: View');
  const dashboard = slice('struct DashboardView: View', 'struct PriorityView: View');

  test('1. Home Screen content renders no opaque slab or legacy gradient', () => {
    expect(premium).not.toContain('gradientColors');
    expect(premium).not.toContain('LinearGradient');
    expect(source).not.toContain('gradientColors');
  });

  test('2. SeverityLevel.statusAccentColor is the single traffic-light source', () => {
    expect(severity).toContain('var statusAccentColor: Color');
    expect(severity).not.toContain('iconColor');
    expect(severity).not.toContain('Color.black');
    expect(severity).toContain('#30D158');
    expect(severity).toContain('#FFB000');
    expect(severity).toContain('#FF3B30');
    expect(severity).toContain('var edgeBleedOpacity: Double');
    expect(severity).toContain('var rimPeakOpacity: Double');
    expect(severity).toContain('var rimLineWidth: CGFloat');
    expect(severity).toContain('return 2.00');
    expect(severity).toContain('return 1.00');
    expect(severity).toContain('return .primary');
    expect(severity).toContain('return .secondary');
    expect(severity).toContain('Color.primary.opacity(0.14)');
  });

  test('3. single-material budget is at most one occurrence', () => {
    const matches = source.match(/ultraThinMaterial/g) ?? [];
    expect(matches.length).toBeLessThanOrEqual(1);
    expect(matches.length).toBe(1);
  });

  test('4. container background gates material on renderingMode and keeps iOS 16 symmetry', () => {
    expect(container).toContain('@Environment(\\.widgetRenderingMode)');
    expect(container).toContain('if renderingMode == .fullColor');
    expect(container).toContain('Color.clear');
    expect(container).toContain('ContainerRelativeShape()');
    expect(container).toContain('.strokeBorder(');
    expect(container).toContain('if isAccessory');
    expect(container).toContain('content.containerBackground(for: .widget)');
    expect(container).toContain('content.background(homeBackground)');
    expect(container).toContain('#available(iOS 17.0, *)');

    const materialIndex = container.indexOf('.ultraThinMaterial');
    const gateIndex = container.indexOf('if renderingMode == .fullColor');
    expect(materialIndex).toBeGreaterThan(gateIndex);
    expect(clearMode).toContain('Color.clear');
    expect(clearMode).not.toContain('.strokeBorder(');
  });

  test('5. StatusIcon preserves the white disc and accents only in Clear/Tinted modes', () => {
    expect(statusIcon).toContain('.fill(Color.white)');
    expect(statusIcon).toContain('level.statusAccentColor');
    expect(statusIcon).toContain('.widgetAccentable()');
    expect(smallPriority).toContain('.widgetAccentable()');
    expect(statusIcon).toContain('if renderingMode == .fullColor');
    expect(statusIcon).toContain('Color.black.opacity(0.14)');
    expect(statusIcon).toContain('Color.primary.opacity(0.14)');
  });

  test('6. Rule 11 geometry, canvas budget, and emoji ban stay intact', () => {
    expect(dashboard).toContain('.frame(width: 1)');
    expect(dashboard).toContain('.frame(height: 1)');
    expect(source).not.toContain('minHeight: 44');
    for (const emoji of ['⚠️', '🚆', '✓', '🚇', '❌']) {
      expect(source).not.toContain(emoji);
    }
  });

  test('7. Home Screen gets a container background while accessories stay clear', () => {
    const accessoryModifiers = premium.match(/isAccessory: true/g) ?? [];
    expect(accessoryModifiers.length).toBe(3);
    expect(premium).toContain('isAccessory: false');
  });

  test('8. fullColor locks a dark environment while Clear keeps the system scheme', () => {
    expect(darkProxy).toContain('private struct FullColorDarkContentProxy<Wrapped: View>: View');
    expect(darkProxy).toContain('@Environment(\\.widgetRenderingMode)');
    expect(darkProxy).toContain('if renderingMode == .fullColor');
    expect(darkProxy).toContain('wrapped.environment(\\.colorScheme, .dark)');
    expect(container).toContain('FullColorDarkContentProxy(wrapped: content)');
    expect(container).toContain('content.background(homeBackground).environment(\\.colorScheme, .dark)');
    expect(clearMode).not.toContain('environment(\\.colorScheme');
  });

  test('9. Reduce Transparency falls back to opaque slate', () => {
    expect(container).toContain('@Environment(\\.accessibilityReduceTransparency)');
    expect(container).toContain('if reduceTransparency');
    expect(container).toContain('Color(red: 28.0/255.0, green: 28.0/255.0, blue: 30.0/255.0)');
  });

  test('10. Smoked black glass stack: dark tint, diagonal sheen, severity glow, uniform status rim', () => {
    expect(fullColor).toContain('Color.black.opacity(0.48)');
    expect(fullColor).toContain('Color.white.opacity(0.18)');
    expect(fullColor).toContain('Color.white.opacity(0.05)');
    expect(fullColor).toContain('Color.clear');
    expect(fullColor).toContain('level.statusAccentColor.opacity(level.edgeBleedOpacity)');
    expect(fullColor).toContain('startPoint: .topLeading');
    expect(fullColor).toContain('endPoint: UnitPoint(x: 0.55, y: 0.55)');
    expect(fullColor).toMatch(
      /\.strokeBorder\(\s*level\.statusAccentColor\.opacity\(level\.rimPeakOpacity\),\s*lineWidth:\s*level\.rimLineWidth\s*\)/
    );
    expect(fullColor).not.toContain('Color.white.opacity(0.55)');
    expect(fullColor).not.toContain('18.0/255.0');
    expect(fullColor).not.toContain('opacity(0.68)');
  });
});
