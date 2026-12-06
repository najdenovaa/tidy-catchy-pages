import type { TrajectoryPoint } from './cementing-calculations';
import type { PlugInputs, PlugResults } from './cement-plug-calculations';
import { DEFAULT_FIELD_VELOCITY_FACTOR, exchangeGelAt, type ExchangeFluid, type ExchangeInput } from './cement-plug-exchange';
import { circularFillHeight } from './plug-slump-scenario';
import { plugSurveyProfile } from './plug-survey-profile';

const G = 9.81;
const EPS = 1e-10;
const lookupSize = 1024;
const levels = Float64Array.from({ length: lookupSize + 1 }, (_, i) => 2 * circularFillHeight(i / lookupSize) - 1);
const level = (fraction: number) => {
  const x = Math.max(0, Math.min(lookupSize, fraction * lookupSize));
  const i = Math.floor(x);
  return levels[i] + (x - i) * ((levels[i + 1] ?? levels[i]) - levels[i]);
};

type FluidId = 'cement' | 'pad' | 'spacer' | 'mud';
interface Layer extends ExchangeFluid {
  id: FluidId;
  pv: number;
}
interface Slug {
  topMD: number;
  bottomMD: number;
  fluid: FluidId;
}
export interface CoupledPlugInput {
  trajectory: TrajectoryPoint[];
  topMD: number;
  bottomMD: number;
  topIsArtificial: boolean;
  bottomIsArtificial: boolean;
  projectTopMD: number;
  projectBottomMD: number;
  radiusM: number;
  fluids: Layer[];
  slugs: Slug[];
  kinetics?: ExchangeInput['cementKinetics'];
  mobilityFactor: number;
}

const share = (a: number, b: number, lo: number, hi: number) => Math.max(0, Math.min(b, hi) - Math.max(a, lo));

export function buildCoupledPlugInput(input: PlugInputs, results: PlugResults): CoupledPlugInput {
  const { well, cement, spacer, wellFluid } = input;
  const cementTop = results.plugTopByVolumeMD ?? results.plugTopMD;
  const cementBottom = results.plugBottomMD;
  const radiusM = results.boreDiamUsed / 2000;
  if (!(radiusM > 0) || !(cementBottom > cementTop) || cementTop < 0 || cementBottom > well.wellDepthMD) {
    throw new Error('Для расчёта нужен корректный объём цемента и интервал моста после подъёма.');
  }

  const area = Math.PI * radiusM ** 2;
  const spacerLength = input.spacerVolumeAboveM3 / area;
  const padLength = input.useViscousPad ? input.spacerVolumeBelowM3 / area : 0;
  const spacerTop = cementTop - spacerLength;
  const padBottom = cementBottom + padLength;
  const solidBase = results.exchangeInput?.support === 'mechanical' || results.exchangeInput?.support === 'bottom';
  if (solidBase && padLength > 0) throw new Error('Выберите опору на жидкость для сценария с нижней пачкой.');
  const minimum = results.isOpenHole ? Math.max(0, well.casingShoe) : 0;
  const maximum = solidBase ? cementBottom : results.isOpenHole ? well.wellDepthMD : Math.min(well.wellDepthMD, well.casingShoe || well.wellDepthMD);
  if (!(spacerLength >= 0 && padLength >= 0) || spacerTop < minimum || padBottom > maximum) {
    throw new Error('Начальные порции должны помещаться в одном участке ствола постоянного диаметра.');
  }

  const survey = plugSurveyProfile(well.trajectory, spacerTop, padBottom, []);
  const nearHorizontal = (p: { zenith: number }) => p.zenith >= 75 && p.zenith <= 105;
  if (!survey.hasSurvey || survey.extrapolated || !survey.points.every(nearHorizontal)) {
    throw new Error('Для модели с заданным зенитом 75–105° нужны замеры по всему начальному интервалу, включая буфер и пачку.');
  }

  // Stop at the first unmeasured or out-of-range location on either side.
  const margin = Math.max(100, 2 * (cementBottom - cementTop));
  const stations = well.trajectory.filter(p => Number.isFinite(p.md) && Number.isFinite(p.tvd) && p.zenith >= 0 && p.zenith <= 180).sort((a, b) => a.md - b.md);
  const extended = plugSurveyProfile(well.trajectory,
    Math.max(minimum, stations[0].md, spacerTop - margin),
    Math.min(maximum, stations.at(-1)!.md, padBottom + margin),
    [spacerTop, padBottom]);
  const start = extended.points.findIndex(p => p.md === spacerTop);
  const end = extended.points.findIndex(p => p.md === padBottom);
  if (start < 0 || end < 0) throw new Error('Не удалось построить расчётную область для моста.');
  let lower = start, upper = end;
  while (lower > 0 && nearHorizontal(extended.points[lower - 1])) lower--;
  while (upper < extended.points.length - 1 && nearHorizontal(extended.points[upper + 1])) upper++;
  const topMD = extended.points[lower].md;
  const bottomMD = extended.points[upper].md;
  const layer = (id: FluidId, fluid: PlugInputs['cement']): Layer => {
    const { pv, yp } = fluid.rheology;
    if (!(Number.isFinite(fluid.density) && fluid.density > 0 && Number.isFinite(pv) && pv > 0 && Number.isFinite(yp) && yp >= 0)) {
      throw new Error(`Укажите положительные плотность и PV, а также YP ≥ 0 для жидкости «${fluid.name}».`);
    }
    if ([fluid.gel10sec, fluid.gel10min].some(value => value != null && (!Number.isFinite(value) || value < 0))) {
      throw new Error(`Укажите неотрицательные значения СНС для жидкости «${fluid.name}».`);
    }
    return { id, name: fluid.name, density: fluid.density, pv, yp, gel10s: fluid.gel10sec, gel10min: fluid.gel10min, isCement: id === 'cement' };
  };
  const fluids = [layer('cement', cement)];
  const slugs: Slug[] = [{ topMD: cementTop, bottomMD: cementBottom, fluid: 'cement' }];
  if (spacerLength > 0) {
    fluids.push(layer('spacer', spacer));
    slugs.push({ topMD: spacerTop, bottomMD: cementTop, fluid: 'spacer' });
  }
  if (padLength > 0) {
    fluids.push(layer('pad', input.viscousPadFluid ?? spacer));
    slugs.push({ topMD: cementBottom, bottomMD: padBottom, fluid: 'pad' });
  }
  fluids.push(layer('mud', wellFluid));
  fluids.sort((a, b) => b.density - a.density);
  return {
    trajectory: well.trajectory, topMD, bottomMD, topIsArtificial: topMD > EPS, bottomIsArtificial: !solidBase && bottomMD < well.wellDepthMD - EPS,
    projectTopMD: results.plugTopMD, projectBottomMD: cementBottom, radiusM, fluids, slugs, kinetics: results.exchangeInput?.cementKinetics,
    mobilityFactor: results.exchange?.velocityFactor ?? DEFAULT_FIELD_VELOCITY_FACTOR,
  };
}

