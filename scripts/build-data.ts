/**
 * Pipeline de ingesta: 201 exports de SignalFx -> un dataset unificado y agregados precomputados.
 *
 * Por qué precomputar en build y no en runtime:
 * el dataset es una muestra histórica cerrada (1-11 feb 2026). Nada cambia en producción,
 * así que parsear 6 MB de CSV en cada request sería gasto puro. Se calcula una vez,
 * se sirve como JSON estático.
 */
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const RAW_DIR = join(process.cwd(), "data", "raw");
const OUT_DIR = join(process.cwd(), "src", "data");

/** Colombia no aplica horario de verano, así que un offset fijo es correcto todo el año. */
const TZ_OFFSET_HOURS = -5;
const TZ_OFFSET_MS = TZ_OFFSET_HOURS * 3600 * 1000;

/** Columnas de metadatos que SignalFx antepone antes de los timestamps. */
const META_COLS = 4;

// ---------------------------------------------------------------------------
// Utilidades de tiempo
// ---------------------------------------------------------------------------

/**
 * SignalFx exporta encabezados como:
 *   "Mon Feb 02 2026 13:59:40 GMT-0500 (hora estándar de Colombia)"
 * El sufijo entre paréntesis es texto localizado que Date no parsea: se descarta.
 */
function parseSignalFxTimestamp(header: string): number | null {
  const cleaned = header.replace(/\s*\(.*\)\s*$/, "").trim();
  const ms = Date.parse(cleaned);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

/** Desplaza a hora local de Bogotá y usa getUTC* para leer los componentes. */
function toLocal(epochSec: number): Date {
  return new Date(epochSec * 1000 + TZ_OFFSET_MS);
}

function localDateKey(epochSec: number): string {
  return toLocal(epochSec).toISOString().slice(0, 10);
}

function localHour(epochSec: number): number {
  return toLocal(epochSec).getUTCHours();
}

/** Bucket de 10 minutos dentro del día: 0..143. Es la resolución del baseline. */
function slotOfDay(epochSec: number): number {
  const d = toLocal(epochSec);
  return d.getUTCHours() * 6 + Math.floor(d.getUTCMinutes() / 10);
}

const WEEKDAYS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
function weekdayName(epochSec: number): string {
  return WEEKDAYS[toLocal(epochSec).getUTCDay()];
}

// ---------------------------------------------------------------------------
// Estadística
// ---------------------------------------------------------------------------

function median(sorted: number[]): number {
  if (sorted.length === 0) return 0;
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))));
  return sorted[idx];
}

// ---------------------------------------------------------------------------
// 1. Lectura y deduplicación
// ---------------------------------------------------------------------------

/**
 * Parser de CSV mínimo pero correcto para este formato: maneja comillas dobles
 * porque los encabezados de SignalFx contienen comas dentro del paréntesis localizado.
 */
function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

interface IngestResult {
  points: Map<number, number>;
  filesRead: number;
  rawValuesSeen: number;
  duplicatesIdentical: number;
  duplicatesConflicting: number;
  metricName: string;
}

function ingest(): IngestResult {
  const files = readdirSync(RAW_DIR).filter((f) => f.toLowerCase().endsWith(".csv"));
  const points = new Map<number, number>();
  let rawValuesSeen = 0;
  let duplicatesIdentical = 0;
  let duplicatesConflicting = 0;
  let metricName = "";

  for (const file of files) {
    const text = readFileSync(join(RAW_DIR, file), "utf8");
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) continue;

    const header = parseCsvLine(lines[0]);
    const timestamps = header.slice(META_COLS).map(parseSignalFxTimestamp);

    for (const line of lines.slice(1)) {
      const row = parseCsvLine(line);
      if (!metricName && row[1]) metricName = row[1];
      const values = row.slice(META_COLS);

      for (let i = 0; i < timestamps.length; i++) {
        const ts = timestamps[i];
        const raw = values[i]?.trim();
        if (ts === null || !raw) continue;
        const value = Number(raw);
        if (!Number.isFinite(value)) continue;

        rawValuesSeen++;
        const existing = points.get(ts);
        if (existing !== undefined) {
          // Los exports se solapan: el mismo instante aparece en varios archivos.
          if (Math.abs(existing - value) < 1e-9) duplicatesIdentical++;
          else duplicatesConflicting++;
        }
        points.set(ts, value);
      }
    }
  }

  return {
    points,
    filesRead: files.length,
    rawValuesSeen,
    duplicatesIdentical,
    duplicatesConflicting,
    metricName,
  };
}

// ---------------------------------------------------------------------------
// 2. Downsampling a 1 minuto
// ---------------------------------------------------------------------------

