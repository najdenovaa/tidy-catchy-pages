import { useState, type RefObject } from 'react';
import { Button } from '@/components/ui/button';
import type { PlugInputs, PlugResults } from '@/lib/cement-plug-calculations';
import { circularFillHeight, plugSlumpScenario, type PlugSlumpScenario } from '@/lib/plug-slump-scenario';
import { plugSurveyProfile } from '@/lib/plug-survey-profile';

const fmt = (n: number) => n.toLocaleString('ru-RU', { maximumFractionDigits: 2 });
const dimension = (a: number, b: number) => `${fmt(a)}–${fmt(b)}`;
const colors = { design: '#345fc3', core: '#087f6d', tail: '#b76424', bore: '#a5b3c2' };

export default function PlugSlumpSection({ inputs, results, diagramRef }: {
  inputs: PlugInputs;
  results: PlugResults;
  diagramRef: RefObject<HTMLDivElement>;
}) {
  const [top, setTop] = useState('');
  const [bottom, setBottom] = useState('');
  const placedTop = results.plugTopByVolumeMD ?? results.plugTopMD;
  const wellBottomMD = inputs.well.wellDepthMD;
  const projectTopMD = results.plugTopMD, bottomMD = results.plugBottomMD;
  const profile = plugSurveyProfile(inputs.well.trajectory, placedTop, bottomMD, []);
  const applicable = profile.hasSurvey && !profile.extrapolated && profile.points.every(p => p.zenith >= 75 && p.zenith <= 105);
  const interfaceResult = results.exchange?.interfaces.find(item => /цемент/i.test(item.upper)) ?? results.exchange?.interfaces[0];
  const suggested = interfaceResult?.bottomSmearM ?? 0;
  let scenario: PlugSlumpScenario | undefined;
  let error = '';
  if (applicable && top.trim() && bottom.trim()) {
    try {
      const proposed = plugSlumpScenario({
        projectTopMD, bottomMD, placedTopMD: placedTop, wellBottomMD,
        topReachM: Number(top), bottomReachM: Number(bottom),
      });
      const extent = plugSurveyProfile(inputs.well.trajectory, proposed.outerTopMD, proposed.outerBottomMD, []);
      if (extent.extrapolated || extent.points.some(p => p.zenith < 75 || p.zenith > 105)) {
        throw new Error('С обеих сторон хвосты должны оставаться в пределах замеренного участка с зенитом 75–105°.');
      }
      scenario = proposed;
    } catch (reason) { error = (reason as Error).message; }
  }

  return (
    <details className="space-y-3 rounded-md border p-3 text-xs" data-testid="plug-slump-section">
      <summary className="cursor-pointer font-semibold">После растекания</summary>
      {applicable ? <>
        <p className="text-muted-foreground">
          Сценарий для участка с зенитом 75–105°. Введите, на сколько метров каждый хвост выходит за границу моста после подъёма.
          Модель распределяет цемент по нижней стенке с сохранением объёма при постоянном сечении ствола.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1">
            <span>Выход хвоста за кровлю, м MD</span>
            <input type="number" step="any" min={0} value={top} onChange={event => setTop(event.target.value)} className="block h-8 w-full rounded border bg-background px-2" />
          </label>
          <label className="space-y-1">
            <span>Выход хвоста за подошву, м MD</span>
            <input type="number" step="any" min={0} value={bottom} onChange={event => setBottom(event.target.value)} className="block h-8 w-full rounded border bg-background px-2" />
          </label>
        </div>
        {suggested > 0 && <Button type="button" size="sm" variant="outline" onClick={() => setBottom(String(Number(suggested.toFixed(2))))}>
          Подставить оценку обмена у подошвы ({fmt(suggested)} м)
        </Button>}
        <p className="text-muted-foreground">Длины хвостов — исходные данные сценария. Полное перекрытие описывает геометрию заполнения в модели.</p>
        {error && <p role="alert" className="text-destructive">{error}</p>}
      </> : <p className="text-muted-foreground">Для этого сценария интервал моста после подъёма должен находиться внутри замеров инклинометрии с зенитом 75–105°.</p>}
      <div ref={diagramRef}>
        {scenario && <SlumpDiagram model={scenario} inputs={inputs} projectTopMD={projectTopMD} placedTopMD={placedTop} bottomMD={bottomMD} />}
      </div>
    </details>
  );
}

