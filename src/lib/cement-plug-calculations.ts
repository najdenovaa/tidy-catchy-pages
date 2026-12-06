/**
 * Cement Plug (Bridge Plug) balanced placement calculations.
 */

import { interpolateTVD, calculateTVDFromSurvey, type TrajectoryPoint, type Rheology } from "./cementing-calculations";
import { calculatePlugStability, type StabilityResult } from "./cement-plug-stability";
import { bhctKutasovTarghi, staticTempAt } from "./cement-program";
import { assessPlugExchange, type ExchangeInput, type ExchangeResult, type PlugSupport } from "./cement-plug-exchange";

/* ───── Interfaces ───── */

export interface PipeSection {
  fromMD: number;
  toMD: number;
  od: number; // mm
  id: number; // mm
  name?: string;
}

export interface PlugWellData {
  wellDepthMD: number;
  holeDiameter: number;
  casingShoe: number;
  casingID: number;
  pipeOD: number;
  pipeID: number;
  cavernCoeff: number;
  trajectory: TrajectoryPoint[];
  pipeSections?: PipeSection[];
  /** Статическая температура на забое скважины (по вертикали), °C */
  bottomTempStatic?: number;
  /** Температура на устье / нейтральном слое, °C */
  surfaceTemp?: number;
}

export interface PlugTemperatures {
  surfaceC: number;
  /** Статическая на забое скважины, °C */
  bhstWellC: number;
  tTopStaticC: number;
  tBottomStaticC: number;
  /** Циркуляционная на подошве моста (температура испытания на загустевание), °C */
  bhctC: number;
  method: string;
  /** Забойная температура не задана — оценка по градиенту 3 °C/100 м */
  estimated: boolean;
  note?: string;
}

/** Температуры моста: статика по линейному градиенту, BHCT — Kutasov–Targhi (как в программе цементирования). */
export function plugTemperatures(well: PlugWellData, plug: PlugInterval): PlugTemperatures {
  const traj = well.trajectory.length > 1 ? well.trajectory : [{ md: 0, azimuth: 0, zenith: 0, tvd: 0 }, { md: well.wellDepthMD, azimuth: 0, zenith: 0, tvd: well.wellDepthMD }];
  const tdTvd = interpolateTVD(well.wellDepthMD, traj);
  const surfaceC = Number.isFinite(well.surfaceTemp) && well.surfaceTemp !== undefined ? well.surfaceTemp : 10;
  const estimated = !(well.bottomTempStatic && well.bottomTempStatic > 0);
  const bhstWellC = estimated ? surfaceC + 0.03 * tdTvd : well.bottomTempStatic!;
  const topTvd = interpolateTVD(plug.topMD, traj), botTvd = interpolateTVD(plug.bottomMD, traj);
  const tTop = staticTempAt(topTvd, bhstWellC, surfaceC, tdTvd), tBot = staticTempAt(botTvd, bhstWellC, surfaceC, tdTvd);
  const b = bhctKutasovTarghi(tBot, surfaceC, botTvd);
  return { surfaceC, bhstWellC, tTopStaticC: tTop, tBottomStaticC: tBot, bhctC: b.bhctC, method: b.method, estimated, note: estimated ? "Забойная температура не задана — оценка по градиенту 3 °C/100 м. Введите замер для точности." : b.note };
}

export interface PlugFluid {
  name: string;
  materialGrade?: string;
  density: number;
  rheology: Rheology;
  /** Static gel strength at 10 seconds, Pa */
  gel10sec?: number;
  /** Static gel strength at 10 minutes, Pa */
  gel10min?: number;
}

export interface PlugInterval {
  topMD: number;
  bottomMD: number;
}

export type WashType = 'direct' | 'reverse';

export interface PlugInputs {
  well: PlugWellData;
  plug: PlugInterval;
  cement: PlugFluid;
  spacer: PlugFluid;
  wellFluid: PlugFluid;
  spacerVolumeAboveM3: number;
  spacerVolumeBelowM3: number;
  safetyMarginM: number;
  thickeningTimeMin: number;
  pullOutAbovePlugM: number;
  washType: WashType;
  washCycles: number;
  tripSpeedMs: number;
  pumpRateCementLs: number;
  pumpRateSpacerLs: number;
  pumpRateDisplacementLs: number;
  pumpRateWashLs: number;
  useViscousPad?: boolean;
  /** Separate fluid for viscous pad (if not set, spacer is used) */
  viscousPadFluid?: PlugFluid;
  /** Distance to pull up above pad top before reverse flush, meters */
  padPullUpAboveM?: number;
  /** Недопродавка, м³: столько жидкости продавки НЕ закачивают, чтобы трубы при подъёме опорожнялись (0 — точное равновесие) */
  underDisplacementM3?: number;
  /** Запас цемента на загрязнение кровли и границ, % от проектного объёма моста */
  contaminationExcessPct?: number;
  /** Что под мостом; по умолчанию — забой, если подошва моста у забоя, иначе жидкость */
  support?: PlugSupport;
  /** Промысловый множитель скорости обмена (калибровка по отбивкам кровли) */
  exchangeVelocityFactor?: number;
}

/* ───── Geometry helpers ───── */

function area(diameterMm: number): number {
  const d = diameterMm / 1000;
  return (Math.PI / 4) * d * d;
}

function annularArea(outerMm: number, innerMm: number): number {
  return area(outerMm) - area(innerMm);
}

function hydroP(densityGcm3: number, tvdM: number): number {
  return densityGcm3 * 9.81 * tvdM / 1000;
}

/** Compute annular + pipe volumes in a depth interval considering pipe sections */
function volumeInInterval(topMD: number, bottomMD: number, boreDiamMm: number, sections: PipeSection[]): { annVol: number; pipeVol: number } {
  if (topMD >= bottomMD) return { annVol: 0, pipeVol: 0 };
  let annVol = 0, pipeVol = 0, coveredLen = 0;
  for (const s of sections) {
    const t = Math.max(topMD, s.fromMD);
    const b = Math.min(bottomMD, s.toMD);
    if (t >= b) continue;
    const len = b - t;
    annVol += annularArea(boreDiamMm, s.od) * len;
    pipeVol += area(s.id) * len;
    coveredLen += len;
  }
  const uncovered = (bottomMD - topMD) - coveredLen;
  if (uncovered > 0.001) {
    annVol += area(boreDiamMm) * uncovered; // full bore, no pipe
  }
  return { annVol, pipeVol };
}