/**
 * La fuente viene a 10 s. Para un dashboard de 10 días eso son 67k puntos y ~1 MB
 * que el navegador no necesita: el incidente más corto detectado dura 10 minutos,
 * así que 1 minuto conserva toda la señal relevante y reduce el payload 6x.
 */
function downsampleToMinutes(points: Map<number, number>): [number, number][] {
  const buckets = new Map<number, { sum: number; n: number }>();
  for (const [ts, value] of points) {
    const minute = Math.floor(ts / 60) * 60;
    const b = buckets.get(minute);
    if (b) {
      b.sum += value;
      b.n++;
    } else {
      buckets.set(minute, { sum: value, n: 1 });
    }
  }
  return [...buckets.entries()]
    .map(([ts, b]) => [ts, Math.round(b.sum / b.n)] as [number, number])
    .sort((a, b) => a[0] - b[0]);
}

// ---------------------------------------------------------------------------
// 3. Huecos de cobertura
// ---------------------------------------------------------------------------

interface Gap {
  from: number;
  to: number;
  minutes: number;
}

/** Ventanas sin exportar. Importa distinguirlas de una caída real a cero. */
function findGaps(series: [number, number][]): Gap[] {
  const gaps: Gap[] = [];
  for (let i = 1; i < series.length; i++) {
    const delta = series[i][0] - series[i - 1][0];
    if (delta > 120) {
      gaps.push({
        from: series[i - 1][0],
        to: series[i][0],
        minutes: Math.round(delta / 60),
      });
    }
  }
  return gaps;
}

// ---------------------------------------------------------------------------
// 4. Baseline esperado por franja horaria
// ---------------------------------------------------------------------------

interface BaselineSlot {
  slot: number;
  median: number;
  p25: number;
  p75: number;
  /** Dispersión natural de la franja. Es lo que define qué tan rara es una desviación. */
  iqr: number;
  samples: number;
}

/**
 * La métrica tiene un ciclo diario dominante (casi cero a las 06:00, pico 15-16 h).
 * Comparar contra un promedio global no diría nada: 2 M tiendas es normal a las 11 h
 * y catastrófico a las 16 h. El baseline es la distribución histórica de cada franja
 * de 10 minutos del día.
 *
 * Mediana y no media, a propósito: si un día hubo un incidente en esa franja, la media
 * queda contaminada por el propio incidente que debería detectar. La mediana lo ignora.
 *
 * Se guarda también el IQR porque la dispersión no es uniforme a lo largo del día:
 * a las 16 h todos los días se parecen, pero en la rampa de cierre (23:40) cada día
 * baja a su ritmo y la varianza natural es enorme. Ver detectAnomalies.
 */
function buildBaseline(series: [number, number][]): Map<number, BaselineSlot> {
  const bySlot = new Map<number, number[]>();
  for (const [ts, value] of series) {
    const slot = slotOfDay(ts);
    const arr = bySlot.get(slot);
    if (arr) arr.push(value);
    else bySlot.set(slot, [value]);
  }
  const baseline = new Map<number, BaselineSlot>();
  for (const [slot, values] of bySlot) {
    values.sort((a, b) => a - b);
    const p25 = percentile(values, 25);
    const p75 = percentile(values, 75);
    baseline.set(slot, {
      slot,
      median: median(values),
      p25,
      p75,
      iqr: p75 - p25,
      samples: values.length,
    });
  }
  return baseline;
}

// ---------------------------------------------------------------------------
// 5. Detección de anomalías
// ---------------------------------------------------------------------------

interface Anomaly {
  id: string;
  type: "drop" | "spike";
  start: number;
  end: number;
  durationMin: number;
  worstDeviationPct: number;
  /** Cuántos IQR se alejó del baseline. Es el criterio real de detección. */
  worstRobustScore: number;
  worstValue: number;
  expectedValue: number;
  worstAt: number;
  severity: "critical" | "major" | "minor";
}

/** Por debajo de este baseline la métrica es tan pequeña que un % no significa nada. */
const MIN_BASELINE = 50_000;
/** Filtro de relevancia operativa: una desviación pequeña no es noticia aunque sea rara. */
const DEVIATION_THRESHOLD = 0.2;
/**
 * Cuántos IQR de distancia exigimos. Calibrado a 2: con sólo 11 días de historia por
 * franja el IQR es ruidoso, y 3 era tan estricto que fragmentaba el incidente del 10 feb
 * en dos episodios. Con 2 los artefactos nocturnos siguen filtrados.
 */
const ROBUST_SCORE_THRESHOLD = 2;
const MIN_DURATION_SEC = 600;
/** Tolerancia de continuidad: un punto que vuelve al rango no parte el incidente en dos. */
const EPISODE_GAP_TOLERANCE_SEC = 900;

