import { describe, expect, it } from 'vitest';
import { marketOperationEconomics, migrateOperationEconomics } from './operation-economics-defaults';
import { calculateFullOperationCost, readOperationEconomics } from './operation-economics';

describe('market rates in operation economics', () => {
  it('uses the confirmed market workbook in a fresh browser without importing', () => {
    const defaults = migrateOperationEconomics(null);
    expect(defaults).toBe(marketOperationEconomics);
    expect(defaults.fuel).toEqual({ amount: 88, vat: 'gross', vatRate: 22 });
    expect(defaults.machines['classic:main'].rates.summer.road).toBe(50);
    expect(defaults.people['classic:engineer'].hourly).toBe(2200);
    const cost = calculateFullOperationCost(defaults, { net: 0, vat: 0, gross: 0 }, {
      equipmentItems: [{ name: 'Центратор / rigid', amount: 66, unit: 'шт' }],
      cementItems: [{ name: 'Раствор на ПЦТ I-G', amount: 1, unit: 'т' }],
      bufferItems: [], waterTotal: 0, waterForBuffers: 0, waterForCement: 0, waterReserve: 0,
    }, 'production');
    expect(cost.incomplete).toBe(0);
    expect(cost.materialGroups[0].lines[0].cost?.net).toBe(396000);
    expect(cost.materialGroups[2].lines[0].cost?.net).toBe(13000);
    expect(cost.services.map(row => row.hours)).toEqual([5, 5]);
  });

  it('fills only gaps in old drafts and preserves explicit rates and zero overrides', () => {
    const upgraded = migrateOperationEconomics(readOperationEconomics({
      distance: 475, season: 'winter',
      machines: { 'classic:main': { rates: { summer: { road: 0 } } } },
      services: { laboratory: { hours: 0 } },
      fuel: { amount: 103, vat: 'none' },
      people: { 'classic:engineer': { hours: 2 } },
    }));
    expect(upgraded.distance).toBe(475);
    expect(upgraded.season).toBe('winter');
    expect(upgraded.machines['classic:main'].rates.summer).toEqual({ road: 0, working: 9, idle: 6 });
    expect(upgraded.fuel).toMatchObject({ amount: 103, vat: 'none' });
    expect(upgraded.people['classic:engineer']).toEqual({ hours: 2, hourly: 2200 });
    expect(upgraded.services.laboratory.hours).toBe(0);
    expect(upgraded.services.plant.hours).toBeNull();
  });
});
