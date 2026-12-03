import { turbulatorLossBetween, createTurbulatorLossCalculator } from './turbulator-flow';
import {pressureObservationKey,resolveObservationDepth,observationBounds,observationNote,type PressureObservation,type PressureObservationRequest} from './pressure-observation';
import {evaluateStopStorage,type StopStorageResult} from "./stop-storage";
import { FluidInventory, type InventorySummary } from "./fluid-inventory";
import {buildProcessContract,type ProcessContract} from "./cementing-process";
import { cavernIntervalCoeff, createAnnularGeometry } from "./well-geometry";
import { equipmentMaterialInventory, type EquipmentMaterialItem, type CalculatedCentralizerMaterials } from "./materials-equipment-inventory";
import { evaluateBasketStop, type BasketStopResult, type StopColumnSegment } from "./cement-basket-stop";
import { materialLabel, type ProductIdentity } from "./cement-product-catalog";
import type { EquipmentSelection } from "./cementing-equipment";
// Core cementing calculation formulas
import { hbFromFann, selectedRheology, rheologyInputErrors, hbFriction, flowIndexN, type FannReadings, type HBParams } from "./cement-rheology";

export interface Rheology {
  testTemperatureC?: number;
  testPressureMPaAbs?: number;
  testSource?: string;
  model?: import("./cement-rheology").RheologyModel;
  pv: number; // Пластическая вязкость, сПз
  yp: number; // ДНС (динамическое напряжение сдвига), Па
  /** Показания вискозиметра Fann 600/300/200/100/6/3 — если заданы, гидравлика считается по Гершелю–Балкли */
  fann?: FannReadings;
}

/** Выбранный закон в представлении HB (Бингам и степенная - частные случаи). Кэш по неизменяемому объекту. */
const hbCache = new WeakMap<object, HBParams | null>();
export function hbOf(r: Rheology | undefined): HBParams | undefined {
  if (!r) return undefined;
  if (hbCache.has(r)) return hbCache.get(r) ?? undefined;
  const hb = selectedRheology(r) ?? null;
  hbCache.set(r, hb);
  return hb ?? undefined;
}

/** Default rheology values when user hasn't provided them (pv=0 & yp=0) */
type FluidCategory = 'mud' | 'heavy_cement' | 'light_cement' | 'buffer' | 'displacement';

const DEFAULT_RHEOLOGY: Record<FluidCategory, Rheology> = {
  mud:          { pv: 25, yp: 25 },
  heavy_cement: { pv: 80, yp: 8 },
  light_cement: { pv: 65, yp: 6 },
  buffer:       { pv: 25, yp: 25 },
  displacement: { pv: 25, yp: 25 },
};

/** Returns user rheology if filled (pv or yp > 0), otherwise returns defaults for the category */
export function effectiveRheology(r: Rheology, category: FluidCategory): Rheology {
  if (r.model !== undefined || r.pv > 0 || r.yp > 0) return r;
  if (r.fann && hbOf(r)) {
    const r600 = Number(r.fann.r600) || 0, r300 = Number(r.fann.r300) || 0;
    return { ...r, pv: Math.max(0, r600 - r300), yp: Math.max(0, 2 * r300 - r600) * 0.4788 };
  }
  return DEFAULT_RHEOLOGY[category];
}

/** Determine cement category by density: >= 1.65 g/cm³ → heavy, otherwise light */
export function cementCategory(densityGcm3: number): FluidCategory {
  return densityGcm3 >= 1.65 ? 'heavy_cement' : 'light_cement';
}

export type AdditivePercentageType = 'bwoc' | 'bwob';

export interface Additive extends ProductIdentity {
  name: string;
  percentage: number; // % от массы цемента (bwoc) или смеси (bwob)
  percentageType: AdditivePercentageType; // тип расчёта процента
  massKg: number; // кг (автовычисляемое)
  /** Удельный вес (плотность материала), г/см³ — для расчёта рецептуры по абсолютным объёмам */
  specificGravity?: number;
  specificGravityAssumed?: boolean;
}

export interface FlowRateStep {
  rateLps: number; // л/с
  volumeM3: number; // м³; в режиме auto хранится 0, значение вычисляется
  volumeMode?: "auto" | "manual";
}

/** Старые нулевые режимы означают автоостаток; старые положительные сохраняем. */
export function isAutoVolume(step: FlowRateStep): boolean {
  return step.volumeMode === "auto" || (step.volumeMode !== "manual" && !(step.volumeM3 > 0));
}

/** Ручные объёмы не меняются. Автоматические делят доступный остаток поровну. */
export function resolveFlowRateSteps(steps: FlowRateStep[], totalVolume: number): FlowRateStep[] {
  const source = steps?.length ? steps : [{ rateLps: 5, volumeM3: 0 }];
  const manual = source.reduce((sum, st) => sum + (isAutoVolume(st) ? 0 : Math.max(0, st.volumeM3 || 0)), 0);
  const autoCount = source.filter(isAutoVolume).length;
  const remainder = Math.max(0, (totalVolume || 0) - manual);
  return source.map(st => ({ ...st, volumeM3: isAutoVolume(st) ? remainder / autoCount : Math.max(0, st.volumeM3 || 0) }));
}

/** Единый геометрический объём раствора: интервал, вымыв, стакан и зумпф. */
export function slurryDesignVolume(data: WellData, slurries: SlurryInput[], index: number): number {
  const s = slurries[index];
  if (!s || getSlurryHeight(slurries, index, data.casingDepthMD) <= 0) return 0;
  const bottom = index === slurries.length - 1 ? data.casingDepthMD : slurries[index + 1].topDepthMD;
  let volume = annularVolumeForInterval(s.topDepthMD, bottom, data.holeDiameter, data.casingOD,
    data.prevCasingID, data.prevCasingDepth, data.cavernCoeff, data.cavernIntervals);
  if (index === 0) volume += Math.max(0, s.washVolume || 0);
  if (index === slurries.length - 1) {
    if (data.ckodDepth > 0 && data.ckodDepth < data.casingDepthMD)
      volume += totalPipeVolumeForRange(data.ckodDepth, data.casingDepthMD, data.casingOD, data.casingWall, data.casingSections);
    if (data.wellDepthMD > data.casingDepthMD)
      volume += openHoleVolumeForInterval(data.casingDepthMD, data.wellDepthMD, data.holeDiameter, data.cavernCoeff, data.cavernIntervals);
  }
  return volume;
}

export interface DrillingFluid {
  base?:import('./chemical-wash-recipes').MudBase;
  libraryReference?: import("./fluid-library-reference").FluidLibraryReference;
  name: string;
  density: number; // кг/м³
  rheology: Rheology; // реология на поверхности (основная)
  rheologyBottomhole?: Rheology; // реология на забое (опционально)
  fluidLoss: number; // Водоотдача, мл/30мин
}

export interface DisplacementFluid {
  libraryReference?: import("./fluid-library-reference").FluidLibraryReference;
  name: string;
  density: number; // кг/м³
  rheology: Rheology;
  flowRateSteps: FlowRateStep[];
  compressionCoeff: number; // коэффициент сжатия (1.0 = без сжатия, 1.05 = +5%)
}

export interface TrajectoryPoint {
  md: number;    // глубина по стволу, м
  azimuth: number; // азимут, °
  zenith: number;  // зенитный угол, °
  tvd: number;     // вертикальная глубина, м
}

export interface CasingSection {
  fromMD: number; // м — начало секции (от устья)
  toMD: number;   // м — конец секции
  wallThickness: number; // мм — толщина стенки
}

export interface CavernInterval {
  fromMD: number; // м — начало интервала
  toMD: number;   // м — конец интервала
  coeff: number;  // коэффициент кавернозности
  diameterMm?: number; // измеренный эквивалентный диаметр, независимый от номинала
}

export interface ReservoirLayer {
  name: string;             // Название пласта
  topMD: number;            // Кровля, м (MD)
  bottomMD: number;         // Подошва, м (MD)
  porePressureGrad: number; // Градиент пластового давления, кПа/м
  fracGrad: number;         // Градиент ГРП, кПа/м
  absorbGrad: number;       // Градиент поглощения, кПа/м
  fluidType: string;        // Тип флюида (нефть, газ, вода)
}

export interface WellData {
  optimizerProgram?:import('./optimizer-program-record').OptimizerProgramRecord;
  optimizerCleaning?:import('./optimizer-cleaning').CleaningDesign;
  turbulatorDesign?: import("./turbulator-flow").TurbulatorDesign;
  mechanics?:import("./cement-mechanics").MechanicsSettings;
  thermal?:import("./cement-thermal").ThermalSettings;
  fluidInteractionLab?:import("./fluid-interaction-lab").FluidInteractionLab;
  pressureObservation?:PressureObservationRequest;
  stopStorage?:import("./stop-storage").StopStorageSettings;
  centralizerDesign?: import("./equipment-library-reference").CentralizerDesign;
  runningSettings?: import("./casing-running-analysis").CasingRunningSettings;
  equipment?: EquipmentSelection[];
  centralizerMaterials?: CalculatedCentralizerMaterials;
  logistics?: import("./cement-logistics").LogisticsSettings;
  basketEvaluationMin?: number;
  wellDepthMD: number;
  wellDepthTVD: number;
  casingDepthMD: number;
  holeDiameter: number; // мм
  casingOD: number; // мм
  casingWall: number; // мм (дефолт, если нет секций)
  prevCasingDepth: number;
  prevCasingID: number; // мм
  prevCasingOD: number; // мм
  ckodDepth: number;
  cementRiseHeight: number;
  cavernCoeff: number; // дефолт, если нет интервалов
  bottomTempStatic: number; // BHST °C
  bottomTempCirc: number; // BHCT °C
  pumpZoneTop: number;     // Зона ГНО — верх (MD), м. 0 = не задана
  pumpZoneBottom: number;  // Зона ГНО — низ (MD), м. 0 = не задана
  trajectory: TrajectoryPoint[];
  casingSections?: CasingSection[];
  cavernIntervals?: CavernInterval[];
  chartPresentations?: import('./chart-presentation').ChartPresentations;
  depthChartSettings?: import('./depth-chart-settings').DepthChartSettings;
  caliperLog?: import("./well-geometry").CaliperLog;
  reservoirLayers?: ReservoirLayer[];
  ckodShearPressureMPa?: number; // давление среза пробки на ЦКОД, МПа (по умолчанию 1.5)
  /** Температура нейтрального слоя / поверхности, °C (по умолчанию 15) */
  surfaceTemp?: number;
  /** Калибровочный множитель трения по факту предыдущих работ (1 — без калибровки) */
  frictionCalibration?: number;
  /** Тип обсадной колонны (для нормативной проверки) */
  casingType?: "direction" | "conductor" | "intermediate" | "production" | "liner";
  /** Профиль центрирования: отступ от стенки (standoff, %) по глубине — из модуля центрирования */
  standoffProfile?: { md: number; standoffPct: number }[];
  /** Средний standoff, %, если профиля нет (по умолчанию 67 — минимум API RP 10D-2) */
  annularStandoffPct?: number;
}

export function getCasingID(casingOD: number, casingWall: number): number {
  return casingOD - 2 * casingWall;
}

// Получить толщину стенки ОК на данной глубине MD
export function getCasingWallAtDepth(md: number, defaultWall: number, sections?: CasingSection[]): number {
  if (!sections || sections.length === 0) return defaultWall;
  for (const s of sections) {
    if (md >= s.fromMD && md < s.toMD) return s.wallThickness;
  }
  return defaultWall;
}

// Получить внутр. диаметр ОК на данной глубине
export function getCasingIDAtDepth(md: number, casingOD: number, defaultWall: number, sections?: CasingSection[]): number {
  return casingOD - 2 * getCasingWallAtDepth(md, defaultWall, sections);
}

// Получить коэффициент кавернозности на данной глубине MD
export function getCavernCoeffAtDepth(md: number, defaultCoeff: number, intervals?: CavernInterval[], nominalDiameterMm?: number): number {
  if (!intervals || intervals.length === 0) return defaultCoeff;
  for (const iv of intervals) {
    if (md >= iv.fromMD && md < iv.toMD) return cavernIntervalCoeff(iv, nominalDiameterMm ?? 0);
  }
  return defaultCoeff;
}

// Вычислить общий объём трубы от mdTop до mdBottom с учётом секций ОК
export function totalPipeVolumeForRange(
  mdTop: number, mdBottom: number, casingOD: number, defaultWall: number, sections?: CasingSection[]
): number {
  if (!sections || sections.length === 0) {
    const id = getCasingID(casingOD, defaultWall);
    return pipeVolumePerMeter(id) * Math.max(0, mdBottom - mdTop);
  }
  // Разбиваем диапазон на поддиапазоны по секциям
  const sorted = [...sections].sort((a, b) => a.fromMD - b.fromMD);
  let vol = 0;
  let cursor = mdTop;
  for (const s of sorted) {
    if (cursor >= mdBottom) break;
    // Участок до секции — дефолт
    if (cursor < s.fromMD) {
      const segEnd = Math.min(s.fromMD, mdBottom);
      const id = getCasingID(casingOD, defaultWall);
      vol += pipeVolumePerMeter(id) * (segEnd - cursor);
      cursor = segEnd;
    }
    if (cursor >= mdBottom) break;
    // Участок внутри секции
    if (cursor < s.toMD) {
      const segStart = Math.max(cursor, s.fromMD);
      const segEnd = Math.min(s.toMD, mdBottom);
      const id = getCasingID(casingOD, s.wallThickness);
      vol += pipeVolumePerMeter(id) * (segEnd - segStart);
      cursor = segEnd;
    }
  }
  // Остаток после всех секций — дефолт
  if (cursor < mdBottom) {
    const id = getCasingID(casingOD, defaultWall);
    vol += pipeVolumePerMeter(id) * (mdBottom - cursor);
  }
  return vol;
}

// Средневзвешенный внутр. диаметр ОК (для расчёта трения)
export function weightedAverageCasingID(
  mdTop: number, mdBottom: number, casingOD: number, defaultWall: number, sections?: CasingSection[]
): number {
  const totalLen = mdBottom - mdTop;
  if (totalLen <= 0) return getCasingID(casingOD, defaultWall);
  if (!sections || sections.length === 0) return getCasingID(casingOD, defaultWall);
  const totalVol = totalPipeVolumeForRange(mdTop, mdBottom, casingOD, defaultWall, sections);
  // Обратный расчёт: vol = pi/4 * (d/1000)^2 * L => d = sqrt(4*vol/pi/L) * 1000
  return Math.sqrt(4 * totalVol / Math.PI / totalLen) * 1000;
}

export interface CementSlurry {
  name: string;
  density: number;
  height: number;
  waterRatio: number;
}

export interface BufferFluid {
  chemicalRecipe?:import('./chemical-wash-recipes').ChemicalRecipeRecord;
  libraryReference?: import("./fluid-library-reference").FluidLibraryReference;
  name: string;
  bufferType?: 'chemical_wash' | 'elastic_spacer' | 'cement_wash' | 'water' | 'weighted';
  density: number; // кг/м³
  volume: number; // м³
  rheology: Rheology;
  additives: Additive[];
  flowRateSteps: FlowRateStep[];
}

export interface SlurryInput {
  libraryReference?: import("./fluid-library-reference").FluidLibraryReference;
  name: string;
  density: number; // г/см³ (input) / кг/м³ (internal)
  topDepthMD: number; // м — глубина верха цемента от устья
  rheology: Rheology;
  additives: Additive[];
  thickeningTime30Bc: number; // время загустевания до 30 Вс, мин
  thickeningTime50Bc: number; // время загустевания до 50 Вс, мин
  flowRateSteps: FlowRateStep[];
  waterRatio: number; // В/Ц (водоцементное отношение)
  yieldPerTon: number; // Выход раствора, м³/т
  washVolume?: number; // м³ — объём раствора на вымыв (только для первого/верхнего раствора)
  /** Плотность сухого тампонажного материала, г/см³ (ПЦТ — 3.15) */
  cementSG?: number;
  /** Требования технолога к раствору для подбора рецептуры (лаборатория) */
  labTargets?: import('./cement-recipe-designer').LabTargets;
}

