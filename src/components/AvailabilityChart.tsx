"use client";

import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { Anomaly } from "@/lib/analytics";
import type { SeriesPoint } from "@/lib/series";
import { compact, dateTime, full, hhmm, shortDate } from "@/lib/format";
import { DAY_SEC, TZ_OFFSET_HOURS } from "@/lib/time";

interface Props {
  points: SeriesPoint[];
  anomalies: Anomaly[];
  resolutionMin: number;
  focusedId: string | null;
  onFocusAnomaly: (id: string | null) => void;
}

interface ChartRow extends SeriesPoint {
  /** Recharts dibuja un área entre dos valores si el dataKey devuelve una tupla. */
  band: [number, number] | null;
}

/**
 * Marcas del eje X calculadas sobre el tiempo, no sobre el array de datos.
 *
 * Sin `ticks` explícitos Recharts reparte las marcas por índice, y con los huecos
 * nocturnos de 6 h cada marca caía en un instante arbitrario: el eje llegaba a
 * repetir "dom 8 feb" y ponía el incidente del lunes 2 bajo la etiqueta del martes 3.
 * Acá cada marca es una medianoche de Bogotá (o una hora en punto cada 3 h al mirar
 * un solo día), así que la etiqueta siempre dice la verdad sobre su posición.
 */
function axisTicks(from: number, to: number, spanDays: number): number[] {
  const step = spanDays > 1.5 ? DAY_SEC : 3 * 3600;
  // La medianoche de Bogotá no cae en múltiplos de 86.400 epoch: va corrida 5 h.
  const shift = -TZ_OFFSET_HOURS * 3600;
  const out: number[] = [];
  for (let t = Math.ceil((from - shift) / step) * step + shift; t <= to; t += step) out.push(t);
  return out;
}

function Tip({ active, payload }: { active?: boolean; payload?: { payload: ChartRow }[] }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  if (row.v === null) {
    return (
      <div className="rounded-lg border border-ink-line bg-ink px-3 py-2 text-xs shadow-xl">
        <p className="text-slate-400">Sin dato exportado en esta ventana</p>
      </div>
    );
  }
  const deviation =
    row.expected && row.expected > 0 ? ((row.v - row.expected) / row.expected) * 100 : null;

  return (
    <div className="nums rounded-lg border border-ink-line bg-ink px-3 py-2 text-xs shadow-xl">
      <p className="mb-1 text-slate-400">{dateTime(row.t)}</p>
      <p className="text-sm font-semibold text-slate-100">{full(row.v)}</p>
      {row.expected !== null && (
        <p className="mt-1 text-slate-400">
          Esperado {compact(row.expected)}
          {deviation !== null && (
            <span className={deviation < -10 ? " text-red-400" : " text-slate-400"}>
              {" "}
              ({deviation > 0 ? "+" : ""}
              {deviation.toFixed(0)} %)
            </span>
          )}
        </p>
      )}
    </div>
  );
}

/**
 * Gráfico principal: valor observado contra el comportamiento esperado de esa franja
 * horaria.
 *
 * Por qué no es una línea sola: la señal tiene un ciclo diario enorme — 14 K tiendas a
 * las 06:00 y 5,5 M a las 16:00. Mirando sólo la curva, 2 M a las 16:00 parece un valor
 * cualquiera. Contra la banda p25–p75 de su propia franja se ve de inmediato que está
 * fuera de rango. Es la misma referencia que usa el detector de anomalías (D5), así que
 * lo que el ojo nota y lo que la tabla reporta coinciden.
 *
 * Los huecos de cobertura llegan como `v: null` y Recharts corta el trazo. No se
 * interpolan: dibujar una recta sobre seis horas que nadie midió sería inventar datos.
 */
export default function AvailabilityChart({
  points,
  anomalies,
  resolutionMin,
  focusedId,
  onFocusAnomaly,
}: Props) {
  const rows: ChartRow[] = points.map((p) => ({
    ...p,
    band: p.p25 !== null && p.p75 !== null ? [p.p25, p.p75] : null,
  }));

  const visible = points.filter((p) => p.v !== null);
  const spanDays =
    visible.length > 1 ? (visible[visible.length - 1].t - visible[0].t) / 86_400 : 0;
  const ticks = rows.length ? axisTicks(rows[0].t, rows[rows.length - 1].t, spanDays) : [];

  return (
    <div className="h-[340px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="#1B2330" />

          {/* Incidentes como franjas de fondo: clic para enfocar, igual que en la tabla. */}
          {anomalies.map((a) => (
            <ReferenceArea
              key={a.id}
              x1={a.start}
              x2={a.end}
              fill={a.severity === "critical" ? "#EF4444" : "#F59E0B"}
              fillOpacity={focusedId === a.id ? 0.3 : 0.13}
              stroke={focusedId === a.id ? "#EF4444" : "transparent"}
              strokeOpacity={0.8}
              onClick={() => onFocusAnomaly(focusedId === a.id ? null : a.id)}
              style={{ cursor: "pointer" }}
            />
          ))}

          <XAxis
            dataKey="t"
            type="number"
            scale="time"
            domain={["dataMin", "dataMax"]}
            ticks={ticks}
            tickFormatter={(t: number) => (spanDays > 1.5 ? shortDate(t) : hhmm(t))}
            tick={{ fill: "#64748B", fontSize: 11 }}
            axisLine={{ stroke: "#222A36" }}
            tickLine={false}
          />
          <YAxis
            tickFormatter={compact}
            tick={{ fill: "#64748B", fontSize: 11 }}
            axisLine={false}
            tickLine={false}
            width={56}
          />
          <Tooltip content={<Tip />} cursor={{ stroke: "#334155" }} />

          <Area
            dataKey="band"
            fill="#38BDF8"
            fillOpacity={0.1}
            stroke="none"
            isAnimationActive={false}
            connectNulls={false}
            name="Rango habitual (p25–p75)"
          />
          <Line
            dataKey="expected"
            stroke="#38BDF8"
            strokeWidth={1}
            strokeDasharray="4 4"
            dot={false}
            isAnimationActive={false}
            connectNulls={false}
            name="Esperado para esta hora"
          />
          <Line
            dataKey="v"
            stroke="#FF441F"
            strokeWidth={1.8}
            dot={false}
            isAnimationActive={false}
            connectNulls={false}
            name="Tiendas visibles"
          />
        </ComposedChart>
      </ResponsiveContainer>

      <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-[11px] text-slate-500">
        <span className="flex items-center gap-1.5">
          <span className="h-0.5 w-4 rounded bg-rappi" /> Tiendas visibles
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-0.5 w-4 rounded border-t border-dashed border-sky-400" /> Esperado para
          esa franja
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-4 rounded-sm bg-sky-400/20" /> Rango habitual p25–p75
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-4 rounded-sm bg-red-500/25" /> Incidente
        </span>
        <span className="ml-auto nums">
          {visible.length} puntos · {resolutionMin} min
          {points.length > visible.length && ` · ${points.length - visible.length} cortes por hueco`}
        </span>
      </div>
    </div>
  );
}
