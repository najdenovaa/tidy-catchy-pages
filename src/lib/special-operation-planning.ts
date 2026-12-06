import type { MaterialSummary } from './cementing-calculations';
import type { PlugInputs, PlugResults } from './cement-plug-calculations';
import type { PressureTimePoint } from './cement-plug-pressure-sim';
import type { FleetPressure, FleetSlurry, FleetWorkSchedule } from './cement-logistics';
import { TOOL_LABEL, type RirInputs, type RirResult } from './rir-calculations';
import type { RirCompositionResult } from './rir-compositions';
import type { SqueezeSimResult } from './rir-squeeze-sim';

export interface OperationPoint {
  time: number;
  stage: string;
  pumpRateLps: number;
  surfacePressure: number;
  cumulativeM3: number;
  intervalMPa: number;
  limitMPa: number;
}

export interface SpecialOperationPlan {
  points: OperationPoint[];
  pressure: FleetPressure;
  schedule: FleetWorkSchedule;
  materials: MaterialSummary;
  slurries: FleetSlurry[];
  limitLabel: string;
  notes: string[];
}

export interface RecipeAdditive { name: string; percent: number; pricingId?: string }
interface BridgeRecipe {
  slurryYield: number;
  wcRatio: number;
  additives: RecipeAdditive[];
  spacerAdditives: RecipeAdditive[];
  padAdditives: RecipeAdditive[];
}

const amounts = (additives: RecipeAdditive[], baseKg: number) => additives.filter(item => item.percent > 0 && baseKg > 0)
  .map(item => ({ name: item.name, amount: baseKg * item.percent / 100, unit: 'кг', pricingId: item.pricingId }));

function water(waterForCement: number, waterForBuffers: number) {
  const waterReserve = (waterForCement + waterForBuffers) * .1;
  return { waterForCement, waterForBuffers, waterReserve, waterTotal: waterForCement + waterForBuffers + waterReserve };
}

function validPoints(points: OperationPoint[]) {
  return points.length > 1 && points.some(point => point.pumpRateLps > 0)
    && points.every(point => [point.time, point.pumpRateLps, point.surfacePressure, point.cumulativeM3,
      point.intervalMPa, point.limitMPa].every(Number.isFinite));
}

export function bridgeOperation(input: PlugInputs, result: PlugResults, series: PressureTimePoint[], recipe: BridgeRecipe): SpecialOperationPlan | null {
  const { slurryYield, wcRatio, additives, spacerAdditives, padAdditives } = recipe;
  if (!Number.isFinite(slurryYield) || slurryYield <= 0 || !Number.isFinite(wcRatio) || wcRatio < 0
    || result.cementVolumeTotal <= 0 || result.pumpingStages.some(stage => !Number.isFinite(stage.timeMin) || stage.volumeM3 > 0 && stage.timeMin <= 0)) return null;
  const points = series.map(point => ({
    time: point.timeMin, stage: point.stage, pumpRateLps: point.pumpRateLs, surfacePressure: point.surfaceMPa,
    cumulativeM3: point.volumePumpedM3, intervalMPa: point.bhpMPa, limitMPa: point.fracMPa,
  }));
  if (!validPoints(points)) return null;
  const dryT = result.cementVolumeTotal / slurryYield;
  const padDensity = input.viscousPadFluid?.density ?? input.spacer.density;
  const above = result.spacerVolumeAbove;
  const below = result.spacerVolumeBelow;
  const bufferItems = [...amounts(spacerAdditives, above * input.spacer.density * 1000),
    ...amounts(result.useViscousPad ? padAdditives : spacerAdditives, below * (result.useViscousPad ? padDensity : input.spacer.density) * 1000)];
  return {
    points, pressure: { points, stopTime: points.at(-1)?.time },
    limitLabel: 'Предел ГРП на глубине моста, МПа',
    schedule: {
      phases: result.pumpingStages.filter(stage => stage.timeMin > 0).map(stage => ({ step: stage.name, durationMin: stage.timeMin })),
      pumpingMinutes: result.pumpingStages.filter(stage => stage.volumeM3 > 0).reduce((total, stage) => total + stage.timeMin, 0),
      cementMinutes: result.pumpTimeCementMin, partialHydraulics: !!result.useViscousPad && below > 0,
    },
    materials: {
      cementItems: [{ name: input.cement.materialGrade || input.cement.name.trim() || 'Сухой тампонажный материал', amount: dryT, unit: 'т' }, ...amounts(additives, dryT * 1000)],
      bufferItems, equipmentItems: [], ...water(dryT * wcRatio, above + below),
    },
    slurries: [{ density: input.cement.density, waterRatio: wcRatio, yieldPerTon: slurryYield,
      flowRateSteps: [{ rateLps: input.pumpRateCementLs, volumeM3: result.cementVolumeTotal }] }],
    notes: ['Вода посчитана для рецептуры и буферов. Жидкость продавки и промывки предусмотрена в порядке работ. При необходимости доставку и время ОЗЦ внесите отдельно.'],
  };
}