// Вычислить высоту столба цемента для i-го раствора
// Порядок: первый в списке = у устья (верхний), последний = у забоя (нижний)
export function getSlurryHeight(slurries: SlurryInput[], index: number, casingDepthMD: number): number {
  const s = slurries[index];
  const lastIdx = slurries.length - 1;
  // Нижняя граница: дно скважины для последнего, или верх следующего для остальных
  const bottomDepth = index === lastIdx ? casingDepthMD : slurries[index + 1].topDepthMD;
  return Math.max(0, bottomDepth - s.topDepthMD);
}

// Совместимый getter для flowRateLps (берёт первый шаг или 0)
export function getFlowRateLps(steps: FlowRateStep[]): number {
  return Array.isArray(steps) && steps.length > 0 ? steps[0].rateLps : 0;
}

export interface Equipment {
  smn20: number;
  ca: number;
  skc: number;
  personnel: { role: string; count: number }[];
}

export interface SlurryVolumeResult {
  name: string;
  topMD: number;
  bottomMD: number;
  heightM: number;
  slurryVolumeM3: number;
  dryMassTons: number;
  waterVolumeM3: number;
  waterCementRatio: number;
  yieldPerTon: number;
  densityGcm3: number;
}

export interface VolumeResults {
  casingID: number;
  wellVolumePerMeter: number;
  wellVolumeWithCavern: number;
  annularVolumePerMeter: number;
  annularVolumePerMeterPrevCasing: number; // в пред. колонне
  pipeVolumePerMeter: number;
  openHoleVolumePerMeter: number; // V п.м. открытого ствола
  totalAnnularVolume: number;
  totalPipeVolume: number;
  displacementVolume: number;
  displacementVolumeWithCompression: number; // с коэф. сжатия
  equivalentDiameter: number;
  slurryVolumes: SlurryVolumeResult[];
  totalSlurryVolume: number;
  plugVolume: number; // объём цементного стакана (внутри ОК от ЦКОД до башмака), м³
  warnings?: { type: 'error' | 'warning'; message: string }[];
}

export interface CementResults {
  slurryVolume: number;
  dryMass: number;
  waterVolume: number;
  yieldPerTon: number; // Выход раствора из 1 тонны, м³/т
  waterCementRatio: number;
}

export interface HydraulicResults {
  hydrostaticPressurePipe: number;
  hydrostaticPressureAnnulus: number;
  fractureGradient: number;
  fracturePressure: number;
  safetyCoefficient: number;
  differentialPressure: number;
  stopPressure: number;
  frictionPipe: number;
  frictionAnn: number;
  maxBHP: number;
}

export interface ContactTimeResults {
  bufferHeightAnnulus: number;
  bufferVelocity: number;
  contactTime: number;
}

export interface SafeTimeResults {
  workTimeWithCement: number; // мин
  safeTime75: number; // мин (75% от загуст.)
  thickeningTime30Bc: number;
  thickeningTime50Bc: number;
  isSafe: boolean;
}

interface CementingMaterialItem {
  name: string;
  amount: number;
  unit: string;
  pricingName?: string;
  pricingCatalogName?: string;
  pricingId?: string;
}

export interface MaterialSummary {
  cementItems: CementingMaterialItem[];
  bufferItems: CementingMaterialItem[];
  equipmentItems: EquipmentMaterialItem[];
  waterForBuffers: number; // м³
  waterForCement: number; // м³
  waterReserve: number; // м³ (10%)
  waterTotal: number; // м³
}

// === Интерполяция TVD из траектории ===

/**
 * Проверяет, является ли траектория "реальной" (содержит хотя бы 2 точки с ненулевой MD).
 * Одна точка {md:0, tvd:0} считается дефолтной (нет инклинометрии).
 */
function isRealTrajectory(trajectory: TrajectoryPoint[]): boolean {
  if (!trajectory || trajectory.length < 2) return false;
  // Если все точки на md=0, траектория не задана
  return trajectory.some(p => p.md > 0);
}

/**
 * Строит fallback-траекторию для вертикальной скважины на основе wellData.
 * Если задана wellDepthTVD > 0, используется пропорция TVD/MD.
 * Иначе TVD = MD (вертикальная скважина).
 */
export function buildFallbackTrajectory(wellDepthMD: number, wellDepthTVD: number): TrajectoryPoint[] {
  const tvd = wellDepthTVD > 0 ? wellDepthTVD : wellDepthMD;
  if (wellDepthMD <= 0) return [{ md: 0, azimuth: 0, zenith: 0, tvd: 0 }];
  return [
    { md: 0, azimuth: 0, zenith: 0, tvd: 0 },
    { md: wellDepthMD, azimuth: 0, zenith: 0, tvd },
  ];
}

/**
 * Возвращает рабочую траекторию: реальную если есть, иначе fallback.
 */
export function getEffectiveTrajectory(wellData: { trajectory: TrajectoryPoint[]; wellDepthMD: number; wellDepthTVD: number }): TrajectoryPoint[] {
  if (isRealTrajectory(wellData.trajectory)) return wellData.trajectory;
  return buildFallbackTrajectory(wellData.wellDepthMD, wellData.wellDepthTVD);
}

export function interpolateTVD(md: number, trajectory: TrajectoryPoint[]): number {
  if (!trajectory || trajectory.length === 0) return md;
  if (trajectory.length === 1) {
    // Единственная точка: если md=0 и tvd=0 — нет данных, возвращаем md
    if (trajectory[0].md === 0 && trajectory[0].tvd === 0) return md;
    return trajectory[0].tvd;
  }
  
  // Сортируем по MD
  const sorted = [...trajectory].sort((a, b) => a.md - b.md);
  
  if (md <= sorted[0].md) return sorted[0].tvd;
  if (md >= sorted[sorted.length - 1].md) return sorted[sorted.length - 1].tvd;
  
  for (let i = 0; i < sorted.length - 1; i++) {
    if (md >= sorted[i].md && md <= sorted[i + 1].md) {
      const frac = (md - sorted[i].md) / (sorted[i + 1].md - sorted[i].md);
      return sorted[i].tvd + frac * (sorted[i + 1].tvd - sorted[i].tvd);
    }
  }
  return sorted[sorted.length - 1].tvd;
}

// === Автоматический расчёт TVD по методу минимальной кривизны ===

export function calculateTVDFromSurvey(trajectory: TrajectoryPoint[]): TrajectoryPoint[] {
  if (!trajectory || trajectory.length === 0) return [];
  const sorted = [...trajectory].sort((a, b) => a.md - b.md);
  const result: TrajectoryPoint[] = [{ ...sorted[0], tvd: sorted[0].tvd || sorted[0].md }];

  for (let i = 1; i < sorted.length; i++) {
    const prev = result[i - 1];
    const cur = sorted[i];
    const deltaMD = cur.md - prev.md;
    if (deltaMD <= 0) { result.push({ ...cur, tvd: prev.tvd }); continue; }

    const I1 = (prev.zenith || 0) * Math.PI / 180;
    const I2 = (cur.zenith || 0) * Math.PI / 180;
    const A1 = (prev.azimuth || 0) * Math.PI / 180;
    const A2 = (cur.azimuth || 0) * Math.PI / 180;

    // Угол поворота (dogleg angle)
    const cosBeta = Math.cos(I2 - I1) - Math.sin(I1) * Math.sin(I2) * (1 - Math.cos(A2 - A1));
    const beta = Math.acos(Math.min(1, Math.max(-1, cosBeta)));

    // Ratio factor (минимальная кривизна)
    const RF = beta > 1e-6 ? (2 / beta) * Math.tan(beta / 2) : 1;

    const deltaTVD = (deltaMD / 2) * (Math.cos(I1) + Math.cos(I2)) * RF;
    result.push({ ...cur, tvd: Math.round((prev.tvd + deltaTVD) * 100) / 100 });
  }
  return result;
}

// === Расчёт массы добавки из процента ===

export function calculateAdditiveMass(
  percentage: number,
  percentageType: AdditivePercentageType,
  baseMassKg: number // сухая масса цемента (bwoc) или общая масса смеси (bwob)
): number {
  if (percentage <= 0 || baseMassKg <= 0) return 0;
  if (percentageType === 'bwob') {
    // bwob: % от смеси (цемент + все добавки). Additive = pct/100 * blend; blend = base + additive
    // => additive = (pct/100 * base) / (1 - pct/100)
    const frac = percentage / 100;
    return frac >= 1 ? 0 : (frac * baseMassKg) / (1 - frac);
  }
  // bwoc: % от массы сухого цемента
  return (percentage / 100) * baseMassKg;
}

// TVD-интервал между двумя точками MD
export function tvdInterval(mdTop: number, mdBottom: number, trajectory: TrajectoryPoint[]): number {
  const tvdTop = interpolateTVD(mdTop, trajectory);
  const tvdBottom = interpolateTVD(mdBottom, trajectory);
  return Math.max(0, tvdBottom - tvdTop);
}

// === Базовые формулы ===

export function wellVolumePerMeter(diameterMm: number): number {
  const d = diameterMm / 1000;
  return (Math.PI / 4) * d * d;
}

export function wellVolumeWithCavern(diameterMm: number, cavCoeff: number): number {
  return wellVolumePerMeter(diameterMm) * cavCoeff;
}

export function annularVolumePerMeter(holeDiamMm: number, casingODmm: number, cavCoeff: number): number {
  const dHole = holeDiamMm / 1000;
  const dCasing = casingODmm / 1000;
  return (Math.PI / 4) * (dHole * dHole * cavCoeff - dCasing * dCasing);
}

// Межтрубное пространство (между пред. колонной и текущей)
export function interCasingVolumePerMeter(prevCasingIDmm: number, casingODmm: number): number {
  const d1 = prevCasingIDmm / 1000;
  const d2 = casingODmm / 1000;
  return (Math.PI / 4) * (d1 * d1 - d2 * d2);
}

export function pipeVolumePerMeter(casingIDmm: number): number {
  const d = casingIDmm / 1000;
  return (Math.PI / 4) * d * d;
}

export function equivalentDiameter(holeDiamMm: number, cavCoeff: number): number {
  return holeDiamMm * Math.sqrt(cavCoeff);
}

/**
 * Объём ОТКРЫТОГО ствола (без колонны) для интервала [mdTop, mdBottom] с учётом
 * поинтервального коэффициента кавернозности.
 * V_факт = V_ном · K_к, где V_ном = π/4 · d²  (на каждом подинтервале свой K_к).
 */
export function openHoleVolumeForInterval(
  mdTop: number, mdBottom: number,
  holeDiamMm: number, defaultCavCoeff: number,
  cavernIntervals?: CavernInterval[]
): number {
  const top = Math.max(0, mdTop);
  const bot = Math.max(0, mdBottom);
  if (bot <= top) return 0;
  const nominalVPM = wellVolumePerMeter(holeDiamMm); // м³/м без каверны
  if (!cavernIntervals || cavernIntervals.length === 0) {
    return nominalVPM * defaultCavCoeff * (bot - top);
  }
  const sorted = [...cavernIntervals].sort((a, b) => a.fromMD - b.fromMD);
  let vol = 0;
  let cursor = top;
  for (const iv of sorted) {
    if (cursor >= bot) break;
    if (cursor < iv.fromMD) {
      const segEnd = Math.min(iv.fromMD, bot);
      vol += nominalVPM * defaultCavCoeff * (segEnd - cursor);
      cursor = segEnd;
    }
    if (cursor >= bot) break;
    if (cursor < iv.toMD) {
      const segStart = Math.max(cursor, iv.fromMD);
      const segEnd = Math.min(iv.toMD, bot);
      vol += nominalVPM * cavernIntervalCoeff(iv, holeDiamMm) * (segEnd - segStart);
      cursor = segEnd;
    }
  }
  if (cursor < bot) vol += nominalVPM * defaultCavCoeff * (bot - cursor);
  return vol;
}

// Объём кольцевого пространства для интервала [mdTop, mdBottom] с учётом двух зон:
// 0..prevCasingDepth — межтрубное (prevCasingID vs casingOD)
// prevCasingDepth..bottom — открытый ствол (holeDiam vs casingOD, с каверн.)
// Поддержка интервалов кавернозности
export function annularVolumeForInterval(
  mdTop: number, mdBottom: number,
  holeDiamMm: number, casingODmm: number, prevCasingIDmm: number,
  prevCasingDepth: number, cavernCoeff: number,
  cavernIntervals?: CavernInterval[]
): number {
  const interCasingVPM = interCasingVolumePerMeter(prevCasingIDmm, casingODmm);

  const top = Math.max(mdTop, 0);
  const bot = Math.max(mdBottom, 0);
  if (bot <= top) return 0;

  // Участок внутри предыдущей колонны
  const prevTop = top;
  const prevBot = Math.min(bot, prevCasingDepth);
  const prevLen = Math.max(0, prevBot - prevTop);

  // Участок открытого ствола — с учётом интервалов кавернозности
  const openTop = Math.max(top, prevCasingDepth);
  const openBot = bot;
  let openHoleVol = 0;
  if (openBot > openTop) {
    if (!cavernIntervals || cavernIntervals.length === 0) {
      openHoleVol = annularVolumePerMeter(holeDiamMm, casingODmm, cavernCoeff) * (openBot - openTop);
    } else {
      // Разбиваем на подинтервалы
      const sorted = [...cavernIntervals].sort((a, b) => a.fromMD - b.fromMD);
      let cursor = openTop;
      for (const iv of sorted) {
        if (cursor >= openBot) break;
        // До интервала — дефолтный коэфф
        if (cursor < iv.fromMD) {
          const segEnd = Math.min(iv.fromMD, openBot);
          openHoleVol += annularVolumePerMeter(holeDiamMm, casingODmm, cavernCoeff) * (segEnd - cursor);
          cursor = segEnd;
        }
        if (cursor >= openBot) break;
        // Внутри интервала
        if (cursor < iv.toMD) {
          const segStart = Math.max(cursor, iv.fromMD);
          const segEnd = Math.min(iv.toMD, openBot);
          openHoleVol += annularVolumePerMeter(holeDiamMm, casingODmm, cavernIntervalCoeff(iv, holeDiamMm)) * (segEnd - segStart);
          cursor = segEnd;
        }
      }
      // Остаток — дефолт
      if (cursor < openBot) {
        openHoleVol += annularVolumePerMeter(holeDiamMm, casingODmm, cavernCoeff) * (openBot - cursor);
      }
    }
  }

  return interCasingVPM * prevLen + openHoleVol;
}

export function displacementVolume(pipeVolPerM: number, ckodDepth: number): number {
  return pipeVolPerM * ckodDepth;
}

// === Единый график продавки (несколько порций = одна продавка) ===
export interface DisplacementScheduleItem {
  name: string;
  densityGcm3: number;
  rheology: Rheology;
  rateLps: number;
  volumeM3: number;
  compressionCoeff: number;
  fluidIndex: number;
  /** Номер режима внутри порции */
  stepIndex: number;
  /** Объём задан автоматически (остаток до расчётного) */
  auto: boolean;
}

/**
 * Строит единый связанный график продавки из нескольких порций.
 * Правила:
 *  - введённые пользователем объёмы порций сохраняются как есть (не масштабируются);
 *  - недостающий до расчётного объёма продавки остаток отдаётся порциям/шагам без объёма
 *    (поровну), а если таких нет — добавляется к последнему шагу последней порции;
 *  - если введено больше расчётного объёма — лишнее срезается с конца (последние порции),
 *    т.к. пробка садится на ЦКОД раньше.
 */
