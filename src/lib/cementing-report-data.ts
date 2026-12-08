import { calculateTurbulatorFlow, swirlRatioAt, turbulatorWellForResults, type TurbulatorDesign, type TurbulatorFluid, type TurbulatorFlowResult } from './turbulator-flow';
import type { DisplacementTimingSettings } from './displacement-timing';
import type { PipeTransport, DisplacementFrame } from './displacement-pipe';
import { buildCentralizerJointSchedule, type CentralizerJointRow } from './centralizer-layout';
export { buildCentralizerJointSchedule } from './centralizer-layout';
import { WELL_GEOMETRY_MODEL_VERSION } from "./well-geometry";
import type { WellData, BufferFluid, SlurryInput, DrillingFluid, DisplacementFluid, VolumeResults } from "./cementing-calculations";
import { calculateCentralization, autoPlaceCentralizers, type CentralizationResult, type CentralizerInterval, type CentralizerSpec, type TurbulatorPoint, type AutoPlacementInterval } from "./centralization-calculations";
import type { D2Result, D2Stage } from "./displacement-2d";
import type { D2Meta } from "./displacement-2d-input";
export interface CentralizationReportData {
  turbulatorDesign?: TurbulatorDesign;
  turbulatorFluid?: TurbulatorFluid;
  turbulatorRateLps?: number;
  turbulatorFlows?: TurbulatorFlowResult[];
  chartSettings?: import("./depth-chart-settings").DepthChartSettings;
  running?: { mudDensity:number; pv:number; yp:number; pipeWeightKgPerM?:number; frictionCased:number; frictionOpenhole:number };
  mode: "manual" | "auto"; targetStandoff?: number;
  autoSpec?: CentralizerSpec; jointLength?: number;
  intervals: CentralizerInterval[]; results: CentralizationResult[];
  turbPoints: TurbulatorPoint[]; autoResults?: AutoPlacementInterval[];
  selectedMD?: number; calculated: boolean;
  joints?: (Omit<CentralizerJointRow,"placements"> & {placements?:CentralizerJointRow["placements"]})[];
}
export interface DisplacementReportSettings extends DisplacementTimingSettings { rotationRpm: number; settleMin: number; fine: boolean; pipeEnabled?:boolean; annulusEnabled?:boolean; }
export interface DisplacementReportData {
  selectedDepthMD?: number; selectedFrame?: number; selectedGlobalFrame?:number;
  pipe?:PipeTransport|null; timeline?:DisplacementFrame[];
  inputKey: string; result: D2Result|null; meta: D2Meta; stages: D2Stage[]; settings: DisplacementReportSettings;
}
export type DisplacementReportInput = { flushTimeMin?:number;flushVolumeM3?:number;wellData: WellData; slurries: SlurryInput[]; buffers: BufferFluid[];
  drillingFluid: DrillingFluid; displacementFluids: DisplacementFluid[]; volumes: VolumeResults };
