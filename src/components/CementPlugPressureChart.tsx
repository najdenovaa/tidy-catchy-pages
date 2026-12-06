import { useMemo } from "react";
import {
  ComposedChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend,
  ResponsiveContainer, ReferenceLine,
} from "recharts";
import type { PlugInputs, PlugResults } from "@/lib/cement-plug-calculations";
import { simulatePlugPressures, type PressureTimePoint } from "@/lib/cement-plug-pressure-sim";

interface Props {
  inputs: PlugInputs;
  results: PlugResults;
  fracGradient: number;
  series?: PressureTimePoint[];
}

const COLORS = {
  bhp: "hsl(0, 80%, 55%)",
  shoe: "hsl(330, 70%, 55%)",
  surface: "hsl(210, 80%, 55%)",
  frac: "hsl(40, 90%, 50%)",
  rate: "hsl(270, 60%, 60%)",
};

const stageColors: Record<string, string> = {
  'Статика': 'hsl(var(--muted))',
  'Ниж. буфер': 'hsl(195, 70%, 55%)',
  'Цемент': 'hsl(0, 0%, 70%)',
  'Верх. буфер': 'hsl(195, 70%, 55%)',
  'Вязкая пачка': 'hsl(285, 45%, 55%)',
  'Буфер (затрубье)': 'hsl(195, 70%, 55%)',
  'Буфер (трубы)': 'hsl(195, 70%, 55%)',
  'Продавка': 'hsl(30, 60%, 50%)',
  'Подъём': 'hsl(60, 50%, 50%)',
  'Промывка': 'hsl(120, 50%, 50%)',
};

function CustomTooltip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  const data = payload[0]?.payload as PressureTimePoint;
  return (
    <div className="bg-popover border border-border rounded-md p-2 text-xs shadow-lg">
      <p className="font-semibold mb-1">{data?.stage} — {Number(label).toFixed(1)} мин</p>
      {payload.filter((p: any) => Number(p.value) > 0.001).map((p: any, i: number) => {
        const isRate = p.name.includes('л/с');
        const unit = isRate ? 'л/с' : 'МПа';
        return (
          <div key={i} className="flex justify-between gap-3">
            <span style={{ color: p.color }}>{p.name}:</span>
            <span className="font-medium">{Number(p.value).toFixed(2)} {unit}</span>
          </div>
        );
      })}
    </div>
  );
}

