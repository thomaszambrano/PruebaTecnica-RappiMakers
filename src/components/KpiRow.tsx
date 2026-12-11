import { compact, dateTime, full } from "@/lib/format";
import type { Overview } from "@/lib/analytics";

interface Props {
  overview: Overview;
}

function Card({
  label,
  value,
  detail,
  accent,
}: {
  label: string;
  value: string;
  detail: string;
  accent?: boolean;
}) {
  return (
    <div className="rounded-xl border border-ink-line bg-ink-soft/60 p-4">
      <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">{label}</p>
      <p className={`nums mt-1.5 text-2xl font-semibold ${accent ? "text-rappi" : "text-slate-100"}`}>
        {value}
      </p>
      <p className="mt-1 text-xs leading-snug text-slate-500">{detail}</p>
    </div>
  );
}

/**
 * Métricas clave — uno de los cuatro elementos que el enunciado pide explícitamente.
 *
 * "Cobertura" está acá y no escondida en una nota al pie a propósito: falta el 25 % del
 * periodo porque nadie exportó la ventana 00:06–06:11, y un lector que no lo sepa
 * interpretará los valles nocturnos como caídas. La limitación del dato se declara
 * arriba, no se disimula.
 */
export default function KpiRow({ overview }: Props) {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Card
        label="Pico del periodo"
        value={compact(overview.peak)}
        detail={`tiendas visibles · ${dateTime(overview.peakAt)}`}
        accent
      />
      <Card
        label="Mediana"
        value={compact(overview.median)}
        detail={`p95 ${compact(overview.p95)} · ${full(overview.totalStoreHoursMillions)} M tienda-hora`}
      />
      <Card
        label="Incidentes"
        value={String(overview.anomalyCount)}
        detail={`${overview.criticalCount} críticos · todos caídas`}
      />
      <Card
        label="Cobertura"
        value={`${String(overview.coveragePct).replace(".", ",")} %`}
        detail={`${overview.gapCount} huecos de export · ${String(overview.gapHours).replace(".", ",")} h sin dato`}
      />
    </div>
  );
}