export function buildDisplacementSchedule(
  displacementFluids: DisplacementFluid[],
  totalDisplacementVolM3: number
): DisplacementScheduleItem[] {
  const total = Math.max(0, totalDisplacementVolM3 || 0);
  const items: DisplacementScheduleItem[] = [];
  const openIdx: number[] = []; // шаги без заданного объёма

  (displacementFluids || []).forEach((df, fi) => {
    const rheo = effectiveRheology(df.rheology, 'displacement');
    const steps = Array.isArray(df.flowRateSteps) && df.flowRateSteps.length > 0
      ? df.flowRateSteps
      : [{ rateLps: 0, volumeM3: 0 }];
    steps.forEach((step, si) => {
      const vol = isAutoVolume(step) ? 0 : Math.max(0, step.volumeM3 || 0);
      items.push({
        name: df.name,
        densityGcm3: (df.density || 0) / 1000,
        rheology: rheo,
        rateLps: step.rateLps || 0,
        volumeM3: vol,
        compressionCoeff: df.compressionCoeff || 1.0,
        fluidIndex: fi,
        stepIndex: si,
        auto: isAutoVolume(step),
      });
      if (isAutoVolume(step)) openIdx.push(items.length - 1);
    });
  });

  if (items.length === 0) return items;

  const explicit = items.reduce((s, it) => s + it.volumeM3, 0);

  if (explicit < total - 1e-9) {
    const remainder = total - explicit;
    if (openIdx.length > 0) {
      const per = remainder / openIdx.length;
      openIdx.forEach(i => { items[i].volumeM3 = per; });
    } else {
      items[items.length - 1].volumeM3 += remainder;
    }
  } else if (explicit > total + 1e-9) {
    // срезаем с конца — пробка сядет раньше, чем всё запланированное закачано
    let excess = explicit - total;
    for (let i = items.length - 1; i >= 0 && excess > 1e-9; i--) {
      const cut = Math.min(items[i].volumeM3, excess);
      items[i].volumeM3 -= cut;
      excess -= cut;
    }
  }

  return items.filter(it => it.volumeM3 > 1e-9);
}

/** Средневзвешенные свойства всей продавки (для статических расчётов). */
export function displacementCompositeProps(schedule: DisplacementScheduleItem[]): {
  densityGcm3: number; rheology: Rheology; totalVolM3: number;
} {
  const totalVol = schedule.reduce((s, it) => s + it.volumeM3, 0);
  if (totalVol <= 0) {
    return { densityGcm3: 0, rheology: DEFAULT_RHEOLOGY.displacement, totalVolM3: 0 };
  }
  const dens = schedule.reduce((s, it) => s + it.densityGcm3 * it.volumeM3, 0) / totalVol;
  const pv = schedule.reduce((s, it) => s + it.rheology.pv * it.volumeM3, 0) / totalVol;
  const yp = schedule.reduce((s, it) => s + it.rheology.yp * it.volumeM3, 0) / totalVol;
  return { densityGcm3: dens, rheology: { pv, yp }, totalVolM3: totalVol };
}



// === Расчёт объёмов ===

export function calculateVolumes(
  data: WellData,
  slurries: SlurryInput[] = [],
  compressionCoeff: number = 1.05,
): VolumeResults {
  const casingID = getCasingID(data.casingOD, data.casingWall);
  const wellVPM = wellVolumePerMeter(data.holeDiameter);
  const openTop=Math.max(0,Math.min(data.prevCasingDepth,data.casingDepthMD));
  const openLength=Math.max(0,data.casingDepthMD-openTop);
  const wellVCav = openLength>0 ? openHoleVolumeForInterval(openTop,data.casingDepthMD,data.holeDiameter,data.cavernCoeff,data.cavernIntervals)/openLength : wellVolumeWithCavern(data.holeDiameter,data.cavernCoeff);
  const annVPM = Math.max(0,wellVCav-pipeVolumePerMeter(data.casingOD));
  const annVPMprev = interCasingVolumePerMeter(data.prevCasingID, data.casingOD);
  const pipeVPM = pipeVolumePerMeter(casingID);
  const openHoleVPM = wellVCav;
  const eqDiam = Math.sqrt(wellVCav*4/Math.PI)*1000;

  // Объём затрубного пространства с учётом интервалов кавернозности
  const totalAnnular = annularVolumeForInterval(
    0, data.casingDepthMD,
    data.holeDiameter, data.casingOD, data.prevCasingID,
    data.prevCasingDepth, data.cavernCoeff, data.cavernIntervals
  );

  // Объём трубного пространства с учётом секций ОК
  const totalPipe = totalPipeVolumeForRange(0, data.casingDepthMD, data.casingOD, data.casingWall, data.casingSections);
  const dispVol = totalPipeVolumeForRange(0, data.ckodDepth, data.casingOD, data.casingWall, data.casingSections);
  const safeCompCoeff = Math.max(compressionCoeff || 1.0, 1.0);
  const dispVolComp = dispVol * safeCompCoeff;

  // Расчёт объёмов каждого цементного раствора
  const slurryVolumes: SlurryVolumeResult[] = [];
  let totalSlurryVolume = 0;
  slurries.forEach((s, i) => {
    const h = getSlurryHeight(slurries, i, data.casingDepthMD);
    if (h > 0) {
      const lastIdx = slurries.length - 1;
      const mdBot = i === lastIdx ? data.casingDepthMD : slurries[i + 1].topDepthMD;
      let vol = annularVolumeForInterval(s.topDepthMD, mdBot, data.holeDiameter, data.casingOD, data.prevCasingID, data.prevCasingDepth, data.cavernCoeff, data.cavernIntervals);
      if (i === 0 && s.washVolume && s.washVolume > 0) vol += s.washVolume;
      const cementRes = calculateCement(vol, s.density, s.waterRatio, s.yieldPerTon);
      slurryVolumes.push({
        name: s.name,
        topMD: s.topDepthMD,
        bottomMD: mdBot,
        heightM: h,
        slurryVolumeM3: vol,
        dryMassTons: cementRes.dryMass,
        waterVolumeM3: cementRes.waterVolume,
        waterCementRatio: cementRes.waterCementRatio,
        yieldPerTon: cementRes.yieldPerTon,
        densityGcm3: s.density,
      });
      totalSlurryVolume += vol;
    }
  });

  // === Цементный стакан (внутри ОК от ЦКОД до башмака) ===
  const plugHeight = Math.max(0, data.casingDepthMD - data.ckodDepth);
  const plugVolume = plugHeight > 0 && data.ckodDepth > 0
    ? totalPipeVolumeForRange(data.ckodDepth, data.casingDepthMD, data.casingOD, data.casingWall, data.casingSections)
    : 0;

  // === Зумпф (открытый ствол ниже башмака ОК) ===
  // При продавке цемент выходит из башмака и заполняет зумпф снизу-вверх
  // Учитываем поинтервальный коэфф. кавернозности
  const ratholeLen = Math.max(0, data.wellDepthMD - data.casingDepthMD);
  const ratholeVolume = ratholeLen > 0
    ? openHoleVolumeForInterval(data.casingDepthMD, data.wellDepthMD, data.holeDiameter, data.cavernCoeff, data.cavernIntervals)
    : 0;

  // Стакан + зумпф заполняются нижним (последним) цементным раствором
  const extraBottomVolume = plugVolume + ratholeVolume;
  if (extraBottomVolume > 0 && slurryVolumes.length > 0) {
    const lastSV = slurryVolumes[slurryVolumes.length - 1];
    const sInput = slurries[slurries.length - 1];
    lastSV.slurryVolumeM3 += extraBottomVolume;
    const recalc = calculateCement(lastSV.slurryVolumeM3, sInput.density, sInput.waterRatio, sInput.yieldPerTon);
    lastSV.dryMassTons = recalc.dryMass;
    lastSV.waterVolumeM3 = recalc.waterVolume;
    lastSV.yieldPerTon = recalc.yieldPerTon;
    lastSV.waterCementRatio = recalc.waterCementRatio;
    totalSlurryVolume += extraBottomVolume;
  }

  // === Проверка: достаточен ли объём цемента, запланированный в расписании ===
  const warnings: { type: 'error' | 'warning'; message: string }[] = [];
  const requiredCementVolume = totalSlurryVolume; // кольцевой + стакан
  const scheduledCementVolume = slurries.reduce(
    (sum, s, i) => sum + resolveFlowRateSteps(s.flowRateSteps, slurryDesignVolume(data, slurries, i)).reduce((a, st) => a + st.volumeM3, 0),
    0,
  );
  if (requiredCementVolume > 0 && scheduledCementVolume < requiredCementVolume * 0.98) {
    const deficit = requiredCementVolume - scheduledCementVolume;
    warnings.push({
      type: 'error',
      message: `Объём цемента в расписании закачки (${scheduledCementVolume.toFixed(1)} м³) меньше расчётного (${requiredCementVolume.toFixed(1)} м³). Дефицит: ${deficit.toFixed(1)} м³. Цемент не поднимется до заданной высоты.`,
    });
  }

  return {
    casingID,
    wellVolumePerMeter: wellVPM,
    wellVolumeWithCavern: wellVCav,
    annularVolumePerMeter: annVPM,
    annularVolumePerMeterPrevCasing: annVPMprev,
    pipeVolumePerMeter: pipeVPM,
    openHoleVolumePerMeter: openHoleVPM,
    totalAnnularVolume: totalAnnular,
    totalPipeVolume: totalPipe,
    displacementVolume: dispVol,
    displacementVolumeWithCompression: dispVolComp,
    equivalentDiameter: eqDiam,
    slurryVolumes,
    totalSlurryVolume,
    plugVolume,
    warnings,
  };
}

// === В/Ц таблица ===

const DENSITY_TABLE: [number, number, number][] = [
  [1400, 1.706, 1.368], [1450, 1.517, 1.199], [1500, 1.365, 1.048],
  [1550, 1.241, 0.923], [1600, 1.138, 0.82], [1650, 1.05, 0.733],
  [1700, 0.975, 0.658], [1750, 0.91, 0.593], [1800, 0.853, 0.536],
  [1850, 0.803, 0.485], [1900, 0.758, 0.441], [1950, 0.718, 0.401],
  [2000, 0.683, 0.365],
];

export function getWaterCementRatio(densityKgM3: number): number {
  for (let i = 0; i < DENSITY_TABLE.length - 1; i++) {
    if (densityKgM3 >= DENSITY_TABLE[i][0] && densityKgM3 <= DENSITY_TABLE[i + 1][0]) {
      const frac = (densityKgM3 - DENSITY_TABLE[i][0]) / (DENSITY_TABLE[i + 1][0] - DENSITY_TABLE[i][0]);
      return DENSITY_TABLE[i][2] + frac * (DENSITY_TABLE[i + 1][2] - DENSITY_TABLE[i][2]);
    }
  }
  if (densityKgM3 <= DENSITY_TABLE[0][0]) return DENSITY_TABLE[0][2];
  return DENSITY_TABLE[DENSITY_TABLE.length - 1][2];
}

export function calculateCement(
  slurryVolume: number,
  densityGcm3: number,
  userWaterRatio?: number,
  userYieldPerTon?: number,
): CementResults {
  const densityKg = densityGcm3 * 1000;

  // Если пользователь задал В/Ц и выход — используем их
  if (userYieldPerTon && userYieldPerTon > 0) {
    const dryMassTons = slurryVolume / userYieldPerTon;
    const wcr = userWaterRatio && userWaterRatio > 0 ? userWaterRatio : getWaterCementRatio(densityKg);
    const waterVolume = (dryMassTons * 1000 * wcr) / 1000;
    return { slurryVolume, dryMass: dryMassTons, waterVolume, yieldPerTon: userYieldPerTon, waterCementRatio: wcr };
  }

  // Если задан только В/Ц
  if (userWaterRatio && userWaterRatio > 0) {
    const slurryMassKg = slurryVolume * densityKg;
    const dryMassKg = slurryMassKg / (1 + userWaterRatio);
    const dryMassTons = dryMassKg / 1000;
    const waterVolume = (dryMassKg * userWaterRatio) / 1000;
    const yieldPerTon = dryMassTons > 0 ? slurryVolume / dryMassTons : 0;
    return { slurryVolume, dryMass: dryMassTons, waterVolume, yieldPerTon, waterCementRatio: userWaterRatio };
  }

  // Фоллбэк: по таблице плотностей
  const wcr = getWaterCementRatio(densityKg);
  const slurryMassKg = slurryVolume * densityKg;
  const dryMassKg = slurryMassKg / (1 + wcr);
  const dryMassTons = dryMassKg / 1000;
  const waterVolume = (dryMassKg * wcr) / 1000;
  const yieldPerTon = dryMassTons > 0 ? slurryVolume / dryMassTons : 0;

  return { slurryVolume, dryMass: dryMassTons, waterVolume, yieldPerTon, waterCementRatio: wcr };
}

// === Гидравлика ===

export function hydrostaticPressure(densityGcm3: number, depthTVD: number): number {
  return densityGcm3 * depthTVD * 0.00981;
}

