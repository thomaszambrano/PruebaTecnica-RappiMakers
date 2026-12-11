/**
 * Formateo para presentación. Separado de la capa analítica a propósito: analytics.ts
 * devuelve números y epochs, nunca cadenas con formato. Así el chatbot recibe valores
 * crudos que puede comparar, y la UI decide cómo se ven.
 */
import { toLocal } from "./time";

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const WEEKDAYS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];

/** 5.573.400 -> "5,57 M". Un eje con 7 dígitos por etiqueta es ilegible. */
export function compact(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(2).replace(".", ",")} M`;
  if (abs >= 1_000) return `${Math.round(value / 1_000)} K`;
  return String(Math.round(value));
}

/** Separador de miles en formato colombiano: 5.573.400 */
export function full(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return Math.round(value).toLocaleString("es-CO");
}

export function signedPct(value: number): string {
  return `${value > 0 ? "+" : ""}${String(value).replace(".", ",")} %`;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "14:35" en hora de Bogotá. */
export function hhmm(epochSec: number): string {
  const d = toLocal(epochSec);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** "mar 10 feb" */
export function shortDate(epochSec: number): string {
  const d = toLocal(epochSec);
  return `${WEEKDAYS[d.getUTCDay()].slice(0, 3).toLowerCase()} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** "mar 10 feb · 15:27" */
export function dateTime(epochSec: number): string {
  return `${shortDate(epochSec)} · ${hhmm(epochSec)}`;
}

/** "2026-02-10" -> "Martes 10 de febrero" */
export function longDate(dateKeyStr: string): string {
  const [, m, d] = dateKeyStr.split("-").map(Number);
  const ms = Date.parse(`${dateKeyStr}T12:00:00.000Z`);
  const names = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio",
    "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
  return `${WEEKDAYS[new Date(ms).getUTCDay()]} ${d} de ${names[m - 1]}`;
}

export function duration(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

export const SEVERITY_LABEL = { critical: "Crítico", major: "Mayor", minor: "Menor" } as const;

export const SEVERITY_STYLE = {
  critical: "bg-red-500/15 text-red-300 border-red-500/30",
  major: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  minor: "bg-slate-500/15 text-slate-300 border-slate-500/30",
} as const;
