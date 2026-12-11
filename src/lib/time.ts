/**
 * Tiempo en America/Bogota (UTC-5). Ver D8 en docs/01-decisiones.md.
 *
 * Vive en su propio módulo, sin importar el dataset, porque lo usan tanto el servidor
 * (capa analítica, herramientas del chatbot) como el cliente (ejes del gráfico,
 * etiquetas). Si estuviera dentro de analytics.ts, importarlo desde un componente de
 * cliente arrastraría los 242 KB de dataset.json al bundle del browser.
 */

/**
 * Colombia no aplica horario de verano, así que un offset fijo es correcto todo el año.
 * No hace falta una librería de zonas horarias: sería peso extra para resolver un caso
 * que no existe acá.
 */
export const TZ_OFFSET_HOURS = -5;
const TZ_OFFSET_MS = TZ_OFFSET_HOURS * 3600 * 1000;
export const DAY_SEC = 86_400;

/**
 * Desplaza el instante a hora de Bogotá y devuelve un Date cuyos componentes **UTC**
 * son los locales. Es decir: siempre leer con getUTC*, nunca con getHours().
 *
 * Suena retorcido, pero es la única forma de obtener una hora local determinista sin
 * depender de la zona del navegador. Usar getHours() haría que el dashboard dijera
 * "el pico fue a las 16:00" en Bogotá y "a las 22:00" abierto desde Madrid.
 */
export function toLocal(epochSec: number): Date {
  return new Date(epochSec * 1000 + TZ_OFFSET_MS);
}

/** "2026-02-10" en hora de Bogotá. */
export function dateKey(epochSec: number): string {
  return toLocal(epochSec).toISOString().slice(0, 10);
}

export function hourOf(epochSec: number): number {
  return toLocal(epochSec).getUTCHours();
}

/** Franja de 10 minutos del día (0..143). Es la resolución del baseline (D5). */
export function slotOfDay(epochSec: number): number {
  const d = toLocal(epochSec);
  return d.getUTCHours() * 6 + Math.floor(d.getUTCMinutes() / 10);
}

export function weekdayIndex(epochSec: number): number {
  return toLocal(epochSec).getUTCDay();
}

/** "2026-02-10" -> [inicio, fin] del día en epoch segundos, hora de Bogotá. */
export function dayRange(date: string): { from: number; to: number } | null {
  const ms = Date.parse(`${date}T00:00:00.000Z`);
  if (Number.isNaN(ms)) return null;
  const from = Math.floor(ms / 1000) - TZ_OFFSET_MS / 1000;
  return { from, to: from + DAY_SEC - 1 };
}
