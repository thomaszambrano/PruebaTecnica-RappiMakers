"use client";

import type { Anomaly, Severity } from "@/lib/analytics";
import { SEVERITY_LABEL, SEVERITY_STYLE, compact, dateTime, duration, full } from "@/lib/format";

interface Props {
  anomalies: Anomaly[];
  focusedId: string | null;
  onFocus: (id: string | null) => void;
  sortBy: "severity" | "impact";
  onSortChange: (sort: "severity" | "impact") => void;
  severityFilter: Severity | "all";
  onSeverityChange: (severity: Severity | "all") => void;
}

/**
 * Tabla de incidentes — el segundo elemento que pide el enunciado explícitamente.
 *
 * El selector de orden no es decoración: "el peor incidente" es genuinamente ambiguo en
 * estos datos. Por **magnitud** gana el martes 10 (−69 % en 70 min); por **impacto**
 * (magnitud × duración) gana el lunes 2, que estuvo −28 % durante 229 minutos y suma
 * cinco de los ocho episodios del periodo. Dejar que el usuario elija el criterio es
 * más honesto que fijar uno y presentarlo como "el peor" a secas.
 */
export default function IncidentTable({
  anomalies,
  focusedId,
  onFocus,
  sortBy,
  onSortChange,
  severityFilter,
  onSeverityChange,
}: Props) {
  const severities: (Severity | "all")[] = ["all", "critical", "major", "minor"];

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <div className="flex rounded-lg border border-ink-line p-0.5 text-xs">
          {(["severity", "impact"] as const).map((key) => (
            <button
              key={key}
              onClick={() => onSortChange(key)}
              className={`rounded-md px-2.5 py-1 transition ${
                sortBy === key ? "bg-rappi text-white" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {key === "severity" ? "Caída más profunda" : "Mayor impacto"}
            </button>
          ))}
        </div>
        <div className="flex gap-1 text-xs">
          {severities.map((s) => (
            <button
              key={s}
              onClick={() => onSeverityChange(s)}
              className={`rounded-md border px-2 py-1 transition ${
                severityFilter === s
                  ? "border-slate-500 bg-slate-700/40 text-slate-100"
                  : "border-ink-line text-slate-500 hover:text-slate-300"
              }`}
            >
              {s === "all" ? "Todos" : SEVERITY_LABEL[s]}
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[620px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-ink-line text-left text-[11px] uppercase tracking-wider text-slate-500">
              <th className="pb-2 pr-3 font-medium">Inicio</th>
              <th className="pb-2 pr-3 font-medium">Duración</th>
              <th className="pb-2 pr-3 text-right font-medium">Observado</th>
              <th className="pb-2 pr-3 text-right font-medium">Esperado</th>
              <th className="pb-2 pr-3 text-right font-medium">Desviación</th>
              <th className="pb-2 font-medium">Severidad</th>
            </tr>
          </thead>
          <tbody className="nums">
            {anomalies.map((a) => (
              <tr
                key={a.id}
                onClick={() => onFocus(focusedId === a.id ? null : a.id)}
                className={`cursor-pointer border-b border-ink-line/60 transition hover:bg-white/[0.03] ${
                  focusedId === a.id ? "bg-rappi/10" : ""
                }`}
              >
                <td className="py-2.5 pr-3 text-slate-300">{dateTime(a.start)}</td>
                <td className="py-2.5 pr-3 text-slate-400">{duration(a.durationMin)}</td>
                <td className="py-2.5 pr-3 text-right text-slate-300">{full(a.worstValue)}</td>
                <td className="py-2.5 pr-3 text-right text-slate-500">{compact(a.expectedValue)}</td>
                <td className="py-2.5 pr-3 text-right font-semibold text-red-400">
                  {String(a.worstDeviationPct).replace(".", ",")} %
                </td>
                <td className="py-2.5">
                  <span
                    className={`rounded-md border px-1.5 py-0.5 text-[11px] ${SEVERITY_STYLE[a.severity]}`}
                  >
                    {SEVERITY_LABEL[a.severity]}
                  </span>
                </td>
              </tr>
            ))}
            {anomalies.length === 0 && (
              <tr>
                <td colSpan={6} className="py-6 text-center text-sm text-slate-500">
                  Ningún incidente en el rango y filtro seleccionados.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <p className="mt-3 text-[11px] leading-relaxed text-slate-500">
        Detección contra la mediana histórica de cada franja de 10 minutos, con doble
        criterio: desviación mayor al 20 % <strong className="text-slate-400">y</strong> más de
        2 IQR de distancia respecto a la dispersión natural de esa franja. El segundo criterio es
        el que importa — sólo con el porcentaje, tres picos nocturnos que eran variabilidad normal
        salían rankeados por encima del incidente real del martes 10.
      </p>
    </div>
  );
}
