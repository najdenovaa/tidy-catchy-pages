import type { DisplacementReportSettings } from './cementing-report-data';
export type ReportScope='cementing'|'centralization'|'running';
const CEMENTING=[
 ['turbulatorFlow','Турбулизаторы: поток, закрутка и потери'],
 ['turbulator3D','3D турбулизатора и линии потока'],
 ['centralizer3D','3D: центратор в стволе'],['centralizerSection','Поперечные сечения центраторов'],
 ['bladeProfile','Продольные профили прогиба планок'],['standoff','Профиль Standoff'],
 ['axialHistory','Удлинение и нагрузки колонны во время цементажа'],
 ['sheathHistory','Напряжения цементного камня при освоении'],
 ['thermal','Температура: циркуляция, жидкости по глубине и порции до конца ОЗЦ'],
 ['fluidLab','Совместимость смесей и вымываемость: протоколы, кривые и числа'],
 ['foam','Пеноцементирование: графики, параметры и результаты'],
 ['selectedDepth','Давление и ЭЦП на выбранной глубине'],['stopStorage','Сжатие после посадки: расчёт и график'],['rheology','Реология: модели, замеры и графики'],['inputs','Исходные данные'],['hydraulics','Расчёт объёмов и гидравлики'],['schedule','Программа закачки'],['materials','Ведомость: цементы, химия, оснастка'],['lab','Рецептура и лабораторные требования'],['norms','Проверки ограничений'],['logistics','Техника, люди и график работ'],['risks','Вероятностная оценка риска'],['pressureTable','Таблица плана продавки'],['chartData','Карта графиков и контрольная числовая выборка'],['woc','ОЗЦ'],
 ['combined','Совмещённый график цементирования'],['pressures','Давления во времени'],['rate','Расход закачки и выход на устье'],['ecdTime','ЭЦП во времени: забой и башмак'],['depthPressure','Огибающие давления по глубине'],['depthEcd','ЭЦП по глубине'],['volumePressure','Объём и давление'],['safeRate','План продавки: давления и безопасный расход'],['flowRegime','Рейнольдс и режим потока'],['annularFill','Состав затрубного пространства'],['construction','Конструкция и интервалы цемента'],['trajectory','Объёмная проекция траектории'],['basket','Корзины после Стоп'],['fleetLayout','Схема расстановки техники'],['displacementPlacement','Конечное размещение жидкостей: общая 3D-скважина'],['displacementSection','Сечение трубы и затрубья: 3D, сверху и таблица'],['pipeHistory','Трубный перенос: доли и баланс'],['displacementHistory','Доли жидкостей на выбранной глубине во времени'],['displacementSummary','Таблицы и показатели замещения'],['displacement3D','3D-кадры замещения'],['displacementMap','Карты состава замещения'],['relatedModules','Дополнительные расчёты цементажа'],
] as const;
const CENTRALIZATION=[['turbulatorFlow','Турбулизаторы: поток, закрутка и потери'],['turbulator3D','3D турбулизатора и линии потока'],['chartData','Карта графиков и числовые выгрузки'],['inputs','Данные колонны и траектории'],['materials','Наименования и количество центраторов'],['placement','Потрубная расстановка'],['standoff','Профиль Standoff'],['loads','Нагрузки и прогибы'],['clearance','Расчётные зазоры и сжатие планок'],['centralizer3D','3D: центратор в стволе'],['centralizerSection','Поперечные сечения рессор'],['bladeProfile','Продольные профили прогиба планок'],['trajectory','Объёмная проекция траектории']] as const;
const RUNNING=[['chartData','Карта графиков и числовые выгрузки'],['inputs','Данные колонны и параметры спуска'],['materials','Наименования и количество оснастки'],['runningLoads','Нагрузки, ограничения и контроль дохождения'],['broom','Веник по глубине башмака'],['forceProfile','Профиль осевых сил по колонне'],['torque','Сухой момент вращения по глубине спуска'],['measurements','Фактические замеры и подбор трения'],['trajectory','Объёмная проекция траектории']] as const;
export const REPORT_ITEMS:Record<ReportScope,readonly (readonly [ReportItem,string])[]>={cementing:CEMENTING,centralization:CENTRALIZATION,running:RUNNING};
export type ReportItem=typeof CEMENTING[number][0]|typeof CENTRALIZATION[number][0]|typeof RUNNING[number][0];
export type ReportSelection=Partial<Record<ReportItem,boolean>>;
export const REPORT_SCOPE_TITLES:Record<ReportScope,string>={cementing:'Программа цементирования',centralization:'Расчёт центрирования',running:'Расчёт дохождения колонны'};
export const reportIncludes=(selection:ReportSelection|undefined,item:ReportItem)=>Object.values(REPORT_ITEMS).some(items=>items.some(([key])=>key===item))&&selection?.[item]!==false;
export const defaultReportSelection=(scope:ReportScope):ReportSelection=>Object.fromEntries(REPORT_ITEMS[scope].map(([key])=>[key,true]));
export function reportFigureItem(title:string):ReportItem|undefined {
 if(/веник/i.test(title))return'broom';if(/^Профиль осевых/.test(title))return'forceProfile';if(/^Момент при спуске/.test(title))return'torque';
 if(/^Центратор на/.test(title))return'centralizer3D';if(/^Сечение через/.test(title))return'centralizerSection';if(/^Продольный профиль/.test(title))return'bladeProfile';if(/^Профиль Standoff/.test(title))return'standoff';
 if(/^Замещение: 3D/.test(title))return'displacement3D';if(/^Карта состава/.test(title))return'displacementMap';
 if(/^Траектория/.test(title))return'trajectory';if(/^Конструкция/.test(title))return'construction';if(/^Корзина:/.test(title))return'basket';if(/^Схема расстановки/.test(title))return'fleetLayout';
 return undefined;
}
export function allowedReportFigure(scope:ReportScope,selection:ReportSelection|undefined,figure:{title:string;reportItem?:ReportItem}):boolean {
 const key=figure.reportItem??reportFigureItem(figure.title);return !!key&&REPORT_ITEMS[scope].some(([item])=>item===key)&&reportIncludes(selection,key);
}

