"use client";

import { useMemo, useState } from "react";
import type { DailySummary, HourlyProfile, Overview } from "@/lib/analytics";
import type { Anomaly, Severity } from "@/lib/anomalies";
import { filterAndRank } from "@/lib/anomalies";
import { indexBaseline, shapeSeries, type BaselineSlot } from "@/lib/series";
import { dayRange } from "@/lib/time";
import { longDate } from "@/lib/format";
import KpiRow from "./KpiRow";
import RangeFilter from "./RangeFilter";
import AvailabilityChart from "./AvailabilityChart";
import HourlyProfileChart from "./HourlyProfileChart";
import DailyBars from "./DailyBars";
import IncidentTable from "./IncidentTable";
import Chat from "./Chat";

export interface DashboardProps {
  overview: Overview;
  daily: DailySummary[];
  hourlyProfile: HourlyProfile[];
  anomalies: Anomaly[];
  series: [number, number][];
  baseline: BaselineSlot[];
}

/**
 * Estado compartido del dashboard.
 *
 * Es lo que hace que el chatbot sea un componente **integrado** y no un widget pegado
 * al lado (D7): cuando el modelo responde sobre el martes 10, devuelve también una
 * acción de UI que entra por acá, y el gráfico se mueve solo a ese rango. La respuesta
 * en prosa y la evidencia visual quedan sincronizadas sin que el usuario tenga que
 * buscar nada.
 */
export interface FocusState {
  date: string | null;
  anomalyId: string | null;
}

