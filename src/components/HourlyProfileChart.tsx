"use client";

import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { HourlyProfile } from "@/lib/analytics";
import { compact, full } from "@/lib/format";

/**
 * Curva de un día típico: mediana por hora con su banda p25–p75.
 *
 * Es el gráfico que justifica toda la metodología del proyecto en un vistazo. La
 * campana va de ~14 K tiendas a las 06:00 a 5,57 M a las 16:00, así que **ningún
 * umbral fijo puede servir**: el que dispare de madrugada dispara siempre, y el que no,
 * no detecta nada de tarde. De acá sale la decisión de medir todo contra un baseline
 * por franja horaria (D5).
 *
 * El ancho de la banda también cuenta algo: a las 16:00 los once días se parecen
 * muchísimo, mientras que en la rampa de cierre nocturna cada día baja a su propio
 * ritmo. Esa dispersión desigual es la razón de ser del segundo criterio del detector
 * (D5b): un +130 % a las 23:50 es ruido normal, un −30 % a las 16:00 es una emergencia.
 */
export default function HourlyProfileChart({ data }: { data: HourlyProfile[] }) {
  const rows = data.map((h) => ({ ...h, band: [h.p25, h.p75] as [number, number] }));

  return (
    <div className="h-[220px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="#1B2330" vertical={false} />
          <XAxis
            dataKey="hour"
            tickFormatter={(h: number) => `${String(h).padStart(2, "0")}h`}
            tick={{ fill: "#64748B", fontSize: 11 }}
            axisLine={{ stroke: "#222A36" }}
            tickLine={false}
            minTickGap={16}
          />
          <YAxis
            tickFormatter={compact}
            tick={{ fill: "#64748B", fontSize: 11 }}
            axisLine={false}
            tickLine={false}
            width={56}
          />
          <Tooltip
            contentStyle={{
              background: "#0B0E14",
              border: "1px solid #222A36",
              borderRadius: 8,
              fontSize: 12,
            }}
            labelFormatter={(h) => `${String(h).padStart(2, "0")}:00 — hora de Bogotá`}
            formatter={(value: number, name: string) =>
              name === "band" ? null : [full(value), "Mediana histórica"]
            }
          />
          <Area
            dataKey="band"
            fill="#38BDF8"
            fillOpacity={0.12}
            stroke="none"
            isAnimationActive={false}
          />
          <Line
            dataKey="median"
            stroke="#38BDF8"
            strokeWidth={2}
            dot={{ r: 2, fill: "#38BDF8" }}
            isAnimationActive={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
