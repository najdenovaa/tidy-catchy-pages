import D2CleanupComparison from "./D2CleanupComparison";
import D2AnnularBalance from './D2AnnularBalance';
import D2Placement from './D2Placement';
import D2CrossSection from './D2CrossSection';
import {observationDepthMD} from '@/lib/displacement-section';
import D2TimingControls from './D2TimingControls';
import {normalizeDisplacementTiming,timingRows,type DisplacementTimingSettings} from '@/lib/displacement-timing';
import { displacementTimeline, type PipeTransport, type DisplacementFrame } from '@/lib/displacement-pipe';
import D2PipeSection from './D2PipeSection';
import { displacementDepthHistory } from '@/lib/displacement-depth-history';
import D2DepthHistory from './D2DepthHistory';
import { displacementReportKey, type DisplacementReportData, type DisplacementReportSettings } from "@/lib/cementing-report-data";
import { useEffect, useMemo, useRef, useState } from "react";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ReferenceLine } from "recharts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Box, Pause, Play, RotateCcw, Waves, Scissors } from "lucide-react";
import { useMeasuredWidth } from "@/hooks/use-measured-width";
import type { D2Result, D2Stage } from "@/lib/displacement-2d";
import type { D2Meta } from "@/lib/displacement-2d-input";
import type { WellData, SlurryInput, BufferFluid, DrillingFluid, DisplacementFluid, VolumeResults, TrajectoryPoint } from "@/lib/cementing-calculations";
import { getEffectiveTrajectory } from "@/lib/cementing-calculations";
import D2Map from "./D2Map";
import D2Annulus3D from "./D2Annulus3D";

const f = (v: number, d = 0) => (Number.isFinite(v) ? v.toFixed(d) : "—");
const tipStyle = { backgroundColor: "hsl(var(--card))", border: "1px solid hsl(var(--border))", fontSize: 12 };
const axisTick = { fontSize: 11, fill: "hsl(var(--muted-foreground))" };
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

interface Run { pipe?:PipeTransport|null; timeline?:DisplacementFrame[]; result: D2Result|null; meta: D2Meta; stages: D2Stage[] }

function ProfileChart({ res, designTop }: { res: D2Result; designTop: number }) {
  const [ref, w] = useMeasuredWidth<HTMLDivElement>();
  const settled = (res.summary.timing?.actualSettleS??res.summary.settleS) > 0;
  const data = res.rows.map((r, i) => ({ md: Math.round(r.md), cem: +(r.cement * 100).toFixed(1), mud: +(r.mud * 100).toFixed(1), sp: +(r.spacer * 100).toFixed(1), so: +(r.standoff * 100).toFixed(0), cov: +(r.coverage * 100).toFixed(0), cov0: +((res.rowsPumpEnd[i]?.coverage ?? r.coverage) * 100).toFixed(0) }));
  return (
    <div ref={ref} className="h-[520px]">
      <LineChart layout="vertical" width={w || 360} height={520} data={data} margin={{ top: 8, right: 12, bottom: 18, left: 8 }}>
        <CartesianGrid stroke="hsl(var(--border))" strokeOpacity={0.5} />
        <XAxis type="number" domain={[0, 100]} tick={axisTick} label={{ value: "% сечения / отступ, %", position: "insideBottom", offset: -8, fontSize: 11 }} />
        <YAxis type="number" dataKey="md" domain={["dataMin", "dataMax"]} tick={axisTick} width={48} label={{ value: "Глубина, м", angle: -90, position: "insideLeft", fontSize: 11 }} />
        <Tooltip contentStyle={tipStyle} labelFormatter={(m) => `${m} м`} formatter={(v: number, n) => [`${v}%`, n]} />
        <Legend verticalAlign="top" height={28} wrapperStyle={{ fontSize: 11 }} />
        <ReferenceLine y={Math.round(designTop)} stroke="hsl(0 72% 51%)" strokeDasharray="5 3" label={{ value: "проектный верх", fontSize: 10, position: "insideTopRight", fill: "hsl(0 72% 51%)" }} />
        <Line dataKey="cem" name="Цемент" stroke="#64748b" strokeWidth={2} dot={false} isAnimationActive={false} />
        <Line dataKey="mud" name="Буровой раствор" stroke="#3f7d55" strokeWidth={2} dot={false} isAnimationActive={false} />
        <Line dataKey="sp" name="Буфер" stroke="#e0a63a" dot={false} isAnimationActive={false} />
        <Line dataKey="cov" name="Охват цементом по окружности" stroke="#0ea5e9" strokeWidth={1.5} dot={false} isAnimationActive={false} />
        {settled && <Line dataKey="cov0" name="Охват на конец продавки" stroke="#0ea5e9" strokeDasharray="2 3" strokeOpacity={0.7} dot={false} isAnimationActive={false} />}
        <Line dataKey="so" name="Отступ колонны" stroke="hsl(var(--primary))" strokeDasharray="4 3" dot={false} isAnimationActive={false} />
      </LineChart>
    </div>
  );
}

