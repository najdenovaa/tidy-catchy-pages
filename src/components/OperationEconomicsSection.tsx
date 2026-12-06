import { useState } from "react";
import { Card } from "@/components/ui/card";
import { marketOperationEconomics, migrateOperationEconomics } from "@/lib/operation-economics-defaults";
import type { MaterialSummary } from "@/lib/cementing-calculations";
import { CASING_TYPE_LABEL, type CasingType } from "@/lib/cement-norms";
import type { LogisticsResult } from "@/lib/cement-logistics";
import {
  calculateFullOperationCost, calculateOperationEconomics, readOperationEconomics,
  type Amount, type Money, type OperationEconomics, type Price, type Season, type VatMode,
} from "@/lib/operation-economics";

const storageKey = "deallsoft:operation-economics:v3";
const inputClass = "h-8 w-full rounded border border-border bg-background px-2 text-sm";
const currency = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB" });
const decimal = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
const valueText = (value: Amount, unit: string) => value === null ? "—" : `${decimal.format(value)} ${unit}`;
const automaticHours = (hours: Amount) => hours === null ? "Не задано" : `Авто · ${valueText(hours, "ч")}`;

function initialEconomics() {
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved !== null) return readOperationEconomics(JSON.parse(saved));
    const previous = localStorage.getItem("deallsoft:operation-economics:v2");
    if (previous !== null) return migrateOperationEconomics(JSON.parse(previous));
    return migrateOperationEconomics(JSON.parse(localStorage.getItem("deallsoft:operation-economics:v1") ?? "null"), true);
  } catch {
    return marketOperationEconomics;
  }
}

function NumberField({ label, value, onChange, placeholder }: {
  label: string; value: Amount; onChange: (value: Amount) => void; placeholder?: string;
}) {
  return (
    <label className="block space-y-1 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <input className={inputClass} type="number" step="any" min={0} value={value ?? ""}
        placeholder={placeholder ?? "Не задано"} onChange={event => {
          const number = event.target.valueAsNumber;
          if (!Number.isFinite(number)) onChange(null);
          else if (number >= 0) onChange(number);
        }} />
    </label>
  );
}

function PriceFields({ label, price, onChange }: { label: string; price: Price; onChange: (value: Price) => void }) {
  return (
    <fieldset className="grid gap-2 sm:grid-cols-3">
      <legend className="mb-1 text-xs font-medium">{label}</legend>
      <NumberField label="Ставка, ₽" value={price.amount} onChange={amount => onChange({ ...price, amount })} />
      <label className="block space-y-1 text-xs">
        <span className="text-muted-foreground">Как введена ставка</span>
        <select className={inputClass} value={price.vat} onChange={event => onChange({ ...price, vat: event.target.value as VatMode })}>
          <option value="gross">С НДС</option><option value="net">Без НДС, начислить</option><option value="none">Не облагается НДС</option>
        </select>
      </label>
      {price.vat !== "none" && <NumberField label="Ставка НДС, %" value={price.vatRate}
        onChange={vatRate => { if (vatRate !== null && vatRate <= 100) onChange({ ...price, vatRate }); }} />}
    </fieldset>
  );
}

const moneyText = (value: Money | null) =>
  value ? `${currency.format(value.net)} без НДС · ${currency.format(value.gross)} с НДС` : "Не рассчитано";

export interface OperationCostExport {
  fleet: ReturnType<typeof calculateOperationEconomics>;
  operation: ReturnType<typeof calculateFullOperationCost>;
  incomplete: number;
}

