import { expect, it } from 'vitest';
import { circularFillHeight, plugSlumpScenario } from './plug-slump-scenario';

const base = { projectTopMD: 2600, placedTopMD: 2590, bottomMD: 2650, wellBottomMD: 2800, topReachM: 15, bottomReachM: 10 };

it('preserves volume, resolves independent tails, and intersects the core with the project', () => {
  const result = plugSlumpScenario(base);
  expect(result).toMatchObject({
    outerTopMD: 2575, innerTopMD: 2605, innerBottomMD: 2640, outerBottomMD: 2660,
    fullLengthM: 35, projectCoveredM: 35, projectCoveredPct: 70,
  });
  const equivalentFullLength = result.fullLengthM + (result.innerTopMD - result.outerTopMD) / 2
    + (result.outerBottomMD - result.innerBottomMD) / 2;
  expect(equivalentFullLength).toBe(base.bottomMD - base.placedTopMD);
});

it('supports zero or one tail and distinguishes full cross section from project coverage', () => {
  expect(plugSlumpScenario({ ...base, topReachM: 0, bottomReachM: 0 })).toMatchObject({ fullLengthM: 60, projectCoveredM: 50, projectCoveredPct: 100 });
  expect(plugSlumpScenario({ ...base, topReachM: 0 })).toMatchObject({ fullLengthM: 50, projectCoveredM: 40, projectCoveredPct: 80 });
});

it('reports zero length for touching tails and rejects overlap and well-boundary crossings', () => {
  expect(plugSlumpScenario({ ...base, topReachM: 30, bottomReachM: 30 }).fullLengthM).toBe(0);
  expect(() => plugSlumpScenario({ ...base, topReachM: 31, bottomReachM: 30 })).toThrow(/перекрываются/);
  expect(() => plugSlumpScenario({ ...base, wellBottomMD: 2655 })).toThrow(/пределы скважины/);
  expect(() => plugSlumpScenario({ ...base, topReachM: -1 })).toThrow(/от 0/);
});

it('converts an area fraction to the height at the low side of a circular bore', () => {
  for (const fraction of [0, 0.1, 0.25, 0.5, 0.8, 1]) {
    const y = 2 * circularFillHeight(fraction) - 1;
    const inverted = 0.5 + (Math.asin(y) + y * Math.sqrt(1 - y * y)) / Math.PI;
    expect(inverted).toBeCloseTo(fraction, 5);
  }
});
