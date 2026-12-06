import type { PressureProfileResult } from './cementing-calculations';
import type { SkcPoint } from './skc-import';

interface TracePoint {
  time: number;
  pressure: number | null;
  pump: number | null;
  returns: number | null;
  density: number | null;
  returnedM3: number | null;
}

const finite = (n: number | undefined): number | null => Number.isFinite(n) ? n! : null;
const flow = (n: number | undefined) => n !== undefined && n >= 0 ? finite(n) : null;

function asFact(series: SkcPoint[], shift: number) {
  const unique = new Map<number, TracePoint>();
  for (const point of series) {
    const time = point.t + shift;
    if (!Number.isFinite(time)) continue;
    const prior = unique.get(time);
    unique.set(time, { time, pressure: finite(point.p) ?? prior?.pressure ?? null,
      pump: flow(point.q) ?? prior?.pump ?? null, returns: flow(point.qOut) ?? prior?.returns ?? null,
      density: flow(point.rhoOut) ?? prior?.density ?? null, returnedM3: null });
  }
  return [...unique.values()].sort((a, b) => a.time - b.time);
}

function sampler(points: TracePoint[], maxGap = Infinity) {
  let index = 0;
  return (time: number, key: Exclude<keyof TracePoint, 'time'>) => {
    while (index + 1 < points.length && points[index + 1].time <= time) index++;
    const a = points[index];
    const b = points[index + 1];
    if (!a || time < a.time) return null;
    if (time === a.time) return a[key];
    if (!b || b.time - a.time > maxGap || a[key] === null || b[key] === null) return null;
    return a[key] + (b[key] - a[key]) * (time - a.time) / (b.time - a.time);
  };
}

const asModel = (plan: PressureProfileResult) => plan.points.map(point => ({
  time: point.time, pressure: finite(point.surfacePressure), pump: flow(point.pumpRateLps),
  returns: flow(point.annularReturnRate), density: null, returnedM3: finite(point.cumulativeReturnM3),
}));

export function buildJobSignature(plan: PressureProfileResult, series: SkcPoint[], shift: number, maxGap: number, alternative?: PressureProfileResult) {
  const model = asModel(plan);
  const scenario = alternative ? asModel(alternative) : [];
  const sampleScenario = sampler(scenario);
  const fact = asFact(series, shift);
  const sampleModel = sampler(model);
  const sampleFact = sampler(fact, maxGap);
  const gaps: number[] = [];
  for (let i = 1; i < fact.length; i++) {
    if (fact[i].time - fact[i - 1].time > maxGap) gaps.push((fact[i].time + fact[i - 1].time) / 2);
  }
  const times = [...new Set([...model.map(p => p.time), ...fact.map(p => p.time), ...scenario.map(p => p.time), ...gaps, 0, plan.stopTime])].sort((a, b) => a - b);
  let measuredVolume = 0;
  let measuredMinutes = 0;
  let coverageMinutes = 0;
  let previous: { time: number; factReturn: number | null; planVolume: number | null } | undefined;
  let startVolume: number | null = null;
  let cumulativeContinuous = true;
  const rows = times.map(time => {
    const row = {
      time, scenarioPressure: sampleScenario(time, 'pressure'), scenarioReturn: sampleScenario(time, 'returns'),
      planPressure: sampleModel(time, 'pressure'), factPressure: sampleFact(time, 'pressure'),
      planPump: sampleModel(time, 'pump'), factPump: sampleFact(time, 'pump'),
      planReturn: sampleModel(time, 'returns'), factReturn: sampleFact(time, 'returns'),
      planVolume: sampleModel(time, 'returnedM3'), factDensity: sampleFact(time, 'density'),
    };
    let factVolume: number | null = null;
    let planMatchedVolume: number | null = null;
    const end = plan.stopTime;
    const comparable = time >= 0 && time <= end && time >= (fact[0]?.time ?? Infinity) && time <= (fact.at(-1)?.time ?? -Infinity);
    if (comparable && previous) {
      const dt = time - previous.time;
      if (previous.time >= Math.max(0, fact[0].time)) {
        coverageMinutes += dt;
        if (row.factReturn !== null && previous.factReturn !== null && dt <= maxGap) {
          if (startVolume === null && measuredMinutes === 0) startVolume = previous.planVolume;
          measuredMinutes += dt;
          measuredVolume += (row.factReturn + previous.factReturn) * dt * .03;
          if (cumulativeContinuous) {
            factVolume = measuredVolume;
            planMatchedVolume = startVolume !== null && row.planVolume !== null ? row.planVolume - startVolume : null;
          }
        } else if (measuredMinutes > 0) cumulativeContinuous = false;

      }
    }
    previous = row;
    return { ...row, factVolume, planMatchedVolume,
      pressureDelta: row.factPressure !== null && row.planPressure !== null ? row.factPressure - row.planPressure : null,
      returnDelta: row.factReturn !== null && row.planReturn !== null ? row.factReturn - row.planReturn : null };
  });
  return { rows, measuredMinutes, coverageMinutes, cumulativeContinuous,
    hasReturn: fact.some(p => p.returns !== null), hasDensity: fact.some(p => p.density !== null) };
}
