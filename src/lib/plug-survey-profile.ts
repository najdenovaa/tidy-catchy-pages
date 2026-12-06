import type { TrajectoryPoint } from './cementing-calculations';

export function plugSurveyProfile(trajectory: TrajectoryPoint[], topMD: number, bottomMD: number, markers: number[]) {
  const stations = [...new Map(trajectory
    .filter(p => Number.isFinite(p.md) && p.md >= 0 && Number.isFinite(p.tvd) && p.zenith >= 0 && p.zenith <= 180)
    .map(p => [p.md, p])).values()].sort((a, b) => a.md - b.md);
  const hasSurvey = stations.length >= 2;
  const survey = hasSurvey ? stations : [{ md: 0, tvd: 0, zenith: 0 }];
  const first = survey[0];
  const last = survey[survey.length - 1];

  // Unwrap the horizontal path along the bore, retaining local zenith through azimuth turns.
  const md = [...new Set([first.md, topMD, bottomMD, ...markers,
    ...survey.map(p => p.md),
    ...Array.from({ length: 127 }, (_, i) => topMD + (bottomMD - topMD) * (i + 1) / 128),
  ].filter(depth => depth >= Math.min(first.md, topMD) && depth <= Math.max(first.md, bottomMD)))].sort((a, b) => a - b);

  let cursor = 0;
  const zenithAt = (depth: number) => {
    while (cursor + 1 < survey.length - 1 && depth > survey[cursor + 1].md) cursor++;
    const a = survey[cursor], b = survey[cursor + 1];
    if (!b || depth <= a.md) return a.zenith;
    return a.zenith + (b.zenith - a.zenith) * Math.min(1, (depth - a.md) / (b.md - a.md));
  };
  let x = 0;
  let tvd = first.tvd - (first.md - md[0]) * Math.cos(first.zenith * Math.PI / 180);
  let prevMD = md[0], prevZenith = zenithAt(prevMD);

  const points = md.map(depth => {
    const zenith = zenithAt(depth);
    const mean = (prevZenith + zenith) * Math.PI / 360;
    const halfTurn = (zenith - prevZenith) * Math.PI / 360;
    const length = (depth - prevMD) * (Math.abs(halfTurn) < 1e-8 ? 1 : Math.sin(halfTurn) / halfTurn);
    x += length * Math.sin(mean);
    tvd += length * Math.cos(mean);
    prevMD = depth;
    prevZenith = zenith;
    return { md: depth, x, tvd, zenith };
  }).filter(point => point.md >= topMD && point.md <= bottomMD);

  return { points, hasSurvey, extrapolated: hasSurvey && (topMD < first.md || bottomMD > last.md) };
}