export interface ReportSupplement {
  title: string; paragraphs: string[]; tables: { headers: string[]; rows: string[][] }[];
}
export interface ReportFigure { sourceKey?:string; reportItem?: import("./cementing-report-options").ReportItem; title: string; dataUrl: string; width: number; height: number; }
export interface CementingReportExtras {
  mechanics?:import("./cement-mechanics").MechanicsResult;
  thermal?:import("./cement-thermal").ThermalResult;
  centralization?: CentralizationReportData | null; displacement?: DisplacementReportData | null;
  figures?: ReportFigure[]; supplements?: ReportSupplement[]; warnings?: string[];
}
export function displacementReportKey(p: DisplacementReportInput, settings: DisplacementReportSettings) {
  return JSON.stringify([WELL_GEOMETRY_MODEL_VERSION, "displacement-spaces-v8-angular-momentum", p.wellData, p.slurries, p.buffers, p.drillingFluid, p.displacementFluids, p.volumes,p.flushTimeMin??0,p.flushVolumeM3??0, {maxTimeStepS:settings.maxTimeStepS||null,frameIntervalS:settings.frameIntervalS||null,fine:settings.fine,rotationRpm:settings.rotationRpm,settleMin:settings.settleMin,pipeEnabled:settings.pipeEnabled!==false,annulusEnabled:settings.annulusEnabled!==false}]);
}
export function resolveCentralizationReport(data: CentralizationReportData | null, w: WellData, mudDensity: number) {
  if (!data) return null;
  if (!data.calculated) {
    if (!data.turbulatorFluid || !data.turbulatorDesign || data.turbulatorRateLps===undefined || !data.turbPoints.length) return null;
    const {turbulatorFluid,turbulatorDesign,turbulatorRateLps}=data;
    const turbulatorFlows=data.turbPoints.map(point=>calculateTurbulatorFlow(w,point,turbulatorRateLps,turbulatorFluid,turbulatorDesign));
    return {...data,results:[],turbulatorFlows};
  }
  let intervals = data.intervals, autoResults = data.autoResults;
  if (data.mode === "auto" && data.autoSpec && data.jointLength && data.targetStandoff) {
    autoResults = autoPlaceCentralizers(w, data.autoSpec, data.jointLength, data.targetStandoff, mudDensity,
      { pumpZoneTop: w.pumpZoneTop, pumpZoneBottom: w.pumpZoneBottom });
    intervals = autoResults.map((x, i) => ({ id: "report-" + i, fromMD: x.fromMD, toMD: x.toMD,
      centralizersPerJoint: x.centralizersPerJoint, jointLength: data.jointLength!, spec: data.autoSpec! }));
  }
  const context=data.turbulatorFluid&&data.turbulatorDesign&&data.turbulatorRateLps!==undefined?{fluid:data.turbulatorFluid,settings:data.turbulatorDesign,rateLps:data.turbulatorRateLps}:undefined;
  const mechanicalResults=calculateCentralization(w, intervals, mudDensity);
  const flowWell=turbulatorWellForResults(w,mechanicalResults);
  const turbulatorFlows=context?data.turbPoints.map(p=>calculateTurbulatorFlow(flowWell,p,context.rateLps,context.fluid,context.settings)):undefined;
  return { ...data, intervals, autoResults, turbulatorFlows, results: mechanicalResults.map(r=>{const ratio=Math.max(0,...(turbulatorFlows??[]).map(f=>swirlRatioAt(f,r.md)));return {...r,swirlRatio:ratio,hasTurbulizer:ratio>0,turbulenceMultiplier:1};}),
    // Existing installation sheet is valid only for the geometry which generated it.
    joints: buildCentralizerJointSchedule(w.casingDepthMD, intervals) };
}
class ReportWorkerError extends Error {}

function collectDisplacement(worker:Worker,p:DisplacementReportInput,settings:DisplacementReportSettings):Promise<DisplacementReportData>{
  return new Promise((resolve,reject)=>{
    const done=()=>{clearTimeout(timer);worker.terminate();};
    const fail=(error:Error)=>{done();reject(error);};
    const timer=setTimeout(()=>fail(new Error("Расчёт замещения превысил 360 с")),360000);
    worker.onmessage=({data:m})=>{
      if(m.id!==1||m.progress!==undefined)return;
      if(m.error){fail(new Error(m.error));return;}
      done();
      resolve({inputKey:displacementReportKey(p,settings),result:m.result,pipe:m.pipe,timeline:m.timeline,meta:m.meta,stages:m.stages,settings});
    };
    worker.onerror=event=>fail(new ReportWorkerError(event.message||"Не удалось запустить расчёт замещения в фоновом потоке"));
    worker.onmessageerror=()=>fail(new ReportWorkerError("Браузер не смог получить данные расчёта замещения"));
    try{worker.postMessage({id:1,data:p,...settings});}
    catch(error){fail(new Error(error instanceof Error?error.message:String(error)));}
  });
}

export async function runDisplacementForReport(p: DisplacementReportInput, settings: DisplacementReportSettings): Promise<DisplacementReportData> {
  let primary:Worker|undefined;
  try { primary=new Worker(new URL("../workers/displacement2d.worker.ts",import.meta.url),{type:"module"}); }
  catch { /* Retry with the bundled solver when the browser cannot load the external worker. */ }
  if(primary){
    try{return await collectDisplacement(primary,p,settings);}
    catch(error){if(!(error instanceof ReportWorkerError)) throw error;}
  }
  const {default:EmbeddedDisplacementWorker}=await import("../workers/displacement2d.worker?worker&inline");
  return collectDisplacement(new EmbeddedDisplacementWorker(),p,settings);
}
