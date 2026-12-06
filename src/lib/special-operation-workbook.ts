import type { OperationCostExport } from "@/components/OperationEconomicsSection";
import type { Money } from "./operation-economics";
import { utils, writeFile } from 'xlsx';
import type { LogisticsResult } from './cement-logistics';
import type { SpecialOperationPlan } from './special-operation-planning';

export function buildSpecialOperationWorkbook(title: string, operation: SpecialOperationPlan, fleet: LogisticsResult, cost: OperationCostExport) {
  const book = utils.book_new();
  const add = (name: string, rows: (string | number)[][]) =>
    utils.book_append_sheet(book, utils.aoa_to_sheet(rows), name);
  add('Режим закачки', [
    ['Время модели, мин', 'Этап', 'Подача, л/с', 'Устье, МПа', 'Давление в интервале, МПа', operation.limitLabel, 'Закачано всего, м³'],
    ...operation.points.map(p => [p.time, p.stage, p.pumpRateLps, p.surfacePressure, p.intervalMPa, p.limitMPa, p.cumulativeM3]),
  ]);
  add('Порядок работ', [
    ['Этап', 'Начало, мин', 'Длительность, мин'],
    ...fleet.timeline.map(phase => [phase.step, phase.startMin, phase.durationMin]),
  ]);
  add('Расстановка', [
    ['Техника и бригада', 'Количество', 'Расчётное количество'],
    ...fleet.equipment.map(item => [item.name, item.count, item.recommendedCount]),
    ...fleet.personnel.map(item => [item.role, item.count, item.recommendedCount]),
  ]);
  const items = [...operation.materials.cementItems, ...operation.materials.bufferItems, ...operation.materials.equipmentItems];
  add('Материалы', [
    ['Материал / оснастка', 'Количество', 'Единица'],
    ...items.map(item => [item.name, item.amount, item.unit]),
    ['Запас воды на приготовление растворов', operation.materials.waterTotal, 'м³'],
  ]);
  add('Ограничения', [[title], ...[...operation.notes, ...fleet.notes].map(note => [note])]);
  const money = (value: Money | null) => value ? [value.net, value.vat, value.gross] : ['Не рассчитано', '', ''];
  add('Смета', [
    ['Статья', 'Без НДС, ₽', 'НДС, ₽', 'С НДС, ₽'],
    ...cost.fleet.equipment.map(row => [row.name, ...money(row.total)]),
    ...cost.fleet.personnel.map(row => [row.role, ...money(row.cost)]),
    ...cost.operation.materialGroups.flatMap(group => group.lines.map(row => [row.name, ...money(row.cost)])),
    ...cost.operation.services.map(row => [row.name, ...money(row.cost)]),
    ['Прямые затраты', ...money(cost.operation.direct)],
    ['Накладные', cost.operation.overhead, 0, cost.operation.overhead],
    [cost.incomplete ? 'Предварительный итог' : 'Итого', ...money(cost.operation.total)],
    ['Незаполненных позиций', cost.incomplete],
  ]);
  return book;
}

export function downloadSpecialOperationWorkbook(title: string, operation: SpecialOperationPlan, fleet: LogisticsResult, cost: OperationCostExport) {
  writeFile(buildSpecialOperationWorkbook(title, operation, fleet, cost), `${title} — расчёт.xlsx`);
}
