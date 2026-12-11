"use client";

import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { DailySummary } from "@/lib/analytics";
import { compact, full } from "@/lib/format";

interface Props {
  data: DailySummary[];
  selectedDate: string | null;
  onSelectDate: (date: string | null) => void;
}

/**
 * Volumen diario en millones de tienda-hora (el área bajo la curva del día).
 *
 * Se usa esta métrica y no el pico porque el pico es engañoso: el lunes 2 tuvo un pico
 * decente y aun así operó por debajo de lo normal buena parte del día. El área sí
 * captura "cuánta disponibilidad hubo en total", que es lo que le importa al negocio.
 *
 * Las barras son el filtro de fecha: un clic enfoca el día en el gráfico principal.
 * Un control de filtro que además es una visualización gasta menos pantalla que los dos
 * por separado.
 */
export default function DailyBars({ data, selectedDate, onSelectDate }: Props) {
  return (
    <div className="h-[220px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="#1B2330" vertical={false} />
          <XAxis
            dataKey="date"
            tickFormatter={(d: string) => d.slice(8)}
            tick={{ fill: "#64748B", fontSize: 11 }}
            axisLine={{ stroke: "#222A36" }}
            tickLine={false}
          />
          <YAxis
            tickFormatter={(v: number) => `${v} M`}
            tick={{ fill: "#64748B", fontSize: 11 }}
            axisLine={false}
            tickLine={false}
            width={56}
          />
          <Tooltip
            cursor={{ fill: "#ffffff08" }}
            contentStyle={{
              background: "#0B0E14",
              border: "1px solid #222A36",
              borderRadius: 8,
              fontSize: 12,
            }}
            labelFormatter={(d: string) => {
              const row = data.find((x) => x.date === d);
              return row ? `${row.weekday} ${d.slice(8)} · pico ${compact(row.peak)}` : d;
            }}
            formatter={(v: number) => [`${full(v)} M tienda-hora`, "Volumen"]}
          />
          <Bar
            dataKey="storeHoursMillions"
            radius={[3, 3, 0, 0]}
            isAnimationActive={false}
            onClick={(d: { date: string }) => onSelectDate(selectedDate === d.date ? null : d.date)}
            cursor="pointer"
          >
            {data.map((d) => (
              <Cell
                key={d.date}
                /* Fin de semana en tono apagado: el patrón semanal se lee sin leyenda. */
                fill={selectedDate === d.date ? "#FF441F" : d.isWeekend ? "#475569" : "#64748B"}
              />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
      <p className="mt-1.5 text-[11px] text-slate-500">
        Clic en una barra para enfocar el día. Gris oscuro = fin de semana.
        {" "}El 11 es parcial: los datos cortan a las 15:00.
      </p>
    </div>
  );
}
