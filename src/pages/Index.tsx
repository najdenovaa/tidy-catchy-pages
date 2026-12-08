import { inferCasingType } from "@/lib/cement-norms";
import { loadCalculation, recordCalculation } from '@/lib/calculation-archive';
import type {CompleteProgramPlan} from '@/lib/optimizer-turnkey';
import {bufferPlanningDefaults} from '@/lib/chemical-wash-recipes';
import {cleaningInputKey,type HighQualityScenario} from '@/lib/optimizer-cleaning';
import ProgramDisclosure from '@/components/ProgramDisclosure';
import CementThermalSection from '@/components/CementThermalSection';
import {runThermal} from '@/lib/cement-thermal-run';
import FluidLabAnalysis from '@/components/FluidLabAnalysis';
import FluidInteractionLab from '@/components/FluidInteractionLab';
import {currentFoamReport,foamCharts} from '@/lib/foam-chart-data';
import {buildProcessContract} from "@/lib/cementing-process";
import {rheologyInputErrors} from "@/lib/cement-rheology";
import {rheologyReportFigures} from "@/lib/rheology-report";
import ReportContentsDialog from "@/components/ReportContentsDialog";
import { allowedReportFigure, displacementSettingsForReport, missingReportFigures, reportIncludes, requiresDisplacementReport, type ReportSelection } from "@/lib/cementing-report-options";
import { planLogistics, normalizeLogisticsSettings } from "@/lib/cement-logistics";
import { cementFleetLayoutFigure } from "@/lib/cement-fleet-layout";
import { centralizerInventory } from "@/lib/cementing-equipment";
import { centralizerMaterialGeometryKey, equipmentMaterialInventory } from "@/lib/materials-equipment-inventory";
import BasketStopCard from "@/components/BasketStopCard";
import { resolveCentralizationReport, displacementReportKey, runDisplacementForReport, type CentralizationReportData, type DisplacementReportData, type DisplacementReportSettings, type CementingReportExtras } from "@/lib/cementing-report-data";
import { buildStopStorageReportSvgs,buildBasketStopReportSvgs, buildCementingReportSvgs, buildHydraulicReportSvgs, buildDepthPressureReportSvgs, buildWellReportSvgs, rasterizeReportSvgs } from "@/lib/cementing-report-figures";
import { collectCementingReportSupplements } from "@/lib/cementing-report-dom";
import type { FoamReportBundle } from '@/lib/foam-cement-types';
import { useState, useMemo, useCallback, useEffect, useRef } from "react";
import { Link, useSearchParams, useLocation } from "react-router-dom";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import Displacement2DSection from "@/components/displacement/Displacement2DSection";
import TabbedNavigation from "@/components/TabbedNavigation";
import SafetyTrafficLight from "@/components/SafetyTrafficLight";
import ScenarioCompare from "@/components/ScenarioCompare";
import InputSection from "@/components/InputSection";
import PumpingSchedule from "@/components/PumpingSchedule";
import HydraulicsSection from "@/components/HydraulicsSection";
import MaterialsSection from "@/components/MaterialsSection";
import ChartsSection from "@/components/ChartsSection";
import WellVisualization from "@/components/WellVisualization";
import CentralizationSection from "@/components/CentralizationSection";
import TorqueDragSection from "@/components/TorqueDragSection";
import FoamCementSection from "@/components/FoamCementSection";
import CementingAnimation from "@/components/CementingAnimation";
import ContactTimeSection from "@/components/ContactTimeSection";
import CementQualitySection from "@/components/CementQualitySection";
import MudRemovalEfficiencyCard from "@/components/MudRemovalEfficiencyCard";
import GasMigrationCard from "@/components/GasMigrationCard";
import CementMechanicsSection from "@/components/CementMechanicsSection";
import {runMechanics} from "@/lib/cement-mechanics-run";
import TrajectorySection from "@/components/TrajectorySection";
import WellboreStabilityCard from "@/components/WellboreStabilityCard";
import DrillingHydraulicsSection from "@/components/DrillingHydraulicsSection";
import CasingRotationSection from "@/components/CasingRotationSection";
import AnalysisChatPanel from "@/components/AnalysisChatPanel";
import WOCFromProgram from "@/components/WOCFromProgram";
import ZoneChecksCard from "@/components/ZoneChecksCard";
import CementLabSection from "@/components/CementLabSection";
import ProgramOptimizerSection from "@/components/ProgramOptimizerSection";
import NormsRiskSection from "@/components/NormsRiskSection";
import LogisticsSection from "@/components/LogisticsSection";
import SkcControlSection from "@/components/SkcControlSection";
import { applyVariant, type ProgramVariant, type CentralizerPlan } from "@/lib/cement-optimizer";

import type { CentralizationResult } from "@/lib/centralization-calculations";
import { calculateVolumes, calculatePressureProfile, calculateMaterials, totalPipeVolumeForRange } from "@/lib/cementing-calculations";
import type { WellData, BufferFluid, DrillingFluid, SlurryInput, DisplacementFluid } from "@/lib/cementing-calculations";
import { getCementingExample } from "@/lib/cementing-example";
import { FileDown, Loader2, Send, Home, RotateCcw, Save, LogOut, LayoutDashboard } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import deallsoftLogo from "@/assets/deallsoft-logo.png";
import drillingBanner from "@/assets/drilling-banner.jpg";
import { useCementingSession } from "@/hooks/use-cementing-session";
import { normalizeCementingSnapshot, type CementingSnapshot } from "@/lib/cementing-normalizers";
import TermsFooter from "@/components/TermsFooter";
import HelpLink from "@/components/HelpLink";
import SaveToCabinetDialog, { type SaveCalcPayload } from "@/components/SaveToCabinetDialog";
import CementingMobileExchange from "@/components/CementingMobileExchange";

type CalcSnapshot = CementingSnapshot;

