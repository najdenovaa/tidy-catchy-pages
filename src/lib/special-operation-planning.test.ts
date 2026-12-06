import { describe, expect, it } from 'vitest';
import { utils } from 'xlsx';
import { bridgeOperation, rirOperation } from './special-operation-planning';
import { calculateBalancedPlug, type PlugInputs } from './cement-plug-calculations';
import { simulatePlugPressures } from './cement-plug-pressure-sim';
import { planLogistics } from './cement-logistics';
import { cementFleetConnections } from './cement-fleet-layout';
import { calculateRir, DEFAULT_RIR, type RirInputs } from './rir-calculations';
import { planRir } from './rir-autodesign';
import { marketOperationEconomics } from './operation-economics-defaults';
import { calculateFullOperationCost, calculateOperationEconomics } from './operation-economics';
import { buildSpecialOperationWorkbook } from './special-operation-workbook';

const bridge: PlugInputs = {
  well: { wellDepthMD: 3000, holeDiameter: 215.9, casingShoe: 2000, casingID: 150.4, pipeOD: 89, pipeID: 75.9, cavernCoeff: 1.2, trajectory: [] },
  plug: { topMD: 2600, bottomMD: 2650 },
  cement: { name: 'Проектный раствор', materialGrade: 'ПЦТ I-G', density: 1.85, rheology: { pv: 50, yp: 10 } },
  spacer: { name: 'Буфер', density: 1.1, rheology: { pv: 5, yp: 2 } },
  wellFluid: { name: 'Раствор', density: 1.2, rheology: { pv: 15, yp: 5 } },
  spacerVolumeAboveM3: .3, spacerVolumeBelowM3: 0, safetyMarginM: 30, thickeningTimeMin: 180, pullOutAbovePlugM: 50,
  washType: 'direct', washCycles: 2, tripSpeedMs: .3,
  pumpRateCementLs: 5, pumpRateSpacerLs: 5, pumpRateDisplacementLs: 8, pumpRateWashLs: 10,
};
const recipe = {
  slurryYield: .63, wcRatio: .44,
  additives: [{ name: 'Реагент цемента', percent: 2 }],
  spacerAdditives: [{ name: 'Реагент буфера', percent: 1 }],
  padAdditives: [{ name: 'Реагент пачки', percent: 3 }],
};

const openTubing: RirInputs = {
  ...DEFAULT_RIR, composition: 'microcement', compositionDensity: 1.55,
  tool: { ...DEFAULT_RIR.tool, kind: 'bradenhead' },
  spot: { initialShoeMD: 1870, liftedShoeMD: 1750, slurryBottomMD: 1870, slurryVolumeM3: 1, plannedSqueezeM3: .3, bopWorkingMPa: 21 },
};
const makeRir = (input: RirInputs) => {
  const result = calculateRir(input);
  const { sim, comp } = planRir(input, result);
  return rirOperation(input, result, sim, comp);
};

describe('Общие инструменты мостов и РИР', () => {
  it('передаёт в смету марку, массы и время работы насоса отдельно от подъёма', () => {
    const result = calculateBalancedPlug(bridge);
    const operation = bridgeOperation(bridge, result, simulatePlugPressures(bridge, result, .017), recipe)!;
    const fleet = planLogistics(operation.pressure, operation.materials, operation.slurries, undefined, operation.schedule);
    expect(operation.materials.cementItems[0]).toMatchObject({ name: 'ПЦТ I-G', amount: result.cementVolumeTotal / .63 });
    expect(operation.materials.bufferItems[0].amount).toBeCloseTo(3.3);
    expect(fleet.operationTiming.pumpingMinutes).toBeCloseTo(result.totalOperationTimeMin - result.tripTimeMin, 1);
    expect(fleet.operationTiming.siteMinutes).toBeCloseTo(result.totalOperationTimeMin + 180, 1);
    const inputs = { ...marketOperationEconomics, distance: 45 };
    const equipment = calculateOperationEconomics(inputs, fleet);
    const cost = calculateFullOperationCost(inputs, equipment.total, operation.materials);
    expect(equipment.travelHours).toBe(2);
    expect(cost.materialGroups.find(group => group.id === 'cement')?.lines[0].price.amount).toBe(13000);
    const workbook = buildSpecialOperationWorkbook('Мост', operation, fleet, { fleet: equipment, operation: cost, incomplete: cost.incomplete + equipment.incomplete });
    expect(workbook.SheetNames).toEqual(['Режим закачки', 'Порядок работ', 'Расстановка', 'Материалы', 'Ограничения', 'Смета']);
    expect(utils.sheet_to_json(workbook.Sheets['Смета'], { header: 1 })).toContainEqual(['Предварительный итог', cost.total.net, cost.total.vat, cost.total.gross]);
  });

  it('учитывает реагенты вязкой пачки отдельно и помечает неполное покрытие Q-P', () => {
    const input = { ...bridge, useViscousPad: true, spacerVolumeBelowM3: 1 };
    const result = calculateBalancedPlug(input);
    const operation = bridgeOperation(input, result, simulatePlugPressures(input, result, .017), recipe)!;
    expect(operation.materials.bufferItems.map(row => row.name)).toEqual(['Реагент буфера', 'Реагент пачки']);
    expect(operation.schedule.phases.some(row => row.step.includes('Спуск на кровлю'))).toBe(true);
    expect(planLogistics(operation.pressure, operation.materials, operation.slurries, undefined, operation.schedule).feasible).toBe(false);
  });

  it('различает пакерную и безпакерную комплектации, сохраняет выдержки и скрывает смету заблокированного расчёта', () => {
    const packer = makeRir(DEFAULT_RIR)!;
    const open = makeRir(openTubing)!;
    expect(packer.materials.equipmentItems).toHaveLength(1);
    expect(open.materials.equipmentItems).toHaveLength(0);
    expect(open.schedule.phases.map(phase => phase.step)).toEqual(expect.arrayContaining(['Подъём НКТ выше пачки', 'Закрытие и проверка ПВО']));
    expect(open.schedule.pumpingMinutes).toBeLessThan(open.schedule.phases.reduce((sum, stage) => sum + stage.durationMin, 0));
    expect(makeRir({ ...openTubing, spot: { ...openTubing.spot, liftedShoeMD: 1850 } })).toBeNull();
  });

  it('считает смолу и отвердитель по рецептуре, подбирает нагнетание готового состава', () => {
    const operation = makeRir({ ...DEFAULT_RIR, composition: 'resin' })!;
    const fleet = planLogistics(operation.pressure, operation.materials, operation.slurries, undefined, operation.schedule);
    expect(operation.materials.cementItems.some(row => row.name.includes('ЭД-20') && row.unit === 'кг')).toBe(true);
    expect(fleet.equipment.find(row => row.id === 'mixer')).toBeUndefined();
    expect(cementFleetConnections(fleet)).toContainEqual(expect.objectContaining({ from: 'ready-fluid', to: 'main' }));
  });
});
