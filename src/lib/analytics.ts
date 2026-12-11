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

export interface Gap {
  from: number;
  to: number;
  minutes: number;
}

export interface BaselineSlot {
  slot: number;
  median: number;
  p25: number;
  p75: number;
  iqr: number;
  samples: number;
}

export type AnomalyType = "drop" | "spike";
export type Severity = "critical" | "major" | "minor";

export interface Anomaly {
  id: string;
  type: AnomalyType;
  start: number;
  end: number;
  durationMin: number;
  worstDeviationPct: number;
  worstRobustScore: number;
  worstValue: number;
  expectedValue: number;
  worstAt: number;
  severity: Severity;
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

const BASELINE_BY_SLOT = new Map(dataset.baseline.map((s) => [s.slot, s]));

// ---------------------------------------------------------------------------
// Tiempo — todo en America/Bogota (UTC-5), ver D8
// ---------------------------------------------------------------------------

/**
 * Colombia no aplica horario de verano, así que un offset fijo es correcto todo el año
 * y no hace falta una librería de zonas horarias.
 */
const TZ_OFFSET_MS = -5 * 3600 * 1000;
const DAY_SEC = 86_400;

/** Desplaza a hora de Bogotá; los componentes se leen con getUTC* sobre el resultado. */
function toLocal(epochSec: number): Date {
  return new Date(epochSec * 1000 + TZ_OFFSET_MS);
}

/** "2026-02-10" en hora de Bogotá. */
export function dateKey(epochSec: number): string {
  return toLocal(epochSec).toISOString().slice(0, 10);
}

export function hourOf(epochSec: number): number {
  return toLocal(epochSec).getUTCHours();
}

/** Franja de 10 minutos del día (0..143). Es la resolución del baseline (D5). */
export function slotOfDay(epochSec: number): number {
  const d = toLocal(epochSec);
  return d.getUTCHours() * 6 + Math.floor(d.getUTCMinutes() / 10);
}

/**
 * "2026-02-10" -> [inicio, fin] del día en epoch segundos, hora de Bogotá.
 * Es el puente entre cómo habla el usuario ("el martes 10") y cómo se indexa la serie.
 */
export function dayRange(date: string): { from: number; to: number } | null {
  const ms = Date.parse(`${date}T00:00:00.000Z`);
  if (Number.isNaN(ms)) return null;
  const from = Math.floor(ms / 1000) - TZ_OFFSET_MS / 1000;
  return { from, to: from + DAY_SEC - 1 };
}

const WEEKDAY_ALIASES: Record<string, number> = {
  domingo: 0, lunes: 1, martes: 2, miercoles: 3, miércoles: 3,
  jueves: 4, viernes: 5, sabado: 6, sábado: 6,
};

/**
 * Resuelve una referencia de día en lenguaje natural a una fecha del dataset.
 * Acepta "2026-02-10", "10", "martes" o "martes 10". Si un nombre de día aparece más
 * de una vez en el periodo (hay dos lunes), devuelve la coincidencia más reciente:
 * es la convención menos sorprendente al preguntar "¿qué pasó el lunes?".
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
    candidates = candidates.filter((d) => toLocal(dayRange(d.date)!.from).getUTCDay() === target);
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

export interface SeriesPoint {
  t: number;
  /** `null` marca un hueco de cobertura: el gráfico debe romper la línea, no interpolar (D9). */
  v: number | null;
  expected: number | null;
  p25: number | null;
  p75: number | null;
}

export interface SeriesResult {
  points: SeriesPoint[];
  from: number;
  to: number;
  /** Minutos que representa cada punto después del agrupamiento. */
  resolutionMin: number;
  gaps: Gap[];
}

