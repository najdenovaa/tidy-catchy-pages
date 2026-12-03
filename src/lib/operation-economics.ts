import type { LogisticsResult } from './cement-logistics';
import { EQUIPMENT_LABELS } from './cementing-equipment';
import type { CasingType } from './cement-norms';
import type { MaterialSummary } from './cementing-calculations';

export type Season = 'summer' | 'winter';
export type VatMode = 'none' | 'net' | 'gross';
export type Amount = number | null;
export interface Price { amount: Amount; vat: VatMode; vatRate: number }
export interface FuelRates { road: Amount; working: Amount; idle: Amount }
export interface MachineCosts {
  rates: Record<Season, FuelRates>;
  workHours: Amount;
  idleHours: Amount;
  hourly: Price;
}
export interface PersonCosts { hours: Amount; hourly: Amount }
interface ServiceCosts { hours: Amount; hourly: Price }
export const operationServices = [
  { id: 'laboratory', name: 'Лаборатория' },
  { id: 'plant', name: 'Цементный завод' },
] as const;
export const operationMaterialGroups = [
  { id: 'equipment', name: 'Оснастка' },
  { id: 'chemicals', name: 'Химия' },
  { id: 'cement', name: 'Цементы' },
] as const;
const defaultOverheadPercent = 12;
export interface OperationEconomics {
  season: Season;
  distance: Amount;
  fuel: Price;
  machines: Record<string, MachineCosts>;
  people: Record<string, PersonCosts>;
  materialPrices: Record<string, Price>;
  catalogPrices: Record<string, Price>;
  serviceHoursByCasing: Partial<Record<(typeof operationServices)[number]['id'], Partial<Record<CasingType, number>>>>;
  travelSpeedKmh: number;
  services: Record<(typeof operationServices)[number]['id'], ServiceCosts>;
  overheadPercent: number;
}
export interface Money { net: number; vat: number; gross: number }
export const averageTravelSpeedKmh = 45;

export const defaultVatRate = 22;
export const pricingLabel = (label: string) => label.toLowerCase().replace(/ё/g, 'е')
  .replace(/[–—−]/g, '-').replace(/, марку уточнить(?=\))/g, '').replace(/\s+/g, ' ').trim();


const emptyPrice = (vat: VatMode): Price => ({ amount: null, vat, vatRate: defaultVatRate });
const emptyFuelRates = (): FuelRates => ({ road: null, working: null, idle: null });
export const defaultMachineCosts = (): MachineCosts => ({
  rates: { summer: emptyFuelRates(), winter: emptyFuelRates() },
  workHours: null, idleHours: null, hourly: emptyPrice('none'),
});
export const defaultPersonCosts = (): PersonCosts => ({ hours: null, hourly: null });

const record = (input: unknown): Record<string, unknown> =>
  input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
const amount = (input: unknown): Amount =>
  typeof input === 'number' && Number.isFinite(input) && input >= 0 ? input : null;

function readPrice(input: unknown, fallback: VatMode): Price {
  const x = record(input);
  const vat = x.vat === 'none' || x.vat === 'net' || x.vat === 'gross' ? x.vat : fallback;
  return { amount: amount(x.amount), vat, vatRate: Math.min(100, amount(x.vatRate) ?? defaultVatRate) };
}

function readRates(input: unknown): FuelRates {
  const x = record(input);
  return { road: amount(x.road), working: amount(x.working), idle: amount(x.idle) };
}

function readRows<T>(input: unknown, read: (input: unknown) => T): Record<string, T> {
  return Object.fromEntries(Object.entries(record(input))
    .filter(([key]) => /^[a-z][a-z0-9:-]{0,80}$/.test(key))
    .map(([key, row]) => [key, read(row)]));
}

export function readOperationEconomics(input: unknown, discardLegacyHours = false): OperationEconomics {
  const x = record(input);
  const services = record(x.services);
  const readService = (id: string): ServiceCosts => {
    const service = record(services[id]);
    return { hours: 'hours' in service ? amount(service.hours) : 1, hourly: readPrice(service.hourly, 'gross') };
  };
  return {
    season: x.season === 'winter' ? 'winter' : 'summer',
    distance: amount(x.distance), fuel: readPrice(x.fuel, 'gross'),
    machines: readRows(x.machines, row => {
      const m = record(row), rates = record(m.rates);
      return {
        rates: { summer: readRates(rates.summer), winter: readRates(rates.winter) },
        workHours: discardLegacyHours ? null : amount(m.workHours),
        idleHours: discardLegacyHours ? null : amount(m.idleHours), hourly: readPrice(m.hourly, 'none'),
      };
    }),
    people: readRows(x.people, row => {
      const p = record(row);
      return { hours: discardLegacyHours ? null : amount(p.hours), hourly: amount(p.hourly) };
    }),
    materialPrices: Object.fromEntries(Object.entries(record(x.materialPrices))
      .filter(([key]) => key.startsWith('['))
      .map(([key, price]) => [key, readPrice(price, 'gross')])),
    services: { laboratory: readService('laboratory'), plant: readService('plant') },
    catalogPrices: Object.fromEntries(Object.entries(record(x.catalogPrices))
      .filter(([key]) => /^(cement|chemicals|equipment):(name|id):/.test(key))
      .map(([key, price]) => [key, readPrice(price, 'gross')])),
    serviceHoursByCasing: Object.fromEntries(operationServices.map(({ id }) => [id, Object.fromEntries(
      Object.entries(record(record(x.serviceHoursByCasing)[id])).flatMap(([type, value]) => {
        const hours = amount(value);
        return hours === null ? [] : [[type, hours]];
      })
    )])),
    travelSpeedKmh: amount(x.travelSpeedKmh) || averageTravelSpeedKmh,
    overheadPercent: amount(x.overheadPercent) ?? defaultOverheadPercent,
  };
}

