"use client";

import type { DailySummary } from "@/lib/analytics";
import { longDate } from "@/lib/format";

interface Props {
  days: DailySummary[];
  selectedDate: string | null;
  onSelectDate: (date: string | null) => void;
  resolutionMin: number;
}

/**
 * Filtro de rango — el cuarto elemento que pide el enunciado.
 *
 * Filtra en el cliente, sin ida y vuelta al servidor: la serie completa a 1 minuto son
 * 11.209 puntos que ya viajaron en la carga inicial. Una llamada de red por cada clic
 * de filtro agregaría latencia para recortar un arreglo que ya está en memoria.
 *
 * El contador de resolución se muestra porque cambia con el filtro: en el periodo
 * completo los puntos se agrupan para no pelear con el canvas, y al elegir un día se ve
 * el minuto a minuto. Decir cuál de las dos cosas estás mirando evita que alguien
 * compare la forma de dos gráficos con granularidad distinta.
 */
export default function RangeFilter({ days, selectedDate, onSelectDate, resolutionMin }: Props) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        onClick={() => onSelectDate(null)}
        className={`rounded-lg border px-3 py-1.5 text-xs transition ${
          selectedDate === null
            ? "border-rappi bg-rappi/15 text-rappi-soft"
            : "border-ink-line text-slate-400 hover:text-slate-200"
        }`}
      >
        Todo el periodo
      </button>

      <div className="flex flex-wrap gap-1">
        {days.map((d) => (
          <button
            key={d.date}
            onClick={() => onSelectDate(selectedDate === d.date ? null : d.date)}
            title={longDate(d.date)}
            className={`nums rounded-lg border px-2.5 py-1.5 text-xs transition ${
              selectedDate === d.date
                ? "border-rappi bg-rappi/15 text-rappi-soft"
                : d.isWeekend
                  ? "border-ink-line text-slate-600 hover:text-slate-300"
                  : "border-ink-line text-slate-400 hover:text-slate-200"
            }`}
          >
            {d.weekday.slice(0, 3)} {Number(d.date.slice(8))}
          </button>
        ))}
      </div>

      <span className="nums ml-auto text-[11px] text-slate-500">
        resolución {resolutionMin} min
      </span>
    </div>
  );
}