export function calculateHydraulics(
  data: WellData,
  slurries: SlurryInput[],
  displacementDensity: number, // г/см³ продавочной жидкости (первая порция / средняя)
  fractureGradientKpaM: number,
  drillingFluidRheology?: Rheology,
  displacementRheology?: Rheology,
  pumpRateLps?: number,
  drillingFluidDensityGcm3?: number, // г/см³ бурового раствора
  buffers?: BufferFluid[],
  displacementFluidsAll?: DisplacementFluid[], // все порции продавки (единая продавка)
  displacementTotalVolM3?: number // расчётный объём продавки, м³
): HydraulicResults {
  const traj = getEffectiveTrajectory(data);
  const bottomTVD = interpolateTVD(data.casingDepthMD, traj);

  // Трубное — продавочная жидкость от устья до ЦКОД + цемент от ЦКОД до башмака
  const lastSlurryDensity = slurries.length > 0 ? slurries[slurries.length - 1].density : displacementDensity;
  const tvdCkod = data.ckodDepth > 0 ? interpolateTVD(data.ckodDepth, traj) : bottomTVD;

  // Многопорционная продавка: столб слоями (первая закачанная порция — внизу, у ЦКОД)
  const dispSchedule = (displacementFluidsAll && displacementFluidsAll.length > 0)
    ? buildDisplacementSchedule(displacementFluidsAll, displacementTotalVolM3 ?? 0)
    : [];
  const dispComposite = dispSchedule.length > 0 ? displacementCompositeProps(dispSchedule) : null;

  let pipeDispPressure: number;
  if (dispComposite && dispComposite.totalVolM3 > 0) {
    // Высота каждой порции пропорциональна её объёму (труба до ЦКОД заполнена продавкой)
    pipeDispPressure = dispSchedule.reduce(
      (sum, it) => sum + hydrostaticPressure(it.densityGcm3, tvdCkod * (it.volumeM3 / dispComposite.totalVolM3)),
      0
    );
  } else {
    pipeDispPressure = hydrostaticPressure(displacementDensity, tvdCkod);
  }

  const pipePressure = pipeDispPressure
    + hydrostaticPressure(lastSlurryDensity, Math.max(0, bottomTVD - tvdCkod));


  // Затрубное — цемент (снизу) + буферы (выше цемента) + бур. раствор (по вертикали)
  let annulusPressure = 0;
  let cementTVDtotal = 0;
  let cementTopMD = data.casingDepthMD;
  slurries.forEach((s, i) => {
    const hMD = getSlurryHeight(slurries, i, data.casingDepthMD);
    if (hMD > 0) {
      const lastIdx = slurries.length - 1;
      const bottomMD = i === lastIdx ? data.casingDepthMD : slurries[i + 1].topDepthMD;
      const hTVD = tvdInterval(s.topDepthMD, bottomMD, traj);
      annulusPressure += hydrostaticPressure(s.density, hTVD);
      cementTVDtotal += hTVD;
      if (s.topDepthMD < cementTopMD) cementTopMD = s.topDepthMD;
    }
  });

  // Буферы (volume-weighted): размещаем выше цемента, MD-границу ищем бинарным поиском
  let bufferTVDtotal = 0;
  if (buffers && buffers.length > 0 && cementTopMD > 0) {
    const totalBufVol = buffers.reduce((s, b) => s + (b.volume || 0), 0);
    const totalBufMass = buffers.reduce((s, b) => s + (b.volume || 0) * (b.density || 0), 0);
    const bufDensityGcm3 = totalBufVol > 0 ? (totalBufMass / totalBufVol) / 1000 : 0;
    if (totalBufVol > 0 && bufDensityGcm3 > 0) {
      // Найдём MD буфера наверху так, чтобы annularVolumeForInterval(topMD, cementTopMD) == totalBufVol
      let lo = 0, hi = cementTopMD;
      for (let it = 0; it < 40; it++) {
        const mid = (lo + hi) / 2;
        const v = annularVolumeForInterval(mid, cementTopMD, data.holeDiameter, data.casingOD, data.prevCasingID, data.prevCasingDepth, data.cavernCoeff, data.cavernIntervals);
        if (v < totalBufVol) hi = mid; else lo = mid;
      }
      const bufTopMD = (lo + hi) / 2;
      bufferTVDtotal = tvdInterval(bufTopMD, cementTopMD, traj);
      annulusPressure += hydrostaticPressure(bufDensityGcm3, bufferTVDtotal);
    }
  }

  const mudHeightTVD = Math.max(0, bottomTVD - cementTVDtotal - bufferTVDtotal);
  const mudDensity = drillingFluidDensityGcm3 && drillingFluidDensityGcm3 > 0 ? drillingFluidDensityGcm3 : 1.1;
  annulusPressure += hydrostaticPressure(mudDensity, mudHeightTVD);

  const fracturePressure = (fractureGradientKpaM * bottomTVD) / 1000;

  // Потери на трение (если есть данные)
  let frictionPipe = 0;
  let frictionAnn = 0;
  const rate = pumpRateLps ?? 0;
  if (rate > 0) {
    const casingID = weightedAverageCasingID(0, data.casingDepthMD, data.casingOD, data.casingWall, data.casingSections);
    const dHydPipe = casingID;
    const pipeAreaM2 = (Math.PI / 4) * (casingID / 1000) * (casingID / 1000);
    const flowRateM3min = rate * 0.06;

    // Трубное — продавочная жидкость (по всем порциям: посекционные потери)
    const dispRheo = displacementRheology ? effectiveRheology(displacementRheology, 'displacement') : DEFAULT_RHEOLOGY.displacement;
    if (dispComposite && dispComposite.totalVolM3 > 0) {
      frictionPipe = dispSchedule.reduce((sum, it) => {
        const lenShare = data.casingDepthMD * (it.volumeM3 / dispComposite.totalVolM3);
        return sum + frictionLossWithRegime(flowRateM3min, lenShare, dHydPipe, it.rheology.pv, it.rheology.yp, pipeAreaM2, it.densityGcm3 * 1000, "pipe", hbOf(it.rheology)).pressureMPa;
      }, 0);
    } else {
      frictionPipe = frictionLossWithRegime(flowRateM3min, data.casingDepthMD, dHydPipe, dispRheo.pv, dispRheo.yp, pipeAreaM2, displacementDensity * 1000).pressureMPa;
    }


    // Затрубное — двухсекционное (межколонное + открытый ствол)
    const mudRheoH = drillingFluidRheology ? effectiveRheology(drillingFluidRheology, 'mud') : DEFAULT_RHEOLOGY.mud;
    const avgPv = slurries.length > 0 ? slurries.reduce((s, sl) => s + effectiveRheology(sl.rheology, cementCategory(sl.density)).pv, 0) / slurries.length : mudRheoH.pv;
    const avgYp = slurries.length > 0 ? slurries.reduce((s, sl) => s + effectiveRheology(sl.rheology, cementCategory(sl.density)).yp, 0) / slurries.length : mudRheoH.yp;
    const avgDensity = slurries.length > 0 ? slurries.reduce((s, sl) => s + sl.density * 1000, 0) / slurries.length : 1100;
    const standoffH = data.annularStandoffPct ?? 67;

    let frAnnTotal = 0;
    for(const cell of createAnnularGeometry(data,data.casingDepthMD).cells){
      if(cell.areaM2<=0)continue;
      const explicit=slurries.some(s=>s.rheology.model!==undefined)||mudRheoH.model!==undefined;
      if(explicit){
        const fluids=slurries.length?slurries.map(sl=>({r:effectiveRheology(sl.rheology,cementCategory(sl.density)),density:sl.density*1000})):[{r:mudRheoH,density:drillingFluidDensityGcm3?drillingFluidDensityGcm3*1000:1100}];
        for(const f of fluids){const hb=hbOf(f.r),r=frictionLossWithRegime(flowRateM3min,(cell.bottomMD-cell.topMD)/fluids.length,cell.diameterMm-data.casingOD,f.r.pv,f.r.yp,cell.areaM2,f.density,"annulus",hb);frAnnTotal+=r.pressureMPa*eccentricityFrictionFactor(standoffH,data.casingOD/cell.diameterMm,f.r.pv,f.r.yp,r.regime,hb);}
      }else{
        const r=frictionLossWithRegime(flowRateM3min,cell.bottomMD-cell.topMD,cell.diameterMm-data.casingOD,avgPv,avgYp,cell.areaM2,avgDensity,"annulus");
        frAnnTotal+=r.pressureMPa*eccentricityFrictionFactor(standoffH,data.casingOD/cell.diameterMm,avgPv,avgYp,r.regime);
      }
    }
    frictionAnn = frAnnTotal + turbulatorLossBetween(data,0,data.casingDepthMD,rate,{density:avgDensity,pv:avgPv,yp:avgYp});
  }

  const maxBHP = annulusPressure + frictionAnn;
  const safetyCoeff = fracturePressure > 0 ? maxBHP / fracturePressure : 0;
  const differentialPressure = annulusPressure - pipePressure;
  const ckodShear = data.ckodShearPressureMPa ?? 1.5;
  const stopPressure = Math.abs(differentialPressure) + frictionPipe + frictionAnn + ckodShear;

  return {
    hydrostaticPressurePipe: pipePressure,
    hydrostaticPressureAnnulus: annulusPressure,
    fractureGradient: fractureGradientKpaM,
    fracturePressure,
    safetyCoefficient: safetyCoeff,
    differentialPressure: Math.abs(differentialPressure),
    stopPressure,
    frictionPipe,
    frictionAnn,
    maxBHP,
  };
}

// === Время контакта ===

export function calculateContactTime(
  bufferVolume: number,
  annularVPM: number,
  flowRate: number
): ContactTimeResults {
  const bufferHeight = bufferVolume / annularVPM;
  const velocity = flowRate / annularVPM;
  const contactTime = bufferHeight / velocity;
  return { bufferHeightAnnulus: bufferHeight, bufferVelocity: velocity, contactTime };
}

// === BHCT ===

export function calculateBHCT(bottomTempC: number, surfaceTempC: number = 20, depthM: number = 3200): number {
  // Kutasov–Targhi (база API RP 10B): Tc = −50.64 + 804.9·Γ + (1.342 − 12.22·Γ)·Ts, Γ в °C/м
  const G = depthM > 0 ? (bottomTempC - surfaceTempC) / depthM : 0;
  if (bottomTempC >= 74.4 && bottomTempC <= 212.2 && G * 100 >= 1.51 && G * 100 <= 4.45) {
    const t = -50.64 + 804.9 * G + (1.342 - 12.22 * G) * bottomTempC;
    return Math.min(bottomTempC, Math.max(surfaceTempC, t));
  }
  const bhstF = bottomTempC * 9 / 5 + 32;
  const depthFt = depthM * 3.28084;
  const ratio = 0.7 + 0.3 * (depthFt / 15000);
  const bhctF = 68 + (bhstF - 68) * ratio;
  return (bhctF - 32) * 5 / 9;
}

// === Безопасное время ===

export function calculateSafeTime(
  workTimeWithCement: number,
  thickeningTime30Bc: number,
  thickeningTime50Bc: number
): SafeTimeResults {
  const safeTime75 = Math.round(workTimeWithCement * 100 / 75);
  const isSafe = thickeningTime30Bc >= safeTime75;
  return { workTimeWithCement, safeTime75, thickeningTime30Bc, thickeningTime50Bc, isSafe };
}

// === Материалы ===

export function calculateMaterials(
  slurries: SlurryInput[],
  buffers: BufferFluid[],
  wellData: WellData,
): MaterialSummary {
  const cementItems: CementingMaterialItem[] = [];
  const bufferItems: CementingMaterialItem[] = [];
  let waterForCement = 0;
  let waterForBuffers = 0;

  slurries.forEach((s, i) => {
    const required = slurryDesignVolume(wellData, slurries, i);
    // Недобор в режимах не уменьшает потребность; перепрокачка требует дополнительных материалов.
    const vol = Math.max(required, resolveFlowRateSteps(s.flowRateSteps, required).reduce((sum, st) => sum + st.volumeM3, 0));
    if (vol > 0) {
      const res = calculateCement(vol, s.density, s.waterRatio, s.yieldPerTon);
      const dryMassKg = res.dryMass * 1000; // тонны → кг
      const baseCement = s.labTargets?.baseCement;
      cementItems.push({ name: s.name, amount: res.dryMass, unit: "т",
        ...(baseCement && baseCement !== "auto" ? { pricingId: `cement:${baseCement}` } : {}) });
      waterForCement += res.waterVolume;
      s.additives.forEach(a => {
        const pctType = a.percentageType || 'bwoc';
        const computedMassKg = a.percentage > 0 ? calculateAdditiveMass(a.percentage, pctType, dryMassKg) : a.massKg;
        const label = pctType === 'bwob' ? `${a.percentage}% bwob` : `${a.percentage}% bwoc`;
        if (a.name && computedMassKg > 0) {
          cementItems.push({ name: `  ${materialLabel(a)} (${label})`, amount: computedMassKg, unit: "кг", pricingName: materialLabel(a), pricingCatalogName: a.name, pricingId: a.productId });
        }
      });
    }
  });

  buffers.forEach(input => {
    const b = { ...input, volume: Math.max(input.volume, resolveFlowRateSteps(input.flowRateSteps, input.volume).reduce((sum, st) => sum + st.volumeM3, 0)) };
    bufferItems.push({ name: b.name, amount: b.volume, unit: "м³" });
    const bufferMassKg = b.volume * b.density; // density в кг/м³
    // Вода в буфере = общий объём минус объём твёрдых добавок (плотность добавок ~1200 кг/м³)
    let additivesVolumeM3 = 0;
    b.additives.forEach(a => {
      const computedMassKg = a.percentage > 0 ? (a.percentage / 100) * bufferMassKg : a.massKg;
      if (computedMassKg > 0) additivesVolumeM3 += computedMassKg / (a.specificGravity && a.specificGravity > 0 ? a.specificGravity * 1000 : 1200);
      if (a.name && computedMassKg > 0) {
        bufferItems.push({ name: `  ${materialLabel(a)}${a.percentage > 0 ? ` (${a.percentage}% от массы буфера)` : " (доза в кг)"}`, amount: computedMassKg, unit: "кг", pricingName: materialLabel(a), pricingCatalogName: a.name, pricingId: a.productId });
      }
    });
    waterForBuffers += Math.max(0, b.volume - additivesVolumeM3);
  });

  const waterReserve = (waterForCement + waterForBuffers) * 0.1;
  const waterTotal = waterForCement + waterForBuffers + waterReserve;

  return {
    cementItems,
    bufferItems,
    equipmentItems: equipmentMaterialInventory(wellData),
    waterForBuffers,
    waterForCement,
    waterReserve,
    waterTotal,
  };
}

// === Профиль давлений для графиков ===

export type AnnularFluidType = 'mud' | 'buffer' | 'cement' | 'displacement';

export interface PressurePoint {
  stageId?:string; fluidId?:string; eventId?:string; processKind?:import("./cementing-process").ProcessStage["kind"]|"start"|"postStop";
  /** Conservative fixed-density transport; interval averages end at this frame. */
  transportColumns?:{pipe:{fluidId:string;fluidType:AnnularFluidType|'void';topMD:number;botMD:number;volumeM3:number}[];annulus:{fluidId:string;fluidType:AnnularFluidType;topMD:number;botMD:number;volumeM3:number}[]};
  cumulativeReturnM3?:number; pipeVoidM3?:number; shoeRateLps?:number;
  inventoryResidualKg?:number;
  stage: string;
  time: number;
  surfacePressure: number;
  bottomholePressure: number;
  fracturePressure: number;
  cumulativeVolume: number;
  pumpRateLps: number;
  annularReturnRate: number; // л/с — скорость выхода на устье
  flowRegimeAnn: number; // 0 = ламинарный, 1 = турбулентный (затрубье)
  reynoldsAnn: number; // число Рейнольдса затрубья
  maxSafeRateLps: number; // макс. производительность без ГРП, л/с
  densityGcm3: number; // плотность закачиваемой жидкости, г/см³
  // Annular fluid composition (heights in meters from bottom)
  annMudHeightM: number;
  annBufferHeightM: number;
  annCementHeightM: number;
  annDisplHeightM: number;
  freefallSettledM3: number;
  annularVelocityMps?: number; // м/с — средняя скорость восходящего потока в затрубье (нижняя секция)
  // === ЭЦП (Эквивалентная Циркуляционная Плотность) ===
  ecdAtBottomGcm3?: number;       // ЭЦП на забое, г/см³
  ecdAtPrevShoeGcm3?: number;     // ЭЦП на башмаке предыдущей колонны, г/см³
  ecdStaticAtBottomGcm3?: number; // Статическая ЭЦП на забое (без трения), г/см³
  fracGradEcdGcm3?: number;       // Градиент ГРП в единицах плотности, г/см³
  porePressureEcdGcm3?: number;   // Пластовое давление в единицах плотности, г/см³
  /** Давление на устье без трения (разность гидростатик затрубья и трубы), МПа */
  surfaceStaticMPa?: number;
}

/** ЭЦП = (P_гидростат + ΔP_трение) / (0.00981 × TVD). Результат в г/см³. */
export function calculateECD(hydrostaticMPa: number, frictionMPa: number, tvdM: number): number {
  if (tvdM <= 0) return 0;
  return (hydrostaticMPa + frictionMPa) / (0.00981 * tvdM);
}

export interface StageBoundary {
  time: number;
  label: string;
}

export interface ZoneCheck {
  name: string;
  depthMD: number;
  depthTVD: number;
  /** Допустимое давление (мин. из ГРП и поглощения), МПа */
  limitMPa: number;
  limitKind: "ГРП" | "поглощение";
  /** Максимальное давление в затрубье на этой глубине за всю операцию, МПа */
  maxPressureMPa: number;
  maxAtStage: string;
  maxAtTimeMin: number;
  marginMPa: number;
  /** Пластовое давление на глубине, МПа (0 — не задано) */
  porePressureMPa: number;
  /** Минимальное давление в затрубье за операцию (контроль проявления), МПа */
  minPressureMPa: number;
}

/** Огибающая давления в затрубье на глубине за всю операцию */
export interface DepthEnvelopePoint {
  md: number; tvd: number;
  /** максимальное давление (с трением) за операцию, МПа */
  maxPressureMPa: number;
  /** минимальное давление при циркуляции (с трением), МПа */
  minPressureMPa: number;
  /** минимальное гидростатическое давление за операцию (без трения), МПа */
  minHydrostaticMPa: number;
  /** гидростатика после продавки при потере гидростатики цементом в ОЗЦ (цемент — столб воды затворения), МПа */
  wocHydrostaticMPa: number;
  /** пластовое давление задано пластом (иначе — нормальное 10 кПа/м в открытом стволе) */
  poreFromLayer: boolean;
  maxAtStage: string;
  porePressureMPa: number | null;
  /** давление ГРП / поглощения (открытый ствол и пласты), МПа */
  fracPressureMPa: number | null;
}

