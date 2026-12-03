import marketRates from './operation-economics-market-rates.json';
import {
  operationServices, readOperationEconomics,
  type FuelRates, type OperationEconomics, type Price,
} from './operation-economics';

export const marketOperationEconomics = readOperationEconomics(marketRates);

const fillRates = (saved: FuelRates, defaults: FuelRates): FuelRates => ({
  road: saved.road ?? defaults.road,
  working: saved.working ?? defaults.working,
  idle: saved.idle ?? defaults.idle,
});

const fillPrice = (saved: Price, fallback: Price): Price => saved.amount === null ? fallback : saved;

/** Older drafts stored every empty field as null. Apply market rates to those gaps once. */
export function migrateOperationEconomics(input: unknown, discardLegacyHours = false): OperationEconomics {
  const defaults = marketOperationEconomics;
  if (input == null) return defaults;
  const saved = readOperationEconomics(input, discardLegacyHours);
  const machines = { ...defaults.machines, ...saved.machines };
  for (const [id, row] of Object.entries(saved.machines)) {
    const baseline = defaults.machines[id];
    if (!baseline) continue;
    machines[id] = { ...row, hourly: fillPrice(row.hourly, baseline.hourly), rates: {
      summer: fillRates(row.rates.summer, baseline.rates.summer),
      winter: fillRates(row.rates.winter, baseline.rates.winter),
    } };
  }
  const people = { ...defaults.people, ...saved.people };
  for (const [id, row] of Object.entries(saved.people)) {
    people[id] = { ...row, hourly: row.hourly ?? defaults.people[id]?.hourly ?? null };
  }
  const services = { ...saved.services };
  for (const { id } of operationServices) {
    const row = saved.services[id];
    const baseline = defaults.services[id];
    services[id] = { hours: row.hourly.amount === null && row.hours === 1 ? baseline.hours : row.hours,
      hourly: fillPrice(row.hourly, baseline.hourly) };
  }
  const catalogPrices = { ...defaults.catalogPrices };
  for (const [key, price] of Object.entries(saved.catalogPrices)) {
    if (price.amount !== null) catalogPrices[key] = price;
  }
  return {
    ...saved, machines, people, services, catalogPrices,
    fuel: fillPrice(saved.fuel, defaults.fuel),
    serviceHoursByCasing: {
      laboratory: { ...defaults.serviceHoursByCasing.laboratory, ...saved.serviceHoursByCasing.laboratory },
      plant: { ...defaults.serviceHoursByCasing.plant, ...saved.serviceHoursByCasing.plant },
    },
  };
}