const zeroMoney = { net: 0, vat: 0, gross: 0 };
const roundMoney = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

export function lineMoney(quantity: Amount, price: Price): Money | null {
  if (quantity === 0 || price.amount === 0) return zeroMoney;
  if (quantity === null || price.amount === null) return null;
  const raw = quantity * price.amount;
  const factor = 1 + price.vatRate / 100;
  const net = roundMoney(price.vat === 'gross' ? raw / factor : raw);
  const gross = roundMoney(price.vat === 'net' ? raw * factor : raw);
  return { net, vat: roundMoney(gross - net), gross };
}

function sumMoney(rows: (Money | null)[]): Money {
  return rows.reduce<Money>((sum, row) => row ? {
    net: roundMoney(sum.net + row.net), vat: roundMoney(sum.vat + row.vat),
    gross: roundMoney(sum.gross + row.gross),
  } : sum, zeroMoney);
}

function product(a: Amount, b: Amount): Amount {
  if (a === 0 || b === 0) return 0;
  return a === null || b === null ? null : a * b;
}
const sum = (values: Amount[]): Amount =>
  values.some(value => value === null) ? null : values.reduce<number>((total, value) => total + (value ?? 0), 0);

function machineSchedule(
  id: string, season: Season, site: Amount, cement: Amount, pumping: Amount,
): { work: Amount; idle: Amount; mode: string } {
  const remaining = (work: Amount): Amount =>
    site === null || work === null ? null : Math.max(0, site - work);
  const standby = (work: Amount): Amount => season === 'summer' ? 0 : remaining(work);
  switch (id) {
    case 'main':
      return { work: pumping, idle: standby(pumping), mode: 'Опрессовка и цикл закачки' };
    case 'mixer':
    case 'bulk':
      return { work: cement, idle: standby(cement), mode: 'Затворение и подача цемента' };
    case 'blend-ca':
      return { work: cement, idle: remaining(cement), mode: 'Затворение цемента, в остальное время холостой ход' };
    case 'averaging':
      return { work: cement, idle: 0, mode: 'Осреднение при закачке цемента' };
    case 'skc':
    case 'manifold':
      return { work: 0, idle: site, mode: 'Холостой ход на объекте' };
    case 'reserve-ca':
      return { work: 0, idle: standby(0), mode: 'Ожидание на объекте' };
    case 'support-ca':
      return { work: 0, idle: standby(0), mode: 'Ожидание на объекте. При подключении ЦА укажите фактические часы работы' };
    default:
      return { work: null, idle: null, mode: 'Режим на объекте задаётся вручную' };
  }
}

export function calculateOperationEconomics(
  inputs: OperationEconomics, plan: Pick<LogisticsResult, 'scheme' | 'operationTiming' | 'equipment' | 'personnel'>,
) {
  const timing = plan.operationTiming;
  const siteHours = product(timing.siteMinutes, 1 / 60);
  const cementHours = product(timing.cementMinutes, 1 / 60);
  const pumpingHours = product(sum([timing.pumpingMinutes, timing.pressureTestMinutes]), 1 / 60);
  const travelHours = product(inputs.distance, 2 / inputs.travelSpeedKmh);
  const paidHours = sum([travelHours, siteHours]);
  const equipment = plan.equipment.filter(machine => machine.count > 0).map(machine => {
    const key = `${plan.scheme}:${machine.id}`;
    const config = inputs.machines[key] ?? defaultMachineCosts();
    const rates = config.rates[inputs.season];
    const distance = machine.vehicle ? product(inputs.distance, 2 * machine.count) : 0;
    const travel = machine.vehicle ? travelHours : 0;
    const automatic = machineSchedule(machine.id, inputs.season, siteHours, cementHours, pumpingHours);
    const work = config.workHours ?? automatic.work, idle = config.idleHours ?? automatic.idle;
    const roadLitres = product(distance, product(rates.road, .01));
    const workLitres = product(product(work, machine.count), rates.working);
    const idleLitres = product(product(idle, machine.count), rates.idle);
    const litres = sum([roadLitres, workLitres, idleLitres]);
    const machineHours = product(sum([travel, work, idle]), machine.count);
    const fuel = lineMoney(litres, inputs.fuel), service = lineMoney(machineHours, config.hourly);
    return { ...machine, key, config, distance, machineHours, roadLitres, workLitres, idleLitres, litres, automatic, work, idle,
      fuel, service, total: fuel && service ? sumMoney([fuel, service]) : null };
  });
  const personnel = plan.personnel.filter(person => person.count > 0).map(person => {
    const key = `${plan.scheme}:${person.id}`;
    const config = inputs.people[key] ?? defaultPersonCosts();
    const hours = product(config.hours ?? paidHours, person.count);
    const cost = lineMoney(hours, { amount: config.hourly, vat: 'none', vatRate: 0 });
    return { ...person, key, config, hours, cost };
  });
  const incomplete = equipment.filter(row => row.total === null || row.distance === null || row.litres === null || row.machineHours === null).length
    + personnel.filter(row => row.cost === null || row.hours === null).length;
  return { equipment, personnel, incomplete, travelHours, siteHours, cementHours, paidHours, total: sumMoney([
    ...equipment.flatMap(row => [row.fuel, row.service]), ...personnel.map(row => row.cost),
  ]), litres: sum(equipment.map(row => row.litres)), distance: sum(equipment.map(row => row.distance)) };
}

