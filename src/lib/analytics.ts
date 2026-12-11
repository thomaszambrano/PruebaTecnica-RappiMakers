/**
 * Capa analítica determinista.
 *
 * Es la pieza central del proyecto. El dashboard la usa para pintar y el chatbot la
 * expone como herramientas al LLM: una sola fuente de verdad, así que el gráfico y el
 * chat no pueden contradecirse nunca.
 *
 * Reglas que cumple todo lo que vive acá:
 *   - Sin efectos secundarios, sin `Date.now()`, sin red.
 *   - Mismo input -> mismo output, siempre.
 *
 * Eso es lo que hace auditables las respuestas del chatbot: cada número que el modelo
 * dice en prosa salió de una de estas funciones, no de su imaginación.
 */
import raw from "@/data/dataset.json";
import { dateKey, dayRange, hourOf, slotOfDay, toLocal, weekdayIndex } from "./time";
import { indexBaseline, shapeSeries, type BaselineSlot, type SeriesPoint } from "./series";
import {
  filterAndRank,
  type Anomaly,
  type AnomalyType,
  type Severity,
  type SortBy,
} from "./anomalies";

export { dateKey, dayRange, hourOf, slotOfDay } from "./time";
export type { SeriesPoint } from "./series";
export type { Anomaly, AnomalyType, Severity, SortBy } from "./anomalies";
export { filterAndRank, impactScore, COMPARATORS } from "./anomalies";

// ---------------------------------------------------------------------------
// Tipos del dataset
// ---------------------------------------------------------------------------

export interface DatasetMeta {
  metric: string;
  source: string;
  generatedAt: string;
  timezone: string;
  filesIngested: number;
  rawValuesSeen: number;
  uniqueRawPoints: number;
  duplicatesIdentical: number;
  duplicatesConflicting: number;
  sourceResolutionSeconds: number;
  servedResolutionSeconds: number;
  points: number;
  from: number;
  to: number;
}

export interface DatasetStats {
  peak: number;
  peakAt: number;
  median: number;
  mean: number;
  min: number;
  p95: number;
  totalStoreHoursMillions: number;
}

export type { BaselineSlot } from "./series";

export interface Gap {
  from: number;
  to: number;
  minutes: number;
}

export interface DailySummary {
  date: string;
  weekday: string;
  isWeekend: boolean;
  samples: number;
  coveragePct: number;
  peak: number;
  peakAt: number;
  median: number;
  min: number;
  max: number;
  storeHoursMillions: number;
}

export interface HourlyProfile {
  hour: number;
  median: number;
  p25: number;
  p75: number;
  samples: number;
}

interface Dataset {
  meta: DatasetMeta;
  stats: DatasetStats;
  series: [number, number][];
  gaps: Gap[];
  baseline: BaselineSlot[];
  anomalies: Anomaly[];
  daily: DailySummary[];
  hourlyProfile: HourlyProfile[];
}

/**
 * El JSON importado llega con tipos laxos (`number[][]`, strings en vez de uniones).
 * Se afirma el tipo una sola vez, acá, en vez de castear en cada uso.
 */
const dataset = raw as unknown as Dataset;

const BASELINE_BY_SLOT = indexBaseline(dataset.baseline);

// ---------------------------------------------------------------------------
// Referencias de fecha en lenguaje natural
// ---------------------------------------------------------------------------

const WEEKDAY_ALIASES: Record<string, number> = {
  domingo: 0, lunes: 1, martes: 2, miercoles: 3, miércoles: 3,
  jueves: 4, viernes: 5, sabado: 6, sábado: 6,
};

/**
 * Resuelve una referencia de día en lenguaje natural a una fecha del dataset.
 * Acepta "2026-02-10", "10", "martes" o "martes 10".
 *
 * Es el puente entre cómo habla el usuario ("¿qué pasó el martes 10?") y cómo se
 * indexa la serie. Vive en la capa analítica y no en el prompt del modelo a propósito:
 * si el LLM tuviera que convertir "el martes" a un epoch, sería un número más que
 * podría equivocar. Así solo pasa la cadena tal cual la dijo el usuario.
 *
 * Si un nombre de día aparece dos veces en el periodo (hay dos lunes), devuelve la
 * coincidencia más reciente: es la convención menos sorprendente.
 */
