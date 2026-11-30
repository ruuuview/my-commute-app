import fs from 'fs';
import path from 'path';

// Gate for the ambient pill's entry motion. The entry drop must now be driven
// by a spring (ENTER_DROP_SPRING) to match the organic exit feel, replacing
// the previous withTiming + cubic bezier driver.

const springsPath = path.resolve(
  __dirname,
  '../components/DynamicIslandBanner/conf/springs.ts',
);
const timelinePath = path.resolve(
  __dirname,
  '../components/DynamicIslandBanner/hooks/use-notification-timeline.ts',
);

describe('Notification entry drop uses spring instead of timing curve', () => {
  it('drives the entry drop with withSpring(1, ENTER_DROP_SPRING) preceded by cold-mount buffer', () => {
    const timeline = fs.readFileSync(timelinePath, 'utf8');
    expect(timeline).toMatch(
      /drop\.value\s*=\s*withDelay\(\s*ENTER_DROP_DELAY,\s*withSpring\(1,\s*ENTER_DROP_SPRING\)\s*\)/,
    );
  });

  it('does NOT use withTiming for the entry drop (except reduceMotion branch)', () => {
    const timeline = fs.readFileSync(timelinePath, 'utf8');

    // The reduceMotion branch (lines ~131-136) is allowed to use withTiming.
    // Strip it out, then assert no withTiming drives drop.value = ... (1, ...).
    const withoutReduceMotion = timeline.replace(
      /if\s*\(reduceMotion\)\s*\{[\s\S]*?return;\s*\}/,
      '',
    );
    expect(withoutReduceMotion).not.toMatch(
      /drop\.value\s*=\s*withTiming\(1,/,
    );
  });

  it('exports ENTER_DROP_SPRING from springs.ts with correct damping band', () => {
    const springs = fs.readFileSync(springsPath, 'utf8');
    expect(springs).toContain('ENTER_DROP_SPRING');

    const dampingMatch = springs.match(
      /ENTER_DROP_SPRING[\s\S]*?dampingRatio:\s*([\d.]+)/,
    );
    expect(dampingMatch).not.toBeNull();
    const dampingRatio = Number(dampingMatch![1]);
    expect(dampingRatio).toBeGreaterThanOrEqual(0.75);
    expect(dampingRatio).toBeLessThanOrEqual(0.85);
  });

  it('exports ENTER_DROP_SPRING with duration in the established band', () => {
    const springs = fs.readFileSync(springsPath, 'utf8');
    const durationMatch = springs.match(
      /ENTER_DROP_SPRING[\s\S]*?duration:\s*(\d+)/,
    );
    expect(durationMatch).not.toBeNull();
    const duration = Number(durationMatch![1]);
    expect(duration).toBeGreaterThanOrEqual(600);
    expect(duration).toBeLessThanOrEqual(900);
  });

  it('keeps the spring config module free of reanimated value imports', () => {
    const springs = fs.readFileSync(springsPath, 'utf8');
    expect(springs).not.toMatch(/import\s*\{[^}]*\bEasing\b/);
    expect(springs).not.toContain('Easing.bezier');
  });

  it('imports ENTER_DROP_SPRING in the timeline hook', () => {
    const timeline = fs.readFileSync(timelinePath, 'utf8');
    expect(timeline).toMatch(/import[\s\S]*?ENTER_DROP_SPRING[\s\S]*?from\s+['"]\.\.\/conf\/springs['"]/);
  });

  it('imports ENTER_DROP_DELAY in the timeline hook and exports it from notification.consts', () => {
    const timeline = fs.readFileSync(timelinePath, 'utf8');
    expect(timeline).toMatch(/import[\s\S]*?ENTER_DROP_DELAY[\s\S]*?from\s+['"]\.\.\/constants\/notification\.consts['"]/);
    const constsPath = path.resolve(__dirname, '../components/DynamicIslandBanner/constants/notification.consts.ts');
    const consts = fs.readFileSync(constsPath, 'utf8');
    expect(consts).toMatch(/ENTER_DROP_DELAY\s*=\s*60/);
    expect(consts).toMatch(/ENTER_TINT_DELAY\s*=\s*120/);
    expect(consts).toMatch(/ENTER_REVEAL_DELAY\s*=\s*320/);
    expect(consts).toMatch(/ENTER_EXPAND_DELAY\s*=\s*340/);
  });

  it('does not re-render content during entry animation with useAnimatedReaction', () => {
    const contentPath = path.resolve(
      __dirname,
      '../components/DynamicIslandBanner/components/dynamic-notifications/content.tsx',
    );
    const content = fs.readFileSync(contentPath, 'utf8');
    expect(content).not.toContain('useAnimatedReaction');
  });

  it('enables interaction in timeline hook completion callback when reveal finishes', () => {
    const timeline = fs.readFileSync(timelinePath, 'utf8');
    expect(timeline).toMatch(
      /reveal\.value\s*=\s*withDelay\(\s*ENTER_REVEAL_DELAY,\s*withTiming\(1,\s*\{\s*duration:\s*280\s*\},\s*\(finished\)?\s*=>\s*\{[\s\S]*?if\s*\(\s*finished\s*\)\s*runOnJS\(setInteractive\)\(true\);?/,
    );
  });

  it('enables interaction in reduceMotion branch completion callback', () => {
    const timeline = fs.readFileSync(timelinePath, 'utf8');
    expect(timeline).toMatch(
      /if\s*\(reduceMotion\)\s*\{[\s\S]*?reveal\.value\s*=\s*withTiming\(1,\s*\{\s*duration:\s*200\s*\},\s*\([^)]*\)\s*=>\s*\{[\s\S]*?if\s*\(\s*finished\s*\)\s*runOnJS\(setInteractive\)\(true\);?/,
    );
  });

  it('binds pointerEvents in content.tsx strictly to interactive && isVisible', () => {
    const contentPath = path.resolve(
      __dirname,
      '../components/DynamicIslandBanner/components/dynamic-notifications/content.tsx',
    );
    const content = fs.readFileSync(contentPath, 'utf8');
    expect(content).toMatch(/pointerEvents=\{interactive\s*&&\s*isVisible\s*\?\s*['"]auto['"]\s*:\s*['"]none['"]\}/);
  });

  it('resets interactivity to false on enter, exit, and settle in timeline hook', () => {
    const timeline = fs.readFileSync(timelinePath, 'utf8');
    const enterMatch = timeline.match(/const\s+enter\s*=\s*useCallback\([\s\S]*?setInteractive\(false\);/);
    expect(enterMatch).not.toBeNull();
    const exitMatch = timeline.match(/const\s+exit\s*=\s*useCallback\([\s\S]*?setInteractive\(false\);/);
    expect(exitMatch).not.toBeNull();
    const settleMatch = timeline.match(/const\s+settle\s*=\s*useCallback\([\s\S]*?setInteractive\(false\);/);
    expect(settleMatch).not.toBeNull();
  });

  it('cancels active animations on unmount in timeline hook', () => {
    const timeline = fs.readFileSync(timelinePath, 'utf8');
    expect(timeline).toMatch(/cancelAnimation\(drop\);/);
    expect(timeline).toMatch(/cancelAnimation\(expand\);/);
    expect(timeline).toMatch(/cancelAnimation\(reveal\);/);
    expect(timeline).toMatch(/cancelAnimation\(tint\);/);
  });
});