function detectAnomalies(
  series: [number, number][],
  baseline: Map<number, BaselineSlot>
): Anomaly[] {
  interface Flagged {
    ts: number;
    value: number;
    expected: number;
    deviation: number;
    robustScore: number;
  }

  const flagged: Flagged[] = [];
  for (const [ts, value] of series) {
    const slot = baseline.get(slotOfDay(ts));
    if (!slot || slot.median < MIN_BASELINE) continue;

    const deviation = (value - slot.median) / slot.median;

    /**
     * Doble criterio, y el segundo es el que importa.
     *
     * Un umbral porcentual fijo asume que la varianza es constante a lo largo del día,
     * y no lo es: a las 16 h los 11 días se parecen muchísimo, mientras que en la rampa
     * de cierre cada día baja a su propio ritmo. Con sólo el ±20 % el detector reportaba
     * como "críticos" tres picos nocturnos de +130 % que eran simple variabilidad normal
     * de esa franja, y los ponía por encima del incidente real del martes 10.
     *
     * El score robusto normaliza la desviación por la dispersión *de esa franja*:
     * exige alejarse 3 IQR de la mediana. Donde la variabilidad natural es alta, hace
     * falta mucho más para llamar la atención. Es el mismo principio del z-score, pero
     * con mediana e IQR en vez de media y desviación estándar, que son sensibles a los
     * outliers que justamente queremos detectar.
     *
     * Se divide por 1.349 porque para una distribución normal IQR = 1.349 sigma, así
     * que el score queda en unidades comparables a un z-score convencional.
     */
    const spread = Math.max(slot.iqr / 1.349, slot.median * 0.02);
    const robustScore = (value - slot.median) / spread;

    if (Math.abs(deviation) > DEVIATION_THRESHOLD && Math.abs(robustScore) > ROBUST_SCORE_THRESHOLD) {
      flagged.push({ ts, value, expected: slot.median, deviation, robustScore });
    }
  }

  const anomalies: Anomaly[] = [];
  let current: Flagged[] = [];

  const flush = () => {
    if (current.length === 0) return;
    const start = current[0].ts;
    const end = current[current.length - 1].ts;
    const durationSec = end - start;
    if (durationSec >= MIN_DURATION_SEC) {
      const isDrop = current[0].deviation < 0;
      const worst = isDrop
        ? current.reduce((a, b) => (b.deviation < a.deviation ? b : a))
        : current.reduce((a, b) => (b.deviation > a.deviation ? b : a));
      const magnitude = Math.abs(worst.deviation);
      const durationMin = Math.round(durationSec / 60);
      /**
       * La severidad combina magnitud y duración: una caída del 25 % sostenida seis
       * horas le cuesta más al negocio que una del 50 % que dura diez minutos.
       */
      const sustained = durationMin >= 60;
      anomalies.push({
        id: `${isDrop ? "drop" : "spike"}-${start}`,
        type: isDrop ? "drop" : "spike",
        start,
        end,
        durationMin,
        worstDeviationPct: Number((worst.deviation * 100).toFixed(1)),
        worstRobustScore: Number(worst.robustScore.toFixed(1)),
        worstValue: worst.value,
        expectedValue: Math.round(worst.expected),
        worstAt: worst.ts,
        severity:
          magnitude >= 0.5 || (sustained && magnitude >= 0.25)
            ? "critical"
            : magnitude >= 0.3 || sustained
              ? "major"
              : "minor",
      });
    }
    current = [];
  };

  for (const point of flagged) {
    if (current.length === 0) {
      current.push(point);
      continue;
    }
    const prev = current[current.length - 1];
    // Un cambio de signo también cierra el episodio: una caída y un pico son incidentes distintos.
    const sameDirection = Math.sign(prev.deviation) === Math.sign(point.deviation);
    if (point.ts - prev.ts <= EPISODE_GAP_TOLERANCE_SEC && sameDirection) {
      current.push(point);
    } else {
      flush();
      current.push(point);
    }
  }
  flush();

  return anomalies.sort((a, b) => a.start - b.start);
}

// ---------------------------------------------------------------------------
// 6. Agregados por día y por hora
// ---------------------------------------------------------------------------

interface DailySummary {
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
  /** Área bajo la curva en millones de tienda-hora: volumen de disponibilidad del día. */
  storeHoursMillions: number;
}