export function resolveDate(input: string): string | null {
  const text = input.trim().toLowerCase();

  const iso = text.match(/\d{4}-\d{2}-\d{2}/);
  if (iso && dataset.daily.some((d) => d.date === iso[0])) return iso[0];

  const dayNumber = text.match(/\b([1-9]|1[01])\b/);
  const weekdayWord = Object.keys(WEEKDAY_ALIASES).find((w) => text.includes(w));

  /**
   * Sin ninguna señal de fecha no hay fecha, y punto.
   *
   * La primera versión no tenía esta guarda y caía al "día más reciente" cuando no
   * reconocía nada: `resolveDate("Medellín")` devolvía 2026-02-11. En el chatbot eso
   * es el peor error posible — una pregunta imposible de responder habría recibido
   * estadísticas reales de un día arbitrario, con toda la apariencia de ser correctas.
   * Fallar con `null` deja que la capa de arriba diga "no puedo responder eso".
   */
  if (!weekdayWord && !dayNumber) return null;

  let candidates = dataset.daily;
  if (weekdayWord !== undefined) {
    const target = WEEKDAY_ALIASES[weekdayWord];
    candidates = candidates.filter((d) => weekdayIndex(dayRange(d.date)!.from) === target);
  }
  if (dayNumber) {
    const n = Number(dayNumber[1]);
    const byNumber = candidates.filter((d) => Number(d.date.slice(8)) === n);
    if (byNumber.length > 0) candidates = byNumber;
  }

  if (candidates.length === 0) return null;
  return candidates[candidates.length - 1].date;
}

// ---------------------------------------------------------------------------
// Estadística auxiliar
// ---------------------------------------------------------------------------

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// ---------------------------------------------------------------------------
// 1. Panorama general
// ---------------------------------------------------------------------------

export interface Overview {
  metric: string;
  timezone: string;
  from: number;
  to: number;
  fromDate: string;
  toDate: string;
  daysCovered: number;
  /** Porcentaje del rango con dato real. El 25 % restante son huecos de export, no caídas. */
  coveragePct: number;
  peak: number;
  peakAt: number;
  median: number;
  p95: number;
  totalStoreHoursMillions: number;
  anomalyCount: number;
  criticalCount: number;
  gapCount: number;
  gapHours: number;
  /** Trazabilidad del pipeline: se muestra en la UI para que el dato sea auditable. */
  ingestion: {
    filesIngested: number;
    uniqueRawPoints: number;
    duplicatesIdentical: number;
    duplicatesConflicting: number;
    sourceResolutionSeconds: number;
    servedResolutionSeconds: number;
    servedPoints: number;
  };
}

export function getOverview(): Overview {
  const { meta, stats, anomalies, gaps, daily } = dataset;
  const spanMinutes = (meta.to - meta.from) / 60;
  const gapMinutes = gaps.reduce((acc, g) => acc + g.minutes, 0);

  return {
    metric: meta.metric,
    timezone: meta.timezone,
    from: meta.from,
    to: meta.to,
    fromDate: dateKey(meta.from),
    toDate: dateKey(meta.to),
    daysCovered: daily.length,
    coveragePct: Number((((spanMinutes - gapMinutes) / spanMinutes) * 100).toFixed(1)),
    peak: stats.peak,
    peakAt: stats.peakAt,
    median: stats.median,
    p95: stats.p95,
    totalStoreHoursMillions: stats.totalStoreHoursMillions,
    anomalyCount: anomalies.length,
    criticalCount: anomalies.filter((a) => a.severity === "critical").length,
    gapCount: gaps.length,
    gapHours: Number((gapMinutes / 60).toFixed(1)),
    ingestion: {
      filesIngested: meta.filesIngested,
      uniqueRawPoints: meta.uniqueRawPoints,
      duplicatesIdentical: meta.duplicatesIdentical,
      duplicatesConflicting: meta.duplicatesConflicting,
      sourceResolutionSeconds: meta.sourceResolutionSeconds,
      servedResolutionSeconds: meta.servedResolutionSeconds,
      servedPoints: meta.points,
    },
  };
}

// ---------------------------------------------------------------------------
// 2. Serie temporal
// ---------------------------------------------------------------------------

export interface SeriesResult {
  points: SeriesPoint[];
  from: number;
  to: number;
  /** Minutos que representa cada punto después del agrupamiento. */
  resolutionMin: number;
  gaps: Gap[];
}

/**
 * Serie lista para graficar dentro de un rango. El modelado vive en `shapeSeries`
 * (src/lib/series.ts) porque el cliente usa exactamente la misma función al mover el
 * filtro: una sola implementación, cero deriva entre el gráfico y el chatbot.
 */
export function getSeries(
  params: { from?: number; to?: number; maxPoints?: number } = {}
): SeriesResult {
  const from = params.from ?? dataset.meta.from;
  const to = params.to ?? dataset.meta.to;
  const shaped = shapeSeries(dataset.series, BASELINE_BY_SLOT, { ...params, from, to });

  return {
    points: shaped.points,
    from,
    to,
    resolutionMin: shaped.resolutionMin,
    gaps: dataset.gaps.filter((g) => g.to >= from && g.from <= to),
  };
}

// ---------------------------------------------------------------------------
// 3. Resumen por día
// ---------------------------------------------------------------------------

export function getDailySummary(params: { date?: string } = {}): DailySummary[] {
  if (!params.date) return dataset.daily;
  const resolved = resolveDate(params.date);
  return dataset.daily.filter((d) => d.date === resolved);
}

