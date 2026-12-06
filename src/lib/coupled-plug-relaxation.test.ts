import { expect, it } from 'vitest';
import { calculateBalancedPlug, type PlugInputs } from './cement-plug-calculations';
import { buildCoupledPlugInput, simulateCoupledPlug } from './coupled-plug-relaxation';

const fluid = (name: string, density: number, pv: number, yp: number, gel10sec: number, gel10min: number) =>
  ({ name, density, rheology: { pv, yp }, gel10sec, gel10min });
const example: PlugInputs = {
  well: {
    wellDepthMD: 3000, holeDiameter: 215.9, casingShoe: 2000, casingID: 150.4, pipeOD: 89, pipeID: 75.9, cavernCoeff: 1,
    trajectory: [{ md: 0, tvd: 0, zenith: 0, azimuth: 0 }, { md: 2200, tvd: 1600, zenith: 80, azimuth: 0 }, { md: 3000, tvd: 1739, zenith: 80, azimuth: 0 }],
  },
  plug: { topMD: 2600, bottomMD: 2650 },
  cement: fluid('Цемент', 1.85, 50, 10, 5, 20),
  spacer: fluid('Буфер', 1.1, 5, 2, 1, 1),
  wellFluid: fluid('Буровой', 1.2, 15, 5, 2, 3),
  viscousPadFluid: fluid('Пачка', 1.5, 50, 5, 4, 8),
  useViscousPad: true, spacerVolumeAboveM3: 0.3, spacerVolumeBelowM3: 0.45,
  safetyMarginM: 30, thickeningTimeMin: 180, pullOutAbovePlugM: 50, washType: 'direct', washCycles: 2, tripSpeedMs: 0.3,
  pumpRateCementLs: 5, pumpRateSpacerLs: 5, pumpRateDisplacementLs: 8, pumpRateWashLs: 10,
};
const prepare = (input: PlugInputs) => buildCoupledPlugInput(input, calculateBalancedPlug(input));
const simulate = (input: PlugInputs, minutes = 30) => simulateCoupledPlug(prepare(input), minutes, 180);

it('conserves each actual slug volume and keeps the local cross-section filled', () => {
  const output = simulate(example);
  expect(output.timeMin).toBeCloseTo(30);
  expect(output.boundaryTouched).toBe(false);
  expect(output.truncated).toBe(false);
  expect(output.volumes.find(f => f.id === 'pad')?.initialM3).toBeCloseTo(0.45, 10);
  expect(output.volumes.find(f => f.id === 'spacer')?.initialM3).toBeCloseTo(0.30, 10);
  for (const fluid of output.volumes) expect(fluid.finalM3).toBeCloseTo(fluid.initialM3, 10);
  for (const cell of output.cells) {
    expect(Math.min(...cell.fractions)).toBeGreaterThan(-1e-10);
    expect(cell.fractions.reduce((total, f) => total + f, 0)).toBeCloseTo(1, 10);
  }
});

it('represents profile changes from changing pill volume, PV or gel strength', () => {
  const reference = simulate(example);
  const larger = simulate({ ...example, spacerVolumeBelowM3: 0.9 });
  const strong = simulate({ ...example, viscousPadFluid: { ...example.viscousPadFluid!, gel10sec: 80, gel10min: 90 } });
  const moreViscous = simulate({ ...example, viscousPadFluid: { ...example.viscousPadFluid!, rheology: { pv: 2000, yp: 5 } } });
  expect(larger.volumes.find(f => f.id === 'pad')?.initialM3).toBeCloseTo(0.9, 10);
  expect(larger.coveredM).not.toBeCloseTo(reference.coveredM, 2);
  expect(strong.coveredM).toBeGreaterThan(reference.coveredM);
  expect(moreViscous.cells.map(c => c.fractions)).not.toEqual(reference.cells.map(c => c.fractions));
});

it('permits exchange at both ends of a horizontal slug and maintains symmetry', () => {
  const input = {
    ...example, useViscousPad: false, spacerVolumeAboveM3: 0,
    well: { ...example.well, trajectory: example.well.trajectory.map(p => ({ ...p, zenith: 90, tvd: 0 })) },
  };
  const output = simulateCoupledPlug(prepare(input), 10, 180);
  expect(output.cementExtent!.topMD).toBeLessThan(input.plug.topMD - 0.1);
  expect(output.cementExtent!.bottomMD).toBeGreaterThan(input.plug.bottomMD + 0.1);
  expect((output.cementExtent!.topMD + output.cementExtent!.bottomMD) / 2).toBeCloseTo(2625, 6);
});

it('uses a solid support as the lower boundary and validates survey coverage and time', () => {
  const grid = prepare({ ...example, useViscousPad: false, support: 'mechanical' });
  expect(grid.bottomMD).toBe(example.plug.bottomMD);
  expect(grid.bottomIsArtificial).toBe(false);
  expect(() => simulateCoupledPlug(grid, 0)).toThrow('до 180');
  expect(() => prepare({ ...example, well: { ...example.well, trajectory: [] } })).toThrow(/замеры/);
  expect(() => prepare({ ...example, support: 'mechanical' })).toThrow(/опору на жидкость/);
});
