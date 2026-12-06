/// <reference lib="webworker" />
import { compareDisplacementCleanup, type CleanupInput, type CleanupSettings } from '@/lib/displacement-cleanup';

self.onmessage = ({ data: { input, settings } }: MessageEvent<{ input: CleanupInput; settings: CleanupSettings }>) => {
  try {
    let last = 0;
    const comparison = compareDisplacementCleanup(input, settings, progress => {
      const now = Date.now();
      if (now - last < 150) return;
      last = now;
      self.postMessage({ progress });
    });
    self.postMessage({ comparison });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
