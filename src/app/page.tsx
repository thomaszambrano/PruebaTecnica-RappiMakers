/**
 * Página servidor.
 *
 * Es un Server Component a propósito: `analytics.ts` importa `dataset.json` (242 KB),
 * y si esta página fuera cliente ese JSON entraría al bundle del browser. Acá se lee
 * en el servidor durante el render y solo viaja el resultado ya recortado.
 *
 * No hay `fetch` ni API intermedia para el dashboard: el dato es estático y conocido
 * en build, así que una llamada HTTP a nuestro propio servidor sería latencia regalada.
 */
import {
  allBaseline,
  findAnomalies,
  getDailySummary,
  getHourlyProfile,
  getOverview,
  rawSeries,
} from "@/lib/analytics";
import Dashboard from "@/components/Dashboard";

export default function Page() {
  return (
    <Dashboard
      overview={getOverview()}
      daily={getDailySummary()}
      hourlyProfile={getHourlyProfile()}
      /* Sin filtro: el cliente los filtra en memoria al mover el rango. Son 8 registros. */
      anomalies={findAnomalies()}
      /* La serie completa a 1 min. El filtro por día tiene que ser instantáneo. */
      series={rawSeries}
      baseline={allBaseline}
    />
  );
}