/** Binary-search for placement height so total available volume = target */
function findPlacementHeight(targetVolM3: number, pipeEndMD: number, boreDiamMm: number, sections: PipeSection[]): number {
  if (targetVolM3 <= 0) return 0;
  let lo = 0, hi = pipeEndMD * 1.5;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    const vols = volumeInInterval(pipeEndMD - mid, pipeEndMD, boreDiamMm, sections);
    if (vols.annVol + vols.pipeVol < targetVolM3) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

function depthAtVolume(targetM3: number, topMD: number, bottomMD: number, boreDiamMm: number,
  sections: PipeSection[], kind: 'annVol' | 'pipeVol' | 'combined'): number {
  if (targetM3 <= 0 || bottomMD <= topMD) return bottomMD;
  let lo = topMD;
  let hi = bottomMD;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    const volumes = volumeInInterval(mid, bottomMD, boreDiamMm, sections);
    const volume = kind === 'combined' ? volumes.annVol + volumes.pipeVol : volumes[kind];
    if (volume >= targetM3) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Get representative pipe areas at a specific depth */
function getAreasAtDepth(md: number, boreDiamMm: number, sections: PipeSection[]): { annA: number; pipeA: number } {
  for (const s of sections) {
    if (md >= s.fromMD && md < s.toMD) {
      return { annA: annularArea(boreDiamMm, s.od), pipeA: area(s.id) };
    }
  }
  return { annA: area(boreDiamMm), pipeA: 0 };
}

/* ───── Results ───── */

export interface PumpingStage {
  name: string;
  fluid: string;
  volumeM3: number;
  timeMin: number;
  description: string;
}

/** Версия модели результатов: сохранённые результаты другой версии не показываются (пересчёт). */
export const PLUG_MODEL_VERSION = 8;

export interface PlugResults {
  modelVersion?: number;
  annArea: number;
  pipeArea: number;
  plugLengthMD: number;
  plugTopMD: number;
  plugBottomMD: number;
  plugTopTVD: number;
  plugBottomTVD: number;
  plugLengthTVD: number;

  cementVolumeAnn: number;
  cementVolumePipe: number;
  cementVolumeTotal: number;
  spacerVolumeBelow: number;
  spacerVolumeAbove: number;

  spacerBelowHeightAnnMD: number;
  spacerAboveHeightAnnMD: number;
  spacerAboveVolumeAnnM3?: number;

  cementHeightPipeMD: number;
  cementHeightAnnMD: number;
  heightDifferenceExplanation: string;

  pipeEndDepthMD: number;
  displacementVolume: number;

  pressureAnnulus: number;
  pressurePipe: number;
  /** Нет обратного перетока из затрубья в трубы (ΔP трубы − затрубье ≥ 0) */
  isBalanced: boolean;
  /** Проектный объём моста (сечение × длина), м³ */
  cementVolumeDesign: number;
  /** Запас на загрязнение, м³ */
  cementExcessM3: number;
  /** Кровля по объёму цемента после подъёма труб, м MD */
  plugTopByVolumeMD: number;
  underDisplacementM3: number;
  recommendedUnderDisplacementM3: number;
  /** Статический дисбаланс на конце труб: трубы − затрубье, МПа */
  imbalanceMPa: number;
  /** Падение уровня в трубах после остановки (U-образный переток), м */
  uTubeLevelDropM: number;
  uTubeVolumeM3: number;
  balanceNotes: string[];
  /** Устойчивость против гравитационного обмена жидкостями (основной критерий устойчивости моста) */
  exchange: ExchangeResult;
  /** Входные данные анализа обмена (для калибровки по отбивкам) */
  exchangeInput: ExchangeInput;
  temperatures: PlugTemperatures;

  fluidColumns: FluidColumn[];
  pumpingStages: PumpingStage[];
  processDescription: string;
  thickeningTimeMin: number;
  pullOutDepthMD: number;
  washVolumeM3: number;
  washType: WashType;
  washCycles: number;
  tripSpeedMs: number;
  tripTimeSec: number;

  isOpenHole: boolean;
  cavernCoeff: number;
  boreDiamUsed: number;

  // Timing
  safeTimeMin: number;
  pumpTimeCementMin: number;
  pumpTimeSpacerBelowMin: number;
  pumpTimeSpacerAboveMin: number;
  pumpTimeDisplacementMin: number;
  tripTimeMin: number;
  washTimeMin: number;
  totalOperationTimeMin: number;
  /** Время работы с цементом, ограниченное безопасным временем: закачка цемента + верхний буфер + продавка, мин */
  cementContactTimeMin: number;
  isTimeSafe: boolean;

  // Stability analysis
  stability: StabilityResult;
  pipeSectionsUsed: PipeSection[];
  /** Average zenith angle at plug interval, degrees */
  plugZenithDeg: number;
  useViscousPad: boolean;
  padPullUpMD?: number;
  reverseFlushVolume?: number;
  /** Per-interface contamination data for visualization */
  interfaceContaminations: InterfaceContamination[];
}

export interface InterfaceContamination {
  /** MD where the interface is (boundary between upper and lower fluid) */
  interfaceMD: number;
  /** Contamination depth in meters (how far fingers extend below interface) */
  depthM: number;
  /** Direction: 'down' = heavy fluid fingers going down, 'up' = light fluid rising */
  direction: 'down' | 'up';
  /** Color of the fingering fluid (the denser one) */
  fingerColor: string;
  /** RT stability factor at this interface */
  sfInterface: number;
}

export interface FluidColumn {
  label: string;
  topMD: number;
  bottomMD: number;
  topTVD: number;
  bottomTVD: number;
  densityGcm3: number;
  color: string;
  location: 'annulus' | 'pipe';
}

/* ───── Main calculation ───── */

export function calculateBalancedPlug(input: PlugInputs): PlugResults {
  const { well, plug, cement, spacer, wellFluid, spacerVolumeAboveM3, spacerVolumeBelowM3, thickeningTimeMin, pullOutAbovePlugM, washType, washCycles, tripSpeedMs, pumpRateCementLs, pumpRateSpacerLs, pumpRateDisplacementLs, pumpRateWashLs } = input;
  // Viscous pad uses its own fluid or falls back to spacer
  const padFluid: PlugFluid = input.viscousPadFluid && input.useViscousPad ? input.viscousPadFluid : spacer;

  const isOpenHole = plug.bottomMD > well.casingShoe;
  const cavernCoeff = isOpenHole ? Math.max(1, well.cavernCoeff || 1) : 1;
  const boreDiam = isOpenHole ? well.holeDiameter * Math.sqrt(cavernCoeff) : well.casingID;

  const pipeEndMD = plug.bottomMD;

  // Build effective pipe sections
  const effectiveSections: PipeSection[] = (well.pipeSections && well.pipeSections.length > 0)
    ? well.pipeSections
        .filter(s => s.fromMD < s.toMD && s.od > 0 && s.id > 0)
        .map(s => ({ ...s, toMD: Math.min(s.toMD, pipeEndMD) }))
        .filter(s => s.fromMD < s.toMD)
    : [{ fromMD: 0, toMD: pipeEndMD, od: well.pipeOD, id: well.pipeID }];

  // Representative areas at plug center (for display and simple height calcs)
  const plugCenterMD = Math.min((plug.topMD + plug.bottomMD) / 2, pipeEndMD - 0.01);
  const repAreas = getAreasAtDepth(Math.max(0, plugCenterMD), boreDiam, effectiveSections);
  const annA = repAreas.annA;
  const pipeA = repAreas.pipeA;

  const plugLenMD = Math.max(0, plug.bottomMD - plug.topMD);

  const traj = well.trajectory.length > 1 ? well.trajectory : [{ md: 0, azimuth: 0, zenith: 0, tvd: 0 }, { md: well.wellDepthMD, azimuth: 0, zenith: 0, tvd: well.wellDepthMD }];
  const plugTopTVD = interpolateTVD(plug.topMD, traj);
  const plugBottomTVD = interpolateTVD(plug.bottomMD, traj);
  const plugLenTVD = plugBottomTVD - plugTopTVD;

  // Average zenith angle at plug interval (interpolate from trajectory)
  const plugMidMD = (plug.topMD + plug.bottomMD) / 2;
  let plugZenithDeg = 0;
  if (traj.length >= 2) {
    // Find bracketing points
    let lower = traj[0], upper = traj[traj.length - 1];
    for (let i = 0; i < traj.length - 1; i++) {
      if (traj[i].md <= plugMidMD && traj[i + 1].md >= plugMidMD) {
        lower = traj[i];
        upper = traj[i + 1];
        break;
      }
    }
    const frac = upper.md > lower.md ? (plugMidMD - lower.md) / (upper.md - lower.md) : 0;
    plugZenithDeg = lower.zenith + frac * (upper.zenith - lower.zenith);
  }

  const boreArea = area(boreDiam);

  // Spacer heights — distributed between annulus and pipe at same height for balance
  const padTotalArea = annA + pipeA;
  const effectiveSpacerBelowVol = (input.useViscousPad ?? false) ? spacerVolumeBelowM3 : 0;
  const spacerBelowHeightAnn = padTotalArea > 0 ? effectiveSpacerBelowVol / padTotalArea : 0;
  const spacerBelowVolAnn = annA * spacerBelowHeightAnn;   // annular portion of pad
  const spacerBelowVolPipe = pipeA * spacerBelowHeightAnn;  // pipe portion of pad
  // Цемент: проектный объём = сечение ствола × длина моста (после подъёма труб) + запас на загрязнение
  const cementVolDesign = boreArea * plugLenMD;
  const excessPct = Math.max(0, input.contaminationExcessPct ?? 0);
  const cementVolTotal = cementVolDesign * (1 + excessPct / 100);
  const cementExcessM3 = cementVolTotal - cementVolDesign;
  // Кровля по объёму после подъёма труб: верхние (кровля по объёму … проектная кровля) — зона возможного загрязнения
  const plugTopByVolumeMD = Math.max(0, plug.bottomMD - (boreArea > 0 ? cementVolTotal / boreArea : 0));

  // Placement height via binary search (accounts for varying pipe sections)
  const placementHeight = findPlacementHeight(cementVolTotal, pipeEndMD, boreDiam, effectiveSections);
  const extraHeight = placementHeight - plugLenMD;
  let cementHeightAnnMD = placementHeight;
  let cementHeightPipeMD = placementHeight;

  // Недопродавка: последний объём Vu (цемент) остаётся в трубах → в затрубье цемент ниже, в трубах выше
  const balancedVols = volumeInInterval(pipeEndMD - placementHeight, pipeEndMD, boreDiam, effectiveSections);
  const cementTopMD = Math.max(0, pipeEndMD - placementHeight);
  const balancedSpacerTopPipeMD = depthAtVolume(spacerVolumeAboveM3, 0, cementTopMD, boreDiam, effectiveSections, 'combined');
  const spacerSplit = volumeInInterval(balancedSpacerTopPipeMD, cementTopMD, boreDiam, effectiveSections);
  const spacerAboveVolAnn = spacerSplit.annVol;
  const spacerAbovePipeVol = spacerSplit.pipeVol;
  const balancedDisplacement = volumeInInterval(0, balancedSpacerTopPipeMD, boreDiam, effectiveSections).pipeVol;
  const underDispM3 = Math.min(Math.max(0, input.underDisplacementM3 ?? 0), balancedVols.annVol * 0.9, balancedDisplacement);
  const cementVolAnn = balancedVols.annVol - underDispM3;
  const cementVolPipe = balancedVols.pipeVol + underDispM3;

  // Average steel area for explanation
  const avgSteelArea = placementHeight > 0
    ? Math.max(0, boreArea - (cementVolAnn + cementVolPipe) / placementHeight)
    : 0;

  const heightDifferenceExplanation = `Высота цемента при установке: ${placementHeight.toFixed(2)} м (на ${extraHeight.toFixed(2)} м выше интервала моста ${plugLenMD} м). ` +
    `Причина: стенки инструмента (Sстали ≈ ${(avgSteelArea * 1e4).toFixed(1)} см²) вытесняют цемент вверх. ` +
    `После извлечения труб мост осядет до проектных ${plugLenMD} м. ` +
    `Sзатр = ${(annA * 1e4).toFixed(1)} см², Sтруб = ${(pipeA * 1e4).toFixed(1)} см².`;

  const spacerBelowPipeHeight = spacerBelowHeightAnn;

  // Переводим перемещённые объёмы в глубины по вместимости каждой секции.
  const annCementTopMD = depthAtVolume(cementVolAnn, cementTopMD, pipeEndMD, boreDiam, effectiveSections, 'annVol');
  const pipeCementTopMD = depthAtVolume(cementVolPipe, 0, pipeEndMD, boreDiam, effectiveSections, 'pipeVol');
  const spacerAboveTopMD = depthAtVolume(spacerAboveVolAnn, 0, annCementTopMD, boreDiam, effectiveSections, 'annVol');
  const spacerAboveTopPipeMD = depthAtVolume(spacerAbovePipeVol, 0, pipeCementTopMD, boreDiam, effectiveSections, 'pipeVol');
  const spacerAboveHeightAnn = annCementTopMD - spacerAboveTopMD;
  const spacerAbovePipeHeight = pipeCementTopMD - spacerAboveTopPipeMD;
  cementHeightAnnMD = pipeEndMD - annCementTopMD;
  cementHeightPipeMD = pipeEndMD - pipeCementTopMD;
  const displacementVolume = balancedDisplacement - underDispM3;

  // ── Статика на уровне конца труб: затрубье и трубы считаются по СВОИМ столбам ──
  const spacerBelowBottomMD = plug.bottomMD + spacerBelowHeightAnn;
  const tvdAt = (md: number) => interpolateTVD(Math.min(well.wellDepthMD, Math.max(0, md)), traj);
  const cementTopTVD = tvdAt(annCementTopMD);
  const spacerAboveTopTVD = tvdAt(spacerAboveTopMD);
  const spacerBelowBottomTVD = tvdAt(spacerBelowBottomMD);
  const spacerBelowTVD = Math.max(0, spacerBelowBottomTVD - plugBottomTVD);

  const column = (spacerTopMD: number, cementTopMDx: number) => {
    const tS = tvdAt(spacerTopMD), tC = tvdAt(cementTopMDx);
    return hydroP(wellFluid.density, Math.max(0, tS)) + hydroP(spacer.density, Math.max(0, tC - tS)) + hydroP(cement.density, Math.max(0, plugBottomTVD - tC));
  };
  const pAnn = column(spacerAboveTopMD, annCementTopMD);
  const pPipe = column(spacerAboveTopPipeMD, pipeCementTopMD);
  // >0 — трубы тяжелее: после остановки уровень в трубах опустится (сухой подъём);
  // <0 — затрубье тяжелее: обратный переток цемента и буфера в трубы
  const imbalanceMPa = pPipe - pAnn;
  const topSec = effectiveSections.find((x) => x.fromMD <= 0.01) ?? effectiveSections[0];
  const surfPipeA = topSec ? area(topSec.id) : pipeA;
  const surfAnnA = Math.max(1e-4, area(isOpenHole ? well.casingID : boreDiam) - (topSec ? area(topSec.od) : 0));
  const uTubeLevelDropM = imbalanceMPa > 0 && surfPipeA > 0
    ? (imbalanceMPa * 1e6) / (wellFluid.density * 1000 * 9.81 * (1 + surfPipeA / surfAnnA)) : 0;
  const uTubeVolumeM3 = uTubeLevelDropM * surfPipeA;
  const recommendedUnderDisplacementM3 = Math.min(0.5, Math.max(0.1, Math.round(surfPipeA * 50 * 20) / 20));
  const balanceNotes: string[] = [];
  if (spacerVolumeAboveM3 - spacerAboveVolAnn - spacerAbovePipeVol > .001) {
    balanceNotes.push('Запрошенный верхний буфер превышает доступный объём над цементом до устья.');
  }
  let isBalanced = true;
  if (imbalanceMPa < -0.02) {
    isBalanced = false;
    balanceNotes.push(`Затрубье тяжелее труб на ${(-imbalanceMPa).toFixed(2)} МПа — после остановки цемент и буфер потекут обратно в трубы, кровля моста опустится, подъём будет «мокрым». Проверьте объёмы буферов и продавки.`);
  } else if (underDispM3 <= 1e-6) {
    balanceNotes.push(`Точное равновесие: при подъёме первых свечей трубы будут заполнены раствором («мокрый» подъём, перелив на роторе). Обычно недопродавливают ${recommendedUnderDisplacementM3.toFixed(2)} м³.`);
  } else {
    balanceNotes.push(`Недопродавка ${underDispM3.toFixed(2)} м³: трубы тяжелее затрубья на ${imbalanceMPa.toFixed(2)} МПа. После остановки уровень в трубах опустится на ≈${uTubeLevelDropM.toFixed(0)} м (${uTubeVolumeM3.toFixed(2)} м³ перетечёт в затрубье) — подъём без перелива.`);
    if (underDispM3 > 2.5 * recommendedUnderDisplacementM3) {
      balanceNotes.push(`Недопродавка больше обычной (${recommendedUnderDisplacementM3.toFixed(2)} м³): лишний цемент из труб при подъёме ляжет на кровлю моста и загрязнит её.`);
    }
  }
  if (excessPct > 0) {
    balanceNotes.push(`Запас на загрязнение ${excessPct.toFixed(0)}% (${cementExcessM3.toFixed(2)} м³): кровля по объёму ≈ ${plugTopByVolumeMD.toFixed(0)} м при проектной ${plug.topMD.toFixed(0)} м; верхние ${(plug.topMD - plugTopByVolumeMD).toFixed(0)} м — зона возможного загрязнения, кровлю проверить разгрузкой/допуском.`);
  }

  // Fluid columns
  const fluidColumns: FluidColumn[] = [];
  const mudColor = "#8B7355";
  const spacerColor = "#4FC3F7";
  const cementColor = "#B0BEC5";

  // Annulus
  fluidColumns.push({
    label: wellFluid.name, topMD: 0, bottomMD: Math.max(0, spacerAboveTopMD),
    topTVD: 0, bottomTVD: spacerAboveTopTVD,
    densityGcm3: wellFluid.density, color: mudColor, location: 'annulus',
  });
  if (spacerAboveHeightAnn > 0) {
    fluidColumns.push({
      label: spacer.name + " (верх)", topMD: Math.max(0, spacerAboveTopMD), bottomMD: annCementTopMD,
      topTVD: spacerAboveTopTVD, bottomTVD: cementTopTVD,
      densityGcm3: spacer.density, color: spacerColor, location: 'annulus',
    });
  }
  fluidColumns.push({
    label: cement.name, topMD: annCementTopMD, bottomMD: plug.bottomMD,
    topTVD: cementTopTVD, bottomTVD: plugBottomTVD,
    densityGcm3: cement.density, color: cementColor, location: 'annulus',
  });
  if (spacerBelowHeightAnn > 0) {
    fluidColumns.push({
      label: padFluid.name + " (низ)", topMD: plug.bottomMD, bottomMD: spacerBelowBottomMD,
      topTVD: plugBottomTVD, bottomTVD: spacerBelowBottomTVD,
      densityGcm3: padFluid.density, color: "#AB47BC", location: 'annulus',
    });
  }
  fluidColumns.push({
    label: wellFluid.name, topMD: spacerBelowBottomMD, bottomMD: well.wellDepthMD,
    topTVD: spacerBelowBottomTVD, bottomTVD: interpolateTVD(well.wellDepthMD, traj),
    densityGcm3: wellFluid.density, color: mudColor, location: 'annulus',
  });

  // Pipe (balanced: same depths as annulus)
  fluidColumns.push({
    label: wellFluid.name + " (труб.)", topMD: 0, bottomMD: Math.max(0, spacerAboveTopPipeMD),
    topTVD: 0, bottomTVD: tvdAt(spacerAboveTopPipeMD),
    densityGcm3: wellFluid.density, color: mudColor, location: 'pipe',
  });
  if (spacerAbovePipeHeight > 0) {
    fluidColumns.push({
      label: spacer.name + " (труб. верх)", topMD: Math.max(0, spacerAboveTopPipeMD), bottomMD: pipeCementTopMD,
      topTVD: tvdAt(spacerAboveTopPipeMD), bottomTVD: tvdAt(pipeCementTopMD),
      densityGcm3: spacer.density, color: spacerColor, location: 'pipe',
    });
  }
  fluidColumns.push({
    label: cement.name + " (труб.)", topMD: pipeCementTopMD, bottomMD: plug.bottomMD,
    topTVD: tvdAt(pipeCementTopMD), bottomTVD: plugBottomTVD,
    densityGcm3: cement.density, color: cementColor, location: 'pipe',
  });
  if (spacerBelowHeightAnn > 0 && (input.useViscousPad ?? false)) {
    fluidColumns.push({
      label: padFluid.name + " (труб. низ)", topMD: plug.bottomMD, bottomMD: spacerBelowBottomMD,
      topTVD: plugBottomTVD, bottomTVD: spacerBelowBottomTVD,
      densityGcm3: padFluid.density, color: "#AB47BC", location: 'pipe',
    });
  }

  // Pull-out and wash (with pipe-section-aware volumes)
  const pullOutDepthMD = Math.max(0, plug.topMD - pullOutAbovePlugM);
  const tripDistanceM = plug.bottomMD - pullOutDepthMD;
  const effectiveTripSpeed = tripSpeedMs > 0 ? tripSpeedMs : 0.3;
  const tripTimeSec = tripDistanceM / effectiveTripSpeed;

  const washSections = effectiveSections
    .map(s => ({ ...s, toMD: Math.min(s.toMD, pullOutDepthMD) }))
    .filter(s => s.fromMD < s.toMD);
  // Затрубье выше башмака — по внутреннему диаметру обсадной колонны, ниже — по стволу
  const shoeMD = isOpenHole ? Math.min(well.casingShoe, pullOutDepthMD) : 0;
  const washCased = shoeMD > 0 ? volumeInInterval(0, shoeMD, well.casingID, washSections) : { annVol: 0, pipeVol: 0 };
  const washOpen = volumeInInterval(shoeMD, pullOutDepthMD, boreDiam, washSections);
  const washVols = { annVol: washCased.annVol + washOpen.annVol, pipeVol: washCased.pipeVol + washOpen.pipeVol };
  let washOneCycleVolume: number;
  if (washType === 'direct') {
    washOneCycleVolume = washVols.annVol;
  } else {
    washOneCycleVolume = washVols.pipeVol;
  }
  const washVolumeM3 = washOneCycleVolume * washCycles;

  // ─── Timing calculations ───
  const volToMin = (volM3: number, qLs: number) => qLs > 0 ? (volM3 * 1000 / qLs) / 60 : 0;
  const useViscousPad = input.useViscousPad ?? false;

  // spacerBelow is ONLY used with viscous pad
  const effectiveSpacerBelowM3 = useViscousPad ? spacerVolumeBelowM3 : 0;
  const pumpTimeSpacerBelowMin = volToMin(effectiveSpacerBelowM3, pumpRateSpacerLs);
  const pumpTimeCementMin = volToMin(cementVolTotal, pumpRateCementLs);
  const pumpTimeSpacerAboveMin = volToMin(spacerAboveVolAnn + spacerAbovePipeVol, pumpRateSpacerLs);
  const pumpTimeDisplacementMin = volToMin(displacementVolume, pumpRateDisplacementLs);
  const tripTimeMin = tripTimeSec / 60;
  const washTimeMin = volToMin(washVolumeM3, pumpRateWashLs);

  // ─── Viscous pad calculations ───
  const padBottomMD = useViscousPad ? plug.bottomMD + spacerBelowHeightAnn : plug.bottomMD;
  // Pad displacement: pipe volume from surface to top of pad in pipe (plug.bottomMD)
  const padTopInPipeMD = plug.bottomMD; // pad top in pipe = plug bottom (balance)
  const padDisplacementVol = useViscousPad ? volumeInInterval(0, padTopInPipeMD, boreDiam, effectiveSections).pipeVol : 0;
  const padDisplacementTimeMin = useViscousPad ? volToMin(padDisplacementVol, pumpRateDisplacementLs) : 0;
  const padPullUpDistance = useViscousPad ? Math.max(input.padPullUpAboveM ?? 5, 1) : 0;
  const padPullUpMD = useViscousPad ? Math.max(0, plug.bottomMD - padPullUpDistance) : plug.bottomMD;
  const reverseFlushVol = useViscousPad ? volumeInInterval(0, padPullUpMD, boreDiam, effectiveSections).pipeVol : 0;
  const padTripUpTimeMin = useViscousPad ? padPullUpDistance / effectiveTripSpeed / 60 : 0;
  const reverseFlushTimeMin = useViscousPad ? volToMin(reverseFlushVol, pumpRateWashLs) : 0;
  const padTripDownTimeMin = padTripUpTimeMin;

  const safeTimeMin = 0.75 * thickeningTimeMin;
  const totalOperationTimeMin = useViscousPad
    ? (pumpTimeSpacerBelowMin + padDisplacementTimeMin + padTripUpTimeMin + reverseFlushTimeMin + padTripDownTimeMin + pumpTimeSpacerAboveMin + pumpTimeCementMin + pumpTimeDisplacementMin + tripTimeMin + washTimeMin)
    : (pumpTimeCementMin + pumpTimeSpacerAboveMin + pumpTimeDisplacementMin + tripTimeMin + washTimeMin);
  // Безопасное время ограничивает только время контакта цемента с потоком
  // (закачка цемента + верхний буфер + продавка), без подъёма труб и промывки
  const cementContactTimeMin = pumpTimeCementMin + pumpTimeSpacerAboveMin + pumpTimeDisplacementMin;
  const isTimeSafe = thickeningTimeMin > 0 ? cementContactTimeMin <= safeTimeMin : true;

  // Pumping stages
  const pumpingStages: PumpingStage[] = [];
  const washTypeText = washType === 'direct' ? 'прямая' : 'обратная';

  if (useViscousPad && spacerVolumeBelowM3 > 0) {
    // ── Viscous pad workflow ──
    pumpingStages.push({
      name: "Закачка вязкой пачки",
      fluid: `${padFluid.name} (${padFluid.density} г/см³)`,
      volumeM3: spacerVolumeBelowM3,
      timeMin: pumpTimeSpacerBelowMin,
      description: `Вязкая пачка на равновесии. Высота: ${spacerBelowHeightAnn.toFixed(1)} м. Затрубье: ${spacerBelowVolAnn.toFixed(3)} м³, трубы: ${spacerBelowVolPipe.toFixed(3)} м³`,
    });
    pumpingStages.push({
      name: "Продавка вязкой пачки",
      fluid: `${wellFluid.name} (${wellFluid.density} г/см³)`,
      volumeM3: padDisplacementVol,
      timeMin: padDisplacementTimeMin,
      description: `Продавка до равновесия пачки (${padDisplacementVol.toFixed(3)} м³). Пачка остаётся в затрубье и трубах на одной высоте. Q=${pumpRateDisplacementLs} л/с`,
    });
    pumpingStages.push({
      name: "Подъём над пачкой",
      fluid: "—",
      volumeM3: 0,
      timeMin: padTripUpTimeMin,
      description: `До ${padPullUpMD.toFixed(0)} м MD (+${padPullUpDistance.toFixed(0)} м). V=${effectiveTripSpeed.toFixed(2)} м/с`,
    });
    pumpingStages.push({
      name: "Обратная промывка (очистка)",
      fluid: wellFluid.name,
      volumeM3: reverseFlushVol,
      timeMin: reverseFlushTimeMin,
      description: `1 цикл обратной промывки трубного. V=${reverseFlushVol.toFixed(3)} м³`,
    });
    pumpingStages.push({
      name: "Спуск на кровлю пачки",
      fluid: "—",
      volumeM3: 0,
      timeMin: padTripDownTimeMin,
      description: `До ${plug.bottomMD} м MD (подошва моста). V=${effectiveTripSpeed.toFixed(2)} м/с`,
    });
    if (spacerAboveVolAnn > 0) {
      pumpingStages.push({
        name: "Верхний буфер (затрубье)",
        fluid: `${spacer.name} (${spacer.density} г/см³)`,
        volumeM3: spacerAboveVolAnn,
        timeMin: volToMin(spacerAboveVolAnn, pumpRateSpacerLs),
        description: `Буфер над цементом в затрубье (${spacerAboveVolAnn.toFixed(3)} из ${spacerVolumeAboveM3.toFixed(3)} м³). Высота: ${spacerAboveHeightAnn.toFixed(1)} м`,
      });
    }
    pumpingStages.push({
      name: "Цементный раствор",
      fluid: `${cement.name} (${cement.density} г/см³)`,
      volumeM3: cementVolTotal,
      timeMin: pumpTimeCementMin,
      description: `Интервал моста. Затрубье: ${cementHeightAnnMD.toFixed(1)} м, трубы: ${cementHeightPipeMD.toFixed(1)} м`,
    });
    if (spacerAbovePipeVol > 0) {
      pumpingStages.push({
        name: "Верхний буфер (трубное)",
        fluid: `${spacer.name} (${spacer.density} г/см³)`,
        volumeM3: spacerAbovePipeVol,
        timeMin: volToMin(spacerAbovePipeVol, pumpRateSpacerLs),
        description: `Буфер над цементом в трубном пространстве`,
      });
    }
    pumpingStages.push({
      name: "Продавка",
      fluid: `${wellFluid.name} (${wellFluid.density} г/см³)`,
      volumeM3: displacementVolume,
      timeMin: pumpTimeDisplacementMin,
      description: underDispM3 > 0 ? `Продавка с недопродавкой ${underDispM3.toFixed(2)} м³ (трубы опорожнятся при подъёме)` : "Продавка до установки равновесия",
    });
    pumpingStages.push({
      name: "Подъём инструмента",
      fluid: "—",
      volumeM3: 0,
      timeMin: tripTimeMin,
      description: `До ${pullOutDepthMD} м. V=${effectiveTripSpeed.toFixed(2)} м/с`,
    });
    pumpingStages.push({
      name: `Промывка (${washTypeText})`,
      fluid: wellFluid.name,
      volumeM3: washVolumeM3,
      timeMin: washTimeMin,
      description: `${washCycles} ц., 1 ц.= ${washOneCycleVolume.toFixed(2)} м³`,
    });
  } else {
    // ── Standard workflow (no lower buffer) ──
    // Sequence: upper spacer (annular) → cement → upper spacer (pipe) → displacement
    if (spacerAboveVolAnn > 0) {
      pumpingStages.push({
        name: "Верхний буфер (затрубье)",
        fluid: `${spacer.name} (${spacer.density} г/см³)`,
        volumeM3: spacerAboveVolAnn,
        timeMin: volToMin(spacerAboveVolAnn, pumpRateSpacerLs),
        description: `Буфер над цементом в затрубье (${spacerAboveVolAnn.toFixed(3)} из ${spacerVolumeAboveM3.toFixed(3)} м³). Высота: ${spacerAboveHeightAnn.toFixed(1)} м`,
      });
    }
    pumpingStages.push({
      name: "Цементный раствор",
      fluid: `${cement.name} (${cement.density} г/см³)`,
      volumeM3: cementVolTotal,
      timeMin: pumpTimeCementMin,
      description: `Интервал моста. Затрубье: ${cementHeightAnnMD.toFixed(1)} м, трубы: ${cementHeightPipeMD.toFixed(1)} м`,
    });
    if (spacerAbovePipeVol > 0) {
      pumpingStages.push({
        name: "Верхний буфер (трубное)",
        fluid: `${spacer.name} (${spacer.density} г/см³)`,
        volumeM3: spacerAbovePipeVol,
        timeMin: volToMin(spacerAbovePipeVol, pumpRateSpacerLs),
        description: `Буфер над цементом в трубном пространстве`,
      });
    }
    pumpingStages.push({
      name: "Продавка",
      fluid: `${wellFluid.name} (${wellFluid.density} г/см³)`,
      volumeM3: displacementVolume,
      timeMin: pumpTimeDisplacementMin,
      description: underDispM3 > 0 ? `Продавка с недопродавкой ${underDispM3.toFixed(2)} м³ (трубы опорожнятся при подъёме)` : "Продавка до установки равновесия",
    });
    pumpingStages.push({
      name: "Подъём инструмента",
      fluid: "—",
      volumeM3: 0,
      timeMin: tripTimeMin,
      description: `До ${pullOutDepthMD} м. V=${effectiveTripSpeed.toFixed(2)} м/с`,
    });
    pumpingStages.push({
      name: `Промывка (${washTypeText})`,
      fluid: wellFluid.name,
      volumeM3: washVolumeM3,
      timeMin: washTimeMin,
      description: `${washCycles} ц., 1 ц.= ${washOneCycleVolume.toFixed(2)} м³`,
    });
  }

  // Pipe sections info for process description
  const pipeSectionsInfo = effectiveSections.length > 1
    ? `\nКомпоновка инструмента:\n` + effectiveSections.map((s, i) =>
        `  ${s.name || `Секция ${i + 1}`}: ${s.fromMD}–${s.toMD} м, ∅${s.od}/${s.id} мм`
      ).join('\n')
    : '';

  let processDescription: string;
  if (useViscousPad && spacerVolumeBelowM3 > 0) {
    const padBottomMDDesc = plug.bottomMD + spacerBelowHeightAnn;
    processDescription = [
      `1. Спуск бурильного инструмента (∅${well.pipeOD} мм) до забоя вязкой пачки ${padBottomMDDesc.toFixed(1)} м MD (подошва моста ${plug.bottomMD} м + высота пачки ${spacerBelowHeightAnn.toFixed(1)} м).${pipeSectionsInfo}`,
      `2. Закачка вязкой пачки на равновесие: ${padFluid.name} (${spacerVolumeBelowM3.toFixed(2)} м³, ρ=${padFluid.density} г/см³).`,
      `   Распределение: затрубье ${spacerBelowVolAnn.toFixed(3)} м³ + трубы ${spacerBelowVolPipe.toFixed(3)} м³. Высота столба: ${spacerBelowHeightAnn.toFixed(1)} м.`,
      `   Интервал: ${padBottomMDDesc.toFixed(1)}–${plug.bottomMD} м MD. Q=${pumpRateSpacerLs} л/с, t=${pumpTimeSpacerBelowMin.toFixed(1)} мин.`,
      `3. Продавка вязкой пачки скважинной жидкостью (${padDisplacementVol.toFixed(3)} м³) до установки на равновесие. Пачка в затрубье и трубах на одной высоте. Q=${pumpRateDisplacementLs} л/с, t=${padDisplacementTimeMin.toFixed(1)} мин.`,
      `4. Подъём инструмента над пачкой до ${padPullUpMD.toFixed(0)} м MD (+${padPullUpDistance.toFixed(0)} м выше кровли пачки). V=${effectiveTripSpeed.toFixed(2)} м/с, t=${padTripUpTimeMin.toFixed(1)} мин.`,
      `5. Обратная промывка для вымыва остатков вязкой пачки из труб (${reverseFlushVol.toFixed(3)} м³). Q=${pumpRateWashLs} л/с, t=${reverseFlushTimeMin.toFixed(1)} мин.`,
      `6. Спуск инструмента на кровлю вязкой пачки / подошву моста (${plug.bottomMD} м MD). V=${effectiveTripSpeed.toFixed(2)} м/с, t=${padTripDownTimeMin.toFixed(1)} мин.`,
      spacerAboveVolAnn > 0 ? `7. Закачка верхнего буфера в затрубье (${spacerAboveVolAnn.toFixed(3)} м³ из ${spacerVolumeAboveM3.toFixed(3)} м³, высота ${spacerAboveHeightAnn.toFixed(1)} м). Q=${pumpRateSpacerLs} л/с, t=${volToMin(spacerAboveVolAnn, pumpRateSpacerLs).toFixed(1)} мин.` : null,
      `8. Закачка тампонажного раствора (${cementVolTotal.toFixed(3)} м³, ρ=${cement.density} г/см³). Q=${pumpRateCementLs} л/с, t=${pumpTimeCementMin.toFixed(1)} мин.`,
      `   Высота цемента в затрубье: ${cementHeightAnnMD.toFixed(1)} м, в трубах: ${cementHeightPipeMD.toFixed(1)} м.`,
      `   ${heightDifferenceExplanation}`,
      spacerAbovePipeVol > 0 ? `9. Закачка верхнего буфера в трубное пространство (${spacerAbovePipeVol.toFixed(3)} м³). Q=${pumpRateSpacerLs} л/с, t=${volToMin(spacerAbovePipeVol, pumpRateSpacerLs).toFixed(1)} мин.` : null,
      `10. Продавка жидкостью скважины (${displacementVolume.toFixed(3)} м³${underDispM3 > 0 ? `, недопродавка ${underDispM3.toFixed(2)} м³` : ""}). Q=${pumpRateDisplacementLs} л/с, t=${pumpTimeDisplacementMin.toFixed(1)} мин.`,
      `11. Подъём инструмента без вращения на ${pullOutAbovePlugM} м выше кровли (до ${pullOutDepthMD} м MD).`,
      `    Скорость подъёма: ${effectiveTripSpeed.toFixed(2)} м/с. Время подъёма: ${tripTimeMin.toFixed(1)} мин.`,
      `12. ${washTypeText.charAt(0).toUpperCase() + washTypeText.slice(1)} промывка: ${washCycles} цикл(а/ов), объём ${washVolumeM3.toFixed(2)} м³. Q=${pumpRateWashLs} л/с, t=${washTimeMin.toFixed(1)} мин.`,
      `    1 цикл = ${washOneCycleVolume.toFixed(2)} м³.`,
      `13. Подъём инструмента.`,
      ``,
      `Статическое давление на забое моста:`,
      `  Затрубье: ${pAnn.toFixed(2)} МПа | Трубы: ${pPipe.toFixed(2)} МПа | ΔP (трубы − затрубье): ${imbalanceMPa.toFixed(2)} МПа`,
      ...balanceNotes.map((n) => `  ${n}`),
      isOpenHole ? `\nОткрытый ствол: каверн. коэфф. = ${cavernCoeff.toFixed(2)}, эфф. диаметр = ${boreDiam.toFixed(1)} мм` : '',
    ].filter(Boolean).join('\n');
  } else {
    processDescription = [
      `1. Спуск бурильного инструмента (∅${well.pipeOD} мм) до забоя моста ${plug.bottomMD} м MD.${pipeSectionsInfo}`,
      spacerAboveVolAnn > 0 ? `2. Закачка верхнего буфера в затрубье (${spacerAboveVolAnn.toFixed(3)} м³ из ${spacerVolumeAboveM3.toFixed(3)} м³, высота ${spacerAboveHeightAnn.toFixed(1)} м). Q=${pumpRateSpacerLs} л/с, t=${volToMin(spacerAboveVolAnn, pumpRateSpacerLs).toFixed(1)} мин.` : null,
      `3. Закачка тампонажного раствора (${cementVolTotal.toFixed(3)} м³, ρ=${cement.density} г/см³). Q=${pumpRateCementLs} л/с, t=${pumpTimeCementMin.toFixed(1)} мин.`,
      `   Высота цемента в затрубье: ${cementHeightAnnMD.toFixed(1)} м, в трубах: ${cementHeightPipeMD.toFixed(1)} м.`,
      `   ${heightDifferenceExplanation}`,
      spacerAbovePipeVol > 0 ? `4. Закачка верхнего буфера в трубное пространство (${spacerAbovePipeVol.toFixed(3)} м³). Q=${pumpRateSpacerLs} л/с, t=${volToMin(spacerAbovePipeVol, pumpRateSpacerLs).toFixed(1)} мин.` : null,
      `5. Продавка жидкостью скважины (${displacementVolume.toFixed(3)} м³${underDispM3 > 0 ? `, недопродавка ${underDispM3.toFixed(2)} м³` : ""}). Q=${pumpRateDisplacementLs} л/с, t=${pumpTimeDisplacementMin.toFixed(1)} мин.`,
      `6. Подъём инструмента без вращения на ${pullOutAbovePlugM} м выше кровли (до ${pullOutDepthMD} м MD).`,
      `   Скорость подъёма: ${effectiveTripSpeed.toFixed(2)} м/с. Время подъёма: ${tripTimeMin.toFixed(1)} мин.`,
      `7. ${washTypeText.charAt(0).toUpperCase() + washTypeText.slice(1)} промывка: ${washCycles} цикл(а/ов), объём ${washVolumeM3.toFixed(2)} м³. Q=${pumpRateWashLs} л/с, t=${washTimeMin.toFixed(1)} мин.`,
      `   1 цикл = ${washOneCycleVolume.toFixed(2)} м³.`,
      `8. Подъём инструмента.`,
      ``,
      `Статическое давление на забое моста:`,
      `  Затрубье: ${pAnn.toFixed(2)} МПа | Трубы: ${pPipe.toFixed(2)} МПа | ΔP (трубы − затрубье): ${imbalanceMPa.toFixed(2)} МПа`,
      ...balanceNotes.map((n) => `  ${n}`),
      isOpenHole ? `\nОткрытый ствол: каверн. коэфф. = ${cavernCoeff.toFixed(2)}, эфф. диаметр = ${boreDiam.toFixed(1)} мм` : '',
    ].filter(Boolean).join('\n');
  }

  // ─── Stability analysis ───
  const stability = calculatePlugStability({
    plugLengthTVD: plugLenTVD,
    spacerBelowLengthTVD: spacerBelowTVD,
    boreDiameterM: boreDiam / 1000,
    pipeODm: well.pipeOD / 1000,
    cementDensityKgM3: cement.density * 1000,
    spacerDensityKgM3: (useViscousPad ? padFluid.density : spacer.density) * 1000,
    wellFluidDensityKgM3: wellFluid.density * 1000,
    cementGel10Sec: cement.gel10sec || 0,
    spacerGel10Sec: (useViscousPad ? padFluid.gel10sec : spacer.gel10sec) || 0,
    wellFluidGel10Sec: wellFluid.gel10sec || 0,
    cementGel10Min: cement.gel10min || 0,
    spacerGel10Min: (useViscousPad ? padFluid.gel10min : spacer.gel10min) || 0,
    wellFluidGel10Min: wellFluid.gel10min || 0,
    cementYP: cement.rheology.yp,
    spacerYP: (useViscousPad ? padFluid.rheology.yp : spacer.rheology.yp),
    wellFluidYP: wellFluid.rheology.yp,
    isDeviated: plugLenTVD < plugLenMD * 0.99,
    zenithDeg: plugZenithDeg,
  });

  // ═══ Устойчивость против обмена жидкостями ═══
  const support: PlugSupport = input.support ?? (plug.bottomMD >= well.wellDepthMD - 1 ? "bottom" : "fluid");
  const hasPad = useViscousPad && spacerVolumeBelowM3 > 0;
  const fx = (f: PlugFluid) => ({ name: f.name, density: f.density, gel10s: f.gel10sec, gel10min: f.gel10min, yp: f.rheology.yp });
  // Кинетика цемента в интервале моста: время загустевания (50 Вс при BHCT) пересчитывается на
  // статическую температуру моста; возраст раствора к остановке — закачка, продавка и подъём из цемента
  const temps = plugTemperatures(well, plug);
  const tStat = (temps.tTopStaticC + temps.tBottomStaticC) / 2;
  const tempK = Math.exp(-0.0205 * Math.max(0, tStat - temps.bhctC));
  const t50 = thickeningTimeMin > 0 ? thickeningTimeMin * tempK : 0;
  const cementKinetics = t50 > 0 ? { ageAtStopMin: pumpTimeCementMin + pumpTimeSpacerAboveMin + pumpTimeDisplacementMin + tripTimeMin, t30Min: 0.85 * t50, t50Min: t50 } : undefined;
  const exchangeInput: ExchangeInput = {
    cementKinetics,
    support, boreDiameterMm: boreDiam, zenithDeg: plugZenithDeg, plugLengthM: plugLenMD,
    cement: fx(cement), below: hasPad ? fx(padFluid) : fx(wellFluid),
    belowPad: hasPad ? fx(wellFluid) : undefined, padLengthM: hasPad ? spacerBelowHeightAnn : undefined,
    velocityFactor: input.exchangeVelocityFactor,
  };
  const exchange = assessPlugExchange(exchangeInput);

  // ═══ Per-interface contamination (RT fingering) ═══
  const RT_C = 4 * Math.PI;
  const zenithRad = (plugZenithDeg * Math.PI) / 180;
  const cosZ = Math.cos(zenithRad);
  const sinZ = Math.sin(zenithRad);
  const Dh = well.pipeOD > 0 ? Math.max(boreDiam - well.pipeOD, 10) / 1000 : boreDiam / 1000;

  // Helper: get gel strengths for a fluid by matching color/density
  function getGelForFluid(densityGcm3: number, color: string): { gel10min: number; yp: number } {
    if (color === cementColor) return { gel10min: cement.gel10min || 0, yp: cement.rheology.yp };
    if (color === spacerColor) return { gel10min: spacer.gel10min || 0, yp: spacer.rheology.yp };
    if (color === "#AB47BC") return { gel10min: padFluid.gel10min || 0, yp: padFluid.rheology.yp };
    return { gel10min: wellFluid.gel10min || 0, yp: wellFluid.rheology.yp };
  }

  const annularCols = fluidColumns.filter(c => c.location === 'annulus').sort((a, b) => a.topMD - b.topMD);
  const interfaceContaminations: InterfaceContamination[] = [];

  for (let i = 0; i < annularCols.length - 1; i++) {
    const upper = annularCols[i];
    const lower = annularCols[i + 1];
    const deltaRho = (upper.densityGcm3 - lower.densityGcm3) * 1000; // kg/m³
    if (deltaRho <= 10) continue; // negligible density difference

    const gUpper = getGelForFluid(upper.densityGcm3, upper.color);
    const gLower = getGelForFluid(lower.densityGcm3, lower.color);
    const GEL_FROM_YP = 3.0;
    const tauUpper = gUpper.gel10min > 0 ? gUpper.gel10min : gUpper.yp * GEL_FROM_YP;
    const tauLower = gLower.gel10min > 0 ? gLower.gel10min : gLower.yp * GEL_FROM_YP;
    const tauEff = tauUpper + tauLower;

    const rtDriving = deltaRho * 9.81 * cosZ * Dh / RT_C;
    const sf = rtDriving > 0.01 ? tauEff / rtDriving : 999;

    let contDepth = 0;
    if (sf < 1.0 && deltaRho > 0) {
      contDepth = Math.min(3.5 * Dh * (1 / Math.max(sf, 0.1) - 1), 
        lower.bottomMD - lower.topMD);
    }
    // Lateral spreading in deviated wells
    if (plugZenithDeg > 5 && deltaRho > 0 && Dh > 0) {
      const lateralDrive = deltaRho * 9.81 * sinZ * Dh;
      const lateralResist = tauEff > 0 ? tauEff : 1;
      const lateralPen = 1.5 * Dh * (lateralDrive / lateralResist);
      contDepth = Math.max(contDepth, Math.min(lateralPen, lower.bottomMD - lower.topMD));
    }

    if (contDepth > 0.01) {
      interfaceContaminations.push({
        interfaceMD: upper.bottomMD,
        depthM: Math.round(contDepth * 100) / 100,
        direction: 'down',
        fingerColor: upper.color,
        sfInterface: Math.round(sf * 100) / 100,
      });
    }
  }

  return {
    modelVersion: PLUG_MODEL_VERSION,
    annArea: annA,
    pipeArea: pipeA,
    plugLengthMD: plugLenMD,
    plugTopMD: plug.topMD,
    plugBottomMD: plug.bottomMD,
    plugTopTVD,
    plugBottomTVD,
    plugLengthTVD: plugLenTVD,
    cementVolumeAnn: Math.round(cementVolAnn * 1000) / 1000,
    cementVolumePipe: Math.round(cementVolPipe * 1000) / 1000,
    cementVolumeTotal: Math.round(cementVolTotal * 1000) / 1000,
    cementVolumeDesign: Math.round(cementVolDesign * 1000) / 1000,
    cementExcessM3: Math.round(cementExcessM3 * 1000) / 1000,
    plugTopByVolumeMD: Math.round(plugTopByVolumeMD * 10) / 10,
    underDisplacementM3: Math.round(underDispM3 * 1000) / 1000,
    recommendedUnderDisplacementM3,
    imbalanceMPa: Math.round(imbalanceMPa * 1000) / 1000,
    uTubeLevelDropM: Math.round(uTubeLevelDropM * 10) / 10,
    uTubeVolumeM3: Math.round(uTubeVolumeM3 * 1000) / 1000,
    balanceNotes,
    exchange,
    exchangeInput,
    temperatures: temps,
    spacerVolumeBelow: Math.round(effectiveSpacerBelowVol * 1000) / 1000,
    spacerVolumeAbove: Math.round(spacerVolumeAboveM3 * 1000) / 1000,
    spacerBelowHeightAnnMD: Math.round(spacerBelowHeightAnn * 100) / 100,
    spacerAboveHeightAnnMD: Math.round(spacerAboveHeightAnn * 100) / 100,
    spacerAboveVolumeAnnM3: spacerAboveVolAnn,
    cementHeightPipeMD: Math.round(cementHeightPipeMD * 100) / 100,
    cementHeightAnnMD: Math.round(cementHeightAnnMD * 100) / 100,
    heightDifferenceExplanation,
    pipeEndDepthMD: pipeEndMD,
    displacementVolume: Math.round(displacementVolume * 1000) / 1000,
    pressureAnnulus: Math.round(pAnn * 100) / 100,
    pressurePipe: Math.round(pPipe * 100) / 100,
    isBalanced,
    fluidColumns,
    pumpingStages,
    processDescription,
    thickeningTimeMin,
    pullOutDepthMD,
    washVolumeM3: Math.round(washVolumeM3 * 1000) / 1000,
    washType,
    washCycles,
    tripSpeedMs: effectiveTripSpeed,
    tripTimeSec,
    isOpenHole,
    cavernCoeff,
    boreDiamUsed: boreDiam,
    safeTimeMin: Math.round(safeTimeMin * 10) / 10,
    pumpTimeCementMin: Math.round(pumpTimeCementMin * 10) / 10,
    pumpTimeSpacerBelowMin: Math.round(pumpTimeSpacerBelowMin * 10) / 10,
    pumpTimeSpacerAboveMin: Math.round(pumpTimeSpacerAboveMin * 10) / 10,
    pumpTimeDisplacementMin: Math.round(pumpTimeDisplacementMin * 10) / 10,
    tripTimeMin: Math.round(tripTimeMin * 10) / 10,
    washTimeMin: Math.round(washTimeMin * 10) / 10,
    totalOperationTimeMin: Math.round(totalOperationTimeMin * 10) / 10,
    cementContactTimeMin: Math.round(cementContactTimeMin * 10) / 10,
    isTimeSafe,
    stability,
    pipeSectionsUsed: effectiveSections,
    plugZenithDeg: Math.round(plugZenithDeg * 10) / 10,
    useViscousPad,
    padPullUpMD: useViscousPad ? Math.round(padPullUpMD * 10) / 10 : undefined,
    reverseFlushVolume: useViscousPad ? Math.round(reverseFlushVol * 1000) / 1000 : undefined,
    interfaceContaminations,
  };
}