export interface PressureProfileResult {
  mechanicalProfiles?:{depths:number[];frames:{timeMin:number;stage:string;pipeMPa:number[];pipeBelowMPa:number[];annulusMPa:number[];pipeFrictionMPa:number[];annulusFrictionMPa:number[];issues:string[]}[]};
  observation?:PressureObservation;
  stopStorage?:StopStorageResult;
  processContract?:ProcessContract;
  processEvents?:ProcessContract["events"];
  processAudit?:{pumpedVolumeM3:number;plannedWellVolumeM3:number;differenceM3:number;reason:string};
  inventory?:InventorySummary & { maxStepResidualKg:number; maxStepResidualM3:number; limitations:string[] };
  basketStop?: BasketStopResult;
  /** огибающие давления по глубине (пусто в быстром режиме) */
  envelope: DepthEnvelopePoint[];
  zoneChecks: ZoneCheck[];
  points: PressurePoint[];
  safeWorkingTimeMin: number;
  cementStartTime: number;
  stopTime: number;
  stageBoundaries: StageBoundary[];
  equilibriumTimeMin: number; // время выхода на равновесие после остановки, мин
}

export function calculatePressureProfile(
  wellData: WellData,
  slurries: SlurryInput[],
  buffers: BufferFluid[],
  drillingFluid: DrillingFluid,
  displacementFluids: DisplacementFluid[],
  fractureGradient: number,
  displacementVol: number,
  flushTimeMin: number = 10,
  flushVolumeM3: number = 0,
  /** fast — без расчёта макс. безопасного расхода в каждой точке (для оптимизатора) */
  opts: { fast?: boolean; optimizer?: boolean; mechanicalDepths?:number[] } = {},
): PressureProfileResult {
  // The optimizer needs actual pressures at all check points, not inverse-rate curves or report envelopes.
  const diagnostics = !opts.fast && !opts.optimizer;
  const toolLoss = createTurbulatorLossCalculator(wellData);
  const rheologyErrors=rheologyInputErrors({drillingFluid,slurries,buffers,displacementFluids});if(rheologyErrors.length)throw new Error(rheologyErrors.join("\n"));
  const observationSourceKey=wellData.pressureObservation&&diagnostics?pressureObservationKey(wellData,slurries,buffers,drillingFluid,displacementFluids,fractureGradient,displacementVol,flushTimeMin,flushVolumeM3):undefined;
  const points: PressurePoint[] = [];
  slurries = slurries.map((s) => ({
    ...s,
    rheology: s.rheology ?? { pv: 0, yp: 0 },
    additives: Array.isArray(s.additives) ? s.additives : [],
    flowRateSteps: Array.isArray(s.flowRateSteps) && s.flowRateSteps.length > 0 ? s.flowRateSteps : [{ rateLps: 0, volumeM3: 0 }],
  }));
  buffers = buffers.map((b) => ({
    ...b,
    rheology: b.rheology ?? { pv: 0, yp: 0 },
    additives: Array.isArray(b.additives) ? b.additives : [],
    flowRateSteps: Array.isArray(b.flowRateSteps) && b.flowRateSteps.length > 0 ? b.flowRateSteps : [{ rateLps: 0, volumeM3: 0 }],
  }));
  displacementFluids = displacementFluids.map((df) => ({
    ...df,
    rheology: df.rheology ?? { pv: 0, yp: 0 },
    flowRateSteps: Array.isArray(df.flowRateSteps) && df.flowRateSteps.length > 0 ? df.flowRateSteps : [{ rateLps: 0, volumeM3: 0 }],
    compressionCoeff: df.compressionCoeff || 1.0,
  }));
  const traj = getEffectiveTrajectory(wellData);
  const bottomTVD = interpolateTVD(wellData.casingDepthMD, traj);
  const fracP = (fractureGradient * bottomTVD) / 1000;
  const casingID = weightedAverageCasingID(0, wellData.casingDepthMD, wellData.casingOD, wellData.casingWall, wellData.casingSections);
  const dHydPipe = casingID;
  const geometry = createAnnularGeometry(wellData, wellData.casingDepthMD);
  const annVPM = geometry.at(Math.max(0,wellData.casingDepthMD-1e-7))?.areaM2 ?? 0;
  const pipeAreaM2 = (Math.PI / 4) * (casingID / 1000) * (casingID / 1000);

  // === Двухсекционная модель затрубья ===
  // Верх: от устья до башмака предыдущей колонны — межколонное пространство (prevCasingID × casingOD)
  // Низ: от башмака предыдущей колонны до забоя — открытый ствол (holeDiameter × casingOD)
  const prevShoe = wellData.prevCasingDepth || 0;

  // === Константы ЭЦП (доступны во всех push'ах) ===
  const prevShoeTVD = interpolateTVD(prevShoe, traj);
  const fracGradEcdGcm3 = fractureGradient > 0 ? fractureGradient / 9.81 : 0;
  const maxPorePressureGrad = wellData.reservoirLayers && wellData.reservoirLayers.length > 0
    ? Math.max(...wellData.reservoirLayers.map(r => r.porePressureGrad || 0))
    : 0;
  const porePressureEcdGcm3 = maxPorePressureGrad > 0 ? maxPorePressureGrad / 9.81 : 0;

  const mudDensityGcm3 = drillingFluid.density / 1000;
  // Начальная гидростатика — затрубье заполнено буровым раствором
  const hydroMudFull = hydrostaticPressure(mudDensityGcm3, bottomTVD);

  let cumTime = 0;
  let cumVol = 0;
  let cementStartTime = 0;
  let equilibriumTimeMin = 0; // время выхода на равновесие после остановки, мин

  const mudRheo = effectiveRheology(drillingFluid.rheology, 'mud');

  const avgCasingID = weightedAverageCasingID(0, wellData.casingDepthMD, wellData.casingOD, wellData.casingWall, wellData.casingSections);
  const pipeCapacity = totalPipeVolumeForRange(0, wellData.casingDepthMD, wellData.casingOD, wellData.casingWall, wellData.casingSections);
  const pipeVPM = wellData.casingDepthMD > 0 ? pipeCapacity / wellData.casingDepthMD : pipeVolumePerMeter(avgCasingID);
  interface PumpBatch { densityGcm3: number; volumeM3: number; fluidType: AnnularFluidType; pv?: number; yp?: number; hb?: HBParams; }
  type TrackedFluid=Omit<PumpBatch,'volumeM3'> & {fluidId:string};
  const inventory=new FluidInventory<TrackedFluid>(pipeCapacity,geometry.totalVolume,{fluidId:'mud:initial',densityGcm3:mudDensityGcm3,fluidType:'mud',pv:mudRheo.pv,yp:mudRheo.yp,hb:hbOf(mudRheo)});
  let maxStepResidualKg=0,maxStepResidualM3=0;
  function inventoryFrame(){
    const a=inventory.summary();maxStepResidualKg=Math.max(maxStepResidualKg,a.maxResidualKg);maxStepResidualM3=Math.max(maxStepResidualM3,a.maxResidualM3,Math.abs(a.geometryResidualM3));
    const pipe:NonNullable<PressurePoint['transportColumns']>['pipe']=[];
    let volume=inventory.pipeVoidM3;
    if(volume>1e-10)pipe.push({fluidId:'void',fluidType:'void',topMD:0,botMD:pipeDepthAtVolume(volume),volumeM3:volume});
    for(const b of [...inventory.pipe].reverse()){
      const topMD=pipeDepthAtVolume(volume);volume+=b.volumeM3;
      pipe.push({fluidId:b.fluidId,fluidType:b.fluidType,topMD,botMD:pipeDepthAtVolume(volume),volumeM3:b.volumeM3});
    }
    let bot=wellData.casingDepthMD;
    const annulus:NonNullable<PressurePoint['transportColumns']>['annulus']=[];
    for(const b of [...inventory.annulus].reverse()){
      const topMD=geometry.depthAboveVolume(bot,b.volumeM3);
      annulus.push({fluidId:b.fluidId,fluidType:b.fluidType,topMD,botMD:bot,volumeM3:b.volumeM3});bot=topMD;
    }
    return {transportColumns:{pipe,annulus},cumulativeReturnM3:a.returnedM3,pipeVoidM3:a.pipeVoidM3,inventoryResidualKg:a.maxResidualKg};
  }

  function pipeDepthAtVolume(volume:number){
    if(!wellData.casingSections?.length)return Math.min(wellData.casingDepthMD,volume/pipeVPM);
    let lo=0,hi=wellData.casingDepthMD;
    for(let i=0;i<35;i++){const mid=(lo+hi)/2;const v=totalPipeVolumeForRange(0,mid,wellData.casingOD,wellData.casingWall,wellData.casingSections);if(v<volume)lo=mid;else hi=mid;}
    return (lo+hi)/2;
  }
  let currentFreefallSettled = 0;

  // Annular profile helper — compute fluid heights by type from exitBatches

  function calcAnnularProfile(): { mudH: number; bufferH: number; cementH: number; displH: number } {
    const result = { mudH: 0, bufferH: 0, cementH: 0, displH: 0 };
    for(const c of annColumn()){
      const height=c.bot-c.top;
      if(c.fluidType==='cement')result.cementH+=height;
      else if(c.fluidType==='buffer')result.bufferH+=height;
      else if(c.fluidType==='displacement')result.displH+=height;
      else result.mudH+=height;
    }

    return result;
  }

  const initProfile = calcAnnularProfile();
  const initEcd = bottomTVD > 0 ? hydroMudFull / (0.00981 * bottomTVD) : 0;
  points.push({ ...inventoryFrame(),stage: "Начало", time: 0, surfacePressure: 0, bottomholePressure: hydroMudFull, fracturePressure: fracP, cumulativeVolume: 0, pumpRateLps: 0, annularReturnRate: 0, flowRegimeAnn: 0, reynoldsAnn: 0, maxSafeRateLps: 0, densityGcm3: mudDensityGcm3, annMudHeightM: initProfile.mudH, annBufferHeightM: initProfile.bufferH, annCementHeightM: initProfile.cementH, annDisplHeightM: initProfile.displH, freefallSettledM3: 0, annularVelocityMps: 0, ecdAtBottomGcm3: initEcd, ecdStaticAtBottomGcm3: initEcd, ecdAtPrevShoeGcm3: mudDensityGcm3, fracGradEcdGcm3, porePressureEcdGcm3 });

  const processContract=buildProcessContract({wellData,drillingFluid,slurries,buffers,displacementFluids,fractureGradient,flushTimeMin,flushVolumeM3},displacementVol);
  const stages=processContract.stages.map(st=>{
    const f=processContract.fluids.find(f=>f.id===st.fluidId)!;
    const rheology=effectiveRheology(f.rheology,f.kind==='cement'?cementCategory(f.densityKgM3/1000):f.kind==='buffer'?'buffer':f.kind==='displacement'?'displacement':'mud');
    return {id:st.id,fluidId:st.fluidId,kind:st.kind,name:st.name,volume:st.volumeM3,densityGcm3:f.densityKgM3/1000,pv:rheology.pv,yp:rheology.yp,hb:hbOf(rheology),rateLps:st.rateLps,isCement:st.kind==='cement',compressionCoeff:st.compressionCoeff,durationMin:st.kind==='surfaceFlush'?st.durationMin??undefined:undefined,isFlushPause:st.kind==='surfaceFlush',fluidType:st.kind==='surfaceFlush'?'mud' as AnnularFluidType:f.kind as AnnularFluidType};
  });
  const stageFrameRanges:{index:number;stageId:string;fluidId:string;timeMin:number;kind:import("./cementing-process").ProcessStage["kind"]}[]=[];


  let cementStartFound = false;

  // Отслеживаем границы этапов (группируем продавку)
  const stageBoundaries: StageBoundary[] = [];
  let prevGroupLabel = "";

  // Вычисляет гидростатику ТРУБЫ с учётом текущих флюидов
  // Труба заполняется сверху: последний закачанный флюид — у устья, старый — у забоя
  function calcPipeHydrostatic(state=inventory): number {
    let pressure=0,volume=state.pipeVoidM3;
    for(const batch of [...state.pipe].reverse()){
      const topMD=pipeDepthAtVolume(volume);volume+=batch.volumeM3;
      const botMD=pipeDepthAtVolume(volume);
      pressure+=batch.densityGcm3*Math.max(0,interpolateTVD(botMD,traj)-interpolateTVD(topMD,traj))*0.00981;
    }
    return pressure;
  }

  // Вычисляет гидростатику ЗАТРУБЬЯ
  // Флюид выходит из трубы снизу и поднимается в затрубье.
  // Порядок выхода: сначала исходный буровой из трубы, потом закачанные флюиды по порядку.
  // В затрубье: самый свежий флюид внизу (у забоя), самый старый — вверху.
  function calcAnnularHydrostatic(state=inventory): number {
    return hydroFromColumn(annColumn(false,state),wellData.casingDepthMD);
  }
  function calcAnnularHydrostaticAtDepth(targetMD:number,cementAsWater=false):number {
    return hydroFromColumn(annColumn(cementAsWater),Math.min(targetMD,wellData.casingDepthMD));
  }

  // ═══ Послойное трение в затрубье и проверка по пластам ═══
  interface AnnSeg { topMD: number; bottomMD: number; density: number; pv: number; yp: number; hb?: HBParams }
  const avgBy = <T,>(arr: T[], w: (x: T) => number, f: (x: T) => number, def: number) => {
    const W = arr.reduce((a, x) => a + w(x), 0);
    return W > 0 ? arr.reduce((a, x) => a + w(x) * f(x), 0) / W : def;
  };
  const slurryRheo = slurries.map((sl) => effectiveRheology(sl.rheology, cementCategory(sl.density)));
  const cementPvDef = avgBy(slurries.map((sl, i) => ({ sl, r: slurryRheo[i] })), (x) => getSlurryHeight(slurries, slurries.indexOf(x.sl), wellData.casingDepthMD) || 1, (x) => x.r.pv, 60);
  const cementYpDef = avgBy(slurries.map((sl, i) => ({ sl, r: slurryRheo[i] })), (x) => getSlurryHeight(slurries, slurries.indexOf(x.sl), wellData.casingDepthMD) || 1, (x) => x.r.yp, 8);
  const bufRheo = buffers.map((b) => effectiveRheology(b.rheology, 'buffer'));
  const bufferPvDef = avgBy(buffers.map((b, i) => ({ b, r: bufRheo[i] })), (x) => x.b.volume || 1, (x) => x.r.pv, 25);
  const bufferYpDef = avgBy(buffers.map((b, i) => ({ b, r: bufRheo[i] })), (x) => x.b.volume || 1, (x) => x.r.yp, 25);
  const rheoForBatch = (b: { fluidType: AnnularFluidType; pv?: number; yp?: number; hb?: HBParams }): { pv: number; yp: number; hb?: HBParams } => {
    if (b.pv !== undefined && b.yp !== undefined) return { pv: b.pv, yp: b.yp, hb: b.hb };
    if (b.fluidType === 'cement') return { pv: cementPvDef, yp: cementYpDef };
    if (b.fluidType === 'buffer') return { pv: bufferPvDef, yp: bufferYpDef };
    return { pv: mudRheo.pv, yp: mudRheo.yp, hb: hbOf(mudRheo) };
  };

  /** Сегменты затрубья снизу вверх по текущему состоянию закачки (та же логика заполнения, что и гидростатика). */
  function annularSegments(): AnnSeg[] {
    const segs: AnnSeg[] = [];
    const exit=inventory.annulus;
    let bottom = wellData.casingDepthMD;
    for (let i = exit.length - 1; i >= 0 && bottom > 0; i--) {
      let vol = exit[i].volumeM3;
      const r = rheoForBatch(exit[i]);
      const top=geometry.depthAboveVolume(bottom,vol);
      if(bottom>top)segs.push({topMD:top,bottomMD:bottom,density:exit[i].densityGcm3*1000,pv:r.pv,yp:r.yp,hb:r.hb});
      bottom=top;
    }
    if (bottom > 0) segs.push({ topMD: 0, bottomMD: bottom, density: mudDensityGcm3 * 1000, pv: mudRheo.pv, yp: mudRheo.yp, hb: hbOf(mudRheo) });
    return segs;
  }

  const SUBSTEP_M = opts.fast ? 100 : 50;
  /** Калибровка по факту: множитель на все потери на трение */
  const kFriction = wellData.frictionCalibration && wellData.frictionCalibration > 0 ? wellData.frictionCalibration : 1;
  const standoffProf = wellData.standoffProfile && wellData.standoffProfile.length > 0
    ? [...wellData.standoffProfile].sort((a, b) => a.md - b.md) : null;
  function standoffAt(md: number): number {
    const prof = standoffProf;
    if (prof) {
      if (md <= prof[0].md) return prof[0].standoffPct;
      if (md >= prof[prof.length - 1].md) return prof[prof.length - 1].standoffPct;
      let lo = 0, hi = prof.length - 1; // бинарный поиск: профиль центрирования — сотни точек
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (prof[mid].md < md) lo = mid; else hi = mid; }
      const a = prof[lo], b = prof[hi];
      return a.standoffPct + ((md - a.md) / Math.max(1e-6, b.md - a.md)) * (b.standoffPct - a.standoffPct);
    }
    return wellData.annularStandoffPct ?? 67;
  }

  /** Трение в затрубье от глубины depthMD до устья (сумма по сегментам выше depthMD). */
  function annFrictionAbove(flowRateM3min: number, depthMD: number, segs: AnnSeg[]): FrictionResult {
    if (flowRateM3min <= 0 || depthMD <= 0) return { pressureMPa: 0, reynolds: 0, regime: 0 };
    let p = 0, re = 0, regime = 0, reported = false;
    for (const sg of segs) {
      const top = sg.topMD, bot = Math.min(sg.bottomMD, depthMD);
      if (bot <= top) continue;
      let z = bot;
      while (z > top + 1e-6) {
        const cell=geometry.at(Math.max(0,z-1e-7))!;
        const zTop = Math.max(top, z - SUBSTEP_M, cell.topMD);
        const len = z - zTop;
        const lower = (z + zTop) / 2 > prevShoe;
        const dh = cell.diameterMm-wellData.casingOD;
        const area = cell.areaM2;
        const outer = cell.diameterMm;
        const r = frictionLossWithRegime(flowRateM3min, len, dh, sg.pv, sg.yp, area, sg.density, "annulus", sg.hb);
        const f = eccentricityFrictionFactor(standoffAt((z + zTop) / 2), wellData.casingOD / outer, sg.pv, sg.yp, r.regime, sg.hb);
        p += r.pressureMPa * f;
        if (!reported && lower) { re = r.reynolds; regime = r.regime; reported = true; }
        z = zTop;
      }
    }
    const tools=segs.reduce((sum,sg)=>sum+toolLoss(Math.max(0,sg.topMD),Math.min(depthMD,sg.bottomMD),flowRateM3min/.06,sg),0);
    return { pressureMPa: p * kFriction + tools, reynolds: re, regime };
  }

  // Точки проверки: забой (общий градиент ГРП) + кровля и подошва каждого пласта (мин. из ГРП и поглощения)
  interface CheckPt { name: string; md: number; tvd: number; limit: number; kind: "ГРП" | "поглощение"; pore: number; maxP: number; maxStage: string; maxT: number; minP: number }
  const checks: CheckPt[] = [];
  checks.push({ name: "Забой (башмак)", md: wellData.casingDepthMD, tvd: bottomTVD, limit: fracP, kind: "ГРП", pore: 0, maxP: 0, maxStage: "", maxT: 0, minP: Infinity });
  (wellData.reservoirLayers ?? []).forEach((L) => {
    [L.topMD, L.bottomMD].forEach((md, j) => {
      if (!(md > 0) || md > wellData.casingDepthMD) return;
      const tvd = interpolateTVD(md, traj);
      const fr = L.fracGrad > 0 ? (L.fracGrad * tvd) / 1000 : Infinity;
      const ab = L.absorbGrad > 0 ? (L.absorbGrad * tvd) / 1000 : Infinity;
      const limit = Math.min(fr, ab);
      if (!Number.isFinite(limit)) return;
      checks.push({
        name: `${L.name || "Пласт"} — ${j === 0 ? "кровля" : "подошва"}`, md, tvd, limit,
        kind: ab <= fr ? "поглощение" : "ГРП", pore: L.porePressureGrad > 0 ? (L.porePressureGrad * tvd) / 1000 : 0,
        maxP: 0, maxStage: "", maxT: 0, minP: Infinity,
      });
    });
  });

  function pressureAt(md: number, rateM3min: number, segs: AnnSeg[]): number {
    return calcAnnularHydrostaticAtDepth(md) + annFrictionAbove(rateM3min, md, segs).pressureMPa;
  }
  function trackZones(rateM3min: number, segs: AnnSeg[], stage: string, t: number) {
    for (const c of checks) {
      const pr = pressureAt(c.md, rateM3min, segs);
      if (pr > c.maxP) { c.maxP = pr; c.maxStage = stage; c.maxT = t; }
      const pStatic = calcAnnularHydrostaticAtDepth(c.md);
      if (pStatic < c.minP) c.minP = pStatic;
    }
  }
  /** Столб жидкостей в затрубье (интервалы сверху вниз не упорядочены): заполнение от забоя вверх по объёмам. */
  function annColumn(cementAsWater = false, state=inventory): StopColumnSegment[] {
    const batches=state.annulus.map(b=>({rho:cementAsWater&&b.fluidType==='cement'?1:b.densityGcm3,vol:b.volumeM3,fluidType:b.fluidType}));
    const out: StopColumnSegment[] = [];
    let bot = wellData.casingDepthMD;
    for (let i = batches.length - 1; i >= 0 && bot > 0; i--) {
      const top=geometry.depthAboveVolume(bot,batches[i].vol);
      if(bot>top)out.push({top,bot,rho:batches[i].rho,fluidType:batches[i].fluidType});
      bot=top;
    }
    if (bot > 0) out.push({ top: 0, bot, rho: mudDensityGcm3, fluidType: "mud" });
    return out;
  }
  function hydroFromColumn(col: { top: number; bot: number; rho: number }[], md: number): number {
    let p = 0;
    for (const c of col) {
      if (c.top >= md) continue;
      const b = Math.min(c.bot, md);
      p += c.rho * Math.max(0, interpolateTVD(b, traj) - interpolateTVD(c.top, traj)) * 0.00981;
    }
    return p;
  }

  // ═══ Огибающие давления по глубине за всю операцию (макс./мин. давление в затрубье, мин. гидростатика) ═══
  const ENV_N = diagnostics ? 80 : 0;
  // сетка глубин + границы пластов и башмак предыдущей колонны (чтобы интервалы отображались точно)
  const envMD = (() => {
    if (!ENV_N) return [0];
    const set = new Set<number>(Array.from({ length: ENV_N + 1 }, (_, i) => Math.round((wellData.casingDepthMD * i) / ENV_N * 10) / 10));
    const add = (d: number) => { if (d > 0 && d < wellData.casingDepthMD) { set.add(Math.round(d * 10) / 10); set.add(Math.round((d - 0.5) * 10) / 10); set.add(Math.round((d + 0.5) * 10) / 10); } };
    add(prevShoe);
    (wellData.reservoirLayers ?? []).forEach((l) => { add(l.topMD); add(l.bottomMD); });
    return [...set].sort((a, b) => a - b);
  })();
  const ENV_LEN = envMD.length;
  const envMax = envMD.map(() => -Infinity), envMin = envMD.map(() => Infinity), envMinStatic = envMD.map(() => Infinity);
  const envMaxStage = envMD.map(() => "");
  const envWoc = envMD.map(() => 0);
  /** Трение в затрубье на интервале [fromMD, toMD] при заданном расходе, МПа */
  function annFrictionBetween(rateM3min: number, fromMD: number, toMD: number, segs: AnnSeg[]): number {
    if (rateM3min <= 0 || toMD <= fromMD) return 0;
    let p = 0;
    for (const sg of segs) {
      const top = Math.max(sg.topMD, fromMD), bot = Math.min(sg.bottomMD, toMD);
      if (bot <= top) continue;
      let z = bot;
      while (z > top + 1e-6) {
        const cell=geometry.at(Math.max(0,z-1e-7))!;
        const zTop = Math.max(top, z - SUBSTEP_M, cell.topMD);
        const len = z - zTop;
        const lower = (z + zTop) / 2 > prevShoe;
        const dh = cell.diameterMm-wellData.casingOD;
        const area = cell.areaM2;
        const outer = cell.diameterMm;
        const r = frictionLossWithRegime(rateM3min, len, dh, sg.pv, sg.yp, area, sg.density, "annulus", sg.hb);
        p += r.pressureMPa * eccentricityFrictionFactor(standoffAt((z + zTop) / 2), wellData.casingOD / outer, sg.pv, sg.yp, r.regime, sg.hb);
        z = zTop;
      }
    }
    const tools=segs.reduce((sum,sg)=>sum+toolLoss(Math.max(fromMD,sg.topMD),Math.min(toMD,sg.bottomMD),rateM3min/.06,sg),0);
    return p * kFriction + tools;
  }
  function trackEnvelope(rateM3min: number, segs: AnnSeg[], stage: string) {
    if (!ENV_N) return;
    let fr = 0;
    const col = annColumn();
    for (let i = 0; i < ENV_LEN; i++) {
      if (i > 0) fr += annFrictionBetween(rateM3min, envMD[i - 1], envMD[i], segs);
      const st = hydroFromColumn(col, envMD[i]);
      const pr = st + fr;
      if (pr > envMax[i]) { envMax[i] = pr; envMaxStage[i] = stage; }
      if (rateM3min > 0 && pr < envMin[i]) envMin[i] = pr;
      if (st < envMinStatic[i]) envMinStatic[i] = st;
    }
  }

  /** Максимальный расход, при котором давление во всех точках проверки ниже допустимого, л/с. */
  function maxSafeRateNow(segs: AnnSeg[]): number {
    const ok = (q: number) => checks.every((c) => pressureAt(c.md, q, segs) <= c.limit);
    if (!ok(0)) return 0;
    let lo = 0, hi = 50 * 0.06;
    if (ok(hi)) return 50;
    for (let it = 0; it < 11; it++) { const mid = (lo + hi) / 2; if (ok(mid)) lo = mid; else hi = mid; }
    return lo / 0.06;
  }

  // Incompressible baseline: a volume allowance cannot physically pass a landed plug.
  const geometricPlugVolume=totalPipeVolumeForRange(0,wellData.ckodDepth,wellData.casingOD,wellData.casingWall,wellData.casingSections);
  const displacementStopTarget=Math.min(displacementVol,geometricPlugVolume);
  let cumDisplacementVol = 0; // накопленный объём продавки (для отслеживания догонки)

  let plugLanded = false;
  for (let stageIdx = 0; stageIdx < stages.length; stageIdx++) {
    if (plugLanded) break;
    const s = stages[stageIdx];
    stageFrameRanges.push({index:points.length,stageId:s.id,fluidId:s.fluidId,timeMin:cumTime,kind:s.kind});
    if (s.isCement && !cementStartFound) {
      cementStartTime = cumTime;
      cementStartFound = true;
    }

    const groupLabel = s.kind==='displacement' ? "Продавка" : s.name;
    const groupKey=s.kind==='displacement'?'displacement':s.kind+'|'+s.fluidId;
    if (groupKey !== prevGroupLabel) {
      stageBoundaries.push({ time: cumTime, label: groupLabel });
      prevGroupLabel = groupKey;
    }

    // === Обработка паузы «Промывка ЛВД» — цемент оседает под собственным весом ===
    if (s.isFlushPause) {
      if(!s.durationMin||s.durationMin<=0)continue;
      const pauseMin = s.durationMin;

      // Closed liquid inventory: drainage creates a void at the top, never new cement.
      let freefallVol=0;
      const drivingPressureMPa=Math.max(0,calcPipeHydrostatic()-calcAnnularHydrostatic());
      const heavyVolume=inventory.pipe.reduce((n,b)=>n+b.volumeM3,0);
      if(drivingPressureMPa>0.02){
        let lo=0,hi=heavyVolume;
        for(let i=0;i<35;i++){
          const v=(lo+hi)/2,trial=inventory.clone();trial.freefall(v);
          if(calcPipeHydrostatic(trial)>calcAnnularHydrostatic(trial))lo=v;else hi=v;
        }
        freefallVol=(lo+hi)/2;
      }

      // === Расчёт скорости свободного падения через бинарный поиск (трение = движущее давление) ===
      let settlingTau = 0.5; // мин (по умолчанию — быстро)
      if (freefallVol > 0 && heavyVolume > 0) {
        if (drivingPressureMPa > 0.01) {
          // Средние свойства цемента для трения
          const cPv = slurries.length > 0 ? slurries.reduce((s, sl) => s + effectiveRheology(sl.rheology, cementCategory(sl.density)).pv, 0) / slurries.length : 30;
          const cYp = slurries.length > 0 ? slurries.reduce((s, sl) => s + effectiveRheology(sl.rheology, cementCategory(sl.density)).yp, 0) / slurries.length : 5;
          const cDensity = inventory.pipe.reduce((n,b)=>n+b.volumeM3*b.densityGcm3*1000,0)/Math.max(heavyVolume,1e-9);

          // Бинарный поиск: friction_pipe(Q) + friction_ann(Q) = ΔP_driving
          let lo = 0, hi = 20 * 0.06; // макс 20 л/с
          for (let iter = 0; iter < 15; iter++) {
            const mid = (lo + hi) / 2;
            const fP = frictionLossWithRegime(mid, wellData.casingDepthMD, dHydPipe, cPv, cYp, pipeAreaM2, cDensity).pressureMPa;
            const fA = annFrictionAbove(mid, wellData.casingDepthMD, annularSegments()).pressureMPa;
            if (fP + fA < drivingPressureMPa) lo = mid; else hi = mid;
          }
          const settlingRateM3min = (lo + hi) / 2;
          const settlingRateM3s = settlingRateM3min / 60;
          if (settlingRateM3s > 0) {
            settlingTau = Math.max(0.1, (freefallVol / settlingRateM3s) / 60); // мин
          }
        }
      }
      const savedCumVol=cumVol;
      // === Генерируем точки: экспоненциальное оседание ===
      let prevSettledVol = 0;
      let equilibriumReached = false;
      for (let sample = 1; sample <= Math.ceil(pauseMin); sample++) {
        const m=Math.min(sample,pauseMin);
        const tNow = cumTime + m;

        const settledFrac = 1 - Math.exp(-m / Math.max(settlingTau, 0.01));
        const settledVol = freefallVol * settledFrac;

        const deltaVol=settledVol-prevSettledVol;
        const transfer=inventory.freefall(deltaVol);
        const returnRateLps=transfer.returnedM3/(60*Math.max(1e-9,m-(sample-1)))*1000;
        prevSettledVol=settledVol;
        // Определяем момент достижения равновесия (95% от freefallVol)
        if (!equilibriumReached && settledFrac >= 0.95) {
          equilibriumTimeMin = m;
          equilibriumReached = true;
        }

        currentFreefallSettled = settledVol;

        const pipeHydro = calcPipeHydrostatic();
        const annHydro = calcAnnularHydrostatic();

        const surfP = Math.max(0, annHydro - pipeHydro);
        const pauseSegs=annularSegments(),pauseFlow=returnRateLps*0.06;
        const pauseFriction=annFrictionAbove(pauseFlow,wellData.casingDepthMD,pauseSegs);
        const bhp = annHydro+pauseFriction.pressureMPa;

        const annP = calcAnnularProfile();
        points.push({
          ...inventoryFrame(),shoeRateLps:returnRateLps,stage: s.name, time: tNow,
          surfacePressure: surfP, surfaceStaticMPa: surfP, bottomholePressure: bhp, fracturePressure: fracP,
          cumulativeVolume: savedCumVol, pumpRateLps: 0, annularReturnRate: returnRateLps,
          flowRegimeAnn: pauseFriction.regime, reynoldsAnn: pauseFriction.reynolds,
          maxSafeRateLps: !diagnostics ? 0 : maxSafeRateNow(annularSegments()),
          densityGcm3: mudDensityGcm3,
          annMudHeightM: annP.mudH, annBufferHeightM: annP.bufferH, annCementHeightM: annP.cementH, annDisplHeightM: annP.displH,
          freefallSettledM3: currentFreefallSettled,
          annularVelocityMps: annVPM>0?returnRateLps/1000/annVPM:0,
          ecdAtBottomGcm3: bottomTVD > 0 ? bhp / (0.00981 * bottomTVD) : 0,
          ecdStaticAtBottomGcm3: bottomTVD > 0 ? annHydro / (0.00981 * bottomTVD) : 0,
          ecdAtPrevShoeGcm3: prevShoeTVD > 0 ? (calcAnnularHydrostaticAtDepth(prevShoe)+annFrictionAbove(pauseFlow,prevShoe,pauseSegs).pressureMPa) / (0.00981 * prevShoeTVD) : 0,
          fracGradEcdGcm3, porePressureEcdGcm3,
        });
        trackZones(pauseFlow,pauseSegs,s.name,tNow);trackEnvelope(pauseFlow,pauseSegs,s.name);
      }
      if (!equilibriumReached) equilibriumTimeMin = pauseMin;

      // Финализируем: используем фактически осевший объём (не полный равновесный),
      // чтобы избежать скачка на границе промывка→продавка
      cumTime += pauseMin;
      continue;
    }

    // === Обычный этап (с насосом) ===
    const flowRateM3min = s.rateLps * 0.06;
    const stageTime = flowRateM3min > 0 ? s.volume / flowRateM3min : 0;

    const isDisplacement = s.kind==='displacement';

    const MAX_STEPS_PER_STAGE = 500;
    const rawStepCount = Math.max(1, Math.ceil(stageTime / 0.5));
    const stepCount = Math.min(rawStepCount, MAX_STEPS_PER_STAGE);
    const dtMin = stageTime / stepCount;
    let lastFracDone = 1;
    let lastProgressedTime = stageTime;
    for (let step = 1; step <= stepCount; step++) {
      let progressedTime = Math.min(step * dtMin, stageTime);
      let frac = stageTime > 0 ? Math.min(progressedTime / stageTime, 1) : 1;
      let stepVolume = stepCount > 0 ? s.volume / stepCount : 0;

      // === Проверка посадки пробки на ЦКОД ===
      if (isDisplacement) {
        const remaining = displacementStopTarget - cumDisplacementVol;
        if (stepVolume >= remaining - 1e-6) {
          // Обрезаем шаг до точного остатка
          stepVolume = Math.max(0, remaining);
          const prevFrac = (step - 1) / Math.max(stepCount, 1);
          const addFrac = s.volume > 0 ? stepVolume / s.volume : 0;
          frac = Math.min(1, prevFrac + addFrac);
          progressedTime = stageTime * frac;
          cumDisplacementVol = displacementStopTarget;
          plugLanded = true;
        } else {
          cumDisplacementVol += stepVolume;
        }
      }

      const previousProgress=step===1?0:Math.min((step-1)*dtMin,stageTime);
      const previousVolume=stageTime>0?s.volume*previousProgress/stageTime:0;
      const transfer=inventory.pump({fluidId:s.fluidId,densityGcm3:s.densityGcm3,fluidType:s.fluidType,pv:s.pv,yp:s.yp,hb:s.hb},Math.max(0,s.volume*frac-previousVolume));
      const intervalMin=Math.max(1e-9,progressedTime-previousProgress);
      const shoeFlowM3min=transfer.shoeM3/intervalMin;
      const tNow = cumTime + progressedTime;
      const vNow = cumVol + s.volume * frac;
      lastFracDone = frac;
      lastProgressedTime = progressedTime;

      const actualRateLps=s.rateLps;
      const actualFlowRateM3min=actualRateLps*0.06;
      // Pipe losses use retained batches, including their own density and rheology.
      let frPipe=0,pipeVolume=inventory.pipeVoidM3;
      for(const b of [...inventory.pipe].reverse()){
        const top=pipeDepthAtVolume(pipeVolume);pipeVolume+=b.volumeM3;
        const bot=pipeDepthAtVolume(pipeVolume),len=bot-top;
        if(len<=0)continue;
        const area=b.volumeM3/len,diameter=Math.sqrt(4*area/Math.PI)*1000,r=rheoForBatch(b);
        frPipe+=frictionLossWithRegime(actualFlowRateM3min,len,diameter,r.pv,r.yp,area,b.densityGcm3*1000,'pipe',r.hb).pressureMPa*kFriction;
      }

      // Трение в затрубье — послойно по фактическому заполнению, с эксцентриситетом по глубине
      const segsNow = annularSegments();
      const frAnnDynamic = annFrictionAbove(shoeFlowM3min, wellData.casingDepthMD, segsNow);
      const frAnnNow = frAnnDynamic.pressureMPa;
      const reAnnNow = frAnnDynamic.reynolds;
      const flowRegimeAnnNow = frAnnDynamic.regime;

      const pipeHydro = calcPipeHydrostatic();
      const annHydro = calcAnnularHydrostatic();

      const surfPRaw = inventory.pipeVoidM3>1e-8?0:Math.max(0, (annHydro - pipeHydro) + frPipe + frAnnNow);
      const bhpRaw = annHydro + frAnnNow;

      // === Выход на устье ===
      const totalAnnReturn=transfer.returnedM3/intervalMin/0.06;

      const surfP = surfPRaw;
      const bhp = bhpRaw;

      const annAreaForVel = annVPM;
      const annularVelocityMps = annAreaForVel > 0 ? (shoeFlowM3min / 60) / annAreaForVel : 0;

      const annP = calcAnnularProfile();
      const ecdBottom = bottomTVD > 0 ? (annHydro + frAnnNow) / (0.00981 * bottomTVD) : 0;
      const ecdStaticBottom = bottomTVD > 0 ? annHydro / (0.00981 * bottomTVD) : 0;
      let ecdPrevShoe = 0;
      if (prevShoe > 0 && prevShoeTVD > 0) {
        const hydroAtShoe = calcAnnularHydrostaticAtDepth(prevShoe);
        const frictionAtShoe = annFrictionAbove(shoeFlowM3min, prevShoe, segsNow).pressureMPa;
        ecdPrevShoe = (hydroAtShoe + frictionAtShoe) / (0.00981 * prevShoeTVD);
      }
      points.push({ ...inventoryFrame(),shoeRateLps:shoeFlowM3min/0.06,stage: s.name, time: tNow, surfaceStaticMPa: Math.max(0, annHydro - pipeHydro), surfacePressure: surfP, bottomholePressure: bhp, fracturePressure: fracP, cumulativeVolume: vNow, pumpRateLps: actualRateLps, annularReturnRate: totalAnnReturn, flowRegimeAnn: flowRegimeAnnNow, reynoldsAnn: reAnnNow, maxSafeRateLps: !diagnostics ? 0 : maxSafeRateNow(segsNow), densityGcm3: s.densityGcm3, annMudHeightM: annP.mudH, annBufferHeightM: annP.bufferH, annCementHeightM: annP.cementH, annDisplHeightM: annP.displH, freefallSettledM3: currentFreefallSettled, annularVelocityMps, ecdAtBottomGcm3: ecdBottom, ecdStaticAtBottomGcm3: ecdStaticBottom, ecdAtPrevShoeGcm3: ecdPrevShoe, fracGradEcdGcm3, porePressureEcdGcm3 });

      trackZones(shoeFlowM3min, segsNow, s.name, tNow);
      trackEnvelope(shoeFlowM3min, segsNow, s.name);

      if (plugLanded) break;
    }

    if (plugLanded) {
      // Стадия оборвана на посадке пробки — фиксируем частичные значения
      cumTime += lastProgressedTime;
      cumVol += s.volume * lastFracDone;
      break;
    }

    cumTime += stageTime;
    cumVol += s.volume;
  }

  // СТОП — пробка садится в ЦКОД на ходу, давление скачком от динамического
  const stopTime = cumTime;

  // Срез ЦКОД / bump-инкремент (для подтверждения посадки пробки)
  const ckodShear = wellData.ckodShearPressureMPa ?? 1.5;

  // Дифференциальная U-tube гидростатика (затрубье тяжелее трубы ⇒ давит на пробку обратно)
  const staticPipeHydroAtStop = calcPipeHydrostatic();
  const staticAnnHydroAtStop = calcAnnularHydrostatic();
  const uTubeDiffMPa = Math.abs(staticAnnHydroAtStop - staticPipeHydroAtStop);

  // Последнее динамическое давление на насосе (учитывает трение трубы/затрубья,
  // реологию буферов/цемента/продавки, расход, плотности — то есть ВСЕ вводимые параметры)
  const lastPoint = points[points.length - 1];
  const lastSurfP = lastPoint ? lastPoint.surfacePressure : 0;

  // Скачок давления СТОП = динамическое давление продавки (трение + U-tube)
  // + срез ЦКОД (bump-инкремент для подтверждения посадки).
  // Используем max(lastSurfP, uTubeDiff) на случай если последняя точка не отражала U-tube.
  const stopSpikeMPa = Math.max(lastSurfP, uTubeDiffMPa) + ckodShear;

  // Давление удержания после остановки насоса = только дифференциал U-tube + срез ЦКОД
  const stopHoldMPa = uTubeDiffMPa + ckodShear;

  // Забойное при стопе = только гидростатика затрубья + bump-инкремент передаётся через жидкость
  const staticAnnHydro = staticAnnHydroAtStop;
  const bottomHoleAtStop = staticAnnHydro; // на забое — только столб затрубья

  const finalAnnP = calcAnnularProfile();
  const ecdStopBottom = bottomTVD > 0 ? staticAnnHydro / (0.00981 * bottomTVD) : 0;
  const hydroShoeStop = prevShoe > 0 ? calcAnnularHydrostaticAtDepth(prevShoe) : 0;
  const ecdStopShoe = prevShoeTVD > 0 ? hydroShoeStop / (0.00981 * prevShoeTVD) : 0;

  // Скачок давления от посадки пробки (от динамического давления на насосе)
  points.push({
    ...inventoryFrame(),shoeRateLps:0,stage: "СТОП (пробка в ЦКОД)", time: cumTime + 0.5,
    surfacePressure: stopSpikeMPa, bottomholePressure: bottomHoleAtStop,
    fracturePressure: fracP, cumulativeVolume: cumVol, pumpRateLps: 0,
    annularReturnRate: 0, flowRegimeAnn: 0, reynoldsAnn: 0, maxSafeRateLps: 0, densityGcm3: 0,
    annMudHeightM: finalAnnP.mudH, annBufferHeightM: finalAnnP.bufferH, annCementHeightM: finalAnnP.cementH, annDisplHeightM: finalAnnP.displH,
    freefallSettledM3: currentFreefallSettled,
    annularVelocityMps: 0,
    ecdAtBottomGcm3: ecdStopBottom, ecdStaticAtBottomGcm3: ecdStopBottom, ecdAtPrevShoeGcm3: ecdStopShoe,
    fracGradEcdGcm3, porePressureEcdGcm3,
  });

  // Удержание давления СТОП (насос остановлен — трение уходит, остаётся U-tube + bump)
  points.push({
    ...inventoryFrame(),shoeRateLps:0,stage: "СТОП (удержание)", time: cumTime + 5,
    surfacePressure: stopHoldMPa, bottomholePressure: bottomHoleAtStop,
    fracturePressure: fracP, cumulativeVolume: cumVol, pumpRateLps: 0,
    annularReturnRate: 0, flowRegimeAnn: 0, reynoldsAnn: 0, maxSafeRateLps: 0, densityGcm3: 0,
    annMudHeightM: finalAnnP.mudH, annBufferHeightM: finalAnnP.bufferH, annCementHeightM: finalAnnP.cementH, annDisplHeightM: finalAnnP.displH,
    freefallSettledM3: currentFreefallSettled,
    annularVelocityMps: 0,
    ecdAtBottomGcm3: ecdStopBottom, ecdStaticAtBottomGcm3: ecdStopBottom, ecdAtPrevShoeGcm3: ecdStopShoe,
    fracGradEcdGcm3, porePressureEcdGcm3,
  });


  const cementToStop = stopTime - cementStartTime;
  // Минимальное требуемое время загустевания цемента (ПБНГП п.405): рабочее время / 0.75
  const safeWorkingTimeMin = Math.round(cementToStop * 100 / 75);

  // начальное (раствор в стволе) и конечное статическое состояние; мин. гидростатика — при потере гидростатики цементом в ОЗЦ
  let envelope: DepthEnvelopePoint[] = [];
  if (ENV_N) {
    const colEnd = annColumn(), colWoc = annColumn(true);
    for (let i = 0; i < ENV_LEN; i++) {
      const tvd = interpolateTVD(envMD[i], traj);
      const pMud = mudDensityGcm3 * 0.00981 * tvd;
      const pEnd = hydroFromColumn(colEnd, envMD[i]);
      envWoc[i] = hydroFromColumn(colWoc, envMD[i]);
      envMax[i] = Math.max(envMax[i], pMud, pEnd);
      if (!Number.isFinite(envMin[i])) envMin[i] = Math.min(pMud, pEnd);
      envMinStatic[i] = Math.min(envMinStatic[i], pMud, pEnd);
    }
    const layers = wellData.reservoirLayers ?? [];
    envelope = envMD.map((md, i) => {
      const tvd = interpolateTVD(md, traj);
      const L = layers.filter((l) => md >= l.topMD - 1e-6 && md <= l.bottomMD + 1e-6);
      // пластовое давление: в заданных пластах — по их градиенту, в остальном открытом стволе — нормальное (10 кПа/м)
      const poreLayer = L.length ? Math.max(...L.map((l) => (l.porePressureGrad > 0 ? (l.porePressureGrad * tvd) / 1000 : 0))) : 0;
      const pore = poreLayer > 0 ? poreLayer : md >= prevShoe - 1e-6 && prevShoe > 0 ? (10.0 * tvd) / 1000 : 0;
      // ГРП: в открытом стволе (ниже башмака предыдущей колонны) — общий градиент, в пластах — меньшее из ГРП и поглощения
      let frac = md >= prevShoe - 1e-6 && fractureGradient > 0 ? (fractureGradient * tvd) / 1000 : 0;
      for (const l of L) {
        const lim = Math.min(l.fracGrad > 0 ? (l.fracGrad * tvd) / 1000 : Infinity, l.absorbGrad > 0 ? (l.absorbGrad * tvd) / 1000 : Infinity);
        if (Number.isFinite(lim)) frac = frac > 0 ? Math.min(frac, lim) : lim;
      }
      return {
        md, tvd, maxPressureMPa: envMax[i], minPressureMPa: envMin[i], minHydrostaticMPa: envMinStatic[i], wocHydrostaticMPa: envWoc[i], maxAtStage: envMaxStage[i], poreFromLayer: poreLayer > 0,
        porePressureMPa: pore > 0 ? pore : null, fracPressureMPa: frac > 0 ? frac : null,
      };
    });
  }

  const zoneChecks: ZoneCheck[] = checks.map((c) => ({
    name: c.name, depthMD: c.md, depthTVD: c.tvd, limitMPa: c.limit, limitKind: c.kind,
    maxPressureMPa: c.maxP, maxAtStage: c.maxStage, maxAtTimeMin: c.maxT, marginMPa: c.limit - c.maxP,
    porePressureMPa: c.pore, minPressureMPa: Number.isFinite(c.minP) ? c.minP : 0,
  }));
  const processEvents:ProcessContract["events"]=[{id:"start",kind:"start",timeMin:0}];
  for(let i=0;i<stageFrameRanges.length;i++){
    const range=stageFrameRanges[i],end=stageFrameRanges[i+1]?.index??points.length;
    processEvents.push({id:range.stageId+"/actualStart",kind:"stageStart",timeMin:range.timeMin,stageId:range.stageId,fluidId:range.fluidId},{id:range.stageId+"/actualEnd",kind:"stageEnd",timeMin:stageFrameRanges[i+1]?.timeMin??stopTime,stageId:range.stageId,fluidId:range.fluidId});
    for(let j=range.index;j<end;j++){points[j].processKind=points[j].time>=stopTime&&points[j].pumpRateLps===0?'postStop':range.kind;points[j].stageId=range.stageId;points[j].fluidId=range.fluidId;points[j].eventId=points[j].time>=stopTime&&points[j].pumpRateLps===0?'actualStop':range.stageId+'/actualStart';}
  }
  processEvents.push({id:'actualStop',kind:'stop',timeMin:stopTime});
  for(const point of points)if(!point.eventId){point.eventId='actualStop';point.processKind='postStop';}
  points[0].eventId='start';points[0].processKind='start';points[0].cumulativeReturnM3=0;points[0].pipeVoidM3=0;points[0].shoeRateLps=0;points[0].inventoryResidualKg=0;
  const pumpedVolumeM3=points.at(-1)?.cumulativeVolume??0;
  const processAudit={pumpedVolumeM3,plannedWellVolumeM3:processContract.wellVolumeM3,differenceM3:pumpedVolumeM3-processContract.wellVolumeM3,reason:'План назначенных порций сравнивается с фактически смоделированной закачкой. В модели постоянной плотности Стоп ограничен геометрическим объёмом до ЦКОД. Коэффициент сжатия увеличивает план, но не создаёт дополнительный физический поток через посаженную пробку. Промывка ЛВД идёт мимо скважины. Это не баланс конечного скважинного инвентаря.'};
  const inventoryResult={...inventory.summary(),maxStepResidualKg,maxStepResidualM3,limitations:[
    'Одномерный поршневой перенос при постоянной заданной плотности, без смешения, потерь и притоков. Возврат расчётный, не измеренный.',
    'Свободное падение рассчитывается только в паузе ЛВД; скорость и равновесие оценочные. Динамическое U-tube при работающих насосах не решено.',
    'Стоп ограничен геометрией до ЦКОД в несжимаемой модели. Коэффициент сжатия - запас объёма продавки. Физическая сжимаемость, упругость труб, газ и PVT/EOS пока не решаются.'
  ]};
  const stopStorage=evaluateStopStorage(wellData,points.at(-1)?.transportColumns,processContract.fluids,lastPoint?.fluidId,plugLanded&&Math.abs(cumDisplacementVol-geometricPlugVolume)<1e-6);

  let observation:PressureObservation|undefined;
  if(diagnostics&&wellData.pressureObservation){
    observation={sourceKey:observationSourceKey!,status:'unavailable',request:wellData.pressureObservation,issues:[],rows:[],poreSource:'Не определено',limitSource:'Не определено',note:observationNote};
    try{
      const target=resolveObservationDepth(wellData.pressureObservation,wellData,traj);observation.depthMD=target.md;observation.depthTVD=target.tvd;Object.assign(observation,observationBounds(wellData,target.md,target.tvd,fractureGradient));
      if(!isRealTrajectory(wellData.trajectory))observation.issues.push('Использован условный профиль MD/TVD из глубин скважины, а не измеренная инклинометрия.');
      if(traj.some((p,i)=>i>0&&p.tvd<traj[i-1].tvd))throw new Error('Профиль содержит восходящий участок. Текущая гидростатическая модель для выбранной глубины требует неубывающую TVD.');
      const rows=points.map(frame=>{
        const columns=frame.transportColumns?.annulus;if(!columns?.length)throw new Error('В кадре отсутствует расчётный состав затрубья; пересчитайте программу.');
        const segs:AnnSeg[]=columns.map(c=>{const fluid=processContract.fluids.find(f=>f.id===c.fluidId),r=c.fluidId==='mud:initial'?mudRheo:fluid?effectiveRheology(fluid.rheology,fluid.kind==='cement'?cementCategory(fluid.densityKgM3/1000):fluid.kind==='buffer'?'buffer':fluid.kind==='displacement'?'displacement':'mud'):undefined;if(!r)throw new Error('Не найдены свойства жидкости '+c.fluidId);return {topMD:c.topMD,bottomMD:c.botMD,density:c.fluidId==='mud:initial'?drillingFluid.density:fluid!.densityKgM3,pv:r.pv,yp:r.yp,hb:hbOf(r)};});
        let covered=0;for(const seg of [...segs].sort((a,b)=>a.topMD-b.topMD)){if(Math.abs(seg.topMD-covered)>1e-6||seg.bottomMD<=seg.topMD)throw new Error('Разрыв или перекрытие состава затрубья.');covered=seg.bottomMD;}if(Math.abs(covered-wellData.casingDepthMD)>1e-5)throw new Error('Состав затрубья не покрывает колонну.');
        const rate=frame.shoeRateLps;if(rate===undefined||!Number.isFinite(rate)||rate<0)throw new Error('В кадре не задан расход через башмак.');
        const hydrostaticMPa=hydroFromColumn(segs.map(s=>({top:s.topMD,bot:s.bottomMD,rho:s.density/1000})),target.md),frictionMPa=annFrictionAbove(rate*.06,target.md,segs).pressureMPa,pressureMPa=hydrostaticMPa+frictionMPa;
        return {timeMin:frame.time,stage:frame.stage,hydrostaticMPa,frictionMPa,pressureMPa,ecdGcm3:target.tvd>1e-6?pressureMPa/(.00981*target.tvd):null,staticEcdGcm3:target.tvd>1e-6?hydrostaticMPa/(.00981*target.tvd):null,annularRateLps:rate};
      });
      if(rows.some(r=>![r.timeMin,r.hydrostaticMPa,r.frictionMPa,r.pressureMPa,r.annularRateLps,...(r.ecdGcm3===null?[]:[r.ecdGcm3,r.staticEcdGcm3!])].every(Number.isFinite)))throw new Error('Нечисловое состояние наблюдения.');observation.rows=rows;observation.status='ready';
    }catch(e){observation.issues.push(e instanceof Error?e.message:String(e));}
  }
  let mechanicalProfiles:PressureProfileResult['mechanicalProfiles'];
  if(opts.mechanicalDepths){
    const depths=[...new Set(opts.mechanicalDepths)].sort((a,b)=>a-b);
    if(depths.length>2000||depths.some(z=>!Number.isFinite(z)||z<0||z>wellData.casingDepthMD))throw Error('Недопустимая сетка механических давлений');
    mechanicalProfiles={depths,frames:points.map(frame=>{
      const issues:string[]=[],columns=frame.transportColumns;
      if(traj.some((p,i)=>i>0&&p.tvd<traj[i-1].tvd))issues.push('Восходящий участок: гидростатика профиля механики не подтверждена');if(!columns)throw Error('Нет состава кадра для механики');
      if((frame.pipeVoidM3??0)>1e-7)issues.push('Неполная труба: механический профиль давления не определён');
      const props=(id:string)=>{const f=processContract.fluids.find(f=>f.id===id||id==='mud:initial'&&f.id==='mud:0');if(!f)throw Error('Неизвестная жидкость '+id);const r=effectiveRheology(f.rheology,f.kind==='cement'?cementCategory(f.densityKgM3/1000):f.kind==='buffer'?'buffer':f.kind==='displacement'?'displacement':'mud');return {density:f.densityKgM3,pv:r.pv,yp:r.yp,hb:hbOf(r)};};
      const ann=columns.annulus.map(c=>({topMD:c.topMD,bottomMD:c.botMD,...props(c.fluidId)}));
      const pipe=columns.pipe.filter(c=>c.fluidType!=='void').map(c=>({...c,...props(c.fluidId)}));
      const hydro=(segs:{topMD:number;botMD:number;density:number}[],z:number)=>hydroFromColumn(segs.map(c=>({top:c.topMD,bot:c.botMD,rho:c.density/1000})),z);
      const pf=(z:number)=>pipe.reduce((sum,c)=>{const len=c.botMD-c.topMD,L=Math.max(0,Math.min(z,c.botMD)-c.topMD);if(!(len>0&&L>0))return sum;const area=c.volumeM3/len;return sum+frictionLossWithRegime(frame.pumpRateLps*.06,L,Math.sqrt(4*area/Math.PI)*1000,c.pv,c.yp,area,c.density,'pipe',c.hb).pressureMPa*kFriction;},0);
      const af=(z:number)=>annFrictionAbove((frame.shoeRateLps??0)*.06,z,ann).pressureMPa;
      const post=frame.time>=stopTime&&frame.pumpRateLps===0&&plugLanded;
      const hydroBottom=hydro(pipe,wellData.casingDepthMD);
      const pipeFrictionMPa=depths.map(z=>post?0:pf(z)),annulusFrictionMPa=depths.map(af);
      const annulusMPa=depths.map((z,i)=>hydro(ann.map(c=>({...c,botMD:c.bottomMD})),z)+annulusFrictionMPa[i]);
      const pipeMPa=depths.map((z,i)=>post&&z>wellData.ckodDepth+1e-8?bottomHoleAtStop-hydroBottom+hydro(pipe,z):frame.surfacePressure+hydro(pipe,z)-pipeFrictionMPa[i]);
      const pipeBelowMPa=depths.map((z,i)=>post&&z>=wellData.ckodDepth-1e-8?bottomHoleAtStop-hydroBottom+hydro(pipe,z):pipeMPa[i]);
      if(pipeMPa.some(p=>p<-.1))issues.push('Профиль требует разрежения: полная жидкостная колонна не подтверждена');
      return {timeMin:frame.time,stage:frame.stage,pipeMPa,pipeBelowMPa,annulusMPa,pipeFrictionMPa,annulusFrictionMPa,issues};
    })};
  }
  return { mechanicalProfiles,observation,stopStorage,inventory:inventoryResult,processContract,processAudit,processEvents, points, safeWorkingTimeMin, cementStartTime, stopTime, stageBoundaries, equilibriumTimeMin, zoneChecks, envelope,
    basketStop: wellData.equipment?.some(e => e.kind === "basket" && e.quantity > 0) ? evaluateBasketStop(wellData, annColumn(), fractureGradient) : undefined };
}

