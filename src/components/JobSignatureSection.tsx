import { useMemo, useState } from 'react';
import { CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import type { PressureProfileResult } from '@/lib/cementing-calculations';
import type { CementingSnapshot } from '@/lib/cementing-normalizers';
import { buildJobSignature } from '@/lib/job-signature';
import type { SkcPoint } from '@/lib/skc-import';
import type { calculateWashoutScenario } from '@/lib/job-signature-scenario';

interface Props {
  plan: PressureProfileResult;
  series: SkcPoint[];
  hasTime: boolean;
  snapshot: CementingSnapshot;
  well: CementingSnapshot['wellData'];
}
type Scenario = ReturnType<typeof calculateWashoutScenario>;
const f = (value: number, precision = 2) => value.toLocaleString('ru-RU', { maximumFractionDigits: precision });
const field = 'block w-full rounded border border-border bg-background px-2 py-1';
const colors = { plan: '#64748b', fact: '#2563eb', scenario: '#b45309', pump: '#0f766e' };
const empty: SkcPoint[] = [];

export default function JobSignatureSection({ plan, series, hasTime, snapshot, well }: Props) {
  const [offset, setOffset] = useState('0');
  const [gap, setGap] = useState('2');
  const [from, setFrom] = useState(String(Math.round(Math.max(well.prevCasingDepth, well.casingDepthMD - 500))));
  const [to, setTo] = useState(String(Math.round(well.casingDepthMD)));
  const [diameter, setDiameter] = useState(String(Math.round(Math.sqrt(2 * well.holeDiameter ** 2 - well.casingOD ** 2) * 10) / 10));
  const [numberAxis, setNumberAxis] = useState<"pressure" | "flow" | "volume" | "density">("pressure");
  const [saved, setSaved] = useState<{ baseline: PressureProfileResult; data: Scenario }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const scenario = saved?.baseline === plan ? saved.data : undefined;
  const shift = offset.trim() === '' ? 0 : Number(offset);
  const maxGap = Number(gap);
  const settingsOk = Number.isFinite(shift) && maxGap > 0;
  const aligned = useMemo(() => buildJobSignature(plan,
    hasTime && settingsOk ? series : empty, settingsOk ? shift : 0, settingsOk ? maxGap : 2, scenario?.pressure),
  [plan, series, hasTime, settingsOk, shift, maxGap, scenario]);
  const { rows } = aligned;
  const coverage = aligned.coverageMinutes > 0 ? 100 * aligned.measuredMinutes / aligned.coverageMinutes : 0;
  const stride = Math.max(1, Math.ceil(rows.length / 3000));
  const plot = rows.filter((row, i) => i % stride === 0 || i === rows.length - 1
    || i > 0 && (rows[i - 1].factReturn === null) !== (row.factReturn === null));
  const atStage = (time: number) => {
    for (let i = plan.stageBoundaries.length - 1; i >= 0; i--) {
      const stage = plan.stageBoundaries[i];
      if (stage.time <= time) return stage.label;
    }
  };
  const scenarioButton = async () => {
    setBusy(true);
    setError('');
    try {
      const { calculateWashoutScenario } = await import('@/lib/job-signature-scenario');
      const data = calculateWashoutScenario(snapshot, well, plan, { fromMD: Number(from), toMD: Number(to), diameterMm: Number(diameter) });
      setSaved({ baseline: plan, data });
    } catch (reason) {
      setSaved(undefined);
      setError(reason instanceof Error ? reason.message : 'Не удалось рассчитать каверну.');
    } finally { setBusy(false); }
  };
  const download = () => {
    const headers: Record<keyof typeof rows[number], string> = {
      time: 'Время программы, мин', planPressure: 'Давление план, МПа', factPressure: 'Давление факт, МПа',
      scenarioPressure: 'Давление с каверной, МПа', planPump: 'Подача план, л/с', factPump: 'Подача факт, л/с',
      planReturn: 'Возврат план, л/с', factReturn: 'Возврат факт, л/с', scenarioReturn: 'Возврат с каверной, л/с',
      planVolume: 'Возврат план от начала, м³', factDensity: 'Плотность возврата факт, г/см³',
      factVolume: 'Возврат факт на общем участке, м³', planMatchedVolume: 'Возврат план на общем участке, м³',
      pressureDelta: 'Разница давления, МПа', returnDelta: 'Разница расхода возврата, л/с',
    };
    const keys = Object.keys(headers) as (keyof typeof headers)[];
    const csv = '\uFEFF' + [keys.map(key => headers[key]).join(';'),
      ...rows.map(row => keys.map(key => row[key] == null ? '' : row[key]!.toFixed(6).replace('.', ',')).join(';'))].join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'План-факт цементирования.csv';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const fields = {
    pressure: { unit: 'МПа', lines: [['planPressure', 'План', colors.plan], ['factPressure', 'СКЦ', colors.fact], ['scenarioPressure', 'С каверной', colors.scenario]] },
    flow: { unit: 'л/с', lines: [['planReturn', 'Возврат план', colors.plan], ['factReturn', 'Возврат СКЦ', colors.fact],
      ['scenarioReturn', 'Возврат с каверной', colors.scenario], ['planPump', 'Подача план', '#94a3b8'], ['factPump', 'Подача СКЦ', colors.pump]] },
    volume: { unit: 'м³', lines: [['planMatchedVolume', 'Возврат план', colors.plan], ['factVolume', 'Возврат СКЦ', colors.fact]] },
    density: { unit: 'г/см³', lines: [['factDensity', 'Плотность возврата СКЦ', colors.fact]] },
  }[numberAxis];
  const visible = fields.lines.filter(([key]) => plot.some(row => row[key as keyof typeof row] !== null));
  return <Card className="space-y-4 p-4" data-testid="job-signature">
    <div><h3 className="font-semibold">План-факт по давлению и возврату</h3>
      <p className="text-sm text-muted-foreground">На общей шкале времени сравниваются программа, запись СКЦ и расчётный сценарий с каверной.</p></div>
    <div className="flex flex-wrap gap-3 text-xs">
      <label>Начало записи на шкале программы, мин<input aria-label="Сдвиг записи СКЦ" type="number" step="any" className={field} value={offset} onChange={e => setOffset(e.target.value)} /></label>
      <label>Максимальный разрыв записи, мин<input type="number" min=".01" step="any" className={field} value={gap} onChange={e => setGap(e.target.value)} /></label>
    </div>
    {!settingsOk && <p role="alert" className="text-xs text-destructive">Проверьте сдвиг и допустимый разрыв записи.</p>}
    {!hasTime && series.length > 0 && <p role="alert" className="text-xs">Укажите колонку времени для сравнения по времени.</p>}
    {series.length > 0 && hasTime && settingsOk && <p className="text-xs text-muted-foreground">{aligned.hasReturn
      ? `Возврат покрывает ${f(coverage, 0)}% общего интервала до «Стоп». Накопленные кривые заканчиваются при первом пропуске после начала интегрирования.`
      : 'Колонка измеренного расхода возврата отсутствует или пуста.'}</p>}
    <div className="flex flex-wrap gap-2">
      {([['pressure', 'Давление'], ['flow', 'Подача и возврат'], ['volume', 'Накопленный возврат'], ['density', 'Плотность возврата']] as const).map(([key, label]) =>
        <Button type="button" variant={numberAxis === key ? 'default' : 'outline'} aria-pressed={numberAxis === key} size="sm" key={key} onClick={() => setNumberAxis(key)}>{label}</Button>)}
    </div>
    {visible.length > 0 ? <div className="h-72 min-w-0">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={plot}>
          <CartesianGrid stroke="hsl(var(--border))" strokeOpacity={0.45} />
          <XAxis type="number" dataKey="time" domain={['dataMin','dataMax']} tickFormatter={value => f(value, 1)} unit=" мин" />
          <YAxis width={72} domain={['auto','auto']} tickFormatter={value => f(value, 2)} unit={` ${fields.unit}`} />
          <Tooltip labelFormatter={value => {
            const stage = atStage(Number(value));
            return `${f(Number(value))} мин${stage ? ` · ${stage}` : ''}`;
          }} formatter={(value: number) => `${f(value, 3)} ${fields.unit}`} />
          <Legend />
          {plan.stageBoundaries.map((mark, i) => <ReferenceLine key={i} x={mark.time} stroke="hsl(var(--muted-foreground))" strokeDasharray="3 5" />)}
          {visible.map(([key, label, color]) => <Line key={key} dataKey={key} name={label} stroke={color} strokeWidth={2}
            strokeDasharray={key.startsWith('plan') ? '5 3' : undefined} dot={false} connectNulls={false} isAnimationActive={false} />)}
        </LineChart>
      </ResponsiveContainer>
    </div> : <p className="text-sm text-muted-foreground">Для этого графика нужны измерения возврата.</p>}
    <details className="space-y-2 border-t pt-3">
      <summary className="cursor-pointer text-sm font-medium">Проверить сценарий с каверной</summary>
      <p className="text-xs text-muted-foreground">Сравнение при той же программе закачки. Диаметр изменяется только на выбранном интервале модели.</p>
      <div className="grid gap-3 sm:grid-cols-3 text-xs">
        <label>Верх каверны, м MD<input type="number" step="any" className={field} value={from} onChange={e => { setFrom(e.target.value); setSaved(undefined); }} /></label>
        <label>Низ каверны, м MD<input type="number" step="any" className={field} value={to} onChange={e => { setTo(e.target.value); setSaved(undefined); }} /></label>
        <label>Диаметр каверны, мм<input type="number" step="any" className={field} value={diameter} onChange={e => { setDiameter(e.target.value); setSaved(undefined); }} /></label>
      </div>
      <Button size="sm" variant="outline" type="button" disabled={busy} onClick={scenarioButton}>Рассчитать вариант</Button>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {scenario && <div role="status" className="space-y-1 text-xs">
        <p>Изменение вместимости затрубья на участке {f(scenario.extraAnnularM3, 3)} м³.</p>
        {scenario.baselineEnd.pressureMPa !== null && scenario.scenarioEnd.pressureMPa !== null && <p>
          Давление перед «Стоп», исходный расчёт / с каверной: {f(scenario.baselineEnd.pressureMPa)} / {f(scenario.scenarioEnd.pressureMPa)} МПа.
        </p>}
        {scenario.baselineEnd.topMD !== null && scenario.scenarioEnd.topMD !== null && <p>
          Верх цемента по модели переноса, исходный расчёт / с каверной: {f(scenario.baselineEnd.topMD)} / {f(scenario.scenarioEnd.topMD)} м MD.
        </p>}
      </div>}
    </details>
    <p className="text-xs text-muted-foreground">Отклонения давления и возврата показывают расхождение с моделью. Причина требует проверки по записи, этапам и балансу на поверхности.</p>
    <Button size="sm" type="button" variant="outline" onClick={download}>Скачать ряды сравнения (CSV)</Button>
  </Card>;
}