export default function Dashboard({
  overview,
  daily,
  hourlyProfile,
  anomalies,
  series,
  baseline,
}: DashboardProps) {
  const [focus, setFocus] = useState<FocusState>({ date: null, anomalyId: null });
  const [sortBy, setSortBy] = useState<"severity" | "impact">("severity");
  const [severityFilter, setSeverityFilter] = useState<Severity | "all">("all");

  const baselineIndex = useMemo(() => indexBaseline(baseline), [baseline]);

  const range = useMemo(() => {
    if (focus.date) return dayRange(focus.date);
    // Al enfocar un incidente sin día elegido, se muestra su día completo:
    // un incidente aislado de su contexto diario no dice si fue raro o no.
    if (focus.anomalyId) {
      const a = anomalies.find((x) => x.id === focus.anomalyId);
      if (a) {
        const start = dayRange(new Date((a.start - 5 * 3600) * 1000).toISOString().slice(0, 10));
        if (start) return start;
      }
    }
    return null;
  }, [focus, anomalies]);

  /**
   * Re-agrupar 11.209 puntos es trabajo real, así que se memoiza contra el rango.
   * Es la misma función `shapeSeries` que usa la capa analítica del servidor: el
   * gráfico y las herramientas del LLM no pueden divergir.
   */
  const shaped = useMemo(
    () => shapeSeries(series, baselineIndex, { from: range?.from, to: range?.to }),
    [series, baselineIndex, range]
  );

  const visibleAnomalies = useMemo(
    () =>
      filterAndRank(anomalies, {
        from: range?.from,
        to: range?.to,
        minSeverity: severityFilter === "all" ? undefined : severityFilter,
        sortBy,
      }),
    [anomalies, range, severityFilter, sortBy]
  );

  /** Las franjas del gráfico ignoran el filtro de severidad: el contexto visual completo importa. */
  const chartAnomalies = useMemo(
    () => filterAndRank(anomalies, { from: range?.from, to: range?.to, sortBy: "chronological" }),
    [anomalies, range]
  );

  const title = focus.date ? longDate(focus.date) : "1 al 11 de febrero de 2026";

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-6 lg:px-8 lg:py-10">
      <header className="mb-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-[0.18em] text-rappi">
              Rappi · Monitoreo de disponibilidad
            </p>
            <h1 className="mt-1 text-2xl font-semibold text-slate-100 lg:text-3xl">
              Tiendas visibles en el tiempo
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="nums text-xs text-slate-500">
              <code className="text-slate-400">{overview.metric}</code>
              <span className="mx-2 text-slate-700">|</span>
              {overview.timezone}
            </p>
            {/* El enunciado pide explicar qué AI se usó y por qué: la presentación viaja
                con el deploy, así que el link entregado ya la incluye. */}
            <a
              href="/presentacion.html"
              className="rounded-full border border-ink-line px-3 py-1 text-xs text-slate-400 transition hover:border-rappi hover:text-rappi"
            >
              Cómo se construyó →
            </a>
          </div>
        </div>
      </header>

      <KpiRow overview={overview} />

      <section className="mt-4 rounded-xl border border-ink-line bg-ink-soft/40 p-4 lg:p-5">
        <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-200">{title}</h2>
          {focus.anomalyId && (
            <button
              onClick={() => setFocus({ date: null, anomalyId: null })}
              className="text-xs text-rappi-soft hover:underline"
            >
              Quitar el enfoque
            </button>
          )}
        </div>

        <div className="mb-4">
          <RangeFilter
            days={daily}
            selectedDate={focus.date}
            onSelectDate={(date) => setFocus({ date, anomalyId: null })}
            resolutionMin={shaped.resolutionMin}
          />
        </div>

        <AvailabilityChart
          points={shaped.points}
          anomalies={chartAnomalies}
          resolutionMin={shaped.resolutionMin}
          focusedId={focus.anomalyId}
          onFocusAnomaly={(id) => setFocus((f) => ({ ...f, anomalyId: id }))}
        />
      </section>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <section className="rounded-xl border border-ink-line bg-ink-soft/40 p-4 lg:p-5">
          <h2 className="text-sm font-semibold text-slate-200">Un día típico</h2>
          <p className="mb-3 mt-1 text-xs text-slate-500">
            Mediana por hora con su rango habitual. De casi cero a las 06:00 a 5,57 M a las 16:00 —
            por eso ningún umbral fijo sirve como alerta.
          </p>
          <HourlyProfileChart data={hourlyProfile} />
        </section>

        <section className="rounded-xl border border-ink-line bg-ink-soft/40 p-4 lg:p-5">
          <h2 className="text-sm font-semibold text-slate-200">Volumen por día</h2>
          <p className="mb-3 mt-1 text-xs text-slate-500">
            Millones de tienda-hora: el área bajo la curva del día. Captura degradaciones
            sostenidas que un pico alto esconde.
          </p>
          <DailyBars
            data={daily}
            selectedDate={focus.date}
            onSelectDate={(date) => setFocus({ date, anomalyId: null })}
          />
        </section>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[1.55fr_1fr]">
        <section className="rounded-xl border border-ink-line bg-ink-soft/40 p-4 lg:p-5">
          <h2 className="mb-3 text-sm font-semibold text-slate-200">
            Incidentes detectados{" "}
            <span className="nums font-normal text-slate-500">({visibleAnomalies.length})</span>
          </h2>
          <IncidentTable
            anomalies={visibleAnomalies}
            focusedId={focus.anomalyId}
            onFocus={(id) => setFocus((f) => ({ ...f, anomalyId: id }))}
            sortBy={sortBy}
            onSortChange={setSortBy}
            severityFilter={severityFilter}
            onSeverityChange={setSeverityFilter}
          />
        </section>

        <Chat onFocus={setFocus} focus={focus} />
      </div>

      <footer className="mt-6 rounded-xl border border-ink-line/60 bg-ink-soft/20 p-4 text-[11px] leading-relaxed text-slate-500">
        <p className="mb-1.5 font-medium text-slate-400">Trazabilidad del dato</p>
        <p className="nums">
          {overview.ingestion.filesIngested} exports de SignalFx →{" "}
          {overview.ingestion.uniqueRawPoints.toLocaleString("es-CO")} puntos únicos a{" "}
          {overview.ingestion.sourceResolutionSeconds} s →{" "}
          {overview.ingestion.servedPoints.toLocaleString("es-CO")} puntos a{" "}
          {overview.ingestion.servedResolutionSeconds / 60} min.{" "}
          {overview.ingestion.duplicatesIdentical.toLocaleString("es-CO")} timestamps duplicados
          entre archivos, <strong className="text-slate-400">cero en conflicto</strong> — el mismo
          instante siempre trajo el mismo valor, así que deduplicar por timestamp es seguro.
        </p>
        <p className="mt-2">
          Los huecos de cobertura (00:06–06:11 casi todas las noches) se dibujan como cortes de la
          línea, no como caídas a cero: nadie exportó esa ventana. La métrica es un agregado global
          sin dimensión de tienda, ciudad ni país, así que no hay desgloses geográficos —
          inventarlos sería el error más fácil de cometer con estos datos.
        </p>
      </footer>
    </div>
  );
}
