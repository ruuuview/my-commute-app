// frontend/__tests__/widget-prism-glass-invariants.test.ts
// ==============================================================================
// Widget Gradient, White-Disc & Clear-Mode Invariants.
//
// Static guards for the Home Screen widget chassis:
//   1. CommutePremiumEntryView renders content only; no gradient or slab.
//   2. SeverityLevel keeps the single statusAccentColor source plus the
//      restored borderless gradientColors stops, and drops prism-only tokens.
//   3. The material budget is strictly 0 occurrences.
//   4. Background rendering is gated on widgetRenderingMode == .fullColor,
//      with an explicit iOS 16 fallback and a bare Color.clear Clear/Tinted mode.
//   5. StatusIcon keeps the white disc in .fullColor; AccentedIcon uses
//      statusAccentColor with widgetAccentedRenderingMode(.fullColor) on
//      iOS 18+, falling back to widgetAccentable().
//   6. Rule 11 geometry (1pt dividers), no minHeight: 44, no raw emoji.
//   7. Accessories stay clear while Home Screen carries a background.
//   8. fullColor locks .dark on content; Clear keeps the system scheme.
//   9. Default mode paints the borderless diagonal gradient, no rim or sheen.
//  10. Footers align to the 14pt left edge with 6pt bottom clearance.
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
  const whiteDiscIcon = slice('private struct WhiteDiscIcon: View', 'private struct AccentedIcon: View');
  const accentedIcon = slice('private struct AccentedIcon: View', 'struct DebugView: View');
  const container = slice(
    'struct ContainerBackgroundModifier: ViewModifier',
    'struct PrismTextContrastModifier'
  );
  const clearMode = slice(
    'private struct ClearModePrismBackground: View',
    'struct PrismTextContrastModifier'
  );
  const fullColor = slice(
    'private struct FullColorGradientBackground: View',
    'private struct ClearModePrismBackground: View'
  );
  const darkProxy = slice(
    'private struct FullColorDarkContentProxy',
    'private var containerSurface'
  );
  const footer = slice('struct WidgetFooterView: View', 'struct CommutePremiumEntryView: View');
  const smallPriority = slice('struct SmallPriorityView: View', 'struct LineRowView: View');
  const dashboard = slice('struct DashboardView: View', 'struct PriorityView: View');

  test('1. Home Screen content renders no slab and no gradient in the content tree', () => {
    expect(premium).not.toContain('gradientColors');
    expect(premium).not.toContain('LinearGradient');
  });

  test('2. SeverityLevel keeps statusAccentColor and restored gradientColors stops', () => {
    expect(severity).toContain('var statusAccentColor: Color');
    expect(severity).not.toContain('iconColor');
    expect(severity).toContain('#30D158');
    expect(severity).toContain('#FFB000');
    expect(severity).toContain('#FF3B30');

    expect(severity).toContain('var gradientColors: [Color]');
    for (const channel of [
      '13.0/255.0',
      '92.0/255.0',
      '46.0/255.0',
      '179.0/255.0',
      '98.0/255.0',
      '122.0/255.0',
      '14.0/255.0',
      '10.0/255.0',
      'Color.black',
    ]) {
      expect(severity).toContain(channel);
    }

    expect(severity).not.toContain('edgeBleedOpacity');
    expect(severity).not.toContain('rimPeakOpacity');
    expect(severity).not.toContain('rimLineWidth');
    expect(severity).toContain('return .primary');
    expect(severity).toContain('return .secondary');
    expect(severity).toContain('Color.primary.opacity(0.14)');
  });

  test('3. material budget is strictly zero occurrences', () => {
    const matches = source.match(/ultraThinMaterial/g) ?? [];
    expect(matches.length).toBe(0);
  });

  test('4. container background gates gradient on renderingMode and keeps iOS 16 fallback', () => {
    expect(container).toContain('@Environment(\\.widgetRenderingMode)');
    expect(container).toContain('if renderingMode == .fullColor');
    expect(container).toContain('FullColorGradientBackground(level: level)');
    expect(container).toContain('ClearModePrismBackground()');
    expect(container).toContain('Color.clear');
    expect(container).toContain('if isAccessory');
    expect(container).toContain('content.containerBackground(for: .widget)');
    expect(container).toContain('content.background(homeBackground)');
    expect(container).toContain('#available(iOS 17.0, *)');
    expect(clearMode).toContain('Color.clear');
    expect(clearMode).not.toContain('.strokeBorder(');
  });

  test('5. StatusIcon keeps white disc and accents only in Clear/Tinted modes', () => {
    expect(whiteDiscIcon).toContain('.fill(Color.white)');
    expect(whiteDiscIcon).toContain('level.statusAccentColor');
    expect(whiteDiscIcon).toContain('Color.black.opacity(0.14)');
    expect(accentedIcon).toContain('Color.primary.opacity(0.14)');
    expect(accentedIcon).toContain('.foregroundColor(level.statusAccentColor)');
    expect(accentedIcon).toContain('.widgetAccentedRenderingMode(.fullColor)');
    expect(accentedIcon).toMatch(
      /if #available\(iOS 18\.0, \*\)[\s\S]*?\.widgetAccentedRenderingMode\(\.fullColor\)[\s\S]*?\} else \{[\s\S]*?\.widgetAccentable\(\)/
    );
    expect(statusIcon).toContain('if renderingMode == .fullColor');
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

  test('9. Default mode renders a pure borderless diagonal gradient', () => {
    expect(fullColor).toContain('LinearGradient(');
    expect(fullColor).toContain('colors: level.gradientColors');
    expect(fullColor).toContain('startPoint: .topLeading');
    expect(fullColor).toContain('endPoint: .bottomTrailing');
    expect(fullColor).toContain('.environment(\\.colorScheme, .dark)');
    expect(fullColor).not.toContain('.strokeBorder(');
    expect(fullColor).not.toContain('Color.black.opacity(0.48)');
    expect(fullColor).not.toContain('Color.white.opacity(0.18)');
  });

  test('10. Footers align 14pt from edge with 6pt bottom clearance', () => {
    expect(footer).toContain('var horizontalPadding: CGFloat = 10');
    expect(footer).toContain('.padding(.horizontal, horizontalPadding)');
    expect(footer).toContain('.padding(.top, 2)');
    expect(footer).toContain('.padding(.bottom, 6)');
    expect(dashboard).toContain('WidgetFooterView(entry: entry, theme: theme, horizontalPadding: 10)');
    expect(smallPriority).toContain('WidgetFooterView(entry: entry, theme: theme, horizontalPadding: 14)');
  });
});
