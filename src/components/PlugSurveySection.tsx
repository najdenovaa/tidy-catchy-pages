import type { PlugInputs, PlugResults } from '@/lib/cement-plug-calculations';
import { plugSurveyProfile } from '@/lib/plug-survey-profile';

const colors = { design: '#345fc3', placed: '#087f6d', tongue: '#ac5819', bore: '#a5b3c2' };
const fmt = (n: number) => n.toLocaleString('ru-RU', { maximumFractionDigits: 1 });
const width = 870, height = 570;

export default function PlugSurveySection({ inputs, results }: { inputs: PlugInputs; results: PlugResults }) {
  const designTop = results.plugTopMD;
  const bottom = results.plugBottomMD;
  const placedTop = results.plugTopByVolumeMD ?? designTop;
  const length = bottom - designTop;
  if (!(length > 0) || !Number.isFinite(placedTop)) return null;

  const exchange = results.exchange?.interfaces.find(item => /цемент/i.test(item.upper)) ?? results.exchange?.interfaces[0];
  const smear = (results.exchangeInput?.zenithDeg ?? results.plugZenithDeg ?? 0) >= 10 ? exchange?.bottomSmearM ?? 0 : 0;
  const wellBottom = Math.max(bottom, inputs.well.wellDepthMD);
  const tongueEnd = Math.min(wellBottom, bottom + smear);
  const margin = Math.max(12, length * 0.22);
  const topMD = Math.max(0, Math.min(placedTop, designTop) - margin);
  const bottomMD = Math.min(wellBottom, Math.max(bottom + margin, tongueEnd));
  const { points, hasSurvey, extrapolated } = plugSurveyProfile(inputs.well.trajectory, topMD, bottomMD, [designTop, placedTop, bottom, tongueEnd]);

  const minX = points[0].x, maxX = points.at(-1)!.x;
  const minY = Math.min(...points.map(point => point.tvd)), maxY = Math.max(...points.map(point => point.tvd));
  const scale = Math.min(680 / Math.max(1, maxX - minX), 250 / Math.max(1, maxY - minY));
  const projection = (point: typeof points[number], offset = 0) => {
    const angle = point.zenith * Math.PI / 180;
    return {
      x: width / 2 + (point.x - (minX + maxX) / 2) * scale - offset * Math.cos(angle),
      y: 233 + (point.tvd - (minY + maxY) / 2) * scale + offset * Math.sin(angle),
    };
  };
  const path = (from: number, to: number, offset = 0) => points
    .filter(point => point.md >= from && point.md <= to)
    .map((point, i) => {
      const p = projection(point, offset);
      return `${i ? 'L' : 'M'}${p.x.toFixed(2)},${p.y.toFixed(2)}`;
    }).join(' ');
  const intervals = [
    { label: 'Проектный мост', top: designTop, color: colors.design, offset: -9, dash: '9 6' },
    { label: 'После подъёма · по балансу объёма', top: placedTop, color: colors.placed, offset: 9, dash: undefined },
  ];
  const showTongue = hasSurvey && tongueEnd > bottom + 0.1;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} className="block h-auto w-full"
      role="img" aria-label="Продольный разрез цементного моста по инклинометрии" data-testid="plug-survey-section">
      <rect width={width} height={height} fill="#ffffff" />
      <g fontFamily="system-ui, sans-serif" fill="#19273a">
        <text x="34" y="40" fontSize="24" fontWeight="700">Продольный разрез моста</text>
        <text x="34" y="70" fontSize="16" fill="#46566a">
          {hasSurvey ? 'Развёртка траектории · по горизонтали — путь в плане, по вертикали — TVD' : 'Инклинометрия отсутствует · принята вертикальная скважина'}
        </text>
        {extrapolated && <text x="34" y="94" fontSize="15" fill="#854d0e">За пределами замеров сохранён зенит крайней точки.</text>}

        <path d={path(topMD, bottomMD)} data-testid="plug-bore-path" fill="none" stroke="#edf1f5" strokeWidth="52" strokeLinecap="round" />
        {[-23, 23].map(offset => <path key={offset} d={path(topMD, bottomMD, offset)} fill="none" stroke={colors.bore} strokeWidth="1.5" />)}
        {intervals.map(({ label, top, color, offset, dash }) => (
          <g key={label}>
            <path d={path(top, bottom, offset)} fill="none" stroke={color} strokeWidth="8" strokeDasharray={dash} />
            {[...new Set([top, bottom])].map(depth => {
              const point = points.find(p => p.md === depth);
              if (!point) return null;
              const a = projection(point, offset - 6), b = projection(point, offset + 6);
              return <line key={depth} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={color} strokeWidth="3" />;
            })}
          </g>
        ))}
        {showTongue && <path d={path(bottom, tongueEnd, 19)} fill="none" stroke={colors.tongue} strokeWidth="5" strokeDasharray="5 4" />}

        <line x1="34" y1="398" x2="836" y2="398" stroke="#d3dce6" />
        <text x="584" y="423" fontSize="16">Кровля, м MD</text>
        <text x="731" y="423" fontSize="16">Подошва, м MD</text>
        {intervals.map(({ label, top, color, dash }, i) => {
          const y = 452 + 30 * i;
          return <g key={label}>
            <line x1="34" y1={y - 5} x2="70" y2={y - 5} stroke={color} strokeWidth="5" strokeDasharray={dash} />
            <text x="82" y={y} fontSize="18" fontWeight="600">{label}</text>
            <text x="584" y={y} fontSize="18">{fmt(top)}</text>
            <text x="731" y={y} fontSize="18">{fmt(bottom)}</text>
          </g>;
        })}
        {showTongue && <>
          <line x1="34" y1="508" x2="70" y2="508" stroke={colors.tongue} strokeWidth="5" strokeDasharray="5 4" />
          <text x="82" y="513" fontSize="16">По нижней стенке после обмена жидкостей · оценка до {fmt(tongueEnd)} м MD</text>
        </>}
        <text x="34" y="549" fontSize="15" fill="#46566a">Границы моста отмечены рисками. Ширина ствола увеличена для наглядности.</text>
      </g>
    </svg>
  );
}
