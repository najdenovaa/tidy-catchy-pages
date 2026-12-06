import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import LogisticsSection from './LogisticsSection';
import { DEFAULT_LOGISTICS, normalizeLogisticsSettings } from '@/lib/cement-logistics';
import type { SpecialOperationPlan } from '@/lib/special-operation-planning';
import { toast } from 'sonner';

export default function SpecialOperationPlanning({ title, scope, operation }: {
  title: string;
  scope: string;
  operation: SpecialOperationPlan | null;
}) {
  const storageKey = `deallsoft:special-operation-logistics:${scope}:v1`;
  const [settings, setSettings] = useState(() => {
    try { return normalizeLogisticsSettings(JSON.parse(localStorage.getItem(storageKey) ?? 'null')); }
    catch { return DEFAULT_LOGISTICS; }
  });
  const [opened, setOpened] = useState(false);
  const [exporting, setExporting] = useState(false);
  return (
    <details className="space-y-3 rounded-xl border border-border p-3" data-testid="special-operation-planning"
      onToggle={event => { if (event.currentTarget.open) setOpened(true); }}>
      <summary className="cursor-pointer rounded-sm text-sm font-semibold">Техника / Экономика</summary>
      {!operation ? <p className="text-sm text-muted-foreground">Для подбора техники и расчёта экономики нужен действующий расчёт закачки и заполненная рецептура.</p> : opened && (
        <>
          <Card className="space-y-2 p-4 text-xs text-muted-foreground">
            {operation.notes.map(note => <p key={note}>{note}</p>)}
          </Card>
          <LogisticsSection pressure={operation.pressure} materials={operation.materials} slurries={operation.slurries}
            schedule={operation.schedule} settings={settings} onSettingsChange={next => {
              setSettings(next);
              try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Settings still apply this session. */ }
            }}
            costActions={(fleet, cost) => <Button variant="outline" size="sm" disabled={exporting} onClick={async () => {
              setExporting(true);
              try {
                const { downloadSpecialOperationWorkbook } = await import('@/lib/special-operation-workbook');
                downloadSpecialOperationWorkbook(title, operation, fleet, cost);
              } catch {
                toast.error('Не удалось выгрузить расчёт в Excel');
              } finally {
                setExporting(false);
              }
            }}>Скачать расчёт и смету в Excel</Button>} />
        </>
      )}
    </details>
  );
}