export default function Displacement2DSection(p: {
  flushTimeMin?:number;flushVolumeM3?:number;
  wellData: WellData; slurries: SlurryInput[]; buffers: BufferFluid[]; drillingFluid: DrillingFluid;
  displacementFluids: DisplacementFluid[]; volumes: VolumeResults;
  initialReport?: DisplacementReportData | null;
  initialSettings?: DisplacementReportSettings;
  onSettingsChange?: (settings: DisplacementReportSettings) => void;
  onReportChange?: (data: DisplacementReportData) => void;
}) {
  const [run, setRun] = useState<Run | null>(() => p.initialReport ? { result: p.initialReport.result, pipe:p.initialReport.pipe,timeline:p.initialReport.timeline,meta: p.initialReport.meta, stages: p.initialReport.stages } : null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [snap, setSnap] = useState(p.initialReport?.selectedGlobalFrame ?? 0);
  const [selectedDepthMD, setSelectedDepthMD] = useState<number | undefined>(p.initialReport?.selectedDepthMD);
  const [playing, setPlaying] = useState(false);
  const [cut, setCut] = useState(true);
  const [fine, setFine] = useState(p.initialSettings?.fine ?? p.initialReport?.settings.fine ?? false);
  const [rpm, setRpm] = useState(p.initialSettings?.rotationRpm ?? p.initialReport?.settings.rotationRpm ?? 0);
  const [settle, setSettle] = useState(p.initialSettings?.settleMin ?? p.initialReport?.settings.settleMin ?? 30);
  const [pipeEnabled,setPipeEnabled]=useState(p.initialSettings?.pipeEnabled??p.initialReport?.settings.pipeEnabled??true);
  const [annulusEnabled,setAnnulusEnabled]=useState(p.initialSettings?.annulusEnabled??p.initialReport?.settings.annulusEnabled??true);
  const [timeSettings,setTimeSettings]=useState<DisplacementTimingSettings>({maxTimeStepS:p.initialSettings?.maxTimeStepS??p.initialReport?.settings.maxTimeStepS??0,frameIntervalS:p.initialSettings?.frameIntervalS??p.initialReport?.settings.frameIntervalS??0,playbackMs:p.initialSettings?.playbackMs??p.initialReport?.settings.playbackMs??90});
  let timingError='';try{normalizeDisplacementTiming(timeSettings);}catch(e){timingError=(e as Error).message;}
  const timeline=useMemo(()=>run?.timeline??displacementTimeline(run?.pipe,run?.result,run?.meta.annulusStartS??0,settle,p.initialReport?.settings.frameIntervalS),[run,settle]);
  const annulusFrame=timeline[snap]?.annulusFrame??0;
  const worker = useRef<Worker | null>(null);
  const reqId = useRef(0);
  const trajectory: TrajectoryPoint[] = useMemo(() => getEffectiveTrajectory(p.wellData), [p.wellData]);

  // Входные данные изменились — результат устарел
  useEffect(() => { p.onSettingsChange?.({ ...timeSettings, rotationRpm: rpm, settleMin: settle, fine, pipeEnabled,annulusEnabled }); }, [rpm, settle, fine, pipeEnabled,annulusEnabled,timeSettings,p.onSettingsChange]);
  const inputKey = displacementReportKey(p, { ...timeSettings, rotationRpm: rpm, settleMin: settle, fine, pipeEnabled,annulusEnabled });
  const [runKey, setRunKey] = useState<string | null>(p.initialReport?.inputKey ?? null);
  const stale = run && runKey !== inputKey;
  useEffect(() => {
    if (run && !stale && runKey) p.onReportChange?.({ ...run, selectedDepthMD, selectedFrame: annulusFrame, selectedGlobalFrame:snap, inputKey: runKey, settings: { ...timeSettings, rotationRpm: rpm, settleMin: settle, fine, pipeEnabled,annulusEnabled } });
  }, [run, runKey, stale, rpm, settle, fine, pipeEnabled,annulusEnabled,timeSettings,selectedDepthMD, snap, annulusFrame,p.onReportChange]);


  useEffect(() => () => worker.current?.terminate(), []);
  const start = () => {
    if(timingError)return;
    worker.current?.terminate();
    const w = new Worker(new URL("../../workers/displacement2d.worker.ts", import.meta.url), { type: "module" });
    worker.current = w;
    const id = ++reqId.current;
    setBusy(true); setErr(null); setProgress(0); setPlaying(false);
    w.onmessage = (e) => {
      const m = e.data;
      if (m.id !== id) return;
      if (m.progress !== undefined) { setProgress(m.progress); return; }
      setBusy(false);
      if (m.error) { setErr(m.error); return; }
      setRun({ result: m.result, pipe:m.pipe,timeline:m.timeline,meta: m.meta, stages: m.stages });
      setRunKey(inputKey);
      setSnap(m.timeline.length - 1);
      w.terminate(); worker.current = null;
    };
    w.onerror = (e) => { setBusy(false); setErr(e.message || "Ошибка расчёта"); };
    w.postMessage({ id, ...timeSettings,pipeEnabled,annulusEnabled,fine, rotationRpm: rpm, settleMin: settle, data: { wellData: p.wellData, slurries: p.slurries, buffers: p.buffers, drillingFluid: p.drillingFluid, displacementFluids: p.displacementFluids, volumes: p.volumes,flushTimeMin:p.flushTimeMin,flushVolumeM3:p.flushVolumeM3 } });
  };

  useEffect(() => {
    if (!playing || !run) return;
    const n = timeline.length;
    const h = window.setInterval(() => setSnap((s) => { if (s >= n - 1) { setPlaying(false); return s; } return s + 1; }), timeSettings.playbackMs??90);
    return () => window.clearInterval(h);
  }, [playing, run, timeline,timeSettings.playbackMs]);

  const res = run?.result;
  const meta = run?.meta;
  const observationMD=run?observationDepthMD(run,selectedDepthMD):0;
  const actualSettleS=res?.summary.timing?.actualSettleS??res?.summary.settleS??0;
  const historyCell = useMemo(() => res ? displacementDepthHistory(res, selectedDepthMD ?? res.zCenters[Math.floor(res.nZ / 2)]) : null, [res, selectedDepthMD]);
  const historyMarkers = useMemo(() => historyCell ? [{md:historyCell.md,theta:0,label:`Состав: MD ${historyCell.md.toFixed(1)} м`}] : undefined, [historyCell]);
  const sn = res ? res.snapshots[Math.min(annulusFrame, res.snapshots.length - 1)] : null;
  const stageName = res && sn && run ? ((timeline[snap]?.timeS??0)<meta.annulusStartS?"первые порции ещё в трубе; затрубье заполнено исходным раствором":sn.stage < 0 ? `выдержка, ${mmss(sn.t - res.summary.pumpTimeS)}` : res.fluids[run.stages[sn.stage]?.fluid ?? 0]?.name) : "";
  const fillTone = res ? (res.summary.cementFillPct >= 95 ? "text-emerald-600" : res.summary.cementFillPct >= 85 ? "text-amber-600" : "text-destructive") : "";

  return (
    <Card data-testid="d2-section">
      <CardHeader className="py-3 px-4">
        <CardTitle className="text-sm flex items-center gap-2 flex-wrap">
          <Waves className="w-4 h-4" /> Вытеснение в затрубье: 2D-модель и 3D-вид
          <Badge variant="outline" className="text-[10px]">эксцентриситет · реология · плотности · наклон</Badge>
          <span className="ml-auto flex w-full sm:w-auto flex-wrap items-center gap-2">
            <label className="flex items-center gap-1 text-[11px] font-normal text-muted-foreground">вращение
              <input type="number" min={0} max={60} step={5} value={rpm} onChange={(e) => setRpm(Math.max(0, Math.min(60, +e.target.value || 0)))} className="h-7 w-14 rounded border border-border bg-background px-1 text-xs" data-testid="d2-rpm" />об/мин</label>
            <label className="flex items-center gap-1 text-[11px] font-normal text-muted-foreground">выдержка
              <select value={settle} onChange={(e) => setSettle(+e.target.value)} className="h-7 rounded border border-border bg-background px-1 text-xs" data-testid="d2-settle">
                {[0, 15, 30, 60].map((m) => <option key={m} value={m}>{m === 0 ? "нет" : `${m} мин`}</option>)}
              </select></label>
            <label className="flex items-center gap-1 text-[11px] font-normal text-muted-foreground"><input type="checkbox" checked={fine} onChange={(e) => setFine(e.target.checked)} />подробная сетка</label>
            <Button size="sm" className="h-8 text-xs" onClick={start} disabled={busy||!!timingError||!pipeEnabled&&!annulusEnabled} data-testid="d2-run">{busy ? "Считаю…" : run ? "Пересчитать" : "Рассчитать вытеснение"}</Button>
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="pt-0 space-y-3 text-xs">
        <div className="flex flex-wrap gap-4 rounded border p-2">
          <label><input type="checkbox" checked={pipeEnabled} onChange={e=>setPipeEnabled(e.target.checked)} /> Рассчитывать состав в трубе</label>
          <label><input type="checkbox" checked={annulusEnabled} onChange={e=>setAnnulusEnabled(e.target.checked)} /> Рассчитывать вытеснение в затрубье</label>
          {!pipeEnabled&&!annulusEnabled&&<p role="alert">Включите хотя бы одно пространство.</p>}
          <p className="text-muted-foreground w-full">Отключение исключает расчёт состава выбранного пространства. При отключённой трубе подача у башмака остаётся заданной расписанием и вместимостью колонны. При отключённом затрубье расход из трубы считается заданным; противодавление затрубья не рассчитывается.</p>
        </div>
        <D2TimingControls settings={timeSettings} onChange={setTimeSettings} annulusEnabled={annulusEnabled}/>
        {annulusEnabled && <D2CleanupComparison
          key={displacementReportKey(p, { fine, rotationRpm: rpm, settleMin: 0, maxTimeStepS: timeSettings.maxTimeStepS })}
          input={{ wellData: p.wellData, slurries: p.slurries, buffers: p.buffers, drillingFluid: p.drillingFluid,
            displacementFluids: p.displacementFluids, volumes: p.volumes, flushTimeMin: p.flushTimeMin, flushVolumeM3: p.flushVolumeM3 }}
          baseline={{ fine, rotationRpm: rpm, maxTimeStepS: timeSettings.maxTimeStepS }}
        />}

        {run?.result?.summary.timing&&<div className="rounded border p-2 space-y-1">{timingRows({},run.result.summary.timing).slice(3).map(([name,value])=><p key={name}>{name}: {typeof value==='number'?Number(value.toPrecision(8)):value}</p>)}{!run.result.summary.timing.complete&&<p role="alert" className="text-destructive">Расчёт обрезан. Конечное состояние операции не достигнуто.</p>}</div>}
        {!run && !busy && (
          <p className="text-muted-foreground">
            Затрубье разворачивается в карту «глубина × окружность»; в каждой точке учитывается ширина зазора (колонна смещена к нижней стенке по расчёту центрирования),
            реология и плотности жидкостей, наклон ствола. Результат — где цемент вытесняет раствор полностью, а где на узкой стороне остаётся канал. Расчёт идёт в фоне 5–30 с.
          </p>
        )}
        {busy && <div className="space-y-1"><Progress value={progress * 100} className="h-2" /><p className="text-muted-foreground">Расчёт вытеснения… {f(progress * 100)}%</p></div>}
        {err && <p className="text-destructive">Ошибка: {err}</p>}
        {stale && <p className="text-amber-700 dark:text-amber-500">Исходные данные изменились — нажмите «Пересчитать».</p>}
        {run && timeline.length>0 && <>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" className="h-7 w-7 p-0" aria-label={playing ? "Пауза" : "Воспроизвести"} onClick={() => { if (!playing && snap >= timeline.length - 1) setSnap(0); setPlaying((x) => !x); }}>
                {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              </Button>
              <Button size="sm" variant="outline" className="h-7 w-7 p-0" aria-label="В начало" onClick={() => { setPlaying(false); setSnap(0); }}><RotateCcw className="w-3.5 h-3.5" /></Button>
              <input type="range" min={0} max={timeline.length - 1} value={snap} onChange={(e) => { setPlaying(false); setSnap(+e.target.value); }} className="flex-1 min-w-[160px] accent-[hsl(var(--primary))]" aria-label="Время" />
              <span className="tabular-nums text-muted-foreground w-56 text-right">от закачки {mmss(timeline[snap]?.timeS??0)}{sn?` · затрубье ${mmss(sn.t)} · ${stageName}`:' · труба'}</span>
              {res && actualSettleS > 0 && <Button size="sm" variant="ghost" className="h-7 text-[10px] px-2" onClick={() => { setPlaying(false); setSnap(Math.max(0,timeline.findIndex(x=>x.annulusFrame===res.pumpEndSnap))); }}>конец продавки</Button>}
            </div>
        </>}
        {run&&<D2CrossSection data={{...run,settings:{...timeSettings,fine,rotationRpm:rpm,settleMin:settle,pipeEnabled,annulusEnabled}}} md={observationMD} frame={Math.min(snap,timeline.length-1)} onDepth={setSelectedDepthMD} stale={!!stale}/>}
        {run&&<D2Placement data={{...run,settings:{...timeSettings,fine,rotationRpm:rpm,settleMin:settle,pipeEnabled,annulusEnabled}}} frame={Math.min(snap,timeline.length-1)} onFrame={i=>{setPlaying(false);setSnap(i);}} stale={!!stale}/>}
        {res&&meta&&<D2AnnularBalance res={res} frame={annulusFrame} globalTimeS={timeline[snap]?.timeS} offsetS={meta.annulusStartS} stale={!!stale}/>}
        {run?.pipe&&<D2PipeSection pipe={run.pipe} colors={run.meta.colors} timeline={timeline} frame={Math.min(snap,timeline.length-1)} md={observationMD} timingSettings={timeSettings} timingStats={run.result?.summary.timing} onDepth={setSelectedDepthMD} onFrame={i=>{setPlaying(false);setSnap(i);}} stale={!!stale} />}
        {run&&!run.pipe&&<p>Расчёт состава в трубе отключён. Трубные концентрации не представлены.</p>}
        {run&&!res&&<p>Расчёт затрубного пространства отключён. Затрубные концентрации и 3D-поле не представлены.</p>}
        {res && meta && sn && (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {[
                ["Заполнение цементом", `${f(res.summary.cementFillPct, 1)}%`, fillTone, "в интервале цементирования"],
                ["Невытесненный раствор", `${f(res.summary.mudLeftPct, 1)}%`, res.summary.mudLeftPct > 5 ? "text-destructive" : "", "доля сечения"],
                ["Канал на узкой стороне", `${f(res.summary.channelM)} м`, res.summary.channelM > 0 ? "text-amber-600" : "", "цемента < 50% внизу ствола"],
                ["Раствор не сдвигается", `${f(res.summary.staticM)} м`, res.summary.staticM > 0 ? "text-destructive" : "", "ДНС не преодолено"],
                ["Расчёт", `${f(res.summary.computeMs / 1000, 1)} с`, "", `${res.nZ}×${res.nTheta * 2} ячеек, ${res.summary.steps} шагов`],
              ].map(([n, v, c, s]) => (
                <div key={n} className="rounded-md border border-border/60 p-2"><p className="text-[10px] text-muted-foreground">{n}</p><p className={`text-base font-semibold ${c}`}>{v}</p><p className="text-[10px] text-muted-foreground">{s}</p></div>
              ))}
            </div>
            {(actualSettleS > 0 || res.summary.rotationRpm > 0) && (
              <div className="rounded-md border border-border/60 bg-muted/30 p-2 space-y-0.5">
                {res.summary.rotationRpm > 0 && <p>Вращение колонны {f(res.summary.rotationRpm)} об/мин при закачке: считается вся окружность; вращение разрушает структуру раствора и уносит его с узкой стороны по окружности.</p>}
                {actualSettleS > 0 && (
                  <p>Выдержка {f(actualSettleS / 60)} мин после продавки: на конец продавки заполнение {f(res.summary.pumpEnd.cementFillPct, 1)}%, канал {f(res.summary.pumpEnd.channelM)} м →
                    после выдержки {f(res.summary.cementFillPct, 1)}%, канал {f(res.summary.channelM)} м; {Math.abs(res.settleTopShiftM) < 0.05 ? "центр тяжести цемента практически не сместился." : `центр тяжести цемента сместился на ${f(Math.abs(res.settleTopShiftM), 1)} м ${res.settleTopShiftM > 0 ? "вниз" : "вверх"}.`}
                    {res.summary.channelM < res.summary.pumpEnd.channelM - 1 ? " Тяжёлый цемент стекает к нижней стенке и частично закрывает канал." : res.summary.channelM > res.summary.pumpEnd.channelM + 1 ? " Лёгкий раствор всплывает и вытесняет цемент с верхней стороны — канал растёт." : " Структура жидкостей удерживает распределение — существенных перетоков нет."}</p>
                )}
              </div>
            )}
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              {res.fluids.map((fl, i) => <span key={i} className="flex items-center gap-1"><span className="inline-block w-3 h-3 rounded-sm" style={{ background: meta.colors[i] }} />{fl.name} <span className="text-muted-foreground">{f(fl.density)} кг/м³, ДНС {f(fl.yp, 1)} Па</span></span>)}
            </div>
            <div className="grid gap-3 xl:grid-cols-[minmax(0,1.25fr)_minmax(0,0.75fr)_minmax(0,1fr)]">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <p className="text-[11px] font-semibold flex items-center gap-1"><Box className="w-3.5 h-3.5" />3D: затрубье по траектории (радиус увеличен)</p>
                  <Button size="sm" variant={cut ? "default" : "outline"} className="h-6 text-[10px] px-2" onClick={() => setCut((x) => !x)}><Scissors className="w-3 h-3 mr-1" />разрез</Button>
                </div>
                <D2Annulus3D markers={historyMarkers} res={res} colors={meta.colors} snap={annulusFrame} trajectory={trajectory} cut={cut} />
                <p className="mt-1 text-[10px] text-muted-foreground">Вращение — мышью, масштаб — колесом. Колонна прижата к нижней стенке; вырез показывает её и обе стороны затрубья.</p>
              </div>
              <div>
                <p className="text-[11px] font-semibold mb-1">Развёртка затрубья</p>
                <D2Map res={res} colors={meta.colors} snap={annulusFrame} designTopMD={meta.designCementTopMD} />
              </div>
              <div>
                <p className="text-[11px] font-semibold mb-1">Итог по глубине{actualSettleS > 0 ? " (после выдержки)" : " (после продавки)"}</p>
                <ProfileChart res={res} designTop={meta.designCementTopMD} />
              </div>
            </div>
            <D2DepthHistory res={res} colors={meta.colors} md={observationMD}
              frame={Math.min(annulusFrame,res.snapshots.length-1)} annulusStartS={meta.annulusStartS} stale={!!stale}
              onDepth={setSelectedDepthMD} onFrame={frame=>{setPlaying(false);setSnap(Math.max(0,timeline.findIndex(x=>x.annulusFrame===frame&&x.timeS>=meta.annulusStartS)));}} />
            {res.summary.worst.length > 0 && (
              <div>
                <p className="text-[11px] font-semibold mb-1">Интервалы с неполным вытеснением (цемент по окружности &lt; 75%)</p>
                <table className="w-full text-[11px]">
                  <thead className="bg-muted/50"><tr><th className="p-1 text-left">Интервал, м</th><th className="p-1 text-right">Длина, м</th><th className="p-1 text-right">Мин. охват цементом</th></tr></thead>
                  <tbody>{res.summary.worst.map((w) => <tr key={w.topMD} className="border-t border-border/40"><td className="p-1">{f(w.topMD)}–{f(w.bottomMD)}</td><td className="p-1 text-right">{f(w.bottomMD - w.topMD)}</td><td className="p-1 text-right">{f(w.minCoverage * 100)}%</td></tr>)}</tbody>
                </table>
              </div>
            )}
            {[...meta.notes, ...res.warnings].map((n) => <p key={n} className="text-amber-700 dark:text-amber-500">⚠ {n}</p>)}
            <p className="text-[10px] text-muted-foreground">
              Модель: течение вязкопластичных жидкостей в эксцентричном зазоре, осреднённое по ширине зазора (подход Bittleston–Frigaard, как в промышленных симуляторах вытеснения);
              ламинарный режим, без расхаживания колонны; вращение и рост СНС на выдержке — упрощённо (консервативная поправка на ядра течения в эксцентричном зазоре). Баланс объёмов {f(Math.abs(res.summary.massBalanceErrPct), 2)}%. Результат — прогноз для сравнения вариантов
              (центрирование, буфер, расход, реология), а не гарантия качества крепи.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