export default function OperationEconomicsSection({ plan, materials, casingType, actions }: { plan: LogisticsResult; materials: MaterialSummary; casingType?: CasingType; actions?: (cost: OperationCostExport) => React.ReactNode }) {
  const [inputs, setInputs] = useState(initialEconomics);
  const [memoryOnly, setMemoryOnly] = useState(false);
  const [importStatus, setImportStatus] = useState("");
  const [importing, setImporting] = useState(false);
  const update = (patch: Partial<OperationEconomics>) => {
    const next = { ...inputs, ...patch };
    setInputs(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      setMemoryOnly(false);
    } catch { setMemoryOnly(true); }
  };
  const importRates = async (file: File) => {
    setImporting(true);
    setImportStatus("");
    try {
      if (file.size > 2_000_000) throw new Error("Справочник должен быть меньше 2 МБ.");
      const { importOperationRates } = await import("@/lib/operation-economics-import");
      const imported = importOperationRates(await file.arrayBuffer(), inputs);
      update({ ...imported.inputs, catalogPrices: {
        ...marketOperationEconomics.catalogPrices, ...imported.inputs.catalogPrices,
      } });
      setImportStatus(`Загружено строк со ставками и нормами: ${imported.loaded}.`);
    } catch (error) {
      setImportStatus(error instanceof Error ? error.message : "Не удалось открыть справочник.");
    } finally {
      setImporting(false);
    }
  };
  const total = calculateOperationEconomics(inputs, plan);
  const operation = calculateFullOperationCost(inputs, total.total, materials, casingType);
  const incomplete = total.incomplete + operation.incomplete;
  const { season } = inputs;
  const seasonName = season === "winter" ? "Зима" : "Лето";

  return (
    <Card className="space-y-4 p-4" aria-labelledby="operation-economics-title">
      <details>
        <summary id="operation-economics-title" className="cursor-pointer rounded-sm text-base font-semibold focus-visible:outline focus-visible:outline-2">
          Экономика
        </summary>
        <div className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-xs">
            <p className="text-muted-foreground">Среднерыночные ставки уже подставлены. Их можно изменить для своей сметы.</p>
            <button type="button" className="rounded border px-2 py-1 font-medium" disabled={importing}
              onClick={() => {
                update({ ...marketOperationEconomics, distance: inputs.distance, season: inputs.season });
                setImportStatus("Восстановлены среднерыночные ставки и нормы.");
              }}>
              Вернуть среднерыночные ставки
            </button>
          </div>
          <div className="space-y-1 rounded-md border p-3 text-xs">
            <label className="block font-medium" htmlFor="operation-rate-import">Загрузить справочник цен и норм Excel</label>
            <input id="operation-rate-import" type="file" accept=".xlsx" disabled={importing}
              className="block max-w-full" onChange={event => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void importRates(file);
              }} />
            <p className="text-muted-foreground">Поля Excel обновляют расценки и нормы в этом браузере. Введённые вручную цены материалов сохраняются.</p>
            {importStatus && <p role="status">{importStatus}</p>}
          </div>
          <section aria-label="Затраты по технике" className="space-y-3">
            <h3 className="text-sm font-semibold">Техника и топливо</h3>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <label className="block space-y-1 text-xs">
                <span className="text-muted-foreground">Сезон операции</span>
                <select className={inputClass} value={season} onChange={event => update({ season: event.target.value as Season })}>
                  <option value="summer">Лето</option><option value="winter">Зима</option>
                </select>
              </label>
              <NumberField label="Плечо в одну сторону, км" value={inputs.distance} onChange={distance => update({ distance })} />
              <div className="self-end rounded bg-muted/50 px-2 py-1 text-xs tabular-nums">
                <div className="text-muted-foreground">Путь туда и обратно при {inputs.travelSpeedKmh} км/ч</div>
                <output aria-label="Время в пути туда и обратно">{valueText(total.travelHours, "ч")}</output>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              На объекте {valueText(total.siteHours, "ч")} по графику работ выше, из них закачка цемента {valueText(total.cementHours, "ч")}.
              Часы можно уточнить по машине или сотруднику. Очистите ручное значение для возврата к расчётному.
            </p>
            <PriceFields label="Топливо, ₽/л" price={inputs.fuel} onChange={fuel => update({ fuel })} />

            <p className="text-xs text-muted-foreground">
              {seasonName} · Пробег парка {valueText(total.distance, "км")} · Топливо {valueText(total.litres, "л")}
            </p>

            {total.equipment.map(row => {
              const { config } = row;
              const rates = config.rates[season];
              const change = (patch: Partial<typeof config>) =>
                update({ machines: { ...inputs.machines, [row.key]: { ...config, ...patch } } });
              return (
                <details key={row.key} className="rounded-md border border-border p-3">
                  <summary className="cursor-pointer text-sm">
                    <span className="font-medium">{row.name} · {row.count} шт.</span>
                    <span className="ml-2 text-xs text-muted-foreground">{moneyText(row.total)}</span>
                    <span className="block text-xs text-muted-foreground">
                      Работа {valueText(row.work, "ч")} · Холостой ход {valueText(row.idle, "ч")} на машину
                    </span>
                  </summary>
                  <div className="mt-3 space-y-3">
                    <fieldset className="grid gap-2 sm:grid-cols-3">
                      <legend className="mb-1 text-xs font-medium">Нормы топлива · {seasonName}</legend>
                      {row.vehicle && <NumberField label="В пути, л/100 км" value={rates.road} onChange={road =>
                        change({ rates: { ...config.rates, [season]: { ...rates, road } } })} />}
                      <NumberField label="При работе, л/ч" value={rates.working} onChange={working =>
                        change({ rates: { ...config.rates, [season]: { ...rates, working } } })} />
                      <NumberField label="На холостом ходу, л/ч" value={rates.idle} onChange={idle =>
                        change({ rates: { ...config.rates, [season]: { ...rates, idle } } })} />
                    </fieldset>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <NumberField label="Работа, ч на эту машину" value={config.workHours} onChange={workHours => change({ workHours })}
                        placeholder={automaticHours(row.automatic.work)} />
                      <NumberField label="Холостой ход, ч на эту машину" value={config.idleHours} onChange={idleHours => change({ idleHours })}
                        placeholder={automaticHours(row.automatic.idle)} />
                    </div>
                    <p className="text-xs text-muted-foreground">{row.automatic.mode}. Машино-часы включают путь, работу и холостой ход.</p>
                    <PriceFields label="Себестоимость машино-часа без топлива и экипажа, ₽/ч"
                      price={config.hourly} onChange={hourly => change({ hourly })} />
                    <div className="space-y-1 text-xs text-muted-foreground">
                      <p>Пробег {valueText(row.distance, "км")} · Машино-часы {valueText(row.machineHours, "ч")}</p>
                      <p>Топливо в пути {valueText(row.roadLitres, "л")} · В работе {valueText(row.workLitres, "л")} · На холостом ходу {valueText(row.idleLitres, "л")}</p>
                      <p>Стоимость топлива — {moneyText(row.fuel)}</p>
                      <p>Стоимость машино-часов — {moneyText(row.service)}</p>
                    </div>
                  </div>
                </details>
              );
            })}
          </section>

          <section aria-label="Затраты на персонал" className="space-y-2">
            <h4 className="text-sm font-semibold">Затраты на персонал</h4>
            <p className="text-xs text-muted-foreground">По графику на человека {valueText(total.paidHours, "ч")} с учётом дороги. Введите полную часовую стоимость для работодателя, если учитываете в ней начисления. На оплату труда НДС не начисляется.</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {total.personnel.map(row => {
                const change = (patch: Partial<typeof row.config>) =>
                  update({ people: { ...inputs.people, [row.key]: { ...row.config, ...patch } } });
                return (
                  <fieldset key={row.key} className="rounded-md border border-border p-2">
                    <legend className="px-1 text-xs font-medium">{row.role} · {row.count} чел.</legend>
                    <div className="grid grid-cols-2 gap-2">
                      <NumberField label="Ставка, ₽/чел.-ч" value={row.config.hourly} onChange={hourly => change({ hourly })} />
                      <NumberField label="Часы на человека" value={row.config.hours} onChange={hours => change({ hours })}
                        placeholder={automaticHours(total.paidHours)} />
                    </div>
                    <p className="mt-2 text-xs text-muted-foreground">
                      {valueText(row.hours, "чел.-ч")} · {row.cost ? currency.format(row.cost.gross) : "Не рассчитано"}
                    </p>
                  </fieldset>
                );
              })}
            </div>
          </section>

          <section aria-labelledby="economics-materials" className="space-y-3 border-t pt-4">
            <h3 id="economics-materials" className="text-sm font-semibold">Материалы</h3>
            <p className="text-xs text-muted-foreground">
              Количество из ведомости материалов. Укажите цену за единицу. Если химия уже входит в цену готовой смеси, поставьте 0 для включённых реагентов.
            </p>
            {operation.materialGroups.map(group => (
              <section aria-label={group.name} key={group.id} className="space-y-2">
                <h4 className="text-sm font-medium">{group.name}</h4>
                {group.lines.length === 0 && <p className="text-xs text-muted-foreground">В ведомости нет позиций.</p>}
                {group.lines.map(row => (
                  <div key={row.key} className="space-y-2 rounded-md border p-3">
                    <div className="flex flex-wrap justify-between gap-2 text-sm">
                      <span>{row.name} · <strong>{valueText(row.amount, row.unit)}</strong></span>
                      <span className="text-xs text-muted-foreground">{moneyText(row.cost)}</span>
                    </div>
                    <PriceFields label={`Цена за ${row.unit}, ₽ · ${row.name}`} price={row.price} onChange={price =>
                      update({ materialPrices: { ...inputs.materialPrices, [row.key]: price } })} />
                  </div>
                ))}
              </section>
            ))}
          </section>

          <section aria-labelledby="economics-extra" className="space-y-3 border-t pt-4">
            <h3 id="economics-extra" className="text-sm font-semibold">Дополнительные затраты</h3>
            {casingType && Object.keys(inputs.serviceHoursByCasing.laboratory ?? {}).length > 0 &&
              <p className="text-xs text-muted-foreground">Часы по справочнику для типа колонны «{CASING_TYPE_LABEL[casingType]}».</p>}
            {operation.services.map(({ id, name, config, hours: calculatedHours, cost }) => (
              <fieldset key={id} className="space-y-2 rounded-md border p-3">
                <legend className="px-1 text-sm font-medium">{name}</legend>
                <div className="grid items-end gap-3 sm:grid-cols-[minmax(7rem,1fr)_3fr]">
                  <NumberField label="Часы работы" value={config.hours} placeholder={automaticHours(calculatedHours)} onChange={hours =>
                    update({ services: { ...inputs.services, [id]: { ...config, hours } } })} />
                  <PriceFields label="Стоимость часа, ₽/ч" price={config.hourly} onChange={hourly =>
                    update({ services: { ...inputs.services, [id]: { ...config, hourly } } })} />
                </div>
                <p className="text-xs text-muted-foreground">{moneyText(cost)}</p>
              </fieldset>
            ))}
          </section>

          <section aria-labelledby="economics-total" className="space-y-3 border-t pt-4">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <p className="text-sm">Прямые затраты · {moneyText(operation.direct)}</p>
                <p className="mt-1 text-sm">Накладные · {currency.format(operation.overhead)}</p>
              </div>
              <NumberField label="Накладные, % от прямых затрат без НДС" value={inputs.overheadPercent}
                onChange={overheadPercent => { if (overheadPercent !== null) update({ overheadPercent }); }} />
            </div>
            <h3 id="economics-total" className="font-semibold">Итого себестоимость операции</h3>
            <div className="grid gap-2 sm:grid-cols-3" aria-labelledby="economics-total">
              {([
                ["Затраты без НДС", operation.total.net], ["НДС", operation.total.vat], ["Затраты с НДС", operation.total.gross],
              ] as const).map(([label, amount]) => (
                <div className="rounded-md border bg-muted/40 p-3" key={label}>
                  <div className="text-xs text-muted-foreground">{label}</div>
                  <div className="mt-1 font-semibold tabular-nums">{currency.format(amount)}</div>
                </div>
              ))}
            </div>
            {incomplete > 0 && (
              <p role="status" className="text-xs text-amber-700 dark:text-amber-400">
                Промежуточный итог по заполненным данным. Требуют заполнения позиций: {incomplete}.
              </p>
            )}
            {actions?.({ fleet: total, operation, incomplete })}
          </section>
          <p className="text-xs text-muted-foreground">
            {memoryOnly ? "Браузер не смог сохранить ставки после закрытия страницы." : "Расценки и параметры сохраняются в этом браузере."}
          </p>
        </div>
      </details>
    </Card>
  );
}