// Потери давления на трение с учётом режима потока (ламинарный / переходный / турбулентный)
// densityKgM3 — плотность флюида, кг/м³
interface FrictionResult { pressureMPa: number; reynolds: number; regime: number; }

/**
 * Потери на трение, Бингам.
 * Ламинар: труба — 32μv/D² + 16τ/(3D); кольцевой зазор (щелевое приближение) — 48μv/Dh² + 6τ/Dh.
 * Турбулент: Фаннинг (Блазиус) по гидравлическому диаметру.
 */
function frictionLossWithRegime(flowRateM3min: number, lengthM: number, dHydMm: number, pv: number, yp: number, flowAreaM2: number, densityKgM3: number, geometry: "pipe" | "annulus" = "pipe", hb?: HBParams): FrictionResult {
  const dHyd = dHydMm / 1000;
  if (dHyd <= 0 || flowRateM3min <= 0) return { pressureMPa: 0, reynolds: 0, regime: 0 };
  const area = flowAreaM2 > 0 ? flowAreaM2 : (Math.PI / 4) * dHyd * dHyd;
  const v = (flowRateM3min / 60) / area;
  if (hb) {
    const r = hbFriction(hb, v, dHyd, lengthM, densityKgM3, geometry);
    return { pressureMPa: r.pressureMPa, reynolds: r.reynolds, regime: r.regime };
  }
  const pvPas = pv / 1000;

  // Эффективная вязкость (Бингам)
  const muEff = pvPas + yp * dHyd / (6 * v);
  // Обобщённое число Рейнольдса
  const Re = densityKgM3 * v * dHyd / muEff;

  // Ламинарные потери (Бингам)
  const frLam = geometry === "annulus"
    ? (48 * pvPas * v * lengthM) / (dHyd * dHyd) / 1e6
    : (32 * pvPas * v * lengthM) / (dHyd * dHyd) / 1e6;
  const yieldTerm = geometry === "annulus"
    ? (6 * yp * lengthM) / dHyd / 1e6
    : (16 * yp * lengthM) / (3 * dHyd) / 1e6;
  const laminarLoss = frLam + yieldTerm;

  // Турбулентные потери (Фаннинг, формула Блазиуса)
  const f = 0.0791 / Math.pow(Math.max(Re, 100), 0.25);
  const turbulentLoss = (2 * f * densityKgM3 * v * v * lengthM) / dHyd / 1e6;

  if (Re < 2100) {
    return { pressureMPa: laminarLoss, reynolds: Re, regime: 0 }; // ламинарный
  } else if (Re < 3000) {
    // Переходная зона — интерполяция
    const blend = (Re - 2100) / 900;
    const loss = laminarLoss * (1 - blend) + turbulentLoss * blend;
    return { pressureMPa: loss, reynolds: Re, regime: 0.5 }; // переходный
  } else {
    return { pressureMPa: turbulentLoss, reynolds: Re, regime: 1 }; // турбулентный
  }
}

