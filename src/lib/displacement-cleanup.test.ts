import { expect, it } from 'vitest';
import { calculateVolumes } from './cementing-calculations';
import { getCementingExample } from './cementing-example';
import { compareDisplacementCleanup, intervalCleanup } from './displacement-cleanup';
import { buildDisplacementInput } from './displacement-2d-input';
import type { D2Fluid, D2Snapshot } from './displacement-2d';
import type { AnnularBalanceFrame } from './displacement-balance';

it('weights partial depth cells by volume, counts the narrow sector and uses only shoe inflow', () => {
  const snapshot = (t: number, mud: number[], sourceInM3: number[]): D2Snapshot => ({
    t, stage: 0,
    frac: Uint8Array.from([...mud, ...mud.map(value => 254 - value)]),
    balance: { sourceInM3, boundaryInM3: [20, 0] } as AnnularBalanceFrame,
  });
  const result = intervalCleanup({
    nZ: 2, nTheta: 4, full: true,
    zCenters: Float64Array.of(5, 15),
    thetaCenters: Float64Array.from([1, 3, 5, 7], n => n * Math.PI / 4),
    cellVolumesM3: Float64Array.of(3, 1, 1, 3, 6, 2, 2, 6),
    fluids: [{}, {}] as D2Fluid[],
    snapshots: [
      snapshot(0, Array(8).fill(254), [0, 0]),
      snapshot(10, [0, 127, 127, 0, 0, 254, 254, 0], [1, 2]),
      snapshot(15, [0, 254, 254, 0, 0, 254, 254, 0], [1, 2]),
    ],
    pumpEndSnap: 1,
  }, 5, 15, 6);
  expect(result.capacityM3).toBe(12);
  expect(result.points).toHaveLength(2);
  expect(result.points[0]).toMatchObject({ overallPct: 100, narrowPct: 100 });
  expect(result.points[1]).toMatchObject({ shoeM3: 3, intervalVolumes: 0.5 });
  expect(result.points[1].overallPct).toBeCloseTo(100 * 2.5 / 12);
  expect(result.points[1].narrowPct).toBeCloseTo(100 * 2.5 / 3);
});

it('compares three complete solver runs against one shoe schedule and interval capacity', () => {
  const example = getCementingExample();
  const wellData = { ...example.wellData, wellDepthMD: 260, casingDepthMD: 250, ckodDepth: 235, prevCasingDepth: 60, casingSections: [], annularStandoffPct: 50, standoffProfile: [] };
  const slurries = example.slurries.slice(0, 1).map(slurry => ({ ...slurry, topDepthMD: 70, bottomDepthMD: 250, flowRateSteps: [{ rateLps: 5, volumeM3: 1.5 }] }));
  const input = { ...example, wellData, slurries, volumes: calculateVolumes(wellData, slurries) };
  const shoeTotal = buildDisplacementInput(input).input.stages.reduce((total, stage) => total + stage.volumeM3, 0);
  const result = compareDisplacementCleanup(input, { topMD: 160, bottomMD: 250, standoffPct: 85, rotationRpm: 0, alternativeRpm: 10, fine: false });
  expect(result.cases.map(item => item.id)).toEqual(['base', 'standoff', 'rotation']);
  for (const variant of result.cases) {
    expect(variant.complete).toBe(true);
    expect(variant.points[0]).toMatchObject({ shoeM3: 0, overallPct: 100, narrowPct: 100 });
    const final = variant.points.at(-1)!;
    expect(final.shoeM3).toBeCloseTo(shoeTotal, 7);
    expect(final.intervalVolumes).toBeCloseTo(shoeTotal / result.capacityM3);
    expect(variant.points.every(point => point.narrowPct >= 0 && point.narrowPct <= 100)).toBe(true);
  }
  expect(result.cases[1].points.at(-1)!.narrowPct).not.toBeCloseTo(result.cases[0].points.at(-1)!.narrowPct, 4);
}, 60000);