const GRAPHICS=new Set<ReportItem>(['turbulator3D','axialHistory','sheathHistory','thermal','fluidLab','combined','pressures','rate','ecdTime','depthPressure','depthEcd','volumePressure','safeRate','flowRegime','annularFill','construction','trajectory','basket','fleetLayout','displacement3D','displacementMap','displacementPlacement','displacementSection','pipeHistory','displacementHistory','standoff','centralizer3D','centralizerSection','bladeProfile','broom','forceProfile','torque']);
export function missingReportFigures(scope:ReportScope,selection:ReportSelection|undefined,figures:{title:string;reportItem?:ReportItem}[], unavailable:ReadonlySet<ReportItem>=new Set()):string[]{
 const found=new Set(figures.map(f=>f.reportItem??reportFigureItem(f.title)));
 return REPORT_ITEMS[scope].filter(([key])=>GRAPHICS.has(key)&&reportIncludes(selection,key)&&!found.has(key)&&!unavailable.has(key)).map(([,label])=>label+': нет актуальных данных для изображения.');
}

export function requiresDisplacementReport(selection:ReportSelection){return (['fluidLab','displacementPlacement','displacementSection','pipeHistory','displacementHistory','displacementSummary','displacement3D','displacementMap'] as ReportItem[]).some(item=>reportIncludes(selection,item));}

export function displacementSettingsForReport(settings:DisplacementReportSettings,selection:ReportSelection):DisplacementReportSettings{
 const requested=(items:ReportItem[])=>items.some(item=>reportIncludes(selection,item));
 return {...settings,
  pipeEnabled:requested(['pipeHistory','displacementPlacement','displacementSection'])||settings.pipeEnabled,
  annulusEnabled:requested(['displacementPlacement','displacementSection','displacementHistory','displacement3D','displacementMap'])||settings.annulusEnabled,
 };
}
