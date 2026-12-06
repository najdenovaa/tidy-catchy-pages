import { useEffect, useRef, useState, type RefObject } from 'react';
import { Button } from '@/components/ui/button';
import type { PlugInputs, PlugResults } from '@/lib/cement-plug-calculations';
import { buildCoupledPlugInput, type CoupledPlugResult } from '@/lib/coupled-plug-relaxation';
import { circularFillHeight } from '@/lib/plug-slump-scenario';
import { plugSurveyProfile } from '@/lib/plug-survey-profile';

const colors = { cement: '#087f6d', pad: '#8951b6', spacer: '#226ca6', mud: '#b98a4f' };
const fmt = (n: number) => n.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

interface Comparison {
  result: CoupledPlugResult;
  coarseCoveredM: number;
  coarseIncomplete: boolean;
}

export default function CoupledPlugSection({ inputs, results, diagramRef }: {
  inputs: PlugInputs;
  results: PlugResults;
  diagramRef: RefObject<HTMLDivElement>;
}) {
  const [minutes, setMinutes] = useState('30');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [run, setRun] = useState<Comparison>();
  const worker = useRef<Worker | null>(null);
  useEffect(() => () => worker.current?.terminate(), []);
  const stop = () => {
    worker.current?.terminate();
    worker.current = null;
    setBusy(false);
  };
  const calculate = () => {
    setError('');
    setRun(undefined);
    try {
      const input = buildCoupledPlugInput(inputs, results);
      const current = new Worker(new URL('../workers/coupled-plug.worker.ts', import.meta.url), { type: 'module' });
      worker.current = current;
      setBusy(true);
      current.onmessage = ({ data }) => {
        if (worker.current !== current) return;
        stop();
        if (data.error) setError(data.error);
        else setRun(data);
      };
      current.onerror = () => {
        if (worker.current !== current) return;
        stop();
        setError('Не удалось завершить расчёт растекания.');
      };
      current.postMessage({ input, timeMin: Number(minutes) });
    } catch (reason) {
      stop();
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const gridSensitive = run && Math.abs(run.result.coveredM - run.coarseCoveredM) > 2 * run.result.dz;
  return (
    <details className="space-y-3 rounded-md border p-3 text-xs" data-testid="plug-coupled-section">
      <summary className="cursor-pointer font-semibold">Связанный расчёт растекания</summary>
      <p className="text-muted-foreground">После подъёма инструмента цемент, буфер, нижняя пачка и буровой раствор перераспределяются по одному профилю. Модель использует PV, YP, СНС и оценку роста структуры, плотности и инклинометрию. Сечения упорядочены по плотности, диаметр принят постоянным. Начальные объёмы приняты по балансу после подъёма. Модель описывает обмен без смешения, потерь и притоков.</p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="space-y-1">
          <span>Время после подъёма, мин</span>
          <input type="number" step="any" min={0.1} max={180} value={minutes} disabled={busy} onChange={event => {
            setMinutes(event.target.value); setRun(undefined); setError('');
          }} className="block h-8 w-36 rounded border bg-background px-2" />
        </label>
        {busy
          ? <Button type="button" size="sm" variant="outline" onClick={stop}>Остановить</Button>
          : <Button type="button" size="sm" onClick={calculate} disabled={!minutes}>Рассчитать обмен жидкостями</Button>}
      </div>
      {busy && <p role="status">Расчёт на двух сетках…</p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {run && <>
        {gridSensitive && <p className="text-amber-700 dark:text-amber-400">Длина перекрытия зависит от шага сетки. Сравните результаты двух сеток на схеме.</p>}
        {(run.result.truncated || run.result.boundaryTouched || run.coarseIncomplete) && <p role="alert" className="text-destructive">
          {run.result.truncated ? 'Расчёт остановился до заданного времени. ' : ''}
          {run.result.boundaryTouched ? 'Жидкость достигла искусственной границы области. ' : ''}
          {run.coarseIncomplete ? 'Грубая сетка дала неполный результат. ' : ''}
          Показана промежуточная оценка.
        </p>}
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <caption className="pb-2 text-left font-semibold">Баланс объёма жидкостей, м³</caption>
            <thead><tr className="border-b"><th className="p-1">Жидкость</th><th className="p-1">После подъёма</th><th className="p-1">После обмена</th><th className="p-1">Невязка</th></tr></thead>
            <tbody>{run.result.volumes.map(({ id, name, initialM3, finalM3 }) =>
              <tr className="border-b" key={id}><th scope="row" className="p-1 font-normal">{name}</th>
                <td className="p-1">{fmt(initialM3)}</td><td className="p-1">{fmt(finalM3)}</td>
                <td className="p-1">{(finalM3 - initialM3).toExponential(2)}</td></tr>
            )}</tbody>
          </table>
        </div>
      </>}
      <div ref={diagramRef}>
        {run && <CoupledDiagram run={run} inputs={inputs} results={results} />}
      </div>
    </details>
  );
}

function CoupledDiagram({ run, inputs, results }: { run: Comparison; inputs: PlugInputs; results: PlugResults }) {
  const { result, coarseCoveredM, coarseIncomplete } = run;
  const { cells, topMD, bottomMD, dz, fluids, coveredM, core, cementExtent } = result;
  const profile = plugSurveyProfile(inputs.well.trajectory, topMD, bottomMD, [...cells.map(cell => cell.md), results.plugTopMD, results.plugBottomMD]);
  const points = new Map(profile.points.map(p => [p.md, p]));
  const minX = profile.points[0].x, maxX = profile.points.at(-1)!.x;
  const minY = Math.min(...profile.points.map(p => p.tvd)), maxY = Math.max(...profile.points.map(p => p.tvd));
  const scale = Math.min(690 / Math.max(1, maxX - minX), 210 / Math.max(1, maxY - minY));
  const position = (md: number, along = 0, offset = 0) => {
    const p = points.get(md)!;
    const angle = p.zenith * Math.PI / 180;
    return [
      435 + (p.x - (minX + maxX) / 2) * scale + along * scale * Math.sin(angle) - offset * Math.cos(angle),
      240 + (p.tvd - (minY + maxY) / 2) * scale + along * scale * Math.cos(angle) + offset * Math.sin(angle),
    ].map(n => n.toFixed(2)).join(',');
  };
  const a = results.plugTopMD, b = results.plugBottomMD;
  const projectPath = profile.points.filter(p => p.md >= a && p.md <= b).map((p, i) => `${i ? 'L' : 'M'}${position(p.md, 0, -30)}`).join(' ');
  const range = (start: number, end: number) => `${fmt(start)}–${fmt(end)} м MD`;
  const incomplete = result.truncated || result.boundaryTouched || coarseIncomplete;
  return (
    <svg viewBox="0 0 870 570" width="870" height="570" className="block h-auto w-full rounded border" role="img"
      aria-label="Связанный расчёт растекания цементного моста" data-testid="plug-coupled-diagram">
      <rect width="870" height="570" fill="#ffffff" />
      <g fontFamily="system-ui, sans-serif" fill="#19273a">
        <text x="34" y="40" fontSize="24" fontWeight="700">Связанный расчёт растекания · {fmt(result.timeMin)} мин</text>
        <text x="34" y="70" fontSize="17">В проекте участки с ≥99% цемента · {fmt(coveredM)} м из {fmt(b - a)} м</text>
        <text x="34" y="98" fontSize="15" fill={incomplete ? '#a54318' : '#46566a'}>{incomplete
          ? 'Промежуточная оценка · достигнута граница области или ограничение расчёта'
          : `Шаг по MD ${fmt(dz)} м · длина на грубой сетке ${fmt(coarseCoveredM)} м`}</text>
        {cells.map(({ md, fractions }) => {
          let area = 0;
          return <g key={md}>{fractions.map((f, index) => {
            if (!(f > 1e-6)) return null;
            const bottom = 22 - 44 * circularFillHeight(area);
            area += f;
            const top = 22 - 44 * circularFillHeight(area);
            const polygon = [position(md, -dz / 2, bottom), position(md, dz / 2, bottom), position(md, dz / 2, top), position(md, -dz / 2, top)].join(' ');
            return <polygon key={fluids[index].id} points={polygon} fill={colors[fluids[index].id]} stroke={colors[fluids[index].id]} strokeWidth="0.35" />;
          })}</g>;
        })}
        <path d={projectPath} fill="none" stroke="#345fc3" strokeWidth="3" strokeDasharray="9 5" />
        <line x1="34" y1="370" x2="68" y2="370" stroke="#345fc3" strokeWidth="3" strokeDasharray="9 5" />
        <text x="80" y="375" fontSize="16">Проектный интервал · {range(a, b)}</text>
        {fluids.map(({ id }, index) => {
          const label = { cement: 'Цемент', pad: 'Нижняя пачка', spacer: 'Буфер', mud: 'Буровой раствор' }[id];
          const x = 34 + index * 202;
          return <g key={id}><rect x={x} y="397" width="12" height="12" rx="2" fill={colors[id]} /><text x={x + 19} y="409" fontSize="16">{label}</text></g>;
        })}
        <line x1="34" y1="423" x2="836" y2="423" stroke="#d3dce6" />
        {core && cementExtent ? <>
          <text x="34" y="451" fontSize="16">Хвост у кровли · {range(cementExtent.topMD, core.topMD)}</text>
          <text x="34" y="479" fontSize="16">Самый длинный непрерывный участок ≥99% · {range(core.topMD, core.bottomMD)}</text>
          <text x="34" y="507" fontSize="16">Хвост у подошвы · {range(core.bottomMD, cementExtent.bottomMD)}</text>
        </> : <text x="34" y="459" fontSize="16">По расчёту отсутствует непрерывный участок с ≥99% цемента.</text>}
        <text x="34" y="535" fontSize="15" fill="#46566a">Порог видимого хвоста 1%. Ширина ствола увеличена.</text>
        <text x="34" y="557" fontSize="15" fill="#46566a">Оценочная модель без смешения · множитель скорости {fmt(result.mobilityFactor)}</text>
      </g>
    </svg>
  );
}
