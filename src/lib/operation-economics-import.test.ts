import { describe, expect, it } from 'vitest';
import { utils, write } from 'xlsx';
import { calculateFullOperationCost, lineMoney, readOperationEconomics } from './operation-economics';
import { importOperationRates } from './operation-economics-import';

const sheet = (name: string, rows: unknown[][]) => [name, rows] as const;
const workbook = (fuelMode = 'С НДС') => {
  const book = utils.book_new();
  for (const [name, rows] of [
    sheet('Топливо и услуги', [
      [null, 'diesel', null, null, 122, fuelMode, 22],
      [null, 'laboratory', null, null, 200, 'Без НДС + начислить', 22],
      [null, 'laboratory-hours', null, null, 1, null, null,
        'на направление 1 час, на кондуктор 3 часа, на колонну и техничку и хвост по 5 часов'],
      [null, 'plant', null, null, 100, 'Без НДС + начислить'],
      [null, 'plant-hours', null, null, 1, null, null,
        'на направление 1 час, на кондуктор 3 часа, на колонну и техничку и хвост по 5 часов'],
    ]),
    sheet('Техника', [[null, 'classic:main', null, null, 40, 0, 5, 50, 20, 6, 1000, 'Без НДС + начислить', 22]]),
    sheet('Персонал', [[null, 'classic:engineer', null, null, 900]]),
    sheet('Цементы', [[null, 'cement:G', 'ПЦТ I-G', null, 'т', 5000, 'Без НДС + начислить', 22]]),
    sheet('Химия', [[null, 'additive-1', 'Пример реагента', null, 'кг', 25, 'Без НДС + начислить', 22]]),
    sheet('Оснастка', [
      [null, 'passport:example', 'Модель 123', 'Паспорт оснастки', 'шт', 200, 'Без НДС + начислить', 22],
      [null, 'equipment:centralizer', 'Центратор', 'Типовая позиция без модели', 'шт', 100, 'Без НДС + начислить', 22],
    ]),
  ]) {
    const source = utils.aoa_to_sheet(rows);
    source['!ref'] = source['!ref']?.replace(/^A/, 'B');
    utils.book_append_sheet(book, source, name);
  }
  return write(book, { type: 'array', bookType: 'xlsx' });
};

describe('operation workbook import', () => {
  it('applies VAT modes, fleet rates and casing hours and resolves material rates after storage reload', () => {
    const { loaded, inputs } = importOperationRates(workbook(), readOperationEconomics({ distance: 45 }));
    const saved = readOperationEconomics(JSON.parse(JSON.stringify(inputs)));
    expect(loaded).toBe(9);
    expect(saved.distance).toBe(45);
    expect(lineMoney(1, saved.fuel)).toEqual({ net: 100, vat: 22, gross: 122 });
    expect(saved.machines['classic:main'].rates.summer.working).toBe(0);
    expect(saved.people['classic:engineer'].hourly).toBe(900);
    const materials = {
      equipmentItems: [{ name: 'Центратор / Модель 123', amount: 2, unit: 'шт' }, { name: 'Центратор / rigid', amount: 1, unit: 'шт' }],
      cementItems: [
        { name: 'Раствор на ПЦТ I–G', amount: 2, unit: 'т' },
        { name: 'Реагент (партия)', pricingId: 'additive-1', amount: 4, unit: 'кг' },
      ],
      bufferItems: [], waterTotal: 0, waterForBuffers: 0, waterForCement: 0, waterReserve: 0,
    };
    const zero = { net: 0, vat: 0, gross: 0 };
    const result = calculateFullOperationCost(saved, zero, materials, 'conductor');
    expect(result.incomplete).toBe(0);
    expect(result.services.map(service => service.hours)).toEqual([3, 3]);
    expect(result.direct).toEqual({ net: 11500, vat: 2530, gross: 14030 });
    expect(calculateFullOperationCost(saved, zero, materials, 'liner').services.map(service => service.hours)).toEqual([5, 5]);
  });

  it('rejects an ambiguous VAT mode before applying any rows', () => {
    expect(() => importOperationRates(workbook(''), readOperationEconomics(null))).toThrow('diesel');
  });
});