export default function CementPlugPressureChart({ inputs, results, fracGradient, series }: Props) {
  const data = useMemo(() => {
    return series ?? simulatePlugPressures(inputs, results, fracGradient);
  }, [inputs, results, fracGradient, series]);

  if (!data.length) return null;

  // Left axis: BHP, shoe, frac (high pressures)
  const maxPLeft = Math.max(
    ...data.map(d => Math.max(d.bhpMPa, d.shoePressMPa, d.fracMPa))
  );
  // Right axis: surface pressure + pump rate (lower values)
  const maxSurface = Math.max(...data.map(d => d.surfaceMPa));
  const maxRate = Math.max(...data.map(d => d.pumpRateLs));
  const maxPRight = Math.max(maxSurface * 1.3, maxRate * 1.2);

  const safeTimeMin = results.safeTimeMin;

  // Stage bands
  const stageBands: { x1: number; x2: number; stage: string }[] = [];
  let currentStage = data[0]?.stage;
  let bandStart = data[0]?.timeMin ?? 0;
  for (let i = 1; i < data.length; i++) {
    if (data[i].stage !== currentStage) {
      stageBands.push({ x1: bandStart, x2: data[i - 1].timeMin, stage: currentStage });
      currentStage = data[i].stage;
      bandStart = data[i].timeMin;
    }
  }
  stageBands.push({ x1: bandStart, x2: data[data.length - 1].timeMin, stage: currentStage });

  return (
    <div className="w-full">
      {/* Stage legend */}
      <div className="flex flex-wrap gap-2 mb-2">
        {stageBands.map((band, i) => (
          <div key={i} className="flex items-center gap-1 text-[10px]">
            <div className="w-3 h-3 rounded-sm" style={{ backgroundColor: stageColors[band.stage] || 'hsl(var(--muted))' }} />
            <span>{band.stage}</span>
          </div>
        ))}
      </div>

      <ResponsiveContainer width="100%" height={420}>
        <ComposedChart data={data} margin={{ top: 10, right: 10, left: 0, bottom: 5 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.5} />

          {stageBands.map((band, i) => (
            <ReferenceLine
              key={`band-${i}`}
              yAxisId="pLeft"
              x={band.x1}
              stroke={stageColors[band.stage] || 'hsl(var(--muted))'}
              strokeWidth={0}
            />
          ))}

          <XAxis
            dataKey="timeMin"
            type="number"
            domain={[0, 'dataMax']}
            tickFormatter={(v: number) => v.toFixed(0)}
            label={{ value: 'Время, мин', position: 'insideBottom', offset: -2, style: { fontSize: 10, fill: 'hsl(var(--muted-foreground))' } }}
            tick={{ fontSize: 10 }}
          />

          {/* Left Y: BHP / Shoe / Frac */}
          <YAxis
            yAxisId="pLeft"
            domain={[0, Math.ceil(maxPLeft * 1.1)]}
            tickFormatter={(v: number) => v.toFixed(0)}
            label={{ value: 'Р забой / ГРП, МПа', angle: -90, position: 'insideLeft', style: { fontSize: 10, fill: 'hsl(var(--muted-foreground))' } }}
            tick={{ fontSize: 10 }}
          />

          {/* Right Y: Surface pressure / Rate */}
          <YAxis
            yAxisId="pRight"
            orientation="right"
            domain={[0, Math.ceil(maxPRight)]}
            tickFormatter={(v: number) => v.toFixed(1)}
            label={{ value: 'Р агрегат, МПа / Q, л/с', angle: 90, position: 'insideRight', style: { fontSize: 10, fill: 'hsl(var(--muted-foreground))' } }}
            tick={{ fontSize: 10 }}
          />

          <Tooltip content={<CustomTooltip />} />
          <Legend wrapperStyle={{ fontSize: 11 }} />

          {/* Safe time */}
          <ReferenceLine
            x={safeTimeMin}
            yAxisId="pLeft"
            stroke="hsl(var(--destructive))"
            strokeDasharray="5 3"
            strokeWidth={1.5}
            label={{ value: `Безоп. ${safeTimeMin.toFixed(0)}′`, position: 'top', style: { fontSize: 9, fill: 'hsl(var(--destructive))' } }}
          />

          {/* Frac */}
          <Line yAxisId="pLeft" type="stepAfter" dataKey="fracMPa" name="ГРП" stroke={COLORS.frac} strokeWidth={2} strokeDasharray="8 4" dot={false} isAnimationActive={false} />

          {/* BHP */}
          <Line yAxisId="pLeft" type="monotone" dataKey="bhpMPa" name="Р забой" stroke={COLORS.bhp} strokeWidth={2} dot={false} isAnimationActive={false} />

          {/* Shoe */}
          <Line yAxisId="pLeft" type="monotone" dataKey="shoePressMPa" name="Р на башмаке" stroke={COLORS.shoe} strokeWidth={2} strokeDasharray="6 3" dot={false} isAnimationActive={false} />

          {/* Surface pressure — on RIGHT axis for visibility */}
          <Line yAxisId="pRight" type="monotone" dataKey="surfaceMPa" name="Р агрегат" stroke={COLORS.surface} strokeWidth={2.5} dot={false} isAnimationActive={false} />

          {/* Pump rate */}
          <Line yAxisId="pRight" type="stepAfter" dataKey="pumpRateLs" name="Q, л/с" stroke={COLORS.rate} strokeWidth={1.5} strokeDasharray="4 2" dot={false} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
