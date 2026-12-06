import { expect, it } from 'vitest';
import { plugSurveyProfile } from './plug-survey-profile';

const station = (md: number, zenith: number, tvd = 0, azimuth = 0) => ({ md, zenith, tvd, azimuth });

it('keeps a horizontal bridge horizontal, including across survey azimuth changes', () => {
  const section = plugSurveyProfile([station(900, 90, 700, 350), station(1100, 90, 700, 20)], 930, 1070, [952.7, 1001.1]);
  const first = section.points[0], last = section.points.at(-1)!;
  expect(section.hasSurvey).toBe(true);
  expect(section.extrapolated).toBe(false);
  expect(last.tvd - first.tvd).toBeCloseTo(0, 9);
  expect(last.x - first.x).toBeCloseTo(140, 9);
  expect(section.points.find(point => point.md === 952.7)?.tvd).toBeCloseTo(700, 9);
  expect(section.points.some(point => point.md === 1001.1)).toBe(true);
});

it('preserves the inclination at 85° and continues smoothly beyond the last point', () => {
  const section = plugSurveyProfile([station(100, 85, 100), station(200, 85, 109)], 150, 260, [200]);
  const first = section.points[0], last = section.points.at(-1)!;
  expect(section.extrapolated).toBe(true);
  expect(last.x - first.x).toBeCloseTo(110 * Math.sin(85 * Math.PI / 180), 8);
  expect(last.tvd - first.tvd).toBeCloseTo(110 * Math.cos(85 * Math.PI / 180), 8);
});

it('curves through the build section and uses a vertical fallback when no survey is available', () => {
  const curved = plugSurveyProfile([station(0, 0), station(100, 90)], 0, 100, [50]);
  const middle = curved.points.find(point => point.md === 50)!;
  expect(middle.x).toBeLessThan(middle.tvd);
  expect(curved.points.at(-1)!.x).toBeCloseTo(curved.points.at(-1)!.tvd, 9);
  const vertical = plugSurveyProfile([], 200, 300, [250]);
  expect(vertical.hasSurvey).toBe(false);
  expect(vertical.points.find(point => point.md === 250)).toMatchObject({ x: 0, tvd: 250 });
});
