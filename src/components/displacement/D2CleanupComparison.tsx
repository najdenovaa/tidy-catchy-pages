import { useEffect, useMemo, useRef, useState } from 'react';
import { CartesianGrid, Legend, Line, LineChart, Tooltip, XAxis, YAxis } from 'recharts';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { useMeasuredWidth } from '@/hooks/use-measured-width';
import type { CleanupComparison, CleanupInput, CleanupSettings } from '@/lib/displacement-cleanup';

const names = { base: 'Базовый', standoff: 'Улучшенная центрация', rotation: 'Изменённое вращение' };
const colors = { base: '#64748b', standoff: '#087f5b', rotation: '#7460dc' };
const dashes = { base: '6 3', standoff: undefined, rotation: '2 3' };
const format = (value: number, precision = 1) => value.toLocaleString('ru-RU', { maximumFractionDigits: precision });
const fieldClass = 'h-8 w-full rounded border border-border bg-background px-2';
type ChartRow = { volume: number } & Partial<Record<keyof typeof names, number>>;
const toNumber = (value: string) => value === '' ? undefined : Number(value);

export default function D2CleanupComparison({ input, baseline }: {
  input: CleanupInput;
  baseline: Pick<CleanupSettings, 'rotationRpm' | 'fine' | 'maxTimeStepS'>;
}) {
  const [top, setTop] = useState('');
  const [bottom, setBottom] = useState('');
  const [standoff, setStandoff] = useState('85');
  const [rpm, setRpm] = useState(String(baseline.rotationRpm <= 50 ? baseline.rotationRpm + 10 : baseline.rotationRpm - 10));
  const [view, setView] = useState<'overallPct' | 'narrowPct'>('overallPct');
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [result, setResult] = useState<CleanupComparison | null>(null);
  const worker = useRef<Worker | null>(null);

  useEffect(() => () => worker.current?.terminate(), []);
  const clear = () => { setError(''); setResult(null); };
  const cancel = () => {
    worker.current?.terminate();
    worker.current = null;
    setProgress(null);
  };
  const start = () => {
    clear();
    setProgress(0);
    try {
      const current = new Worker(new URL('../../workers/displacement-cleanup.worker.ts', import.meta.url), { type: 'module' });
      worker.current = current;
      current.onmessage = ({ data }) => {
        if (worker.current !== current) return;
        if (data.progress !== undefined) {
          setProgress(data.progress);
          return;
        }
        cancel();
        if (data.error) setError(data.error);
        else setResult(data.comparison);
      };
      current.onerror = event => {
        if (worker.current !== current) return;
        cancel();
        setError(event.message || 'Ошибка расчёта промывки.');
      };
      current.postMessage({
        input,
        settings: { ...baseline, topMD: toNumber(top), bottomMD: toNumber(bottom), standoffPct: Number(standoff), alternativeRpm: Number(rpm) },
      });
    } catch (reason) {
      cancel();
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const rows = useMemo(() => {
    const byVolume = new Map<number, ChartRow>();
    for (const variant of result?.cases ?? []) {
      for (const point of variant.points) {
        const volume = Number(point.intervalVolumes.toFixed(7));
        const row = byVolume.get(volume) ?? { volume };
        row[variant.id] = point[view];
        byVolume.set(volume, row);
      }
    }
    return [...byVolume.values()].sort((a, b) => a.volume - b.volume);
  }, [result, view]);

  return (
    <details className="rounded border">
      <summary className="cursor-pointer rounded bg-muted/50 px-3 py-2 font-semibold">Эффективность промывки по интервалам</summary>
      <div className="space-y-3 p-3">
        <p className="text-muted-foreground">
          Сравните долю оставшегося бурового раствора при {format(baseline.rotationRpm)} об/мин, при улучшении центрации
          в выбранном интервале и при изменении вращения. Жидкости и программа закачки одинаковы для всех вариантов.
        </p>
        <fieldset disabled={progress !== null} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <label>Верх интервала, м MD
            <input className={fieldClass} type="number" step="any" value={top} placeholder="Проектный верх цемента" onChange={e => { setTop(e.target.value); clear(); }} />
          </label>
          <label>Низ интервала, м MD
            <input className={fieldClass} type="number" step="any" value={bottom} placeholder="Башмак" onChange={e => { setBottom(e.target.value); clear(); }} />
          </label>
          <label>Минимальный отступ колонны, %
            <input className={fieldClass} type="number" step="any" min={5} max={100} value={standoff} onChange={e => { setStandoff(e.target.value); clear(); }} />
          </label>
          <label>Вращение для сравнения, об/мин
            <input className={fieldClass} type="number" step="any" min={0} max={60} value={rpm} onChange={e => { setRpm(e.target.value); clear(); }} />
          </label>
        </fieldset>
        <p className="text-muted-foreground">Вариант центрации повышает отступ там, где он ниже заданного. Он моделирует эффект отступа без подбора расстановки центраторов.</p>
        {progress !== null ? (
          <div className="space-y-2">
            <Progress aria-label="Ход сравнения" value={progress * 100} className="h-2" />
            <Button type="button" size="sm" variant="outline" onClick={cancel}>Остановить сравнение</Button>
          </div>
        ) : <Button type="button" size="sm" variant="outline" onClick={start} disabled={standoff === '' || rpm === ''}>Сравнить варианты</Button>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {result && <>
          <p>Интервал {format(result.topMD, 2)}–{format(result.bottomMD, 2)} м MD · Вместимость затрубья в интервале {format(result.capacityM3, 3)} м³</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" aria-pressed={view === 'overallPct'} variant={view === 'overallPct' ? 'default' : 'outline'} onClick={() => setView('overallPct')}>Весь интервал</Button>
            <Button type="button" size="sm" aria-pressed={view === 'narrowPct'} variant={view === 'narrowPct' ? 'default' : 'outline'} onClick={() => setView('narrowPct')}>Узкий зазор</Button>
          </div>
          <CleanupChart rows={rows} cases={result.cases} />
          <p className="text-muted-foreground">По вертикали — остаток бурового раствора. По горизонтали — объём, поступивший через башмак, в единицах вместимости выбранного интервала. Узкий зазор — сектор 90° со стороны минимального зазора.</p>
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <caption className="pb-2 text-left font-semibold">Остаток бурового раствора на конец продавки</caption>
              <thead><tr className="border-b"><th className="p-2">Вариант</th><th className="p-2">Весь интервал</th><th className="p-2">Узкий зазор</th></tr></thead>
              <tbody>{result.cases.map(({ id, points, complete }) => {
                const end = points.at(-1);
                return <tr className="border-b" key={id}>
                  <th scope="row" className="p-2 font-medium">{names[id]}</th>
                  {complete && end ? <>
                    <td className="p-2">{format(end.overallPct)} %</td>
                    <td className="p-2">{format(end.narrowPct)} %</td>
                  </> : <td colSpan={2} className="p-2 text-destructive">Расчёт обрезан, кривая показана до последнего кадра</td>}
                </tr>;
              })}</tbody>
            </table>
          </div>
        </>}
      </div>
    </details>
  );
}

function CleanupChart({ rows, cases }: { rows: ChartRow[]; cases: CleanupComparison['cases'] }) {
  const [chartRef, width] = useMeasuredWidth<HTMLDivElement>();
  return (
    <div ref={chartRef} className="min-w-0">
      {width > 0 && <LineChart width={width} height={275} data={rows} margin={{ left: 3, right: 15, top: 8, bottom: 8 }}>
        <CartesianGrid stroke="hsl(var(--border))" strokeOpacity={0.65} />
        <XAxis dataKey="volume" type="number" domain={[0, 'dataMax']} tick={{ fontSize: 11 }} tickFormatter={v => format(v, 3)} />
        <YAxis type="number" domain={[0, 100]} width={45} tick={{ fontSize: 11 }} tickFormatter={v => `${v}%`} />
        <Tooltip labelFormatter={v => `${format(v, 3)} объёма интервала`} formatter={(v: number, name: string) => [`${format(v)} %`, name]} />
        <Legend wrapperStyle={{ fontSize: 11 }} />
        {cases.map(({ id }) =>
          <Line key={id} dataKey={id} name={names[id]} stroke={colors[id]} strokeDasharray={dashes[id]} strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
        )}
      </LineChart>}
    </div>
  );
}
