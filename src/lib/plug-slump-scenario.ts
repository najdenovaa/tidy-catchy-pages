interface SlumpInput {
  projectTopMD: number;
  bottomMD: number;
  placedTopMD: number;
  wellBottomMD: number;
  topReachM: number;
  bottomReachM: number;
}

/** Geometric sensitivity scenario for a constant bore area. At each end the cement
 * area fraction tapers linearly from 1 to 0 across equal inner and outer lengths. */
export function plugSlumpScenario(input: SlumpInput) {
  const { projectTopMD, bottomMD, placedTopMD, wellBottomMD, topReachM, bottomReachM } = input;
  if (!Object.values(input).every(Number.isFinite) || topReachM < 0 || bottomReachM < 0) {
    throw new Error('Укажите две длины от 0 м.');
  }
  if (projectTopMD < 0 || placedTopMD < 0 || projectTopMD >= bottomMD || placedTopMD >= bottomMD || bottomMD > wellBottomMD) {
    throw new Error('Для сценария нужен корректный расчёт положения моста после подъёма.');
  }
  const ends = {
    outerTopMD: placedTopMD - topReachM,
    innerTopMD: placedTopMD + topReachM,
    innerBottomMD: bottomMD - bottomReachM,
    outerBottomMD: bottomMD + bottomReachM,
  };
  if (ends.outerTopMD < 0 || ends.outerBottomMD > wellBottomMD) {
    throw new Error('Хвост выходит за пределы скважины. Для этого расчёта нужны заданные длины в пределах ствола.');
  }
  if (ends.innerTopMD > ends.innerBottomMD) {
    throw new Error('Переходные зоны перекрываются. Эта схема применима до их смыкания.');
  }
  const fullLengthM = ends.innerBottomMD - ends.innerTopMD;
  const projectCoveredM = Math.max(0, Math.min(bottomMD, ends.innerBottomMD) - Math.max(projectTopMD, ends.innerTopMD));
  return { ...ends, fullLengthM, projectCoveredM, projectCoveredPct: 100 * projectCoveredM / (bottomMD - projectTopMD) };
}

/** Height of cement above the low side of a circular section, for a given area fraction. */
export function circularFillHeight(fraction: number) {
  if (fraction <= 0 || fraction >= 1) return fraction <= 0 ? 0 : 1;
  let lower = -1;
  let upper = 1;
  for (let i = 0; i < 22; i++) {
    const y = (lower + upper) / 2;
    const area = 0.5 + (Math.asin(y) + y * Math.sqrt(1 - y * y)) / Math.PI;
    if (area < fraction) lower = y;
    else upper = y;
  }
  return (2 + lower + upper) / 4;
}

export type PlugSlumpScenario = ReturnType<typeof plugSlumpScenario>;