// ---------------------------------------------------------------------------
// 4. Perfil horario
// ---------------------------------------------------------------------------

export function getHourlyProfile(): HourlyProfile[] {
  return dataset.hourlyProfile;
}

// ---------------------------------------------------------------------------
// 5. Incidentes
// ---------------------------------------------------------------------------

export interface AnomalyQuery {
  from?: number;
  to?: number;
  date?: string;
  minSeverity?: Severity;
  type?: AnomalyType;
  limit?: number;
  /**
   * `severity` (por defecto): la caída más profunda primero. Es la lectura intuitiva
   * de "el peor incidente".
   * `impact`: magnitud × duración. Responde una pregunta distinta — "¿cuál costó más?".
   */
  sortBy?: SortBy;
}

/**
 * Incidentes filtrados y rankeados.
 *
 * El orden importa para el chatbot: cuando alguien pregunta "¿cuál fue el peor?", la
 * respuesta tiene que ser el primer elemento de la lista. Si llegaran en orden
 * cronológico, el modelo tendría que elegir, y elegir es justo lo que no queremos que
 * haga con números.
 *
 * Y "el peor" es genuinamente ambiguo en estos datos, así que se expone en vez de
 * esconderse: el martes 10 es la caída **más profunda** (−69 % en 70 min), pero el
 * lunes 2 acumula **más impacto** (−28 % sostenido 229 min, más cuatro tramos del
 * mismo día). Son dos respuestas correctas a dos preguntas distintas.
 *
 * El ranking vive en anomalies.ts, que también usa la tabla del dashboard: el chat y
 * la tabla no pueden mostrar un "peor incidente" distinto.
 */
export function findAnomalies(query: AnomalyQuery = {}): Anomaly[] {
  let { from, to } = query;

  if (query.date) {
    const resolved = resolveDate(query.date);
    const range = resolved ? dayRange(resolved) : null;
    if (range) {
      from = range.from;
      to = range.to;
    }
  }

  return filterAndRank(dataset.anomalies, { ...query, from, to });
}

// ---------------------------------------------------------------------------
// 6. Comparación entre periodos
// ---------------------------------------------------------------------------

export interface PeriodStats {
  label: string;
  from: number;
  to: number;
  samples: number;
  median: number;
  peak: number;
  peakAt: number;
  storeHoursMillions: number;
  anomalies: number;
}

export interface Comparison {
  a: PeriodStats;
  b: PeriodStats;
  deltas: {
    medianPct: number;
    peakPct: number;
    storeHoursPct: number;
  };
}

function statsForRange(label: string, from: number, to: number): PeriodStats {
  const points = dataset.series.filter(([t]) => t >= from && t <= to);
  const values = points.map((p) => p[1]);
  const peakPoint = points.length ? points.reduce((a, b) => (b[1] > a[1] ? b : a)) : [from, 0];

  return {
    label,
    from,
    to,
    samples: points.length,
    median: Math.round(median(values)),
    peak: peakPoint[1],
    peakAt: peakPoint[0],
    storeHoursMillions: Number((values.reduce((a, b) => a + b, 0) / 60 / 1_000_000).toFixed(1)),
    anomalies: findAnomalies({ from, to }).length,
  };
}

const pctChange = (a: number, b: number) => (b === 0 ? 0 : Number((((a - b) / b) * 100).toFixed(1)));

/**
 * Compara dos días del periodo.
 *
 * Existe sobre todo para el chatbot: "compara el viernes con el domingo" obliga al
 * modelo a resolver dos referencias de día y encadenar el resultado en una sola
 * respuesta. Es la prueba de que el tool calling funciona de verdad y no es una
 * llamada suelta disfrazada.
 */
export function comparePeriods(params: { a: string; b: string }): Comparison | null {
  const dateA = resolveDate(params.a);
  const dateB = resolveDate(params.b);
  if (!dateA || !dateB) return null;

  const rangeA = dayRange(dateA)!;
  const rangeB = dayRange(dateB)!;
  const a = statsForRange(dateA, rangeA.from, rangeA.to);
  const b = statsForRange(dateB, rangeB.from, rangeB.to);

  return {
    a,
    b,
    deltas: {
      medianPct: pctChange(a.median, b.median),
      peakPct: pctChange(a.peak, b.peak),
      storeHoursPct: pctChange(a.storeHoursMillions, b.storeHoursMillions),
    },
  };
}

// ---------------------------------------------------------------------------
// Acceso directo para la UI
// ---------------------------------------------------------------------------

export const datasetMeta = dataset.meta;
export const allGaps = dataset.gaps;
export const allBaseline = dataset.baseline;
/** Serie cruda a 1 min. El dashboard la recibe entera para filtrar sin ida y vuelta al servidor. */
export const rawSeries = dataset.series;