/**
 * Поправка на эксцентриситет колонны в стволе (Haciislamoglu & Langlinais, 1990):
 * отношение потерь в эксцентричном и концентричном кольце.
 * e = 1 − standoff, K = Di/Do, n — индекс течения (по PV/YP через показания Fann 600/300).
 */
export function eccentricityFrictionFactor(standoffPct: number, diOverDo: number, pv: number, ypPa: number, regime: number, hb?: HBParams): number {
  const e = Math.min(0.95, Math.max(0, 1 - standoffPct / 100));
  if (e <= 0) return 1;
  const n = flowIndexN(hb, pv, ypPa);
  const K = Math.min(0.99, Math.max(0.01, diOverDo));
  const sn = Math.sqrt(n);
  const lam = 1 - 0.072 * (e / n) * Math.pow(K, 0.8454) - 1.5 * e * e * sn * Math.pow(K, 0.1852) + 0.96 * e * e * e * sn * Math.pow(K, 0.2527);
  const tur = 1 - 0.048 * (e / n) * Math.pow(K, 0.8454) - (2 / 3) * e * e * sn * Math.pow(K, 0.1852) + 0.285 * e * e * e * sn * Math.pow(K, 0.2527);
  const r = regime >= 1 ? tur : regime > 0 ? lam + (tur - lam) * regime : lam;
  return Math.min(1, Math.max(0.2, r));
}