function SlumpDiagram({ model, inputs, projectTopMD, placedTopMD, bottomMD }: {
  model: PlugSlumpScenario; inputs: PlugInputs; projectTopMD: number; placedTopMD: number; bottomMD: number;
}) {
  const { outerTopMD, innerTopMD, innerBottomMD, outerBottomMD, fullLengthM, projectCoveredM, projectCoveredPct } = model;
  const leftMD = Math.min(outerTopMD, projectTopMD);
  const pad = (outerBottomMD - leftMD) * 0.08;
  const from = Math.max(0, leftMD - pad);
  const to = Math.min(inputs.well.wellDepthMD, outerBottomMD + pad);
  const { points } = plugSurveyProfile(inputs.well.trajectory, from, to, [outerTopMD, innerTopMD, innerBottomMD, outerBottomMD, projectTopMD, placedTopMD, bottomMD]);
  const minY = Math.min(...points.map(p => p.tvd)), maxY = Math.max(...points.map(p => p.tvd));
  const minX = points[0].x, maxX = points.at(-1)!.x;
  const scale = Math.min(680 / Math.max(1, maxX - minX), 210 / Math.max(1, maxY - minY));
  const project = (point: typeof points[number], offset: number) => {
    const angle = point.zenith * Math.PI / 180;
    return [
      435 + (point.x - (minX + maxX) / 2) * scale - offset * Math.cos(angle),
      245 + (point.tvd - (minY + maxY) / 2) * scale + offset * Math.sin(angle),
    ].map(n => n.toFixed(2)).join(',');
  };
  const path = (pts: typeof points, offset: number) => pts.map((point, i) => `${i ? 'L' : 'M'}${project(point, offset)}`).join(' ');
  const segment = (a: number, b: number) => points.filter(p => p.md >= a && p.md <= b);
  const zone = (a: number, b: number, left: number, right: number) => {
    if (a >= b) return '';
    const pts = segment(a, b);
    const boundary = [...pts].reverse().map(p => {
      const f = left + (right - left) * (p.md - a) / (b - a);
      return `L${project(p, 22 - 44 * circularFillHeight(f))}`;
    }).join(' ');
    return `${path(pts, 22)}${boundary}Z`;
  };
  const rows = [
    { label: 'Хвост со стороны кровли', color: colors.tail, a: outerTopMD, b: innerTopMD },
    { label: 'Полное перекрытие сечения', color: colors.core, a: innerTopMD, b: innerBottomMD },
    { label: 'Хвост со стороны подошвы', color: colors.tail, a: innerBottomMD, b: outerBottomMD },
  ];
  return (
    <svg viewBox="0 0 870 570" width="870" height="570" className="block h-auto w-full rounded border" role="img"
      aria-label="Сценарий растекания цементного моста" data-testid="plug-slump-diagram">
      <rect width="870" height="570" fill="#ffffff" />
      <g fontFamily="system-ui, sans-serif" fill="#19273a">
        <text x="34" y="40" fontSize="24" fontWeight="700">После растекания · сценарий</text>
        <text x="34" y="70" fontSize="17">Полное перекрытие в проектном интервале · {fmt(projectCoveredM)} м из {fmt(bottomMD - projectTopMD)} м ({fmt(projectCoveredPct)} %)</text>
        <text x="34" y="97" fontSize="15" fill="#46566a">Введённый выход хвостов за кровлю / подошву · {fmt(placedTopMD - outerTopMD)} / {fmt(outerBottomMD - bottomMD)} м</text>
        <path d={path(points, 0)} fill="none" stroke="#f1eee8" strokeWidth="44" />
        <path d={zone(outerTopMD, innerTopMD, 0, 1)} fill={colors.tail} />
        <path d={zone(innerTopMD, innerBottomMD, 1, 1)} fill={colors.core} />
        <path d={zone(innerBottomMD, outerBottomMD, 1, 0)} fill={colors.tail} />
        {[-22, 22].map(offset => <path key={offset} d={path(points, offset)} fill="none" stroke={colors.bore} strokeWidth="1.5" />)}
        <path d={path(segment(projectTopMD, bottomMD), -33)} fill="none" stroke={colors.design} strokeWidth="4" strokeDasharray="9 5" />
        <line x1="34" y1="387" x2="70" y2="387" stroke={colors.design} strokeWidth="4" strokeDasharray="9 5" />
        <text x="82" y="393" fontSize="16">Проектный интервал · {dimension(projectTopMD, bottomMD)} м MD</text>
        <line x1="34" y1="407" x2="836" y2="407" stroke="#d3dce6" />
        {rows.map(({ label, color, a, b }, index) => {
          const y = 436 + 30 * index;
          return <g key={label}>
            <rect x="34" y={y - 14} width="12" height="12" rx="2" fill={color} />
            <text x="58" y={y} fontSize="17" fontWeight="600">{label}</text>
            <text x="391" y={y} fontSize="17">{b > a ? `${dimension(a, b)} м MD` : '—'}</text>
            <text x="706" y={y} fontSize="17">{fmt(index === 1 ? fullLengthM : b - a)} м</text>
          </g>;
        })}
        <text x="34" y="533" fontSize="15" fill="#46566a">Условие расчёта · постоянное сечение и линейное изменение площади цемента на концах.</text>
        <text x="34" y="556" fontSize="15" fill="#46566a">Ширина ствола увеличена. Длины хвостов заданы для сценария.</text>
      </g>
    </svg>
  );
}
