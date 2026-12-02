import { describe, expect, it } from 'vitest';
import { calculateFullOperationCost, calculateOperationEconomics, lineMoney, readOperationEconomics } from './operation-economics';

const fleet = [{ id: 'main', name: 'ЦА-320', count: 3, recommendedCount: 3, note: '', vehicle: true }];
const crew = [{ id: 'engineer', role: 'Инженер', count: 2, recommendedCount: 2 }];
const plan = {
  scheme: 'classic' as const, equipment: fleet, personnel: crew,
  operationTiming: { siteMinutes: 360, pumpingMinutes: 225, cementMinutes: 90, pressureTestMinutes: 15 },
};
const inputs = readOperationEconomics({
  distance: 360,
  fuel: { amount: 122, vat: 'gross', vatRate: 22 },
  machines: { 'classic:main': {
    rates: { summer: { road: 60, working: 20, idle: 5 }, winter: { road: 66, working: 22, idle: 8 } },
    idleHours: 2, hourly: { amount: 1000, vat: 'net', vatRate: 22 },
  } },
  people: { 'classic:engineer': { hours: 10, hourly: 1500 } },
});

describe('operation economics', () => {
  it('uses the round trip, separate seasonal rates, per-unit hours and count', () => {
    const summer = calculateOperationEconomics(inputs, plan);
    expect(summer.equipment[0]).toMatchObject({
      distance: 2160, machineHours: 66, roadLitres: 1296, workLitres: 240, idleLitres: 30,
      fuel: { net: 156600, vat: 34452, gross: 191052 },
      service: { net: 66000, vat: 14520, gross: 80520 },
    });
    expect(summer.personnel[0]).toMatchObject({ hours: 20, cost: { net: 30000, vat: 0, gross: 30000 } });
    expect(summer.total).toEqual({ net: 252600, vat: 48972, gross: 301572 });
    expect(summer.incomplete).toBe(0);
    const winter = calculateOperationEconomics({ ...inputs, season: 'winter' }, plan);
    expect(winter.equipment[0]).toMatchObject({ workLitres: 264, idleLitres: 48 });
    expect(winter.total.gross).toBe(322507.2);
  });

  it('keeps unknown inputs distinct from zero and excludes unselected crew', () => {
    const r = calculateOperationEconomics(readOperationEconomics(null), plan);
    expect(r.incomplete).toBe(2);
    expect(r.equipment[0].total).toBeNull();
    expect(calculateOperationEconomics(inputs, { ...plan, personnel: [{ ...crew[0], count: 0 }] }).personnel).toEqual([]);
    const stationary = calculateOperationEconomics(readOperationEconomics(inputs, true),
      { ...plan, equipment: [{ ...fleet[0], vehicle: false }], personnel: [] });
    expect(stationary.equipment[0]).toMatchObject({ distance: 0, roadLitres: 0, idleLitres: 0, machineHours: 12 });
    expect(stationary.incomplete).toBe(0);
  });

  it('uses the work schedule by fleet role and recalculates attendance from the 45 km/h round trip', () => {
    const equipment = ['main', 'blend-ca', 'mixer', 'bulk', 'averaging', 'manifold', 'skc', 'support-ca', 'reserve-ca']
      .map(id => ({ ...fleet[0], id, count: 1 }));
    const summerInputs = readOperationEconomics({ distance: 475 });
    const summer = calculateOperationEconomics(summerInputs, { ...plan, equipment });
    expect(summer.travelHours).toBeCloseTo(950 / 45);
    expect(summer.paidHours).toBeCloseTo(950 / 45 + 6);
    expect(summer.personnel[0].hours).toBeCloseTo(2 * (950 / 45 + 6));
    expect(summer.equipment.map(({ work, idle }) => [work, idle])).toEqual([
      [4, 0], [1.5, 4.5], [1.5, 0], [1.5, 0], [1.5, 0], [0, 6], [0, 6], [0, 0], [0, 0],
    ]);
    const winterInputs = { ...summerInputs, season: 'winter' as const };
    for (const scheme of ['classic', 'single', 'twin'] as const) {
      const winter = calculateOperationEconomics(winterInputs, { ...plan, scheme, equipment });
      expect(winter.equipment.map(({ work, idle }) => [work, idle])).toEqual([
        [4, 2], [1.5, 4.5], [1.5, 4.5], [1.5, 4.5], [1.5, 0], [0, 6], [0, 6], [0, 6], [0, 6],
      ]);
    }
  });

  it('keeps existing norms and rates while discarding pre-automation hours', () => {
    const migrated = readOperationEconomics(inputs, true);
    expect(migrated.distance).toBe(360);
    expect(migrated.machines['classic:main']).toMatchObject({
      idleHours: null, rates: inputs.machines['classic:main'].rates, hourly: inputs.machines['classic:main'].hourly,
    });
    expect(migrated.people['classic:engineer']).toEqual({ hours: null, hourly: 1500 });
  });

  it('respects rates without VAT and derives the tax amount on rounded totals', () => {
    expect(lineMoney(1, { amount: 100, vat: 'none', vatRate: 22 })).toEqual({ net: 100, vat: 0, gross: 100 });
    expect(lineMoney(1, { amount: 100, vat: 'gross', vatRate: 22 })).toEqual({ net: 81.97, vat: 18.03, gross: 100 });
    expect(lineMoney(0, { amount: null, vat: 'gross', vatRate: 22 })).toEqual({ net: 0, vat: 0, gross: 0 });
  });
});

it('prices the material inventory and adds editable service hours and 12% overhead to the operation', () => {
  const materials = {
    cementItems: [
      { name: 'ПЦТ', amount: 2, unit: 'т' },
      { name: 'Реагент (1% bwoc)', pricingName: 'Реагент', amount: 4, unit: 'кг' },
    ],
    bufferItems: [
      { name: 'Буфер', amount: 10, unit: 'м³' },
      { name: 'Реагент (доза в кг)', pricingName: 'Реагент', amount: 6, unit: 'кг' },
    ],
    equipmentItems: [{ name: 'Центратор', amount: 3, unit: 'шт', manufacturer: 'Аврора' }],
    waterForBuffers: 0, waterForCement: 0, waterReserve: 0, waterTotal: 0,
  };
  const fleetCost = { net: 1000, vat: 220, gross: 1220 };
  const draft = calculateFullOperationCost(readOperationEconomics(null), fleetCost, materials);
  expect(draft.incomplete).toBe(5);
  expect(draft.services.map(item => item.config.hours)).toEqual([1, 1]);
  expect(draft.materialGroups.map(group => group.lines.map(item => item.amount))).toEqual([[3], [10], [2]]);
  const settings = readOperationEconomics({
    materialPrices: Object.fromEntries(draft.materialGroups.flatMap(group => group.lines.map(item =>
      [item.key, { amount: 100, vat: 'net', vatRate: 22 }]))),
    services: {
      laboratory: { hours: 2, hourly: { amount: 100, vat: 'none' } },
      plant: { hours: 1, hourly: { amount: 122, vat: 'gross', vatRate: 22 } },
    },
  });
  const result = calculateFullOperationCost(settings, fleetCost, materials);
  expect(result.incomplete).toBe(0);
  expect(result.direct).toEqual({ net: 2800, vat: 572, gross: 3372 });
  expect(result.overhead).toBe(336);
  expect(result.total).toEqual({ net: 3136, vat: 572, gross: 3708 });
  expect(calculateFullOperationCost({ ...settings, overheadPercent: 0 }, fleetCost, materials).total).toEqual(result.direct);
});
