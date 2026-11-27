import fs from 'fs';
import path from 'path';

// Gate for the ambient pill's entry motion. The previous spring config
// (duration 1150, dampingRatio 0.92) covered most of the drop in the first
// quarter of its duration and then crawled, which read as a sudden plunge.
// The entry drop must now be driven by a timing curve that spreads motion
// across the whole duration.

const springsPath = path.resolve(
  __dirname,
  '../components/DynamicIslandBanner/conf/springs.ts',
);
const timelinePath = path.resolve(
  __dirname,
  '../components/DynamicIslandBanner/hooks/use-notification-timeline.ts',
);

/** Solves a CSS-style cubic-bezier(x1, y1, x2, y2) for y at a given x. */
function cubicBezierY(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x: number,
): number {
  const bezierX = (t: number) =>
    3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t;
  const bezierY = (t: number) =>
    3 * (1 - t) * (1 - t) * t * y1 + 3 * (1 - t) * t * t * y2 + t * t * t;

  let low = 0;
  let high = 1;
  for (let i = 0; i < 60; i += 1) {
    const mid = (low + high) / 2;
    if (bezierX(mid) < x) {
      low = mid;
    } else {
      high = mid;
    }
  }
  return bezierY((low + high) / 2);
}

function readDropCurve(): { duration: number; curve: number[] } {
  const source = fs.readFileSync(springsPath, 'utf8');

  const curveMatch = source.match(
    /DROP_CURVE(?:\s*:\s*\[[^\]]*\])?\s*=\s*\[([^\]]+)\]/,
  );
  expect(curveMatch).not.toBeNull();
  const curve = curveMatch![1]
    .split(',')
    .map((value) => Number(value.trim()));
  expect(curve).toHaveLength(4);

  const durationMatch = source.match(/DROP_DURATION_MS\s*=\s*(\d+)/);
  expect(durationMatch).not.toBeNull();
  const duration = Number(durationMatch![1]);

  return { duration, curve };
}

describe('Notification entry drop glides instead of plunging', () => {
  it('drives the entry drop with a timing curve instead of a front-loaded spring', () => {
    const timeline = fs.readFileSync(timelinePath, 'utf8');
    expect(timeline).toMatch(
      /drop\.value\s*=\s*withTiming\(1,\s*\{[\s\S]{0,200}?duration:\s*DROP_DURATION_MS[\s\S]{0,200}?easing:\s*Easing\.bezier\(\.\.\.DROP_CURVE\)/,
    );
    expect(timeline).not.toMatch(/drop\.value\s*=\s*withSpring\(1,/);
    expect(timeline).not.toContain('DROP_SPRING');
  });

  it('keeps the spring config module free of reanimated value imports', () => {
    const springs = fs.readFileSync(springsPath, 'utf8');
    expect(springs).not.toMatch(/import\s*\{[^}]*\bEasing\b/);
    expect(springs).not.toContain('Easing.bezier');
  });

  it('uses a cubic curve that is slow at the start and steady through the middle', () => {
    const { curve } = readDropCurve();
    const [x1, y1, x2, y2] = curve;

    // No plunge: less than 30% of the distance in the first quarter of the time.
    expect(cubicBezierY(x1, y1, x2, y2, 0.25)).toBeLessThan(0.3);
    // Steady glide: roughly half the distance by the midpoint.
    const halfway = cubicBezierY(x1, y1, x2, y2, 0.5);
    expect(halfway).toBeGreaterThan(0.35);
    expect(halfway).toBeLessThan(0.75);
    // Settles onto the target through the tail instead of stopping early.
    expect(cubicBezierY(x1, y1, x2, y2, 0.9)).toBeGreaterThan(0.85);
    expect(cubicBezierY(x1, y1, x2, y2, 0.99)).toBeGreaterThan(0.97);
  });

  it('keeps the entry duration in the established choreography band', () => {
    const { duration } = readDropCurve();
    expect(duration).toBeGreaterThanOrEqual(600);
    expect(duration).toBeLessThanOrEqual(1150);
  });

  it('moves monotonically forward so the droplet never jumps backwards', () => {
    const { curve } = readDropCurve();
    const [x1, y1, x2, y2] = curve;
    let previous = 0;
    for (let step = 1; step <= 20; step += 1) {
      const value = cubicBezierY(x1, y1, x2, y2, step / 20);
      expect(value).toBeGreaterThanOrEqual(previous);
      previous = value;
    }
  });
});