/** Экспорт для проверки: потери в кольцевом зазоре (МПа). */
export function annularFrictionMPa(flowRateLps: number, lengthM: number, outerMm: number, innerMm: number, pv: number, yp: number, densityKgM3: number, standoffPct = 100, hb?: HBParams): FrictionResult {
  const area = (Math.PI / 4) * ((outerMm / 1000) ** 2 - (innerMm / 1000) ** 2);
  const r = frictionLossWithRegime(flowRateLps * 0.06, lengthM, outerMm - innerMm, pv, yp, area, densityKgM3, "annulus", hb);
  const f = eccentricityFrictionFactor(standoffPct, innerMm / outerMm, pv, yp, r.regime, hb);
  return { ...r, pressureMPa: r.pressureMPa * f };
}

/** Экспорт: потери в трубе (МПа), Бингам или Гершель–Балкли (если задан hb). */
export function pipeFrictionMPa(flowRateLps: number, lengthM: number, idMm: number, pv: number, yp: number, densityKgM3: number, hb?: HBParams): FrictionResult {
  const area = (Math.PI / 4) * (idMm / 1000) ** 2;
  return frictionLossWithRegime(flowRateLps * 0.06, lengthM, idMm, pv, yp, area, densityKgM3, "pipe", hb);
}

// Обратно-совместимая обёртка (без режима)
function frictionLoss(flowRateM3min: number, lengthM: number, dHydMm: number, pv: number, yp: number, flowAreaM2: number, densityKgM3: number = 1100): number {
  return frictionLossWithRegime(flowRateM3min, lengthM, dHydMm, pv, yp, flowAreaM2, densityKgM3).pressureMPa;
}
