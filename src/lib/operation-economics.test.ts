import { describe, expect, it } from 'vitest';
import { calculateOperationEconomics, lineMoney, readOperationEconomics } from './operation-economics';

const fleet = [{ id: 'main', name: 'ЦА-320', count: 3, recommendedCount: 3, note: '', vehicle: true }];
const crew = [{ id: 'engineer', role: 'Инженер', count: 2, recommendedCount: 2 }];
const inputs = readOperationEconomics({
  distance: 475, roadHours: 16, workHours: 4, idleHours: 2, paidHours: 20,
  fuel: { amount: 122, vat: 'gross', vatRate: 22 },
  machines: { 'classic:main': {
    rates: { summer: { road: 60, working: 20, idle: 5 }, winter: { road: 66, working: 22, idle: 8 } },
    hourly: { amount: 1000, vat: 'net', vatRate: 22 },
  } },
  people: { 'classic:engineer': { hours: 10, hourly: 1500 } },
});

describe('operation economics', () => {
  it('uses the round trip, separate seasonal rates, per-unit hours and count', () => {
    const summer = calculateOperationEconomics(inputs, 'classic', fleet, crew);
    expect(summer.equipment[0]).toMatchObject({
      distance: 2850, machineHours: 66, roadLitres: 1710, workLitres: 240, idleLitres: 30,
      fuel: { net: 198000, vat: 43560, gross: 241560 },
      service: { net: 66000, vat: 14520, gross: 80520 },
    });
    expect(summer.personnel[0]).toMatchObject({ hours: 20, cost: { net: 30000, vat: 0, gross: 30000 } });
    expect(summer.total).toEqual({ net: 294000, vat: 58080, gross: 352080 });
    expect(summer.incomplete).toBe(0);
    const winter = calculateOperationEconomics({ ...inputs, season: 'winter' }, 'classic', fleet, crew);
    expect(winter.equipment[0]).toMatchObject({ roadLitres: 1881, workLitres: 264, idleLitres: 48, litres: 2193 });
    expect(winter.total.gross).toBe(378066);
  });

  it('keeps unknown inputs distinct from zero and excludes unselected crew', () => {
    const r = calculateOperationEconomics(readOperationEconomics(null), 'classic', fleet, crew);
    expect(r.incomplete).toBe(2);
    expect(r.equipment[0].total).toBeNull();
    expect(calculateOperationEconomics(inputs, 'classic', fleet, [{ ...crew[0], count: 0 }]).personnel).toEqual([]);
    const stationary = calculateOperationEconomics({ ...inputs, distance: null, roadHours: null, idleHours: 0 },
      'classic', [{ ...fleet[0], vehicle: false }], []);
    expect(stationary.equipment[0]).toMatchObject({ distance: 0, roadLitres: 0, idleLitres: 0, machineHours: 12 });
    expect(stationary.incomplete).toBe(0);
  });

  it('respects rates without VAT and derives the tax amount on rounded totals', () => {
    expect(lineMoney(1, { amount: 100, vat: 'none', vatRate: 22 })).toEqual({ net: 100, vat: 0, gross: 100 });
    expect(lineMoney(1, { amount: 100, vat: 'gross', vatRate: 22 })).toEqual({ net: 81.97, vat: 18.03, gross: 100 });
    expect(lineMoney(0, { amount: null, vat: 'gross', vatRate: 22 })).toEqual({ net: 0, vat: 0, gross: 0 });
  });
});