export function rirOperation(input: RirInputs, result: RirResult, sim: SqueezeSimResult, recipe: RirCompositionResult | null): SpecialOperationPlan | null {
  if (sim.blocked || !recipe || !sim.stages.length) return null;
  const points = sim.points.map(point => ({
    time: point.t, stage: point.stage, pumpRateLps: point.qLs, surfacePressure: point.surfaceMPa,
    cumulativeM3: point.vPumped, intervalMPa: point.bhpMPa, limitMPa: point.allowSurfaceMPa,
  }));
  if (!validPoints(points)) return null;
  const designs = [{ design: recipe.primary, volume: recipe.split?.primaryM3 ?? result.volumes.totalM3 }];
  if (recipe.split && recipe.secondary) designs.push({ design: recipe.secondary, volume: recipe.split.secondaryM3 });
  const cementItems: MaterialSummary['cementItems'] = [];
  const slurries: FleetSlurry[] = [];
  let waterForCement = 0;
  let maxFeedLps = 0;
  let pumpingMinutes = 0;
  let feedMinutes = 0;
  for (const [index, point] of points.entries()) {
    if (point.pumpRateLps <= 0 || index === 0) continue;
    const duration = Math.max(0, point.time - points[index - 1].time);
    pumpingMinutes += duration;
    if (point.stage === 'Состав' || point.stage === 'Закачка цемента в НКТ' || point.stage === 'Состав (после стыковки)') {
      feedMinutes += duration;
      maxFeedLps = Math.max(maxFeedLps, point.pumpRateLps);
    }
  }
  for (const { design, volume } of designs) {
    if (volume <= 0) continue;
    const mixWaterM3 = design.waterLPerM3 * volume / 1000;
    waterForCement += mixWaterM3;
    let binderT = 0;
    for (const component of design.components) {
      const kg = component.kgPerM3 * volume;
      if (component.role === 'binder' && design.kind !== 'resin') {
        binderT += kg / 1000;
        cementItems.push({ name: component.name, amount: kg / 1000, unit: 'т',
          pricingName: component.name === 'ПЦТ класса G (указать производителя и партию)' ? 'ПЦТ I-G' : undefined });
      } else {
        cementItems.push({ name: component.name, amount: kg, unit: 'кг', pricingId: component.productId });
      }
    }
    if (binderT > 0) slurries.push({ density: design.densityGcm3, yieldPerTon: volume / binderT,
      waterRatio: mixWaterM3 / binderT, flowRateSteps: [{ rateLps: maxFeedLps || input.pumpRateLs, volumeM3: volume }] });
  }
  const equipmentItems = input.tool.kind === 'bradenhead' ? [] : [{ name: TOOL_LABEL[input.tool.kind], amount: 1, unit: 'шт.' }];
  return {
    points, pressure: { points, stopTime: sim.totalTimeMin },
    limitLabel: 'Расчётное ограничение на устье, МПа',
    schedule: {
      phases: sim.stages.filter(stage => stage.t1 > stage.t0).map(stage => ({ step: stage.name, durationMin: stage.t1 - stage.t0 })),
      pumpingMinutes, cementMinutes: slurries.length ? feedMinutes : 0, preparedFluid: slurries.length === 0,
    },
    materials: { cementItems, bufferItems: [], equipmentItems, ...water(waterForCement, 0) },
    slurries,
    notes: [
      'Хронометраж берётся из модели РИР. Спуск до исходной отметки, ОЗЦ и другие работы за пределами моделируемого цикла при необходимости внесите как дополнительное время.',
      'В смете используется расчётная рецептура, включая применённый лабораторный состав. Оснастка оценена одной позицией под выбранную технологию. Укажите её закупочную стоимость или стоимость использования.',
      ...(designs.some(item => item.design.kind === 'resin') ? ['Приготовление смолы и специальную оснастку для неё оцените отдельно.'] : []),
    ],
  };
}
