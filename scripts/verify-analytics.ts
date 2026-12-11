/** Gate de Fase B: contrastar analytics.ts contra docs/00-hallazgos-datos.md. */
import {
  getOverview, getSeries, getDailySummary, getHourlyProfile,
  findAnomalies, comparePeriods, resolveDate, dayRange,
} from "../src/lib/analytics";

let fails = 0;
const check = (label: string, actual: unknown, expected: unknown) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) fails++;
  console.log(`${ok ? "OK  " : "FAIL"}  ${label.padEnd(44)} ${JSON.stringify(actual)}${ok ? "" : `  (esperado ${JSON.stringify(expected)})`}`);
};

const o = getOverview();
console.log("\n== Overview ==");
check("archivos ingeridos", o.ingestion.filesIngested, 201);
check("puntos únicos 10s", o.ingestion.uniqueRawPoints, 67141);
check("duplicados en conflicto", o.ingestion.duplicatesConflicting, 0);
check("puntos servidos 1min", o.ingestion.servedPoints, 11209);
check("días cubiertos", o.daysCovered, 11);
check("rango", [o.fromDate, o.toDate], ["2026-02-01", "2026-02-11"]);
check("incidentes", o.anomalyCount, 8);
check("huecos", o.gapCount, 14);
console.log(`      cobertura ${o.coveragePct}% · pico ${o.peak.toLocaleString()} · mediana ${o.median.toLocaleString()} · ${o.gapHours} h sin dato`);

console.log("\n== Incidentes (orden por severidad) ==");
const anomalies = findAnomalies();
check("total", anomalies.length, 8);
check("todos son caídas", anomalies.every((a) => a.type === "drop"), true);
for (const a of anomalies) {
  const d = new Date(a.start * 1000 - 5 * 3600 * 1000).toISOString().slice(0, 16).replace("T", " ");
  console.log(`      ${a.severity.padEnd(8)} ${d}  ${String(a.durationMin).padStart(3)} min  ${String(a.worstDeviationPct).padStart(6)}%  score ${a.worstRobustScore}`);
}
const worst = anomalies[0];
check("el peor es el mar 10", [worst.worstDeviationPct, worst.durationMin], [-69, 70]);
check("críticos", findAnomalies({ minSeverity: "critical" }).length, 3);
check('sortBy "impact" -> el lunes 2 encabeza', findAnomalies({ sortBy: "impact" })[0].durationMin, 229);
check('sortBy "severity" -> el martes 10 encabeza', findAnomalies()[0].durationMin, 70);

console.log("\n== Resolución de fechas en lenguaje natural ==");
check('resolveDate("martes 10")', resolveDate("martes 10"), "2026-02-10");
check('resolveDate("el lunes")  -> el más reciente', resolveDate("el lunes"), "2026-02-09");
check('resolveDate("2026-02-06")', resolveDate("2026-02-06"), "2026-02-06");
check('resolveDate("Medellín")', resolveDate("Medellín"), null);
check("incidentes del 10 feb", findAnomalies({ date: "martes 10" }).length, 1);
check("incidentes del lunes 2", findAnomalies({ date: "2026-02-02" }).length, 5);

console.log("\n== Serie y huecos ==");
const full = getSeries();
check("agrupa a <=1500 puntos", full.points.length <= 1500 + 20, true);
check("inserta cortes de hueco", full.points.some((p) => p.v === null), true);
const day10 = dayRange("2026-02-10")!;
const s10 = getSeries({ from: day10.from, to: day10.to });
check("un día -> resolución 1 min", s10.resolutionMin, 1);
console.log(`      rango completo: ${full.points.length} pts @ ${full.resolutionMin} min · 10 feb: ${s10.points.length} pts @ ${s10.resolutionMin} min`);

console.log("\n== Agregados por día ==");
const daily = getDailySummary();
check("11 días", daily.length, 11);
const vie6 = daily.find((d) => d.date === "2026-02-06")!;
check("viernes 6 es el pico del periodo", vie6.peak, Math.max(...daily.map((d) => d.peak)));
check("viernes 6 es viernes", vie6.weekday, "Viernes");
const lun2 = daily.find((d) => d.date === "2026-02-02")!;
console.log(`      lun 2: mediana ${lun2.median.toLocaleString()} vs vie 6: ${vie6.median.toLocaleString()}`);

console.log("\n== Perfil horario ==");
const hp = getHourlyProfile();
const peakHour = hp.reduce((a, b) => (b.median > a.median ? b : a));
check("hora pico", peakHour.hour, 16);
check("perfil sin horas de madrugada vacías", hp.length, 19);

console.log("\n== Comparación encadenada ==");
const cmp = comparePeriods({ a: "viernes 6", b: "domingo 8" })!;
check("resuelve ambos días", [cmp.a.label, cmp.b.label], ["2026-02-06", "2026-02-08"]);
console.log(`      vie 6 vs dom 8 -> mediana ${cmp.deltas.medianPct > 0 ? "+" : ""}${cmp.deltas.medianPct}% · pico ${cmp.deltas.peakPct}% · volumen ${cmp.deltas.storeHoursPct}%`);
check("comparación inválida devuelve null", comparePeriods({ a: "Medellín", b: "Cali" }), null);

console.log(`\n${fails === 0 ? "TODOS LOS CHEQUEOS PASARON" : `${fails} CHEQUEOS FALLARON`}\n`);
process.exit(fails === 0 ? 0 : 1);
