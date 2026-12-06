import { simulateCoupledPlug, type CoupledPlugInput } from '@/lib/coupled-plug-relaxation';

self.onmessage = ({ data: { input, timeMin } }: MessageEvent<{ input: CoupledPlugInput; timeMin: number }>) => {
  try {
    const coarse = simulateCoupledPlug(input, timeMin, 180);
    const result = simulateCoupledPlug(input, timeMin, 360);
    self.postMessage({ result, coarseCoveredM: coarse.coveredM, coarseIncomplete: coarse.truncated || coarse.boundaryTouched });
  } catch (reason) {
    self.postMessage({ error: reason instanceof Error ? reason.message : String(reason) });
  }
};