/**
 * Serie lista para graficar, con la banda de baseline de cada punto.
 *
 * Dos decisiones viven acá:
 *
 * 1. **Los huecos se rompen.** Si la serie se dibujara continua, el gráfico uniría el
 *    último punto de las 00:06 con el primero de las 06:11 con una línea recta que
 *    nunca existió — indistinguible de "hubo tiendas disponibles toda la madrugada".
 *    Se inserta un punto nulo y Recharts corta el trazo.
 *
 * 2. **Agrupamiento adaptativo.** Pedir los 11.209 puntos para un rango de 11 días es
 *    inútil: en un canvas de 1.200 px caen ~9 puntos por píxel. Se agrupa por promedio
 *    hasta `maxPoints`. Al filtrar a un solo día no se agrupa nada y se ve el minuto a
 *    minuto, que es donde se aprecia la forma del incidente.
 */
export function getSeries(
  params: { from?: number; to?: number; maxPoints?: number } = {}
): SeriesResult {
  const from = params.from ?? dataset.meta.from;
  const to = params.to ?? dataset.meta.to;
  const maxPoints = params.maxPoints ?? 1500;

  const inRange = dataset.series.filter(([t]) => t >= from && t <= to);
  if (inRange.length === 0) {
    return { points: [], from, to, resolutionMin: 1, gaps: [] };
  }

  const bucketMin = Math.max(1, Math.ceil(inRange.length / maxPoints));
  const bucketSec = bucketMin * 60;

  const buckets = new Map<number, number[]>();
  for (const [t, v] of inRange) {
    const key = Math.floor(t / bucketSec) * bucketSec;
    const arr = buckets.get(key);
    if (arr) arr.push(v);
    else buckets.set(key, [v]);
  }

  const ordered = [...buckets.entries()].sort((a, b) => a[0] - b[0]);
  const points: SeriesPoint[] = [];

  for (let i = 0; i < ordered.length; i++) {
    const [t, values] = ordered[i];

    // Un salto mayor a dos buckets es un hueco de cobertura, no una caída.
    if (i > 0 && t - ordered[i - 1][0] > bucketSec * 2) {
      points.push({ t: ordered[i - 1][0] + bucketSec, v: null, expected: null, p25: null, p75: null });
    }

    const slot = BASELINE_BY_SLOT.get(slotOfDay(t));
    points.push({
      t,
      v: Math.round(values.reduce((a, b) => a + b, 0) / values.length),
      expected: slot ? slot.median : null,
      p25: slot ? slot.p25 : null,
      p75: slot ? slot.p75 : null,
    });
  }

  return {
    points,
    from,
    to,
    resolutionMin: bucketMin,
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

const SEVERITY_RANK: Record<Severity, number> = { minor: 0, major: 1, critical: 2 };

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
  sortBy?: "severity" | "impact" | "chronological";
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
 * mismo día). Son dos respuestas correctas a dos preguntas distintas, y el chatbot
 * puede dar la que corresponde según cómo se le pregunte.
 */
export function findAnomalies(query: AnomalyQuery = {}): Anomaly[] {
  let from = query.from;
  let to = query.to;

  if (query.date) {
    const resolved = resolveDate(query.date);
    const range = resolved ? dayRange(resolved) : null;
    if (range) {
      from = range.from;
      to = range.to;
    }
  }

  let result = dataset.anomalies.filter((a) => {
    if (from !== undefined && a.end < from) return false;
    if (to !== undefined && a.start > to) return false;
    if (query.type && a.type !== query.type) return false;
    if (query.minSeverity && SEVERITY_RANK[a.severity] < SEVERITY_RANK[query.minSeverity]) return false;
    return true;
  });

  const impact = (a: Anomaly) => Math.abs(a.worstDeviationPct) * a.durationMin;

  const comparators: Record<NonNullable<AnomalyQuery["sortBy"]>, (a: Anomaly, b: Anomaly) => number> = {
    severity: (a, b) =>
      SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
      Math.abs(b.worstDeviationPct) - Math.abs(a.worstDeviationPct),
    impact: (a, b) => impact(b) - impact(a),
    chronological: (a, b) => a.start - b.start,
  };

  result = [...result].sort(comparators[query.sortBy ?? "severity"]);

  return query.limit ? result.slice(0, query.limit) : result;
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