function catalogPrice(inputs: OperationEconomics, group: string, name: string, id?: string): Price | undefined {
  const prices = inputs.catalogPrices;
  const byName = (label: string) => prices[`${group}:name:${pricingLabel(label)}`];
  const exact = (id ? prices[`${group}:id:${id}`] : undefined) ?? byName(name);
  if (exact) return exact;
  if (group === 'equipment') {
    for (const [kind, label] of Object.entries(EQUIPMENT_LABELS)) {
      const prefix = label + ' / ';
      if (!name.startsWith(prefix)) continue;
      return byName(name.slice(prefix.length)) ?? prices[`equipment:id:equipment:${kind}`];
    }
  }
  if (group === 'cement') {
    const words = pricingLabel(name).split(/[^\p{L}\p{N}-]+/u);
    for (const [key, price] of Object.entries(prices)) {
      if (!key.startsWith('cement:name:')) continue;
      const cement = key.slice('cement:name:'.length).split(/[^\p{L}\p{N}-]+/u).filter(Boolean);
      if (words.some((_, i) => cement.every((word, j) => words[i + j] === word))) return price;
    }
  }
  return undefined;
}

export function calculateFullOperationCost(
  inputs: OperationEconomics, fleetCost: Money, materials: MaterialSummary, casingType?: CasingType,
) {
  const chemistry = [...materials.cementItems, ...materials.bufferItems].filter(item => item.unit === 'кг');
  const groups = {
    equipment: materials.equipmentItems,
    chemicals: chemistry,
    cement: materials.cementItems.filter(item => item.unit === 'т'),
  };
  const materialGroups = operationMaterialGroups.map(group => {
    const lines = new Map<string, { key: string; name: string; unit: string; amount: number; catalogName: string; id?: string }>();
    for (const item of groups[group.id]) {
      if (!Number.isFinite(item.amount) || item.amount <= 0) continue;
      const name = ('pricingName' in item && item.pricingName ? item.pricingName : item.name).trim();
      const manufacturer = 'manufacturer' in item ? item.manufacturer : undefined;
      const key = JSON.stringify([group.id, name, item.unit, manufacturer]);
      const line = lines.get(key);
      if (line) line.amount += item.amount;
      else lines.set(key, { key, catalogName: ('pricingCatalogName' in item && item.pricingCatalogName) || name,
        id: 'pricingId' in item ? item.pricingId : undefined, name: manufacturer ? `${name} · ${manufacturer}` : name, unit: item.unit, amount: item.amount });
    }
    return {
      ...group, lines: [...lines.values()].map(item => {
        const price = inputs.materialPrices[item.key] ?? catalogPrice(inputs, group.id, item.catalogName, item.id) ?? emptyPrice('gross');
        return { ...item, price, cost: lineMoney(item.amount, price) };
      }),
    };
  });
  const services = operationServices.map(item => {
    const config = inputs.services[item.id];
    const hours = config.hours ?? (casingType ? inputs.serviceHoursByCasing[item.id]?.[casingType] ?? null : null);
    return { ...item, config, hours, cost: lineMoney(hours, config.hourly) };
  });
  const costs = [...materialGroups.flatMap(group => group.lines.map(line => line.cost)), ...services.map(item => item.cost)];
  const direct = sumMoney([fleetCost, ...costs]);
  const overhead = roundMoney(direct.net * inputs.overheadPercent / 100);
  const total = sumMoney([direct, { net: overhead, vat: 0, gross: overhead }]);
  return { materialGroups, services, direct, overhead, total, incomplete: costs.filter(cost => cost === null).length };
}
