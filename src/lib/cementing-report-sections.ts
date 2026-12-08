import { TURBULATOR_MODEL_NOTE } from './turbulator-flow';
import {ANNULAR_BALANCE_NOTE} from './displacement-balance';
import {displacementPlacement,PLACEMENT_NOTE} from './displacement-placement';
import {sectionState,observationDepthMD,SECTION_NOTE} from './displacement-section';
import {timingRows} from './displacement-timing';
import { pipeDepthComposition,pipeBalance,pipeHistory,displacementTimeline,PIPE_NOTE } from './displacement-pipe';
import { displacementDepthHistory, HISTORY_NOTE } from './displacement-depth-history';
import { centralizerAtResult, centralizerPlacementText, buildCentralizerJointSchedule } from './centralizer-layout';
import {equipmentReferenceText,centralizerSignature} from "./equipment-library-reference";
import { boreDiameterAtDepth } from "./well-geometry";
import { centralizerInventory } from "./cementing-equipment";
import { allowedReportFigure, reportIncludes, type ReportScope, type ReportSelection } from "./cementing-report-options";
import { calculateCasingRunning, normalizeRunningSettings } from "./casing-running-analysis";
import { Paragraph, TextRun, HeadingLevel, ImageRun, AlignmentType, Table } from "docx";
import { reportDataTable } from "./report-layout";
import { inspectCentralizer } from "./centralizer-clearance";
import { type WellData } from "./cementing-calculations";
import { trajectoryAzimuth } from "./centralizer-mesh";
import type { CementingReportExtras, CentralizationReportData, ReportFigure, DisplacementReportData } from "./cementing-report-data";
const f = (v: unknown, n = 2) => typeof v === "number" && Number.isFinite(v) ? v.toFixed(n) : "не задано";
const p = (text: string) => new Paragraph({ spacing: { after: 100 }, children: [new TextRun({ text: text.replace(/[—–]/g, "-"), size: 20, font: "Calibri" })] });
const h = (text: string) => new Paragraph({ text, heading: HeadingLevel.HEADING_2, keepNext: true, spacing: { before: 200, after: 100 } });
export function localBore(w: WellData, md: number) {
  return boreDiameterAtDepth(w,md);
}
export function centralizerReportSamples(w: WellData, data: CentralizationReportData) {
  const withSupport = data.results.filter(r => r.hasCentralizer);
  const pool = withSupport.length ? withSupport : data.results;
  if (!pool.length) return [];
  const supportSamples=data.results.filter(r=>r.centralizerMD!==undefined&&Math.abs(r.md-r.centralizerMD)<1e-7);
  const representatives=['A','B'].flatMap(role=>{const a=supportSamples.filter(r=>r.centralizerRole===role);return a.length?[a.reduce((a,b)=>a.standoff<b.standoff?a:b)]:[];});
  const chosen = [...representatives, pool.reduce((a, b) => a.standoff < b.standoff ? a : b),
    pool.reduce((a, b) => (a.supportEccentricity ?? a.eccentricity) > (b.supportEccentricity ?? b.eccentricity) ? a : b),
    ...(data.selectedMD !== undefined ? [pool.reduce((a, b) => Math.abs(a.md - data.selectedMD!) < Math.abs(b.md - data.selectedMD!) ? a : b)] : [])];
  return [...new Map(chosen.map(r => [r.md, r])).values()].map(result => {
    const interval = data.intervals.find(x => x.id === result.intervalId) ??
      data.intervals.find(x => result.md >= x.fromMD && result.md <= x.toMD);
    if (!interval) return null;
    if(result.centralizerMD!==undefined) result=data.results.find(r=>Math.abs(r.md-result.centralizerMD!)<1e-7)??result;
    const spec=centralizerAtResult(data.intervals,result)??interval.spec;
    return { result, spec, bore: localBore(w, result.md), azimuth: trajectoryAzimuth(w.trajectory ?? [], result.md),
      geometry: inspectCentralizer(spec, w.casingOD, localBore(w, result.md), result.supportEccentricity ?? result.eccentricity) };
  }).filter((x): x is NonNullable<typeof x> => !!x).filter((x,i,a)=>a.findIndex(y=>Math.abs(y.result.md-x.result.md)<1e-7)===i);
}
export function buildCementingReportExtras(w:WellData,extras:CementingReportExtras={},scope:ReportScope='cementing',selection?:ReportSelection):(Paragraph|Table)[] {
 const out:(Paragraph|Table)[]=[],yes=(key:Parameters<typeof reportIncludes>[1])=>reportIncludes(selection,key);
 const c=extras.centralization;
 (extras.warnings??[]).forEach(n=>out.push(p(n)));
 if(scope!=='cementing'&&yes('inputs'))out.push(h('Исходные данные расчёта'),reportDataTable(['Параметр','Значение'],[
   ['Колонна, наружный диаметр / стенка, мм',f(w.casingOD)+' / '+f(w.casingWall)],['Проектная глубина башмака MD, м',f(w.casingDepthMD)],
   ['Ствол / проход предыдущей колонны, мм',f(w.holeDiameter)+' / '+f(w.prevCasingID)],['Башмак предыдущей колонны MD, м',f(w.prevCasingDepth)],
 ]),reportDataTable(['MD, м','TVD, м','Зенит, °','Азимут, °'],w.trajectory.map(t=>[f(t.md,1),f(t.tvd,1),f(t.zenith,1),f(t.azimuth,1)])));
 if(scope!=='cementing'&&c&&yes('materials'))out.push(h('Ведомость оснастки'),reportDataTable(['Наименование / изготовитель','Количество, шт.'],centralizerInventory(w.casingDepthMD,c.intervals).map(x=>[x.model+'; '+x.manufacturer,String(x.quantity)])));
 if(scope!=='cementing'&&c&&yes('inputs'))for(const iv of c.intervals){
   const products=[{role:'А',spec:iv.spec},...(iv.pattern&&iv.specB?[{role:'Б',spec:iv.specB}]:[])];
   for(const {role,spec} of products)if(spec.libraryReference)out.push(p(role+': '+(spec.passport?.model||spec.type)+'; MD '+f(iv.fromMD,1)+'-'+f(iv.toMD,1)+' м; '+equipmentReferenceText(spec.libraryReference,centralizerSignature(spec))));
 }
 if(scope!=='running'&&c?.turbulatorFlows?.length&&yes('turbulatorFlow')){
   out.push(h('Турбулизаторы: поток и затухание закрутки'),p(TURBULATOR_MODEL_NOTE),p('Жидкость: '+(c.turbulatorFluid?.name??'не задана')+'; расход '+f(c.turbulatorRateLps)+' л/с; практическое затухание: потеря 99,9% вращательного момента'+'. Размеры формы без паспорта: 180 / 8 / 3 мм (длина / ширина ребра / стенка втулки).'),reportDataTable(['Изделие / версия','MD, м','Ствол, мм','vz, м/с','vθ, м/с','vθ/vz','L99,9, м MD','Δp, МПа','Статус'],c.turbulatorFlows.map(r=>[r.point.catalog?`${r.point.catalog.model} · v${r.point.catalog.revision}`:'Ручная геометрия',f(r.point.md,2),f(r.boreMm,2),r.valid?f(r.axialMs,4):'-',r.valid?f(r.tangentialMs,4):'-',r.valid?f(r.ratio,4):'-',r.valid?(r.reachedThreshold?'':'не менее ')+f(r.lengthM,3):'-',r.valid?f(r.pressureLossMPa,6):'-',r.issues.join(' ')||(r.valid?'Оценочный расчёт':'Ошибка')])));
 }
 if(scope!=='running'&&c?.turbulatorFlows?.length&&yes('turbulatorFlow'))out.push(reportDataTable(['MD изделия, м','L90%, м','L99%, м','L99,9%, м','Остаток момента, %'],c.turbulatorFlows.map(r=>[f(r.point.md,2),f(r.decay90M,3),f(r.decay99M,3),f(r.decay999M,3),f((r.residualFraction??0)*100,4)])));
 if(scope==='centralization'&&c){
   if(yes('inputs'))out.push(h('Задание на центрирование'),p('Режим: '+(c.mode==='auto'?'по целевому Standoff':'ручная расстановка')+'; целевой Standoff '+(c.targetStandoff===undefined?'не задан':f(c.targetStandoff,1)+'%')+'. На опоре и в пролёте оцениваются разные значения.'));
   if(yes('placement')){
     out.push(h('Расстановка центраторов'),reportDataTable(['От MD, м','До MD, м','Наименование','шт./трубу','Длина трубы, м'],c.intervals.map(x=>[f(x.fromMD,1),f(x.toMD,1),'А: '+(x.spec.passport?.model||x.spec.type)+(x.pattern?'; Б: '+(x.specB?.passport?.model||x.specB?.type||'не задано')+'; '+x.pattern.replace(/A/g,'А').replace(/B/g,'Б'):''),f(x.centralizersPerJoint),f(x.jointLength,1)])));
     const joints=buildCentralizerJointSchedule(w.casingDepthMD,c.intervals);
     if(joints.length)out.push(h(c.intervals.some(x=>x.pattern)?'Установка А/Б по участкам (границы интервалов разделяют строки)':'Потрубная ведомость установки оснастки'),reportDataTable(['№ участка','Кровля MD, м','Подошва MD, м','Изделие / MD, м'],joints.map(x=>[String(x.jointNum),f(x.topMD,1),f(x.bottomMD,1),x.placements.map(centralizerPlacementText).join('; ')||'-'])));
     if(c.turbPoints.length)out.push(h('Расстановка турбулизаторов'),reportDataTable(['Наименование','MD, м'],c.turbPoints.map(x=>['Турбулизатор',f(x.md,1)])));
   }
   if(yes('loads'))out.push(...[...new Set(c.results.flatMap(r=>r.calculationAssumptions??[]))].map(p));
   if(yes('loads'))out.push(h('Нагрузки, прогибы и зазоры по глубине'),reportDataTable(['MD, м','На опоре, %','В пролёте, %','Нагрузка, кН','Прогиб трубы, мм','Перегрузка'],c.results.map(r=>[f(r.md,1),f(100*(1-(r.supportEccentricity??r.eccentricity)),1),f(r.standoff,1),f(r.lateralLoadKN),f(r.spanSagMM),r.supportOverloaded===undefined?'Не оценено':r.supportOverloaded?'Да':'Нет'])));
   if(yes('clearance'))for(const x of centralizerReportSamples(w,c)){
     if(!x.geometry)continue;const g=x.geometry;
     out.push(h('Контрольное сечение '+(x.result.centralizerRole==='B'?'Б':x.result.centralizerRole==='A'?'А':'оснастки')+': '+(x.spec.passport?.model||x.spec.type)+' на MD '+f(x.result.md,1)+' м'),p('Расчётный проход '+f(x.bore)+' мм; смещение '+f(g.offset)+' мм; зазор труба-стенка '+f(g.minPipeGap)+'-'+f(g.maxPipeGap)+' мм.'),
       reportDataTable(['Планка','Монтаж, мм','От нагрузки, мм','Сжатие, мм','Зазор / конфликт, мм'],g.blades.map(b=>[String(b.index),f(b.mountingCompression),f(b.loadCompression),f(b.compression),f(b.gap)])),
       p('Отрицательный зазор означает геометрический конфликт. Прогиб рессор на опоре не включает прогиб трубы в пролёте.'));
   }
 }
 if(scope==='running'&&c?.running){
   const settings=normalizeRunningSettings(w.runningSettings,c.running.frictionCased,c.running.frictionOpenhole);
   const a=calculateCasingRunning({well:w,intervals:c.intervals,turbPoints:c.turbPoints,...c.running,settings});
   if(yes('inputs'))out.push(h('Параметры спуска колонны'),reportDataTable(['Параметр','Значение'],[
     ['Трение: предыдущая колонна / ствол',f(settings.frictionCased)+' / '+f(settings.frictionOpenhole)],['Вариация трения',f(settings.frictionSpread)],
     ['Скорость движения, м/с',f(settings.speedMps)],['Вес блока, кН',f(settings.blockWeightKN)],['Предел крюка, кН',settings.maxHookKN>0?f(settings.maxHookKN):'Не задан'],
     ['ПВ, сПз / ДНС, Па',f(c.running.pv)+' / '+f(c.running.yp)],['Плотность раствора, кг/м³',f(c.running.mudDensity)],
     ['Сопротивление центратора без испытания / турбулизатора, кН',f(settings.centralizerRunningKN)+' / '+f(settings.turbulatorRunningKN)]
   ]));
   if(yes('runningLoads')){
     out.push(h('Дохождение колонны: веник и контроль нагрузок'),p('Каждая строка относится к отдельной глубине башмака. Сжатие не является доказанным прихватом; резерв по устойчивости требует отдельной оценки.'));
     if(a.final)out.push(reportDataTable(['Показатель','Значение'],[
       ['Спуск / подъём на проектной глубине, тс',f(a.final.runIn)+' / '+f(a.final.pullOut)],['Максимум подъёма, тс / MD м',f(a.maxPullKN/9.80665)+' / '+f(a.maxPullMD,0)],
       ['Первое осевое сжатие, MD башмака м',a.firstCompressionMD===null?'Не выявлено':f(a.firstCompressionMD,0)],
       ['Первый конфликт прохода, MD башмака м',a.firstPassageConflictMD===null?'Не выявлен':f(a.firstPassageConflictMD,0)],
       ['Первое превышение крюка, MD м',settings.maxHookKN===0?'Предел не задан':a.firstCapacityMD===null?'Не выявлено':f(a.firstCapacityMD,0)],
       ['Изгиб / осевое + изгиб, оценка МПа',f(a.maxBendingMPa)+' / '+f(a.maxCombinedMPa)],
     ]),reportDataTable(['Башмак MD, м','Спуск, тс','Подъём, тс','Без трения, тс','Без оснастки, тс','Момент, кН·м'],a.broom.map(r=>[f(r.md,0),f(r.runIn),f(r.pullOut),f(r.free),f(r.noTools),f(r.torqueKNm)])));
     out.push(...a.errors.map(p),...a.notes.map(p));
   }
   if(yes('measurements')){
     out.push(h('Фактические замеры и подбор трения'));
     out.push(settings.measurements.length?reportDataTable(['MD, м','Режим','Крюк, тс'],settings.measurements.map(m=>[f(m.md,0),m.mode==='runIn'?'Спуск':'Подъём',f(m.hookTF)])):p('Фактические замеры не внесены.'));
     if(a.calibration)out.push(p(a.calibration.informative?'Поправка Δμ='+f(a.calibration.deltaMu)+'; RMSE='+f(a.calibration.rmseTF)+' тс. '+(a.calibration.atBoundary?'Граница поиска.':'Автоматически не применяется.'):'Трение не определяется: чувствительность замеров недостаточна.'));
   }
 }
 if(scope==='cementing'&&yes('displacementPlacement')&&extras.displacement){
   const state=displacementPlacement(extras.displacement);out.push(h('Конечное размещение жидкостей в общей скважине'));
   if('error'in state)out.push(p(state.error));else out.push(p(PLACEMENT_NOTE),p('Последний сохранённый кадр '+state.frame+'; время от начала закачки '+f(state.timeS/60,3)+' мин. '+(state.completed?'Расчёт завершён.':'Расчёт неполный; плановый итог не достигнут.')),p('Труба: '+(state.pipeEnabled?'рассчитана':'отключена')+'. Затрубье: '+(state.annulusEnabled?'рассчитано':'отключено')+'. Интервалов: '+state.rows.length+'.'),reportDataTable(['Жидкость','В трубе, м³','Невязка профиля трубы, м³','В затрубном поле, м³'],state.fluids.map((fluid,i)=>[(i+1)+'. '+fluid.name,state.pipeInventory?f(state.pipeInventory[i],5):'Нет расчёта',state.pipeInventory&&state.pipeLedger?f(state.pipeInventory[i]-state.pipeLedger[i].insideM3,9):'Нет расчёта',state.annulusInventory?f(state.annulusInventory[i],5):'Нет расчёта'])));
 }
 if(scope==='cementing'&&yes('displacementSection')&&extras.displacement){
   const d=extras.displacement,s=sectionState(d,d.selectedDepthMD,d.selectedGlobalFrame);
   out.push(h('Сечение трубы и затрубного пространства'));
   if('error' in s)out.push(p(s.error));else{
     const g=s.geometry;
     out.push(p('MD '+f(s.requestedMD,2)+' м; общий кадр '+s.frame+'; от начала закачки '+f(s.timeS/60,3)+' мин.'),p(SECTION_NOTE),p('Труба: '+s.pipeStatus+'. Затрубье: '+s.annulusStatus+'.'),
       p('Ячейка трубы (верх / низ / центр), м: '+(s.pipeBounds?.map(x=>f(x,2)).join(' / ')??'нет')+'. Ячейка затрубья, м: '+(s.annulusBounds?.map(x=>f(x,2)).join(' / ')??'нет')+'.'),
       reportDataTable(['Геометрия','Значение'],[['ОК OD / ID, мм',f(2*g.ro,2)+' / '+f(2*g.ri,2)],['Ствол, мм',f(2*g.rh,2)],['Смещение осей, мм',f(g.offset,3)],['Зазор min / max, мм',f(g.minGapMm,3)+' / '+f(g.maxGapMm,3)]]),
       reportDataTable(['Жидкость','Труба, %','Затрубье, %'],s.fluids.map((fluid,i)=>[(i+1)+'. '+fluid.name,s.pipeFractions[i]===null?'Нет расчёта':f(s.pipeFractions[i]*100,3),s.annulusFractions[i]===null?'Нет расчёта':f(s.annulusFractions[i]*100,3)])));
   }
 }
 if(scope==='cementing'&&extras.displacement){
   const d=extras.displacement;
   if(yes('displacementPlacement')||yes('displacementSection')||yes('pipeHistory')||yes('displacementHistory')||yes('displacementSummary'))out.push(h('Временные настройки вытеснения'),reportDataTable(['Параметр','Значение'],timingRows(d.settings,d.result?.summary?.timing).map(([a,b])=>[a,typeof b==='number'?String(Number(b.toPrecision(8))):b])));
   if(yes('displacementPlacement')||yes('displacementSection')||yes('pipeHistory')||yes('displacementHistory')||yes('displacementSummary'))out.push(p('Состав в трубе: '+(d.pipe?'рассчитан':'расчёт отключён или отсутствует')+'. Затрубное вытеснение: '+(d.result?'рассчитано':'расчёт отключён или отсутствует')+'.'));
   if(yes('pipeHistory')&&d.pipe){
     const pipe=d.pipe,frames=d.timeline??displacementTimeline(pipe,d.result,d.meta.annulusStartS,d.settings.settleMin,d.settings.frameIntervalS),md=observationDepthMD(d,d.selectedDepthMD);
     const cell=pipeDepthComposition(pipe,md,0),frame=Math.max(0,Math.min(frames.length-1,d.selectedGlobalFrame??frames.length-1)),time=frames[frame]?.timeS??0;
     out.push(h('Трубное пространство: концентрации и баланс'),p(PIPE_NOTE),p('Вместимость '+f(pipe.capacityM3,4)+' м³; время от начала закачки '+f(time/60,3)+' мин. При отключённом затрубье противодавление не рассчитывается; расход задан расписанием.'));
     if(cell){out.push(p('Запрошенная MD '+f(md,2)+' м; ячейка '+f(cell.topMD,2)+'-'+f(cell.bottomMD,2)+' м.'));
       const rows=pipeHistory(pipe,md,frames);
       for(let start=0;start<pipe.fluids.length;start+=4)out.push(reportDataTable(['Кадр','От закачки, мин',...pipe.fluids.slice(start,start+4).map((f,i)=>(start+i+1)+'. '+f.name+', %')],rows.map(row=>[String(row.frame),f(row.timeS/60,3),...row.fractions.slice(start,start+4).map(x=>f(x*100,2))])));
     }else out.push(p('Выбранная глубина вне трубы. Концентрации не представлены.'));
     out.push(reportDataTable(['Жидкость','Исходно, м³','Вошло, м³','В трубе, м³','Башмак, м³','Невязка, м³'],pipeBalance(pipe,time).map(b=>[b.name,...[b.initialM3,b.injectedM3,b.insideM3,b.outletM3,b.residualM3].map(v=>f(v,6))])),p('Баланс трубы независим от выборки ячеек. Баланс затрубного 2D-решателя этим не подтверждается.'));
   }
 }
 if(scope==='cementing'&&yes('displacementHistory')&&extras.displacement?.result){
   const d=extras.displacement,r=d.result,hist=displacementDepthHistory(r,d.selectedDepthMD??r.zCenters[Math.floor(r.nZ/2)]);
   if(hist){
     const frame=Math.max(0,Math.min(hist.rows.length-1,d.selectedFrame??hist.rows.length-1));
     out.push(h('Доли жидкостей во времени на выбранной глубине'),p(HISTORY_NOTE),
       p('Запрошенная MD '+f(hist.requestedMD,1)+' м; ячейка '+f(hist.topMD,1)+'-'+f(hist.bottomMD,1)+' м; центр '+f(hist.md,1)+' м. Выбранный кадр '+frame+', время вытеснения '+f(hist.rows[frame]?.timeS/60,2)+' мин. Начало вытеснения через '+f(d.meta.annulusStartS/60,2)+' мин от начала закачки.'));
     for(let start=0;start<r.fluids.length;start+=4){
       const fluids=r.fluids.slice(start,start+4);
       out.push(reportDataTable(['Кадр','Время, мин',...fluids.map((fluid,i)=>(start+i+1)+'. '+fluid.name+', %')],hist.rows.map(row=>[String(row.frame),f(row.timeS/60,3),...fluids.map((_,i)=>row.fractions[start+i]===null?'Нет данных':f(row.fractions[start+i]!*100,2))])));
     }
   }else out.push(p('Доли во времени не представлены: выбранная глубина вне расчётного интервала.'));
 }
 if(scope==='cementing'&&yes('displacementSummary')&&extras.displacement?.result){
   const d=extras.displacement,r=d.result!,frame=r.snapshots.length-1,b=r.snapshots[frame]?.balance;
   out.push(h('Покомпонентный баланс затрубья'),p(ANNULAR_BALANCE_NOTE));
   if(!b)out.push(p('В сохранённом результате нет независимого баланса. Пересчитайте замещение.'));else{
     out.push(p('Последний затрубный кадр '+frame+'; время от начала закачки '+f((r.snapshots[frame].t+d.meta.annulusStartS)/60,3)+' мин.'));
     out.push(reportDataTable(['Жидкость','Исходно, м³','Источник, м³','Обратный приток, м³','Вышло, м³','Осталось, м³'],r.fluids.map((fluid,i)=>[fluid.name,...[b.initialM3,b.sourceInM3,b.boundaryInM3,b.outletM3,b.insideM3].map(a=>f(a[i],7))])),reportDataTable(['Жидкость','Невязка, м³','Обрезка, м³','Нормировка, м³','Необъяснено, м³','Округление 3D, м³'],r.fluids.map((fluid,i)=>[fluid.name,...[b.residualM3,b.clippingM3,b.normalizationM3,b.unexplainedM3,b.quantizationM3].map(a=>f(a[i],9))])));
   }
 }
 const d=scope==='cementing'&&yes('displacementSummary')?extras.displacement:null;
  if (d?.result) {
    const r = d.result, s = r.summary;
    out.push(h("Замещение в затрубье: 2D-расчёт и 3D-представление"),
      p("Расчётная сетка " + r.nZ + " × " + r.nTheta + "; " + (r.full ? "полная окружность" : "половина окружности с отражением") +
        "; вращение " + f(s.rotationRpm, 1) + " об/мин; выдержка " + f(s.settleS / 60, 1) + " мин."),
      reportDataTable(["Показатель", "Последнее состояние закачки", s.timing?.complete===false?"Последнее рассчитанное состояние":"После выдержки"], [
        ["Заполнение цементом, %", f(s.pumpEnd.cementFillPct, 1), f(s.cementFillPct, 1)],
        ["Остаточный раствор, %", f(s.pumpEnd.mudLeftPct, 1), f(s.mudLeftPct, 1)],
        ["Длина каналов, м", f(s.pumpEnd.channelM, 1), f(s.channelM, 1)],
        ["Неподвижный раствор, м", f(s.pumpEnd.staticM, 1), f(s.staticM, 1)],
      ]),
      p("Ноль времени кадров - начало вытеснения в затрубье, через " + f(d.meta.annulusStartS / 60, 1) + " мин от начала закачки."),
      p("Общий гидравлический баланс (не покомпонентный): " + f(s.massBalanceErrPct, 4) + "%; смещение кровли на выдержке " + f(r.settleTopShiftM, 2) + " м."),
      reportDataTable(["Жидкость", "Плотность, кг/м³", "ПВ, мПа·с", "ДНС, Па"], r.fluids.map(x =>
        [x.name, f(x.density, 1), f(x.pv * 1000, 2), f(x.yp, 2)])),
      reportDataTable(["Порция в затрубье", "Объём, м³", "Расход, л/с", "Выдержка, мин"], d.stages.map(x =>
        [r.fluids[x.fluid]?.name ?? "-", f(x.volumeM3, 3), f(x.rateM3s * 1000, 2), f((x.holdS ?? 0) / 60, 1)])),
      reportDataTable(["MD, м", "Цемент, %", "Раствор, %", "Буфер, %", "Охват, %", "Канал / застой"], r.rows.map(x =>
        [f(x.md, 1), f(x.cement * 100, 1), f(x.mud * 100, 1), f(x.spacer * 100, 1), f(x.coverage * 100, 1),
          (x.channel ? "канал " : "") + (x.staticNarrow ? "застой" : "") || "-"])),
      ...d.meta.notes.map(p), ...r.warnings.map(p),
      p("2D-модель осреднена по радиальному зазору. 3D - визуализация этого же поля, а не независимый расчёт CFD. Радиусы увеличены для наглядности."));
    if (s.worst.length) out.push(reportDataTable(["Риск от MD, м", "До MD, м", "Минимальный охват, %"], s.worst.map(x =>
      [f(x.topMD, 1), f(x.bottomMD, 1), f(x.minCoverage * 100, 1)])));
  }
 out.push(...buildReportFigureParagraphs((extras.figures??[]).filter(figure=>allowedReportFigure(scope,selection,figure)),extras.displacement));
 if(scope==='cementing'&&yes('relatedModules'))for(const s of extras.supplements??[]){
   // Only explicitly cementing-related supplements, never generic drilling or T&D tabs.
   if(/центрир|дохожд|Torque|спуск колонн|паспорта/i.test(s.title))continue;
   out.push(h(s.title),...s.paragraphs.map(p));for(const t of s.tables){if(t.headers.length<=7)out.push(reportDataTable(t.headers,t.rows));else for(let start=1;start<t.headers.length;start+=6){const cols=[0,...Array.from({length:Math.min(6,t.headers.length-start)},(_,i)=>start+i)];out.push(reportDataTable(cols.map(i=>t.headers[i]),t.rows.map(row=>cols.map(i=>row[i]))));}}
 }
 // Adjacent Word tables are merged by renderers, which can repeat the wrong header.
 const separated:typeof out=[];
 for(const item of out){if(item instanceof Table && separated[separated.length-1] instanceof Table)separated.push(new Paragraph({spacing:{before:0,after:0},children:[new TextRun({text:'',size:2})]}));separated.push(item);}
 return separated;
}


export function buildReportFigureParagraphs(figures:ReportFigure[],displacement?:DisplacementReportData|null):Paragraph[]{
  return figures.flatMap(figure=>{
    const scale=Math.min(620/figure.width,650/figure.height);
    try{
      const image=new ImageRun({data:Uint8Array.from(atob(figure.dataUrl.split(',')[1]),c=>c.charCodeAt(0)),transformation:{width:Math.round(figure.width*scale),height:Math.round(figure.height*scale)},altText:{title:figure.title,description:figure.title,name:figure.title}});
      const legend=displacement?.result&&/^(Замещение|Карта состава)/.test(figure.title)
        ?[new Paragraph({keepNext:true,children:displacement.result.fluids.map((fluid,i)=>new TextRun({text:"● "+fluid.name+"   ",color:(displacement.meta.colors[i]??"#64748b").replace("#",""),size:18}))})]:[];
      return [h(figure.title),...legend,new Paragraph({alignment:AlignmentType.CENTER,children:[image]})];
    }catch{return [p('Изображение недоступно: '+figure.title)];}
  });
}
