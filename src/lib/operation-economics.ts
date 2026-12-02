import type { FleetEquipment, FleetPersonnel } from './cement-logistics';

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
export interface OperationEconomics {
  season: Season;
  distance: Amount;
  roadHours: Amount;
  workHours: Amount;
  idleHours: Amount;
  paidHours: Amount;
  fuel: Price;
  machines: Record<string, MachineCosts>;
  people: Record<string, PersonCosts>;
}
export interface Money { net: number; vat: number; gross: number }

const defaultVatRate = 22;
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

export function readOperationEconomics(input: unknown): OperationEconomics {
  const x = record(input);
  return {
    season: x.season === 'winter' ? 'winter' : 'summer',
    distance: amount(x.distance), roadHours: amount(x.roadHours), workHours: amount(x.workHours),
    idleHours: amount(x.idleHours), paidHours: amount(x.paidHours), fuel: readPrice(x.fuel, 'gross'),
    machines: readRows(x.machines, row => {
      const m = record(row), rates = record(m.rates);
      return {
        rates: { summer: readRates(rates.summer), winter: readRates(rates.winter) },
        workHours: amount(m.workHours), idleHours: amount(m.idleHours), hourly: readPrice(m.hourly, 'none'),
      };
    }),
    people: readRows(x.people, row => {
      const p = record(row);
      return { hours: amount(p.hours), hourly: amount(p.hourly) };
    }),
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

export function calculateOperationEconomics(
  inputs: OperationEconomics, scheme: string, fleet: FleetEquipment[], crew: FleetPersonnel[],
) {
  const equipment = fleet.filter(machine => machine.count > 0).map(machine => {
    const key = `${scheme}:${machine.id}`;
    const config = inputs.machines[key] ?? defaultMachineCosts();
    const rates = config.rates[inputs.season];
    const distance = machine.vehicle ? product(inputs.distance, 2 * machine.count) : 0;
    const travel = machine.vehicle ? inputs.roadHours : 0;
    const work = config.workHours ?? inputs.workHours, idle = config.idleHours ?? inputs.idleHours;
    const roadLitres = product(distance, product(rates.road, .01));
    const workLitres = product(product(work, machine.count), rates.working);
    const idleLitres = product(product(idle, machine.count), rates.idle);
    const litres = sum([roadLitres, workLitres, idleLitres]);
    const machineHours = product(sum([travel, work, idle]), machine.count);
    const fuel = lineMoney(litres, inputs.fuel), service = lineMoney(machineHours, config.hourly);
    return { ...machine, key, config, distance, machineHours, roadLitres, workLitres, idleLitres, litres,
      fuel, service, total: fuel && service ? sumMoney([fuel, service]) : null };
  });
  const personnel = crew.filter(person => person.count > 0).map(person => {
    const key = `${scheme}:${person.id}`;
    const config = inputs.people[key] ?? defaultPersonCosts();
    const hours = product(config.hours ?? inputs.paidHours, person.count);
    const cost = lineMoney(hours, { amount: config.hourly, vat: 'none', vatRate: 0 });
    return { ...person, key, config, hours, cost };
  });
  const incomplete = equipment.filter(row => row.total === null || row.distance === null || row.litres === null || row.machineHours === null).length
    + personnel.filter(row => row.cost === null || row.hours === null).length;
  return { equipment, personnel, incomplete, total: sumMoney([
    ...equipment.flatMap(row => [row.fuel, row.service]), ...personnel.map(row => row.cost),
  ]), litres: sum(equipment.map(row => row.litres)), distance: sum(equipment.map(row => row.distance)) };
}
