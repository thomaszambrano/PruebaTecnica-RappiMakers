/**
 * Filtrado y ranking de incidentes. Puro, sin dependencia del dataset, por la misma
 * razón que time.ts y series.ts: la tabla del dashboard ordena en el cliente y las
 * herramientas del chatbot ordenan en el servidor, y tienen que coincidir exactamente.
 *
 * Si el chat dijera "el peor fue el martes 10" y la tabla mostrara otro arriba, el
 * usuario no sabría a cuál creerle — y tendría razón en no creerle a ninguno.
 */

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

export type SortBy = "severity" | "impact" | "chronological";

export const SEVERITY_RANK: Record<Severity, number> = { minor: 0, major: 1, critical: 2 };

/** Magnitud × duración: cuánto costó en total, no qué tan hondo llegó. */
export const impactScore = (a: Anomaly) => Math.abs(a.worstDeviationPct) * a.durationMin;

export const COMPARATORS: Record<SortBy, (a: Anomaly, b: Anomaly) => number> = {
  severity: (a, b) =>
    SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
    Math.abs(b.worstDeviationPct) - Math.abs(a.worstDeviationPct),
  impact: (a, b) => impactScore(b) - impactScore(a),
  chronological: (a, b) => a.start - b.start,
};

export interface AnomalyFilter {
  from?: number;
  to?: number;
  minSeverity?: Severity;
  type?: AnomalyType;
  sortBy?: SortBy;
  limit?: number;
}

export function filterAndRank(anomalies: Anomaly[], filter: AnomalyFilter = {}): Anomaly[] {
  const result = anomalies
    .filter((a) => {
      // Un incidente cuenta si **solapa** el rango, no si cabe entero dentro:
      // filtrar por el día del martes no puede esconder una caída que empezó el lunes.
      if (filter.from !== undefined && a.end < filter.from) return false;
      if (filter.to !== undefined && a.start > filter.to) return false;
      if (filter.type && a.type !== filter.type) return false;
      if (filter.minSeverity && SEVERITY_RANK[a.severity] < SEVERITY_RANK[filter.minSeverity])
        return false;
      return true;
    })
    .sort(COMPARATORS[filter.sortBy ?? "severity"]);

  return filter.limit ? result.slice(0, filter.limit) : result;
}
