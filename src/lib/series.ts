/**
 * Modelado puro de la serie temporal: recorte por rango, agrupamiento adaptativo y
 * corte explícito en los huecos de cobertura.
 *
 * Sin dependencias del dataset a propósito. La misma función alimenta dos consumidores
 * distintos:
 *   - el gráfico en el browser, que re-agrupa al vuelo cuando el usuario mueve el filtro
 *   - las herramientas del chatbot en el servidor, vía analytics.ts
 *
 * Una sola implementación significa que no puede haber deriva entre lo que el usuario
 * ve y lo que el LLM lee.
 */
import { slotOfDay } from "./time";

export interface BaselineSlot {
  slot: number;
  median: number;
  p25: number;
  p75: number;
  iqr: number;
  samples: number;
}

export interface SeriesPoint {
  t: number;
  /** `null` marca un hueco de cobertura: la línea se rompe, no se interpola (D9). */
  v: number | null;
  expected: number | null;
  p25: number | null;
  p75: number | null;
}

export interface ShapedSeries {
  points: SeriesPoint[];
  /** Minutos que representa cada punto después del agrupamiento. */
  resolutionMin: number;
}

export interface ShapeOptions {
  from?: number;
  to?: number;
  maxPoints?: number;
}

/**
 * Convierte la serie cruda a 1 minuto en puntos listos para graficar, con la banda de
 * baseline de cada instante.
 *
 * Dos decisiones viven acá:
 *
 * 1. **Los huecos se rompen.** Dibujada continua, la serie uniría el último punto de
 *    las 00:06 con el primero de las 06:11 con una recta que nunca existió —
 *    visualmente indistinguible de "hubo tiendas disponibles toda la madrugada".
 *    Se inserta un punto nulo y Recharts corta el trazo. Es honestidad del dato, no
 *    estética: un dashboard que dibuja lo que no midió es un dashboard que miente.
 *
 * 2. **Agrupamiento adaptativo.** Pedir los 11.209 puntos para los 11 días completos
 *    es inútil: en un canvas de 1.200 px caen ~9 puntos por píxel, y el browser paga
 *    por todos. Se agrupa por promedio hasta `maxPoints`. Al filtrar a un solo día no
 *    se agrupa nada y se ve el minuto a minuto, que es donde se aprecia la forma real
 *    del incidente.
 */
export function shapeSeries(
  raw: [number, number][],
  baselineBySlot: Map<number, BaselineSlot>,
  options: ShapeOptions = {}
): ShapedSeries {
  const { from, to, maxPoints = 1500 } = options;

  const inRange = raw.filter(
    ([t]) => (from === undefined || t >= from) && (to === undefined || t <= to)
  );
  if (inRange.length === 0) return { points: [], resolutionMin: 1 };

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

    // Un salto mayor a dos buckets es un hueco de cobertura, no una caída a cero.
    if (i > 0 && t - ordered[i - 1][0] > bucketSec * 2) {
      points.push({
        t: ordered[i - 1][0] + bucketSec,
        v: null,
        expected: null,
        p25: null,
        p75: null,
      });
    }

    const slot = baselineBySlot.get(slotOfDay(t));
    points.push({
      t,
      v: Math.round(values.reduce((a, b) => a + b, 0) / values.length),
      expected: slot ? slot.median : null,
      p25: slot ? slot.p25 : null,
      p75: slot ? slot.p75 : null,
    });
  }

  return { points, resolutionMin: bucketMin };
}

/** Reconstruye el índice del baseline. El cliente lo arma una vez al montar. */
export function indexBaseline(slots: BaselineSlot[]): Map<number, BaselineSlot> {
  return new Map(slots.map((s) => [s.slot, s]));
}