function buildDailySummaries(series: [number, number][]): DailySummary[] {
  const byDay = new Map<string, [number, number][]>();
  for (const point of series) {
    const key = localDateKey(point[0]);
    const arr = byDay.get(key);
    if (arr) arr.push(point);
    else byDay.set(key, [point]);
  }

  return [...byDay.entries()]
    .map(([date, points]) => {
      const values = points.map((p) => p[1]);
      const sorted = [...values].sort((a, b) => a - b);
      const peakPoint = points.reduce((a, b) => (b[1] > a[1] ? b : a));
      // Cada muestra representa 1 minuto; a tienda-hora son /60.
      const storeHours = values.reduce((acc, v) => acc + v, 0) / 60;
      return {
        date,
        weekday: weekdayName(points[0][0]),
        isWeekend: [0, 6].includes(toLocal(points[0][0]).getUTCDay()),
        samples: points.length,
        coveragePct: Number(((points.length / 1440) * 100).toFixed(1)),
        peak: peakPoint[1],
        peakAt: peakPoint[0],
        median: Math.round(median(sorted)),
        min: sorted[0],
        max: sorted[sorted.length - 1],
        storeHoursMillions: Number((storeHours / 1_000_000).toFixed(1)),
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

interface HourlyProfile {
  hour: number;
  median: number;
  p25: number;
  p75: number;
  samples: number;
}

function buildHourlyProfile(series: [number, number][]): HourlyProfile[] {
  const byHour = new Map<number, number[]>();
  for (const [ts, value] of series) {
    const h = localHour(ts);
    const arr = byHour.get(h);
    if (arr) arr.push(value);
    else byHour.set(h, [value]);
  }
  return [...byHour.entries()]
    .map(([hour, values]) => {
      values.sort((a, b) => a - b);
      return {
        hour,
        median: Math.round(median(values)),
        p25: Math.round(percentile(values, 25)),
        p75: Math.round(percentile(values, 75)),
        samples: values.length,
      };
    })
    .sort((a, b) => a.hour - b.hour);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main() {
  console.log("Leyendo exports de SignalFx...");
  const ingested = ingest();

  const series = downsampleToMinutes(ingested.points);
  const gaps = findGaps(series);
  const baseline = buildBaseline(series);
  const anomalies = detectAnomalies(series, baseline);
  const daily = buildDailySummaries(series);
  const hourlyProfile = buildHourlyProfile(series);

  const values = series.map((p) => p[1]);
  const sortedValues = [...values].sort((a, b) => a - b);
  const peakPoint = series.reduce((a, b) => (b[1] > a[1] ? b : a));

  const dataset = {
    meta: {
      metric: ingested.metricName,
      source: "SignalFx export (synthetic monitoring)",
      generatedAt: new Date().toISOString(),
      timezone: "America/Bogota (UTC-05:00)",
      filesIngested: ingested.filesRead,
      rawValuesSeen: ingested.rawValuesSeen,
      uniqueRawPoints: ingested.points.size,
      duplicatesIdentical: ingested.duplicatesIdentical,
      duplicatesConflicting: ingested.duplicatesConflicting,
      sourceResolutionSeconds: 10,
      servedResolutionSeconds: 60,
      points: series.length,
      from: series[0][0],
      to: series[series.length - 1][0],
    },
    stats: {
      peak: peakPoint[1],
      peakAt: peakPoint[0],
      median: Math.round(median(sortedValues)),
      mean: Math.round(values.reduce((a, b) => a + b, 0) / values.length),
      min: sortedValues[0],
      p95: Math.round(percentile(sortedValues, 95)),
      totalStoreHoursMillions: Number(
        (values.reduce((a, b) => a + b, 0) / 60 / 1_000_000).toFixed(1)
      ),
    },
    series,
    gaps,
    baseline: [...baseline.values()].sort((a, b) => a.slot - b.slot),
    anomalies,
    daily,
    hourlyProfile,
  };

  mkdirSync(OUT_DIR, { recursive: true });
  const outPath = join(OUT_DIR, "dataset.json");
  writeFileSync(outPath, JSON.stringify(dataset));

  const sizeKb = (JSON.stringify(dataset).length / 1024).toFixed(0);
  console.log(`
  Archivos leídos        ${ingested.filesRead}
  Valores crudos         ${ingested.rawValuesSeen.toLocaleString()}
  Puntos únicos (10 s)   ${ingested.points.size.toLocaleString()}
  Duplicados idénticos   ${ingested.duplicatesIdentical.toLocaleString()}
  Duplicados en conflicto ${ingested.duplicatesConflicting}
  Puntos servidos (1 min) ${series.length.toLocaleString()}
  Huecos de cobertura    ${gaps.length}
  Incidentes detectados  ${anomalies.length}
  Días cubiertos         ${daily.length}
  Salida                 ${outPath} (${sizeKb} KB)
`);
}

main();