export default function Index() {
  const location = useLocation();
  const analysisState = location.state as {
    fromAnalysis?: boolean;
    wellData?: WellData;
    drillingFluid?: DrillingFluid;
    slurries?: SlurryInput[];
    buffers?: BufferFluid[];
    displacementFluids?: DisplacementFluid[];
    sourceDocuments?: string[];
  } | null;
  const {
    wellData, setWellData,
    drillingFluid, setDrillingFluid,
    slurries, setSlurries,
    buffers, setBuffers,
    displacementFluids, setDisplacementFluids,
    fractureGradient, setFractureGradient,
    flushTimeMin, setFlushTimeMin,
    flushVolumeM3, setFlushVolumeM3,
    resetSession,
  } = useCementingSession();

  const [activeTab, setActiveTab] = useState("input");
  const [reportContentsOpen,setReportContentsOpen]=useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState("");
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportFile, setExportFile] = useState<{ url: string; name: string } | null>(null);
  useEffect(() => () => { if (exportFile) URL.revokeObjectURL(exportFile.url); }, [exportFile]);
  const [centralizationReport, setCentralizationReport] = useState<CentralizationReportData | null>(null);
  const [displacementReport, setDisplacementReport] = useState<DisplacementReportData | null>(null);
  const [displacementReportSettings, setDisplacementReportSettings] = useState<DisplacementReportSettings>({ fine: false, rotationRpm: 0, settleMin: 30 });
  const [restoredFoam, setRestoredFoam] = useState<FoamReportBundle | null>(null);
  const [foamReport, setFoamReport] = useState<FoamReportBundle | null>(null);
  const [centralizationResults, setCentralizationResults] = useState<CentralizationResult[] | null>(null);
  const [centralizerIntervals, setCentralizerIntervals] = useState<import("@/lib/centralization-calculations").CentralizerInterval[]>([]);
  const appliedMaterialResults=useRef<CentralizationResult[] | null>(null);
  const handleCentralizationReport=useCallback((data:CentralizationReportData)=>{
    setCentralizationReport(data);
    setWellData(w=>{
      const centralizerDesign={mode:data.mode,targetStandoff:data.targetStandoff??w.centralizerDesign?.targetStandoff??67,jointLength:data.jointLength??12,autoSpec:data.autoSpec??data.intervals[0]?.spec,intervals:data.intervals};
      return JSON.stringify(w.centralizerDesign)===JSON.stringify(centralizerDesign)&&JSON.stringify(w.turbulatorDesign)===JSON.stringify(data.turbulatorDesign)?w:{...w,centralizerDesign,turbulatorDesign:data.turbulatorDesign};
    });
    if(!data.calculated){setCentralizationResults(null);return;}
    setCentralizerIntervals(data.intervals);
    if(appliedMaterialResults.current===data.results)return;
    appliedMaterialResults.current=data.results;
    const intervals=data.mode==='auto'&&data.autoResults&&data.autoSpec?data.autoResults.map((x,i)=>({id:`materials-${i}`,fromMD:x.fromMD,toMD:x.toMD,centralizersPerJoint:x.centralizersPerJoint,jointLength:data.jointLength??12,spec:data.autoSpec!})):data.intervals;
    setWellData(w=>{
      const centralizerMaterials={geometryKey:centralizerMaterialGeometryKey(w),items:centralizerInventory(w.casingDepthMD,intervals)};
      return JSON.stringify(w.centralizerMaterials)===JSON.stringify(centralizerMaterials)?w:{...w,centralizerMaterials};
    });
  },[setWellData]);
  const [saving, setSaving] = useState(false);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [loadingSavedCalc, setLoadingSavedCalc] = useState(false);
  const [searchParams] = useSearchParams();
  const calcId = searchParams.get("calc");
  const archiveId = searchParams.get("archive");
  const selectedWellId = searchParams.get("well");
  const fromDashboard = searchParams.get("from") === "dashboard";

  // Track if this session came from analysis (for showing chat)
  const [fromAnalysis, setFromAnalysis] = useState(false);
  const [sourceDocuments, setSourceDocuments] = useState<string[]>([]);

  // Apply analysis navigation state once on mount
  useEffect(() => {
    if (analysisState?.fromAnalysis) {
      const normalized = normalizeCementingSnapshot({
        wellData: analysisState.wellData ?? wellData,
        drillingFluid: analysisState.drillingFluid ?? drillingFluid,
        slurries: analysisState.slurries ?? slurries,
        buffers: analysisState.buffers ?? buffers,
        displacementFluids: analysisState.displacementFluids ?? displacementFluids,
        fractureGradient,
        flushTimeMin,
        flushVolumeM3,
      });
      setWellData(normalized.wellData);
      setDrillingFluid(normalized.drillingFluid);
      setSlurries(normalized.slurries);
      setBuffers(normalized.buffers);
      setDisplacementFluids(normalized.displacementFluids);
      if (analysisState.sourceDocuments) setSourceDocuments(analysisState.sourceDocuments);
      setFromAnalysis(true);
      // Clear navigation state to prevent re-applying
      window.history.replaceState({}, document.title);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-sync cementRiseHeight from slurries' minimum topDepthMD
  useEffect(() => {
    if (slurries.length > 0) {
      const minTop = Math.min(...slurries.map(s => s.topDepthMD));
      if (wellData.cementRiseHeight !== minTop) {
        setWellData(prev => ({ ...prev, cementRiseHeight: minTop }));
      }
    }
  }, [slurries]); // eslint-disable-line react-hooks/exhaustive-deps

  const [visitCount, setVisitCount] = useState<number>(0);
  const [calcCount, setCalcCount] = useState<number>(0);

  const fetchStats = useCallback(() => {
    fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/get-stats`, {
      headers: { Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY}` },
    })
      .then(r => r.json())
      .then(data => {
        setVisitCount(data.visits ?? 0);
        setCalcCount(data.calculations ?? 0);
      })
      .catch(() => {});
  }, []);

  // Log visit and fetch stats
  useEffect(() => {
    fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/log-activity`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY}` },
      body: JSON.stringify({ type: "visit", module: "cementing", page_url: window.location.href }),
    }).then(() => fetchStats()).catch(() => {});
    fetchStats();
  }, [fetchStats]);

  const liveDispVol = useMemo(() => {
    const compressionCoeff = Math.max(displacementFluids?.[0]?.compressionCoeff || 1.0, 1.0);
    return totalPipeVolumeForRange(0, wellData.ckodDepth, wellData.casingOD, wellData.casingWall, wellData.casingSections) * compressionCoeff;
  }, [wellData.casingOD, wellData.casingWall, wellData.ckodDepth, wellData.casingSections, displacementFluids]);

  const [calcSnapshot, setCalcSnapshot] = useState<CalcSnapshot | null>(null);

  useEffect(() => {
    if (!calcId && !archiveId) return;

    const loadSavedCalculation = async () => {
      setLoadingSavedCalc(true);
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        alert("Чтобы открыть сохранённый расчёт, войдите в аккаунт");
        setLoadingSavedCalc(false);
        return;
      }

      const { data, error } = await loadCalculation(calcId, archiveId, "cementing").then(data => ({data, error: null})).catch(error => ({data: null, error}));

      if (error || !data) {
        alert("Не удалось загрузить сохранённый расчёт");
        setLoadingSavedCalc(false);
        return;
      }

      if (data.user_id !== session.user.id) {
        alert("Этот расчёт недоступен для вашего аккаунта");
        setLoadingSavedCalc(false);
        return;
      }

      const params = (data.calc_params ?? {}) as Record<string, unknown>;
      const snapshot = normalizeCementingSnapshot({
        wellData: data.well_data,
        drillingFluid: params.drillingFluid,
        slurries: params.slurries,
        buffers: params.buffers,
        displacementFluids: params.displacementFluids,
        fractureGradient: params.fractureGradient,
        flushTimeMin: params.flushTimeMin,
        flushVolumeM3: params.flushVolumeM3,
      });

      setWellData(snapshot.wellData);
      setDrillingFluid(snapshot.drillingFluid);
      setSlurries(snapshot.slurries);
      setBuffers(snapshot.buffers);
      setDisplacementFluids(snapshot.displacementFluids);
      setFractureGradient(snapshot.fractureGradient);
      setFlushTimeMin(snapshot.flushTimeMin);
      setFlushVolumeM3(snapshot.flushVolumeM3);

      lastArchivedSnapshot.current = snapshot;
      setCalcSnapshot(snapshot);
      if (params.foamArchive && data.results) {
        const archivedResults = data.results as { simulation?: FoamReportBundle['simulation'] };
        if (archivedResults.simulation) setRestoredFoam({ ...(params.foamArchive as Omit<FoamReportBundle, 'simulation'>), simulation: archivedResults.simulation });
      }
      setActiveTab(params.foamArchive ? "foam" : "hydraulics");
      setLoadingSavedCalc(false);
    };

    loadSavedCalculation();
  }, [calcId, archiveId]);

  const [externalCentralizers, setExternalCentralizers] = useState<{ nonce: number; turbulatorDesign?:WellData["turbulatorDesign"]; intervals: import("@/lib/centralization-calculations").CentralizerInterval[] } | null>(null);
  const applyOptimizerVariant = useCallback((v: ProgramVariant, plan?: CentralizerPlan) => {
    if (plan && plan.intervals.length) {
      setExternalCentralizers({ nonce: Date.now(), intervals: plan.intervals });
      setCentralizationResults(plan.profile);
      setCentralizerIntervals(plan.intervals);
    }
    const r = applyVariant(buffers, slurries, displacementFluids, v);
    setBuffers(r.buffers);
    setSlurries(r.slurries);
    setDisplacementFluids(r.displacementFluids);
    setCalcSnapshot(normalizeCementingSnapshot({
      wellData, drillingFluid, slurries: r.slurries, buffers: r.buffers, displacementFluids: r.displacementFluids,
      fractureGradient, flushTimeMin, flushVolumeM3,
    }));
  }, [buffers, slurries, displacementFluids, wellData, drillingFluid, fractureGradient, flushTimeMin, flushVolumeM3]);

  const applyCompleteProgram=useCallback((plan:CompleteProgramPlan)=>{
    const live={wellData,drillingFluid,buffers,slurries,displacementFluids,fractureGradient,flushTimeMin,flushVolumeM3,centralizerIntervals};
    if(!plan.evaluation.feasible||plan.sourceKey!==cleaningInputKey(live)){setExportError('Полная программа устарела. Повторите автоподбор.');return;}
    const next=normalizeCementingSnapshot(plan.program),cp=plan.centralization;
    setWellData(next.wellData);setDrillingFluid(next.drillingFluid);setBuffers(next.buffers);setSlurries(next.slurries);setDisplacementFluids(next.displacementFluids);
    setCentralizationResults(cp.profile);setCentralizerIntervals(cp.intervals);
    setExternalCentralizers({nonce:Date.now(),intervals:cp.intervals,turbulatorDesign:next.wellData.turbulatorDesign});
    setCalcSnapshot(next);
  },[wellData,drillingFluid,buffers,slurries,displacementFluids,fractureGradient,flushTimeMin,flushVolumeM3,centralizerIntervals,setWellData,setDrillingFluid,setBuffers,setSlurries,setDisplacementFluids]);

  const applyQualityCleaning=useCallback((plan:HighQualityScenario)=>{
    const live={wellData,drillingFluid,buffers,slurries,displacementFluids,fractureGradient,flushTimeMin,flushVolumeM3,centralizerIntervals};
    if(!plan.ready||!plan.program||!plan.design||!plan.centralization||plan.sourceKey!==cleaningInputKey(live)){
      setExportError('Сценарий очистки устарел или не прошёл проверки. Повторите автоподбор.');return;
    }
    const cp=plan.centralization;
    const nextWell={...plan.program.wellData,optimizerCleaning:plan.design,centralizerDesign:{mode:'manual' as const,targetStandoff:85,jointLength:cp.intervals[0]?.jointLength??12,autoSpec:cp.intervals[0]?.spec,intervals:cp.intervals}};
    nextWell.centralizerMaterials={geometryKey:centralizerMaterialGeometryKey(nextWell),items:centralizerInventory(nextWell.casingDepthMD,cp.intervals)};
    const next=normalizeCementingSnapshot({...plan.program,wellData:nextWell});
    setWellData(next.wellData);setBuffers(next.buffers);setSlurries(next.slurries);setDisplacementFluids(next.displacementFluids);
    setCentralizationResults(cp.profile);setCentralizerIntervals(cp.intervals);
    setExternalCentralizers({nonce:Date.now(),intervals:cp.intervals,turbulatorDesign:next.wellData.turbulatorDesign});
    setCalcSnapshot(next);
  },[wellData,drillingFluid,buffers,slurries,displacementFluids,fractureGradient,flushTimeMin,flushVolumeM3,centralizerIntervals]);

  const applyProtocolSlurries = useCallback((next: SlurryInput[]) => {
    setSlurries(next);
    setCalcSnapshot(normalizeCementingSnapshot({
      wellData, drillingFluid, slurries: next, buffers, displacementFluids, fractureGradient, flushTimeMin, flushVolumeM3,
    }));
  }, [wellData, drillingFluid, buffers, displacementFluids, fractureGradient, flushTimeMin, flushVolumeM3]);

  const setCasingType = useCallback((t: NonNullable<WellData["casingType"]>) => {
    setWellData((prev) => ({ ...prev, casingType: t }));
    setCalcSnapshot((prev) => (prev ? { ...prev, wellData: { ...prev.wellData, casingType: t } } : prev));
  }, []);

  const applyCalibration = useCallback((patch: { frictionCalibration: number; cavernCoeff?: number }) => {
    setWellData((prev) => ({ ...prev, ...patch }));
    setCalcSnapshot((prev) => (prev ? { ...prev, wellData: { ...prev.wellData, ...patch } } : prev));
  }, []);

  const handleCalculate = useCallback(() => {
    const snapshot = normalizeCementingSnapshot({
      wellData,
      drillingFluid,
      slurries,
      buffers,
      displacementFluids,
      fractureGradient,
      flushTimeMin,
      flushVolumeM3,
    });
    snapshot.buffers=snapshot.buffers.map(bufferPlanningDefaults);
    setBuffers(snapshot.buffers);
    const errors=rheologyInputErrors(snapshot);if(errors.length){alert(errors.join("\n"));return;}
    const contract=buildProcessContract(snapshot);if(!contract.canRun){alert(contract.issues.filter(x=>x.severity==='error').map(x=>x.message).join("\n"));return;}
    setCalcSnapshot(snapshot);
    setCalcCount(prev => prev + 1);

  }, [wellData, drillingFluid, slurries, buffers, displacementFluids, fractureGradient, flushTimeMin, flushVolumeM3]);

  const volumes = useMemo(() => calcSnapshot ? calculateVolumes(calcSnapshot.wellData, calcSnapshot.slurries, calcSnapshot.displacementFluids?.[0]?.compressionCoeff ?? 1.0) : null, [calcSnapshot]);

  const calculatedMaterials = useMemo(
    () => calcSnapshot && volumes ? calculateMaterials(calcSnapshot.slurries, calcSnapshot.buffers, calcSnapshot.wellData) : null,
    [calcSnapshot, volumes],
  );
  const materials = useMemo(
    () => calculatedMaterials && { ...calculatedMaterials, equipmentItems: equipmentMaterialInventory(wellData) },
    [calculatedMaterials, wellData],
  );

  // Профиль центрирования → гидравлика (эксцентриситет по глубине)
  const standoffProfile = useMemo(
    () => centralizationResults && centralizationResults.length > 0
      ? [...centralizationResults].sort((a, b) => a.md - b.md).map((r) => ({ md: r.md, standoffPct: r.standoff }))
      : undefined,
    [centralizationResults],
  );
  const avgStandoffPct = standoffProfile ? standoffProfile.reduce((a, r) => a + r.standoffPct, 0) / standoffProfile.length : 67;
  const displacementPreviewWell = useMemo(
    () => ({ ...wellData, standoffProfile, annularStandoffPct: avgStandoffPct }),
    [wellData, standoffProfile, avgStandoffPct],
  );
  const snapWellData = useMemo(
    () => calcSnapshot ? { ...calcSnapshot.wellData, pressureObservation:wellData.pressureObservation, standoffProfile, annularStandoffPct: avgStandoffPct } : null,
    [calcSnapshot, standoffProfile, avgStandoffPct,wellData.pressureObservation],
  );

  const pressureResult = useMemo(
    () => calcSnapshot && volumes && snapWellData && !rheologyInputErrors(calcSnapshot).length
      ? calculatePressureProfile(snapWellData, calcSnapshot.slurries, calcSnapshot.buffers, calcSnapshot.drillingFluid, calcSnapshot.displacementFluids, calcSnapshot.fractureGradient, volumes.displacementVolumeWithCompression, calcSnapshot.flushTimeMin, calcSnapshot.flushVolumeM3)
      : null,
    [calcSnapshot, volumes, snapWellData]
  );

  const lastArchivedSnapshot = useRef<CalcSnapshot | null>(null);
  useEffect(() => {
    if (!calcSnapshot || !volumes || !pressureResult || lastArchivedSnapshot.current === calcSnapshot || loadingSavedCalc) return;
    lastArchivedSnapshot.current = calcSnapshot;
    const { wellData: archivedWell, ...params } = calcSnapshot;
    recordCalculation({ module: 'cementing', title: 'Программа цементирования',
      well_data: archivedWell, calc_params: params,
      results: { volumes, materials, pressureResult },
    });
  }, [calcSnapshot, volumes, materials, pressureResult, loadingSavedCalc]);

  // Карта макс. BHP по этапам/режимам из динамической симуляции
  const dynamicBHPMap = useMemo(() => {
    if (!pressureResult) return undefined;
    const map: Record<string, { bhp: number; fracP: number }> = {};
    for (const p of pressureResult.points) {
      if (p.pumpRateLps <= 0) continue;
      const key = `${p.stage}|${p.pumpRateLps}`;
      const existing = map[key];
      if (!existing || p.bottomholePressure > existing.bhp) {
        map[key] = { bhp: p.bottomholePressure, fracP: p.fracturePressure };
      }
    }
    return map;
  }, [pressureResult]);

  const tabNames: Record<string, string> = {
    input: "Исходные данные",
    hydraulics: "Гидравлика",
    schedule: "Закачка",
    materials: "Материалы",
    charts: "Графики",
    visual: "Визуал",
    centralization: "Центрирование",
  };

  const handleExportDocx = useCallback(async (selection:ReportSelection) => {
    setExporting(true); setExportError(null); setExportFile(null); setExportStatus("Пересчёт текущих данных");
    try {
      const { exportToDocx } = await import("@/lib/export-docx");
      const snap = normalizeCementingSnapshot({ wellData, drillingFluid, slurries, buffers, displacementFluids, fractureGradient, flushTimeMin, flushVolumeM3 });
      const cent = resolveCentralizationReport(centralizationReport, snap.wellData, snap.drillingFluid.density);
      const profile = cent?.calculated ? cent.results.map(r => ({ md: r.md, standoffPct: r.standoff })) : snap.wellData.standoffProfile;
      const reportWell = { ...snap.wellData, standoffProfile: profile,
        annularStandoffPct: profile?.length ? profile.reduce((s, x) => s + x.standoffPct, 0) / profile.length : snap.wellData.annularStandoffPct ?? 67 };
      const vol = calculateVolumes(reportWell, snap.slurries, snap.displacementFluids?.[0]?.compressionCoeff ?? 1);
      const pressure = calculatePressureProfile(reportWell, snap.slurries, snap.buffers, snap.drillingFluid, snap.displacementFluids,
        snap.fractureGradient, vol.displacementVolumeWithCompression, snap.flushTimeMin, snap.flushVolumeM3);
      const mats = calculateMaterials(snap.slurries, snap.buffers, reportWell);
      setCalcSnapshot(snap);
      if (cent?.calculated) setCentralizationResults(cent.results);
      const extras: CementingReportExtras = { centralization: cent, warnings: [] };
      setExportStatus("Расчёт замещения");
      const data = { flushTimeMin:snap.flushTimeMin,flushVolumeM3:snap.flushVolumeM3,wellData: reportWell, slurries: snap.slurries, buffers: snap.buffers,
        drillingFluid: snap.drillingFluid, displacementFluids: snap.displacementFluids, volumes: vol };
      const settings = displacementSettingsForReport(displacementReportSettings,selection);
      try {
        if(requiresDisplacementReport(selection)){
        const d = displacementReport?.inputKey === displacementReportKey(data, settings) ? displacementReport : await runDisplacementForReport(data, settings);
        extras.displacement = d; setDisplacementReport(d);
        }
      } catch (err) { extras.warnings!.push("Замещение не рассчитано: " + (err instanceof Error ? err.message : String(err))); }
      if(reportIncludes(selection,'thermal')&&reportWell.thermal){try{setExportStatus('Расчёт температуры');extras.thermal=await runThermal({...snap,wellData:reportWell});}catch(e){extras.warnings!.push('Температура не рассчитана: '+(e instanceof Error?e.message:String(e)));}}
      if((reportIncludes(selection,'axialHistory')||reportIncludes(selection,'sheathHistory'))&&reportWell.mechanics){try{setExportStatus('Расчёт механики');extras.mechanics=await runMechanics({...snap,wellData:reportWell},extras.thermal);}catch(e){extras.warnings!.push('Механика не рассчитана: '+(e instanceof Error?e.message:String(e)));}}
      // Give the mounted engineering tabs a render with the same fresh snapshot before collecting supplementary tables.
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      extras.supplements = collectCementingReportSupplements();
      setExportStatus("Подготовка схем и 3D-кадров");
      try {
        const config=normalizeLogisticsSettings(reportWell.logistics),fleet=planLogistics(pressure,mats,snap.slurries,config);
        const figures=[...foamCharts(currentFoamReport(foamReport,reportWell,snap.drillingFluid.density),reportWell.chartPresentations),...buildStopStorageReportSvgs(pressure.stopStorage,reportWell.chartPresentations),...rheologyReportFigures(snap),...buildHydraulicReportSvgs(pressure.points,selection,pressure.stageBoundaries,pressure.observation,reportWell.chartPresentations),...buildDepthPressureReportSvgs(pressure.envelope,selection,reportWell.depthChartSettings,reportWell.chartPresentations),...buildBasketStopReportSvgs(pressure.basketStop,reportWell.depthChartSettings),...buildWellReportSvgs(reportWell,snap.slurries),...buildCementingReportSvgs(reportWell,extras,'cementing',selection),cementFleetLayoutFigure(fleet,config)].filter(x=>allowedReportFigure('cementing',selection,x));
        extras.figures=await rasterizeReportSvgs(figures,error=>extras.warnings!.push(error instanceof Error?error.message:String(error)));
        const unavailable=new Set<Parameters<typeof reportIncludes>[1]>();
        if(!cent?.calculated) for(const key of ['centralizer3D','centralizerSection','bladeProfile','standoff'] as const) unavailable.add(key);
        if(!cent?.turbPoints.length) unavailable.add('turbulator3D');
        extras.warnings!.push(...missingReportFigures("cementing",selection,extras.figures,unavailable));
      } catch(err){extras.warnings!.push('Часть изображений недоступна: '+(err instanceof Error?err.message:String(err)));}
      setExportStatus("Формирование Word");
      const blob = await exportToDocx(reportWell, snap.drillingFluid, snap.slurries, snap.buffers, snap.displacementFluids, snap.fractureGradient,
        undefined, cent?.results, { volumes: vol, pressureResult: pressure, materials: mats,
          flushTimeMin: snap.flushTimeMin, flushVolumeM3: snap.flushVolumeM3 }, { foam:currentFoamReport(foamReport,reportWell,snap.drillingFluid.density),extras, selection, returnBlob: true });
      if (!blob) throw new Error("Документ не создан");
      const file = { url: URL.createObjectURL(blob), name: "Программа-цементирования.docx" };
      setExportFile(file);
      const displacementFailure=extras.warnings?.find(warning=>warning.startsWith("Замещение не рассчитано:"));
      if(displacementFailure)setExportError("Отчёт сохранён без модели замещения. "+displacementFailure);
      // A visible link also gives mobile browsers a fresh user gesture after the calculation.
      const link = document.createElement("a");
      link.href = file.url; link.download = file.name; document.body.appendChild(link);
      link.click(); link.remove();
    } catch (err) {
      setExportError("Не удалось сформировать отчёт: " + (err instanceof Error ? err.message : String(err)));
    } finally { setExporting(false); setExportStatus(""); }
  }, [wellData, drillingFluid, slurries, buffers, displacementFluids, fractureGradient, flushTimeMin, flushVolumeM3, centralizationReport, displacementReport, displacementReportSettings, foamReport]);

  const buildSavePayload = useCallback((): SaveCalcPayload => {
    const freshSnapshot = normalizeCementingSnapshot({
      wellData, drillingFluid, slurries, buffers, displacementFluids,
      fractureGradient, flushTimeMin, flushVolumeM3,
    });
    const computedVolumes = calculateVolumes(
      freshSnapshot.wellData, freshSnapshot.slurries,
      freshSnapshot.displacementFluids?.[0]?.compressionCoeff ?? 1.0
    );
    const computedMaterials = calculateMaterials(freshSnapshot.slurries, freshSnapshot.buffers, freshSnapshot.wellData);
    const computedPressure = calculatePressureProfile(
      { ...freshSnapshot.wellData, standoffProfile }, freshSnapshot.slurries, freshSnapshot.buffers,
      freshSnapshot.drillingFluid, freshSnapshot.displacementFluids,
      freshSnapshot.fractureGradient, computedVolumes.displacementVolumeWithCompression,
      freshSnapshot.flushTimeMin, freshSnapshot.flushVolumeM3,
    );
    return {
      module: "cementing",
      title: `Расчёт ${new Date().toLocaleDateString("ru-RU")}`,
      well_data: freshSnapshot.wellData,
      calc_params: { slurries, buffers, displacementFluids, fractureGradient, flushTimeMin, flushVolumeM3, drillingFluid },
      results: { volumes: computedVolumes, materials: computedMaterials, pressureResult: computedPressure },
    };
  }, [wellData, drillingFluid, slurries, buffers, displacementFluids, fractureGradient, flushTimeMin, flushVolumeM3]);

  const handleLoadExample = useCallback(() => {
    const hasData = slurries.length > 0 || wellData.wellDepthMD > 0;
    if (hasData && !window.confirm("Заменить текущие данные примером из руководства?")) return;
    const ex = getCementingExample();
    setWellData(ex.wellData);
    setDrillingFluid(ex.drillingFluid);
    setSlurries(ex.slurries);
    setBuffers(ex.buffers);
    setDisplacementFluids(ex.displacementFluids);
    setFractureGradient(ex.fractureGradient);
    setFlushTimeMin(ex.flushTimeMin);
    setFlushVolumeM3(ex.flushVolumeM3);
    setCalcSnapshot(null);
    setCentralizationResults(null);
  }, [slurries.length, wellData.wellDepthMD, setWellData, setDrillingFluid, setSlurries, setBuffers, setDisplacementFluids, setFractureGradient, setFlushTimeMin, setFlushVolumeM3]);

  const handleSaveToAccount = useCallback(async () => {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) {
      alert("Для сохранения расчёта войдите в личный кабинет");
      return;
    }
    setSaveDialogOpen(true);
  }, []);


  const handleLogout = useCallback(async () => {
    await supabase.auth.signOut();
    window.location.href = "/";
  }, []);

  return (
    <div data-cementing-program className={`bg-background ${fromAnalysis ? 'flex' : ''}`}>
      {/* Persistent left chat panel for analysis sessions */}
      {fromAnalysis && (
        <div className="hidden md:block">
          <AnalysisChatPanel wellData={wellData} sourceDocuments={sourceDocuments} />
        </div>
      )}
      <div className={`flex-1 min-w-0`}>
      <header className="border-b border-border bg-card sticky top-0 z-10">
        <div className="max-w-7xl mx-auto px-4 py-3 flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="flex flex-col items-center sm:items-start">
            <div className="flex items-center gap-4 text-[10px] text-muted-foreground/70 mb-1">
            </div>
              <Link to="/" className="flex items-center gap-3">
                <img
                  src={deallsoftLogo}
                  alt="DeAllsoft"
                  className="h-16 sm:h-28 object-cover object-center"
                />
                <p className="text-lg sm:text-2xl font-normal tracking-tight text-foreground uppercase -mt-1">Инженерные расчёты</p>
              </Link>
            <div className="mt-0.5 sm:ml-10 text-center sm:text-left">
              <h1 className="text-sm sm:text-lg font-medium text-muted-foreground leading-tight">Программа цементирования</h1>
              <p className="text-xs text-muted-foreground/70">Расчёт обсадных колонн</p>
            </div>
          </div>
          <div className="flex flex-col items-center sm:items-end gap-3 sm:gap-6 w-full sm:w-auto">
            {loadingSavedCalc && <p className="text-xs text-muted-foreground">Загрузка сохранённого расчёта...</p>}
            <div className="flex flex-wrap items-center justify-center sm:justify-end gap-3">
              <Link
                to="/"
                className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground transition-colors text-xs"
              >
                <Home className="w-4 h-4" />
                <span>Главная</span>
              </Link>
              <HelpLink />
              {fromDashboard && (
                <>
                  <Link
                    to="/dashboard"
                    className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground transition-colors text-xs"
                  >
                    <LayoutDashboard className="w-4 h-4" />
                    <span>Кабинет</span>
                  </Link>
                  <button
                    onClick={handleLogout}
                    className="flex items-center gap-1.5 text-muted-foreground hover:text-destructive transition-colors text-xs"
                  >
                    <LogOut className="w-4 h-4" />
                    <span>Выйти</span>
                  </button>
                </>
              )}
              <a
                href="https://t.me/deall_support"
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground transition-colors text-xs"
              >
                <Send className="w-4 h-4" />
                <span>Поддержка</span>
              </a>
            </div>
          <div className="flex items-center gap-1.5 sm:gap-3 flex-1 sm:flex-none justify-end flex-wrap">
              <button
                onClick={() => { resetSession(); setCalcSnapshot(null); setCentralizationResults(null); }}
                title="Обнулить все данные сессии"
                className="px-2 sm:px-3 py-2 sm:py-2.5 rounded-lg border border-border text-muted-foreground font-semibold text-[10px] sm:text-sm hover:bg-destructive/10 hover:text-destructive hover:border-destructive/40 transition-colors shadow-sm flex items-center gap-1"
              >
                <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">Обнулить</span>
              </button>
              <CementingMobileExchange
                snapshot={{ wellData, drillingFluid, slurries, buffers, displacementFluids, fractureGradient, flushTimeMin, flushVolumeM3 }}
                onImport={(loaded) => {
                  setWellData(loaded.wellData);
                  setDrillingFluid(loaded.drillingFluid);
                  setSlurries(loaded.slurries);
                  setBuffers(loaded.buffers);
                  setDisplacementFluids(loaded.displacementFluids);
                  setFractureGradient(loaded.fractureGradient);
                  setFlushTimeMin(loaded.flushTimeMin);
                  setFlushVolumeM3(loaded.flushVolumeM3);
                  setCalcSnapshot(null);
                  setCentralizationResults(null);
                  setActiveTab("input");
                }}
              />
              <button
                onClick={handleSaveToAccount}
                disabled={saving}
                className="px-2 sm:px-3 py-2 sm:py-2.5 rounded-lg border border-border text-muted-foreground font-semibold text-[10px] sm:text-sm hover:bg-primary/10 hover:text-primary hover:border-primary/40 transition-colors shadow-sm flex items-center gap-1 disabled:opacity-50"
              >
                {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5 shrink-0" />}
                <span className="hidden sm:inline">Сохранить</span>
              </button>
              <button
                onClick={()=>setReportContentsOpen(true)}
                disabled={exporting}
                className="px-2 sm:px-4 py-2 sm:py-2.5 rounded-lg bg-secondary text-secondary-foreground font-semibold text-[10px] sm:text-sm hover:bg-secondary/80 transition-colors shadow-md flex items-center gap-1 disabled:opacity-50"
              >
                {exporting ? <Loader2 className="w-3.5 h-3.5 sm:w-4 sm:h-4 animate-spin" /> : <FileDown className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />}
                {exporting ? "..." : "DOCX"}
              </button>
              <button
                onClick={handleCalculate}
                className="px-3 sm:px-6 py-2 sm:py-2.5 rounded-lg bg-primary text-primary-foreground font-bold text-[10px] sm:text-sm hover:bg-primary/90 transition-colors shadow-md whitespace-nowrap"
              >
                РАСЧЁТ
              </button>
            </div>
          </div>
        </div>
      </header>

      <ReportContentsDialog scope="cementing" open={reportContentsOpen} onOpenChange={setReportContentsOpen} onConfirm={handleExportDocx} busy={exporting}/>
      {exporting && <p role="status" className="mx-4 my-2 text-sm">{exportStatus}…</p>}
      {exportFile && !exporting && <p className="mx-4 my-2 text-sm">Отчёт готов. <a className="text-primary underline" href={exportFile.url} download={exportFile.name}>Скачать DOCX</a></p>}
      {exportError && <p role="alert" className="mx-4 my-2 text-sm text-destructive">{exportError}</p>}
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabbedNavigation
          activeTab={activeTab}
          onTabChange={setActiveTab}
          rightSlot={
            <SafetyTrafficLight
              pressureResult={pressureResult}
              volumes={volumes}
              centralizationResults={centralizationResults}
            />

          }
        />


        <main className="max-w-7xl mx-auto px-2 sm:px-4 py-4 sm:py-6 space-y-4 sm:space-y-6">





          {fromAnalysis && (
            <div className="flex items-center gap-2 text-sm bg-primary/10 text-primary rounded-lg p-3 border border-primary/20">
              <span>📄</span>
              <span>
                Данные загружены из документов: <strong>{sourceDocuments.join(", ")}</strong>.
                Проверьте данные и нажмите <strong>РАСЧЁТ</strong> для полной программы с графиками и гидравликой.
              </span>
            </div>
          )}

          <TabsContent value="input">
            <div data-tab-content="input">
              <InputSection
                wellData={wellData}
                onWellDataChange={setWellData}
                drillingFluid={drillingFluid}
                onDrillingFluidChange={setDrillingFluid}
                buffers={buffers}
                onBuffersChange={setBuffers}
                slurries={slurries}
                onSlurriesChange={setSlurries}
                displacementFluids={displacementFluids}
                onDisplacementFluidsChange={setDisplacementFluids}
                displacementVolume={liveDispVol}
                displacementPreviewWell={displacementPreviewWell}
                fractureGradient={fractureGradient}
                onFractureGradientChange={setFractureGradient}
                flushTimeMin={flushTimeMin}
                onFlushTimeMinChange={setFlushTimeMin}
                flushVolumeM3={flushVolumeM3}
                onFlushVolumeM3Change={setFlushVolumeM3}
                dynamicBHPMap={dynamicBHPMap}
                onCalculate={handleCalculate}
                onLoadExample={handleLoadExample}
              />
            </div>
          </TabsContent>

          <div hidden={activeTab !== "trajectory"}>
            <TabsContent value="trajectory" forceMount>
              <div data-tab-content="trajectory" className="space-y-4">
                <TrajectorySection wellData={wellData} />
                <WellboreStabilityCard wellData={wellData} />
              </div>
            </TabsContent>
          </div>

          <TabsContent value="hydraulics">
            <div data-tab-content="hydraulics" className="space-y-6">
              {calcSnapshot && volumes ? (
                <HydraulicsSection
                  wellData={snapWellData ?? calcSnapshot.wellData}
                  slurries={calcSnapshot.slurries}
                  fractureGradient={calcSnapshot.fractureGradient}
                  displacementDensity={calcSnapshot.displacementFluids[0]?.density ?? 1000}
                  workTimeWithCement={pressureResult ? pressureResult.stopTime - pressureResult.cementStartTime : 0}
                  volumes={volumes}
                  displacementFluids={calcSnapshot.displacementFluids}
                  drillingFluid={calcSnapshot.drillingFluid}
                  buffers={calcSnapshot.buffers}
                  dynamicMaxBHP={pressureResult ? Math.max(...pressureResult.points.map(p => p.bottomholePressure)) : undefined}
                  dynamicFracP={pressureResult ? pressureResult.points[0]?.fracturePressure : undefined}
                  dynamicStopP={pressureResult ? pressureResult.points.find(p => p.stage.includes('СТОП'))?.surfacePressure : undefined}
                  dynamicPreStopP={pressureResult ? (() => { const pts = pressureResult.points; const stopIdx = pts.findIndex(p => p.stage.includes('СТОП')); return stopIdx > 0 ? pts[stopIdx - 1].surfacePressure : undefined; })() : undefined}
                  pressureData={pressureResult?.points}
                />
              ) : null}
              {calcSnapshot && volumes && pressureResult ? (
                <ZoneChecksCard zoneChecks={pressureResult.zoneChecks} standoffSource={standoffProfile ? "profile" : "default"} avgStandoffPct={avgStandoffPct} />
              ) : (
                <div className="text-center py-12 text-muted-foreground">Нажмите «РАССЧИТАТЬ» для получения результатов</div>
              )}
              {calcSnapshot&&<div className="program-additional">
                <h3 className="program-additional-title">Дополнительные расчёты</h3>
                <ProgramDisclosure title="Корзины после остановки закачки">
              {calcSnapshot && pressureResult && <BasketStopCard settings={wellData.depthChartSettings} result={pressureResult.basketStop} well={calcSnapshot.wellData} />}
                </ProgramDisclosure>
                <ProgramDisclosure title="Температура: циркуляция, цементаж и ОЗЦ">
              {calcSnapshot&&<CementThermalSection input={calcSnapshot} onApply={thermal=>{setWellData(w=>({...w,thermal}));setCalcSnapshot(s=>s?{...s,wellData:{...s.wellData,thermal}}:s);}}/>}
                </ProgramDisclosure>
                <ProgramDisclosure title="Удлинение колонны и цементный камень">
              {calcSnapshot&&<CementMechanicsSection input={calcSnapshot} onApply={mechanics=>{setWellData(w=>({...w,mechanics}));setCalcSnapshot(s=>s?{...s,wellData:{...s.wellData,mechanics}}:s);}}/>}
                </ProgramDisclosure>
              </div>}
            </div>
          </TabsContent>

          <TabsContent value="norms">
            <div data-tab-content="norms">
              {calcSnapshot && volumes ? (
                <NormsRiskSection
                  wellData={snapWellData ?? calcSnapshot.wellData}
                  slurries={calcSnapshot.slurries}
                  buffers={calcSnapshot.buffers}
                  drillingFluid={calcSnapshot.drillingFluid}
                  displacementFluids={calcSnapshot.displacementFluids}
                  fractureGradient={calcSnapshot.fractureGradient}
                  flushTimeMin={calcSnapshot.flushTimeMin}
                  flushVolumeM3={calcSnapshot.flushVolumeM3}
                  pressure={pressureResult}
                  volumes={volumes}
                  onCasingTypeChange={setCasingType}
                />
              ) : (
                <div className="text-center py-12 text-muted-foreground">Нажмите «РАСЧЁТ» для получения результатов</div>
              )}
            </div>
          </TabsContent>

          <TabsContent value="logistics">
            <div data-tab-content="logistics">
              {calcSnapshot && pressureResult && materials ? (
                <LogisticsSection casingType={calcSnapshot.wellData.casingType ?? inferCasingType(calcSnapshot.wellData)} pressure={pressureResult} materials={materials} slurries={calcSnapshot.slurries} settings={wellData.logistics} onSettingsChange={logistics => setWellData(w => ({ ...w, logistics }))} />
              ) : (
                <div className="text-center py-12 text-muted-foreground">Нажмите «РАСЧЁТ» для получения результатов</div>
              )}
            </div>
          </TabsContent>

          <TabsContent value="skc">
            <div data-tab-content="skc">
              {calcSnapshot && pressureResult && volumes ? (
                <SkcControlSection
                  snapshot={calcSnapshot}
                  wellData={snapWellData ?? calcSnapshot.wellData}
                  slurries={calcSnapshot.slurries}
                  buffers={calcSnapshot.buffers}
                  drillingFluid={calcSnapshot.drillingFluid}
                  displacementFluids={calcSnapshot.displacementFluids}
                  plan={pressureResult}
                  volumes={volumes}
                  onApplyCalibration={applyCalibration}
                />
              ) : (
                <div className="text-center py-12 text-muted-foreground">Нажмите «РАСЧЁТ» — запись станции сравнивается с расчётом программы</div>
              )}
            </div>
          </TabsContent>

          <TabsContent value="optimizer">
            <div data-tab-content="optimizer">
              {calcSnapshot ? (
                <ProgramOptimizerSection
                  onChemicalBuffersChange={setBuffers}
                  onDrillingFluidChange={setDrillingFluid}
                  input={{
                    wellData,
                    drillingFluid,
                    buffers,
                    slurries,
                    displacementFluids,
                    fractureGradient,
                    flushTimeMin,
                    flushVolumeM3,
                    centralization: centralizationResults ?? undefined,
                    centralizerIntervals,
                  }}
                  onApply={applyOptimizerVariant}
                  onApplyQuality={applyQualityCleaning}
                  onApplyComplete={applyCompleteProgram}
                />
              ) : (
                <div className="text-center py-12 text-muted-foreground">Нажмите «РАСЧЁТ» для получения результатов</div>
              )}
            </div>
          </TabsContent>

          <TabsContent value="lab">
            <div data-tab-content="lab" className="space-y-6">
              {calcSnapshot && volumes ? (
                <CementLabSection
                  wellData={snapWellData ?? calcSnapshot.wellData}
                  slurries={calcSnapshot.slurries}
                  buffers={calcSnapshot.buffers}
                  drillingFluid={calcSnapshot.drillingFluid}
                  displacementFluids={calcSnapshot.displacementFluids}
                  pressure={pressureResult}
                  volumes={volumes}
                  onApplySlurries={applyProtocolSlurries}
                />
              ) : (
                <div className="text-center py-12 text-muted-foreground">Нажмите «РАСЧЁТ» для получения результатов</div>
              )}
              {calcSnapshot&&<div className="program-additional"><h3 className="program-additional-title">Дополнительные исследования</h3><ProgramDisclosure title="Совместимость смесей и вымываемость">
              {calcSnapshot&&<FluidInteractionLab input={calcSnapshot} data={calcSnapshot.wellData.fluidInteractionLab} onApply={lab=>{setWellData(prev=>({...prev,fluidInteractionLab:lab}));setCalcSnapshot(prev=>prev?{...prev,wellData:{...prev.wellData,fluidInteractionLab:lab}}:prev);}}/>}
              {calcSnapshot&&<FluidLabAnalysis input={{...calcSnapshot,wellData:snapWellData??calcSnapshot.wellData}} displacement={displacementReport}/>}
              </ProgramDisclosure></div>}
            </div>
          </TabsContent>

          <TabsContent value="schedule">
            <div data-tab-content="schedule">
              {calcSnapshot && volumes ? (
                <PumpingSchedule input={{...calcSnapshot,wellData:snapWellData??calcSnapshot.wellData}} result={pressureResult??undefined} />
              ) : (
                <div className="text-center py-12 text-muted-foreground">Нажмите «РАССЧИТАТЬ» для получения результатов</div>
              )}
            </div>
          </TabsContent>

          <TabsContent value="materials">
            <div data-tab-content="materials">
              <MaterialsSection materials={materials} wellData={wellData} onWellDataChange={setWellData} />
            </div>
          </TabsContent>

          <div hidden={activeTab !== "charts"}>
            <TabsContent value="charts" forceMount>
              <div data-tab-content="charts">
                {calcSnapshot && pressureResult ? (
                  <ChartsSection foam={currentFoamReport(foamReport,calcSnapshot.wellData,calcSnapshot.drillingFluid.density)} basketStop={pressureResult.basketStop} rheologyInput={calcSnapshot} chartPresentations={wellData.chartPresentations} onChartPresentationsChange={chartPresentations=>setWellData(w=>({...w,chartPresentations}))} depthChartSettings={wellData.depthChartSettings} onDepthChartSettingsChange={depthChartSettings=>setWellData(w=>({...w,depthChartSettings}))} stopStorage={pressureResult.stopStorage} observation={pressureResult.observation} observationRequest={wellData.pressureObservation} onObservationChange={pressureObservation=>setWellData(w=>({...w,pressureObservation}))} pressureData={pressureResult.points} safeTime={pressureResult.safeWorkingTimeMin} cementStartTime={pressureResult.cementStartTime} stopTime={pressureResult.stopTime} stageBoundaries={pressureResult.stageBoundaries} equilibriumTimeMin={pressureResult.equilibriumTimeMin}
                    envelope={pressureResult.envelope} prevShoeMD={snapWellData?.prevCasingDepth ?? 0} casingDepthMD={snapWellData?.casingDepthMD ?? 0} layers={snapWellData?.reservoirLayers} />
                ) : (
                  <div className="text-center py-12 text-muted-foreground">Нажмите «РАССЧИТАТЬ» для получения результатов</div>
                )}
              </div>
            </TabsContent>
          </div>

          <div hidden={activeTab !== "animation"}>
            <TabsContent value="animation" forceMount>
              <div data-tab-content="animation">
                {calcSnapshot && pressureResult ? (
                  <CementingAnimation
                    pressureData={pressureResult.points}
                    stageBoundaries={pressureResult.stageBoundaries}
                    casingDepthMD={calcSnapshot.wellData.casingDepthMD}
                    wellDepthMD={calcSnapshot.wellData.wellDepthMD}
                    slurries={calcSnapshot.slurries}
                    buffers={calcSnapshot.buffers}
                    reservoirLayers={calcSnapshot.wellData.reservoirLayers}
                    pipeCapacityM3={volumes?.totalPipeVolume || 0}
                    annularVolumeM3={volumes?.totalAnnularVolume || 0}
                    prevCasingDepth={calcSnapshot.wellData.prevCasingDepth || 0}
                    ckodDepth={calcSnapshot.wellData.ckodDepth || 0}
                    holeDiameter={calcSnapshot.wellData.holeDiameter}
                    casingOD={calcSnapshot.wellData.casingOD}
                    prevCasingID={calcSnapshot.wellData.prevCasingID || 0}
                  />
                ) : (
                  <div className="text-center py-12 text-muted-foreground">Нажмите «РАССЧИТАТЬ» для получения результатов</div>
                )}
              </div>
            </TabsContent>
          </div>

          {activeTab === "displace3d" && (
            <TabsContent value="displace3d">
              <div data-tab-content="displace3d">
                {calcSnapshot && volumes && snapWellData ? (
                  <Displacement2DSection
                    flushTimeMin={calcSnapshot.flushTimeMin} flushVolumeM3={calcSnapshot.flushVolumeM3}
                    initialReport={displacementReport}
                    initialSettings={displacementReportSettings}
                    onSettingsChange={setDisplacementReportSettings}
                    onReportChange={setDisplacementReport}
                    wellData={snapWellData}
                    slurries={calcSnapshot.slurries}
                    buffers={calcSnapshot.buffers}
                    drillingFluid={calcSnapshot.drillingFluid}
                    displacementFluids={calcSnapshot.displacementFluids}
                    volumes={volumes}
                  />
                ) : (
                  <div className="text-center py-12 text-muted-foreground">Нажмите «РАССЧИТАТЬ» для получения результатов</div>
                )}
              </div>
            </TabsContent>
          )}

          <div hidden={activeTab !== "contact"}>
            <TabsContent value="contact" forceMount>
              <div data-tab-content="contact">
                {calcSnapshot && pressureResult && volumes ? (
                  <ContactTimeSection
                    pressureData={pressureResult.points}
                    casingDepthMD={calcSnapshot.wellData.casingDepthMD}
                    annVPM={volumes.annularVolumePerMeter}
                    wellData={calcSnapshot.wellData}
                    slurries={calcSnapshot.slurries}
                    buffers={calcSnapshot.buffers}
                    drillingFluid={calcSnapshot.drillingFluid}
                    centralizationResults={centralizationResults ?? undefined}
                    prevCasingDepth={calcSnapshot.wellData.prevCasingDepth || 0}
                  />
                ) : (
                  <div className="text-center py-12 text-muted-foreground">Нажмите «РАССЧИТАТЬ» для получения результатов</div>
                )}
              </div>
            </TabsContent>
          </div>

          <div hidden={activeTab !== "quality"}>
            <TabsContent value="quality" forceMount>
              <div data-tab-content="quality" className="space-y-4">
                {calcSnapshot && pressureResult && volumes ? (
                  <>
                    <CementQualitySection
                      pressureData={pressureResult.points}
                      casingDepthMD={calcSnapshot.wellData.casingDepthMD}
                      annVPM={volumes.annularVolumePerMeter}
                      wellData={calcSnapshot.wellData}
                      slurries={calcSnapshot.slurries}
                      buffers={calcSnapshot.buffers}
                      drillingFluid={calcSnapshot.drillingFluid}
                      centralizationResults={centralizationResults ?? undefined}
                      prevCasingDepth={calcSnapshot.wellData.prevCasingDepth || 0}
                    />
                    {centralizationResults && centralizationResults.length > 0 && (
                      <MudRemovalEfficiencyCard
                        drillingFluid={calcSnapshot.drillingFluid}
                        buffers={calcSnapshot.buffers}
                        slurries={calcSnapshot.slurries}
                        centralizationResults={centralizationResults}
                        holeDiameterMm={calcSnapshot.wellData.holeDiameter}
                        casingODmm={calcSnapshot.wellData.casingOD}
                      />
                    )}
                    <GasMigrationCard
                      wellData={calcSnapshot.wellData}
                      drillingFluid={calcSnapshot.drillingFluid}
                      slurries={calcSnapshot.slurries}
                      annVPM={volumes.annularVolumePerMeter}
                    />

                  </>
                ) : (
                  <div className="text-center py-12 text-muted-foreground">Нажмите «РАССЧИТАТЬ» для получения результатов</div>
                )}
              </div>
            </TabsContent>
          </div>


          <div hidden={activeTab !== "visual"}>
            <TabsContent value="visual" forceMount>
              <div data-tab-content="visual">
                <WellVisualization
                  wellData={wellData}
                  slurries={slurries}
                  buffers={buffers}
                  drillingFluid={drillingFluid}
                  displacementFluids={displacementFluids}
                  centralizationResults={centralizationResults ?? undefined}
                />
              </div>
            </TabsContent>
          </div>

          <div hidden={activeTab !== "centralization"}>
            <TabsContent value="centralization" forceMount>
              <div data-tab-content="centralization">
                <CentralizationSection
                  onWellDataChange={setWellData}
                  onReportChange={handleCentralizationReport}
                  wellData={wellData}
                  mudDensity={drillingFluid.density}
                  drillingFluid={drillingFluid}
                  slurries={slurries}
                  buffers={buffers}
                  displacementFluids={displacementFluids}
                  fluidPV={drillingFluid.rheology?.pv ?? 25}
                  fluidYP={drillingFluid.rheology?.yp ?? 25}
                  flowRateLps={slurries[0]?.flowRateSteps?.[0]?.rateLps ?? 10}
                  onResultsChange={results=>{setCentralizationResults(results);if(!results)setWellData(w=>({...w,centralizerMaterials:undefined}));}}
                  onIntervalsChange={setCentralizerIntervals}
                  externalIntervals={externalCentralizers}
                />
              </div>
            </TabsContent>
          </div>

          <div hidden={activeTab !== "torquedrag"}>
            <TabsContent value="torquedrag" forceMount>
              <div data-tab-content="torquedrag">
              <TorqueDragSection
                  wellData={wellData}
                  mudDensity={drillingFluid.density}
                  drillingFluid={drillingFluid}
                  slurries={slurries}
                  buffers={buffers}
                  displacementFluids={displacementFluids}
                  centralizerIntervals={centralizerIntervals}
                />
              </div>
            </TabsContent>
          </div>

          <div hidden={activeTab !== "drillhydr"}>
            <TabsContent value="drillhydr" forceMount>
              <div data-tab-content="drillhydr">
                <DrillingHydraulicsSection
                  wellData={wellData}
                  mudDensity={drillingFluid.density}
                  mudRheology={drillingFluid.rheology}
                />
              </div>
            </TabsContent>
          </div>

          <div hidden={activeTab !== "foam"}>
            <TabsContent value="foam" forceMount>
              <div data-tab-content="foam">
                <FoamCementSection
                  restoredArchive={restoredFoam}
                  archiveProgram={{well_data:wellData,calc_params:{drillingFluid,slurries,buffers,displacementFluids,fractureGradient,flushTimeMin,flushVolumeM3}}}
                  onChartPresentationsChange={p=>setWellData(w=>({...w,chartPresentations:p}))}
                  onReportChange={setFoamReport}
                  key={`foam-${archiveId ?? calcId ?? selectedWellId ?? "unsaved"}`}
                  scope={archiveId ?? calcId ?? selectedWellId ?? "unsaved"}
                  active={activeTab === "foam"}
                  wellData={wellData}
                  slurries={slurries}
                  buffers={buffers}
                  mudDensity={drillingFluid.density}
                  pumpRateLps={slurries[0]?.flowRateSteps?.[0]?.rateLps}
                  fractureGradient={fractureGradient}
                />
              </div>
            </TabsContent>
          </div>

          <div hidden={activeTab !== "rotation"}>
            <TabsContent value="rotation" forceMount>
              <div data-tab-content="rotation">
                <CasingRotationSection
                  wellData={wellData}
                  drillingFluid={drillingFluid}
                  slurries={slurries}
                  centralizerIntervals={centralizerIntervals}
                />
              </div>
            </TabsContent>
          </div>

          <div hidden={activeTab !== "woc"}>
            <TabsContent value="woc" forceMount>
              <div data-tab-content="woc" className="space-y-3">
                <WOCFromProgram
                  wellData={wellData}
                  slurries={slurries}
                />
              </div>
            </TabsContent>
          </div>


          {/* Сценарии сравнения — в самом низу страницы */}
          <ScenarioCompare
            wellData={wellData}
            pressureResult={pressureResult}
            volumes={volumes}
            centralizationResults={centralizationResults}
          />









        </main>
      </Tabs>

      <footer className="w-full">
        <TermsFooter />
        <img
          src={drillingBanner}
          alt="Буровые установки"
          className="w-full h-20 sm:h-28 object-cover object-center opacity-30"
        />
      </footer>

      {/* Mobile: floating chat for analysis sessions */}
      {fromAnalysis && (
        <div className="md:hidden">
          <AnalysisChatPanel wellData={wellData} sourceDocuments={sourceDocuments} />
        </div>
      )}
      </div>{/* close flex-1 wrapper */}

      <SaveToCabinetDialog
        open={saveDialogOpen}
        onOpenChange={setSaveDialogOpen}
        defaultTitle={`Цементирование ${new Date().toLocaleDateString("ru-RU")}`}
        initialWellId={selectedWellId}
        calcId={calcId}
        buildPayload={buildSavePayload}
      />
    </div>
  );
}
