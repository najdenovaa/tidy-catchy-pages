import { annularVolumeForInterval, calculatePressureProfile, type PressureProfileResult } from './cementing-calculations';
import type { CementingSnapshot } from './cementing-normalizers';

function beforeStop(result: PressureProfileResult) {
  let point: PressureProfileResult['points'][number] | undefined;
  for (let i = result.points.length - 1; i >= 0; i--) {
    if (result.points[i].time <= result.stopTime) {
      point = result.points[i];
      break;
    }
  }
  const cements = point?.transportColumns?.annulus.filter(portion => portion.fluidType === 'cement') ?? [];
  return { pressureMPa: point?.surfacePressure ?? null,
    topMD: cements.length ? cements.reduce((top, portion) => Math.min(top, portion.topMD), Infinity) : null };
}

export function calculateWashoutScenario(input: CementingSnapshot, well: CementingSnapshot['wellData'], baseline: PressureProfileResult,
  interval: { fromMD: number; toMD: number; diameterMm: number }) {
  const { fromMD, toMD, diameterMm } = interval;
  const contract = baseline.processContract;
  if (!contract?.canRun) throw new Error('Сначала выполните расчёт действующей программы.');
  if (![fromMD, toMD, diameterMm].every(Number.isFinite) || diameterMm <= well.holeDiameter
    || fromMD < well.prevCasingDepth || toMD > Math.min(well.casingDepthMD, well.wellDepthMD) || toMD <= fromMD) {
    throw new Error('Укажите участок открытого ствола до башмака и диаметр больше номинального.');
  }
  const retained = (well.cavernIntervals ?? []).flatMap(existing => {
    if (existing.toMD <= fromMD || existing.fromMD >= toMD) return [existing];
    return [
      ...(existing.fromMD < fromMD ? [{ ...existing, toMD: fromMD }] : []),
      ...(existing.toMD > toMD ? [{ ...existing, fromMD: toMD }] : []),
    ];
  });
  const cavernIntervals = [...retained, { ...interval, coeff: (diameterMm / well.holeDiameter) ** 2 }]
    .sort((a, b) => a.fromMD - b.fromMD);
  const fixedSteps = (fluidId: string) => contract.stages.filter(stage => stage.fluidId === fluidId)
    .map(stage => ({ rateLps: stage.rateLps, volumeM3: stage.volumeM3, volumeMode: 'manual' as const }));
  const slurries = input.slurries.map((fluid, index) => ({ ...fluid, flowRateSteps: fixedSteps(`cement:${index}`) }));
  const pressure = calculatePressureProfile({ ...well, cavernIntervals }, slurries, input.buffers,
    input.drillingFluid, input.displacementFluids, input.fractureGradient, contract.displacementTargetM3,
    input.flushTimeMin, input.flushVolumeM3, { fast: true });
  const volume = (intervals: typeof cavernIntervals | undefined) => annularVolumeForInterval(fromMD, toMD,
    well.holeDiameter, well.casingOD, well.prevCasingID, well.prevCasingDepth, well.cavernCoeff, intervals);
  return { pressure, baselineEnd: beforeStop(baseline), scenarioEnd: beforeStop(pressure), extraAnnularM3: volume(cavernIntervals) - volume(well.cavernIntervals) };
}
