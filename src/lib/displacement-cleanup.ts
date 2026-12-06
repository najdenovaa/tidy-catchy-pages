import { simulateDisplacement2D, type D2Input, type D2Result } from './displacement-2d';
import { buildDisplacementInput } from './displacement-2d-input';

export type CleanupInput = Parameters<typeof buildDisplacementInput>[0];
export interface CleanupSettings {
  topMD?: number;
  bottomMD?: number;
  standoffPct: number;
  alternativeRpm: number;
  rotationRpm: number;
  fine: boolean;
  maxTimeStepS?: number;
}

export interface CleanupPoint {
  timeS: number;
  shoeM3: number;
  intervalVolumes: number;
  overallPct: number;
  narrowPct: number;
}

const overlap = (a: number, b: number, c: number, d: number) => Math.max(0, Math.min(b, d) - Math.max(a, c));

export function intervalCleanup(
  result: Pick<D2Result, 'nZ' | 'nTheta' | 'full' | 'zCenters' | 'thetaCenters' | 'cellVolumesM3' | 'fluids' | 'snapshots' | 'pumpEndSnap'>,
  topMD: number,
  bottomMD: number,
  referenceM3?: number,
) {
  const { nZ, nTheta, zCenters, thetaCenters, cellVolumesM3 } = result;
  const dz = zCenters[1] - zCenters[0];
  const dTheta = (result.full ? 2 : 1) * Math.PI / nTheta;
  const cells = nZ * nTheta;
  const weights: { index: number; overall: number; narrow: number }[] = [];
  let capacityM3 = 0;
  let narrowM3 = 0;

  for (let row = 0; row < nZ; row++) {
    const share = overlap(zCenters[row] - dz / 2, zCenters[row] + dz / 2, topMD, bottomMD) / dz;
    if (share <= 0) continue;
    for (let sector = 0; sector < nTheta; sector++) {
      const index = row * nTheta + sector;
      const theta = thetaCenters[sector];
      const overall = (cellVolumesM3?.[index] ?? 0) * share;
      const narrow = overall * overlap(theta - dTheta / 2, theta + dTheta / 2, 3 * Math.PI / 4, 5 * Math.PI / 4) / dTheta;
      weights.push({ index, overall, narrow });
      capacityM3 += overall;
      narrowM3 += narrow;
    }
  }

  if (!(capacityM3 > 0 && narrowM3 > 0)) throw new Error('В выбранном интервале отсутствует расчётный объём затрубья.');
  const points: CleanupPoint[] = [];
  for (const snapshot of result.snapshots.slice(0, result.pumpEndSnap + 1)) {
    if (!snapshot.balance) throw new Error('В кадре отсутствует баланс притока в затрубье.');
    const shoeM3 = snapshot.balance.sourceInM3.reduce((sum, volume) => sum + volume, 0);
    let overallMudM3 = 0;
    let narrowMudM3 = 0;
    for (const { index, overall, narrow } of weights) {
      let total = 0;
      for (let fluid = 0; fluid < result.fluids.length; fluid++) total += snapshot.frac[fluid * cells + index];
      if (!total) throw new Error('В кадре отсутствует состав жидкости в ячейке.');
      const mud = snapshot.frac[index] / total;
      overallMudM3 += mud * overall;
      narrowMudM3 += mud * narrow;
    }
    const point = {
      timeS: snapshot.t,
      shoeM3,
      intervalVolumes: shoeM3 / (referenceM3 ?? capacityM3),
      overallPct: 100 * Math.min(1, overallMudM3 / capacityM3),
      narrowPct: 100 * Math.min(1, narrowMudM3 / narrowM3),
    };
    const previous = points.at(-1);
    // At a pause retain the most recent composition at the same pumped volume.
    if (previous && Math.abs(previous.shoeM3 - shoeM3) < 1e-9) points[points.length - 1] = point;
    else points.push(point);
  }
  return { capacityM3, points };
}

export function compareDisplacementCleanup(data: CleanupInput, settings: CleanupSettings, onProgress?: (value: number) => void) {
  const { input, meta } = buildDisplacementInput(data, { annulusEnabled: true });
  const topMD = settings.topMD ?? Math.max(input.zTop, Math.min(meta.designCementTopMD, input.zBot));
  const bottomMD = settings.bottomMD ?? input.zBot;
  if (!Number.isFinite(topMD) || !Number.isFinite(bottomMD) || topMD < input.zTop || bottomMD > input.zBot || bottomMD <= topMD) {
    throw new Error(`Укажите интервал внутри расчётной области ${input.zTop}–${input.zBot} м MD. Верх должен быть меньше низа.`);
  }
  if (![settings.rotationRpm, settings.alternativeRpm].every(rpm => Number.isFinite(rpm) && rpm >= 0 && rpm <= 60)
    || !Number.isFinite(settings.standoffPct) || settings.standoffPct < 5 || settings.standoffPct > 100) {
    throw new Error('Укажите отступ от 5 до 100 % и вращение от 0 до 60 об/мин.');
  }
  if (!input.stages.some(stage => stage.volumeM3 > 0 && stage.rateM3s > 1e-9)) {
    throw new Error('В программе нет подачи жидкости через башмак.');
  }

  const length = Math.max(10, input.zBot - input.zTop);
  const nZ = Math.round(settings.fine ? Math.min(400, Math.max(120, length / 2.5)) : Math.min(240, Math.max(60, length / 5)));
  const dz = length / nZ;
  const withCentralization: D2Input['geom'] = md => {
    const geometry = input.geom(md);
    const length = overlap(md - dz / 2, md + dz / 2, topMD, bottomMD);
    const improvement = Math.max(0, settings.standoffPct / 100 - geometry.standoff);
    return { ...geometry, standoff: geometry.standoff + improvement * (length / dz) };
  };
  const variants = [
    { id: 'base', rotationRpm: settings.rotationRpm, geom: input.geom },
    { id: 'standoff', rotationRpm: settings.rotationRpm, geom: withCentralization },
    { id: 'rotation', rotationRpm: settings.alternativeRpm, geom: input.geom },
  ] as const;
  let referenceM3: number | undefined;
  const cases = variants.map(({ id, ...variant }, index) => {
    const result = simulateDisplacement2D({
      ...input, ...variant, fullCircle: true, nZ, nTheta: settings.fine ? 24 : input.nTheta,
      maxSnapshots: 100, maxTimeStepS: settings.maxTimeStepS, settleMin: 0,
      onProgress: fraction => onProgress?.((index + fraction) / variants.length),
    });
    const { capacityM3, points } = intervalCleanup(result, topMD, bottomMD, referenceM3);
    referenceM3 ??= capacityM3;
    onProgress?.((index + 1) / variants.length);
    return { id, points, complete: result.summary.timing?.complete === true };
  });
  return { topMD, bottomMD, capacityM3: referenceM3!, cases };
}

export type CleanupComparison = ReturnType<typeof compareDisplacementCleanup>;