export function simulateCoupledPlug(input: CoupledPlugInput, timeMin: number, resolution = 260) {
  if (!Number.isFinite(timeMin) || timeMin <= 0 || timeMin > 180) throw new Error('Задайте время расчёта больше 0 и до 180 минут.');
  const { topMD, bottomMD, radiusM, fluids, slugs, projectTopMD, projectBottomMD } = input;
  const n = Math.max(40, Math.round(resolution));
  const dz = (bottomMD - topMD) / n;
  const center = Array.from({ length: n }, (_, j) => topMD + (j + 0.5) * dz);
  const survey = plugSurveyProfile(input.trajectory, topMD, bottomMD, center);
  const inGrid = new Set(center);
  const geo = survey.points.filter(p => inGrid.has(p.md));
  const m = fluids.length;
  const concentration = new Float64Array(n * m);
  const mud = fluids.findIndex(f => f.id === 'mud');
  const cement = fluids.findIndex(f => f.id === 'cement');
  const area = Math.PI * radiusM ** 2;
  const cellVolume = area * dz;
  const density = fluids.map(f => f.density * 1000);
  const viscosity = fluids.map(f => f.pv / 1000);
  const gel = new Float64Array(m);
  const potential = new Float64Array(n * m);
  const elevation = geo.map(p => geo[0].tvd - p.tvd);
  const transverseRadius = geo.map(p => radiusM * Math.sin(p.zenith * Math.PI / 180));
  const initialM3 = fluids.map(() => 0);
  const targetS = timeMin * 60;

  for (let j = 0; j < n; j++) {
    concentration[j * m + mud] = 1;
    for (const slug of slugs) {
      const k = fluids.findIndex(f => f.id === slug.fluid);
      const a = share(slug.topMD, slug.bottomMD, topMD + j * dz, topMD + (j + 1) * dz) / dz;
      concentration[j * m + k] += a;
      concentration[j * m + mud] -= a;
    }
    for (let k = 0; k < m; k++) initialM3[k] += concentration[j * m + k] * cellVolume;
  }

  // Hydrostatic potential from the density-sorted layers. A face exchanges equal
  // volumes in opposite directions, giving zero net flow and conserving each fluid.
  const rates = new Float64Array((n - 1) * m * m);
  const outflow = new Float64Array(n * m);
  const changes = new Float64Array(n * m);
  const next = new Float64Array(n * m);
  const energy = (state: Float64Array) => {
    let sum = 0;
    for (let j = 0; j < n; j++) {
      let fraction = 0;
      for (let k = 0; k < m; k++) {
        const f = state[j * m + k];
        sum += density[k] * f * elevation[j];
        fraction += f;
        if (k + 1 === m) break;
        const y = level(fraction);
        const firstMoment = -2 / (3 * Math.PI) * Math.max(0, 1 - y * y) ** 1.5;
        sum += (density[k] - density[k + 1]) * transverseRadius[j] * firstMoment;
      }
    }
    return G * cellVolume * sum;
  };
  let energyBefore = energy(concentration);
  let t = 0, iterations = 0;
  while (t < targetS - EPS && iterations < 6000) {
    for (let k = 0; k < m; k++) gel[k] = Math.max(fluids[k].yp, exchangeGelAt(fluids[k], t / 60, input.kinetics));
    for (let j = 0; j < n; j++) {
      const offset = j * m;
      const z = elevation[j];
      potential[offset] = density[0] * G * z;
      let fraction = 0;
      for (let k = 1; k < m; k++) {
        fraction += concentration[offset + k - 1];
        const h = level(fraction) * transverseRadius[j];
        potential[offset + k] = potential[offset + k - 1] + (density[k] - density[k - 1]) * G * (z + h);
      }
    }
    rates.fill(0);
    outflow.fill(0);
    for (let j = 0; j < n - 1; j++) {
      const l = j * m, r = l + m;
      for (let a = 0; a < m; a++) {
        if (concentration[l + a] <= EPS) continue;
        for (let b = 0; b < m; b++) {
          const available = Math.min(concentration[l + a], concentration[r + b]);
          if (a === b || available <= EPS || density[a] === density[b]) continue;
          const drive = (potential[l + a] - potential[l + b] - potential[r + a] + potential[r + b]) / dz;
          const aperture = radiusM * Math.sqrt(available);
          const excess = drive - (gel[a] + gel[b]) / aperture;
          if (excess <= 0) continue;
          // Engineering closure: viscous slot mobility with a yield threshold
          // and an inertial cap based on the effective pressure gradient.
          const viscous = aperture ** 2 * excess / (12 * (viscosity[a] + viscosity[b]));
          const inertial = Math.sqrt(aperture * excess / ((density[a] + density[b]) / 2));
          const rate = input.mobilityFactor * available * Math.min(viscous, inertial);
          rates[j * m * m + a * m + b] = rate;
          outflow[l + a] += rate;
          outflow[r + b] += rate;
        }
      }
    }
    let step = Math.min(10, targetS - t);
    for (let i = 0; i < outflow.length; i++) {
      if (outflow[i] > 0) step = Math.min(step, 0.18 * dz * concentration[i] / outflow[i]);
    }
    changes.fill(0);
    for (let j = 0; j < n - 1; j++) {
      const l = j * m, r = l + m;
      for (let a = 0; a < m; a++) {
        for (let b = 0; b < m; b++) {
          const change = rates[j * m * m + a * m + b] / dz;
          if (change === 0) continue;
          changes[l + a] -= change;
          changes[r + a] += change;
          changes[r + b] -= change;
          changes[l + b] += change;
        }
      }
    }
    // Reject a time step if it gains gravitational energy instead of dissipating it.
    let accepted = false;
    for (let retry = 0; retry < 20; retry++) {
      for (let i = 0; i < next.length; i++) next[i] = concentration[i] + step * changes[i];
      const energyAfter = energy(next);
      if (energyAfter <= energyBefore + 1e-10 * Math.max(1, Math.abs(energyBefore))) {
        concentration.set(next);
        energyBefore = energyAfter;
        accepted = true;
        break;
      }
      step /= 2;
    }
    if (!accepted) break;
    t += step;
    iterations++;
  }

  const finalM3 = fluids.map(() => 0);
  const cells = center.map((md, j) => {
    const fractions = Array.from(concentration.subarray(j * m, (j + 1) * m));
    fractions.forEach((f, k) => { finalM3[k] += f * cellVolume; });
    return { md, fractions };
  });
  const retained = cells.map(cell => cell.fractions[cement]);
  const first = retained.findIndex(f => f >= 0.01);
  const last = first < 0 ? -1 : n - 1 - [...retained].reverse().findIndex(f => f >= 0.01);
  let coveredM = 0;
  let core: { topMD: number; bottomMD: number } | null = null;
  let blockStart = -1;
  for (let j = 0; j <= n; j++) {
    if (retained[j] >= 0.99) {
      if (blockStart < 0) blockStart = j;
      coveredM += share(topMD + j * dz, topMD + (j + 1) * dz, projectTopMD, projectBottomMD);
    } else if (blockStart >= 0) {
      if (!core || (j - blockStart) * dz > core.bottomMD - core.topMD + EPS) core = { topMD: topMD + blockStart * dz, bottomMD: topMD + j * dz };
      blockStart = -1;
    }
  }
  const touched = (index: number) => cells[index].fractions.some((fraction, k) => k !== mud && fraction > 0.01);
  return {
    topMD, bottomMD, dz, cells, core, coveredM, cement, fluids: fluids.map(({ id, name }) => ({ id, name })),
    cementExtent: first < 0 ? null : { topMD: topMD + first * dz, bottomMD: topMD + (last + 1) * dz },
    volumes: fluids.map(({ id, name }, k) => ({ id, name, initialM3: initialM3[k], finalM3: finalM3[k] })),
    truncated: t < targetS - EPS,
    boundaryTouched: (input.topIsArtificial && touched(0)) || (input.bottomIsArtificial && touched(n - 1)),
    timeMin: t / 60, mobilityFactor: input.mobilityFactor,
  };
}

export type CoupledPlugResult = ReturnType<typeof simulateCoupledPlug>;
