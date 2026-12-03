import { read, utils } from 'xlsx';
import { defaultMachineCosts, defaultPersonCosts, defaultVatRate, pricingLabel, type OperationEconomics, type Price } from './operation-economics';

export function importOperationRates(bytes: ArrayBuffer, current: OperationEconomics) {
  const book = read(bytes, { type: 'array' });
  const rows = (sheet: string) => {
    const source = book.Sheets[sheet];
    if (!source?.['!ref']) throw new Error(`В Excel отсутствует или пуст лист «${sheet}».`);
    const range = utils.decode_range(source['!ref']);
    range.s.c = 0;
    return utils.sheet_to_json<unknown[]>(source, { range, header: 1, defval: null, blankrows: false });
  };
  const quantity = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  const price = (value: unknown, mode: unknown, rate: unknown, id: string): Price | null => {
    if (value === null || value === undefined || value === '') return null;
    const amount = quantity(value);
    const vat = mode === 'С НДС' ? 'gross' : mode === 'Без НДС + начислить' ? 'net'
      : mode === 'Не облагается' ? 'none' : null;
    const vatRate = rate == null ? defaultVatRate : quantity(rate);
    if (amount === null || vat === null || vatRate === null || vatRate > 100) {
      throw new Error(`Проверьте цену и режим НДС в строке «${id}».`);
    }
    return { amount, vat, vatRate };
  };
  const machines = { ...current.machines }, people = { ...current.people }, services = { ...current.services };
  const catalogPrices: OperationEconomics['catalogPrices'] = {};
  let fuel = current.fuel, travelSpeedKmh = current.travelSpeedKmh, overheadPercent = current.overheadPercent;
  let loaded = 0;
  let serviceHoursByCasing = current.serviceHoursByCasing;
  for (const [, id, , , value, mode, rate, note] of rows('Топливо и услуги')) {
    if (id === 'diesel' || id === 'laboratory' || id === 'plant') {
      const hourly = price(value, mode, rate, id);
      if (!hourly) continue;
      if (id === 'diesel') fuel = hourly;
      else services[id] = { ...services[id], hourly };
      loaded++;
    }
    if (id === 'overhead') overheadPercent = quantity(value) ?? overheadPercent;
    if (id === 'travel-speed' && (quantity(value) ?? 0) > 0) travelSpeedKmh = Number(value);
    if (id === 'laboratory-hours' || id === 'plant-hours') {
      const service = id === 'laboratory-hours' ? 'laboratory' : 'plant';
      const hours = quantity(value);
      if (hours !== null) services[service] = { ...services[service], hours };
      if (typeof note === 'string') {
        const match = note.match(/на направление\s+(\d+(?:[.,]\d+)?)\s*час.*?на кондуктор\s+(\d+(?:[.,]\d+)?)\s*час.*?по\s+(\d+(?:[.,]\d+)?)\s*час/i);
        if (match) {
          const [direction, conductor, other] = match.slice(1).map(x => Number(x.replace(',', '.')));
          serviceHoursByCasing = { ...serviceHoursByCasing, [service]: {
            direction, conductor, intermediate: other, production: other, liner: other,
          } };
          services[service] = { ...services[service], hours: null };
        }
      }
    }
  }
  for (const [, id, , , roadSummer, workSummer, idleSummer, roadWinter, workWinter, idleWinter, value, mode, rate] of rows('Техника')) {
    if (typeof id !== 'string' || !/^(classic|single|twin|mixer-ca):[a-z-]+$/.test(id)) continue;
    const entry = machines[id] ?? defaultMachineCosts();
    const hourly = price(value, mode, rate, id);
    const values = [roadSummer, workSummer, idleSummer, roadWinter, workWinter, idleWinter].map(quantity);
    if (!hourly && values.every(value => value === null)) continue;
    const [sr, sw, si, wr, ww, wi] = values;
    machines[id] = { ...entry, hourly: hourly ?? entry.hourly, rates: {
      summer: { road: sr ?? entry.rates.summer.road, working: sw ?? entry.rates.summer.working, idle: si ?? entry.rates.summer.idle },
      winter: { road: wr ?? entry.rates.winter.road, working: ww ?? entry.rates.winter.working, idle: wi ?? entry.rates.winter.idle },
    } };
    loaded++;
  }
  for (const [, id, , , value] of rows('Персонал')) {
    const hourly = quantity(value);
    if (typeof id !== 'string' || !/^(classic|single|twin|mixer-ca):[a-z-]+$/.test(id) || hourly === null) continue;
    people[id] = { ...(people[id] ?? defaultPersonCosts()), hourly };
    loaded++;
  }
  for (const [sheet, group] of [['Цементы', 'cement'], ['Химия', 'chemicals'], ['Оснастка', 'equipment']] as const) {
    for (const [, id, name, category, , value, mode, rate] of rows(sheet)) {
      if (typeof id !== 'string' || typeof name !== 'string' || id === 'Код') continue;
      const itemPrice = price(value, mode, rate, id);
      if (!itemPrice) continue;
      catalogPrices[`${group}:id:${id}`] = itemPrice;
      const labels = group === 'equipment' && typeof category === 'string' && category !== 'Паспорт оснастки'
        ? [`${category} / ${name}`, name] : [name];
      for (const label of labels) catalogPrices[`${group}:name:${pricingLabel(label)}`] = itemPrice;
      loaded++;
    }
  }
  if (!loaded) throw new Error('В таблице нет заполненных ставок.');
  return { loaded, inputs: { ...current, machines, people, services, catalogPrices, fuel,
    serviceHoursByCasing, travelSpeedKmh, overheadPercent } };
}
