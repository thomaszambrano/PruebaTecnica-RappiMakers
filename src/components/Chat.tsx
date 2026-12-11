"use client";

import { useEffect, useRef, useState } from "react";
import type { FocusState } from "./Dashboard";

interface ChatProps {
  onFocus: (focus: FocusState) => void;
  focus: FocusState;
}

interface TraceEntry {
  tool: string;
  input: Record<string, unknown>;
}

interface Msg {
  role: "user" | "assistant";
  content: string;
  /** Qué funciones se ejecutaron para producir esta respuesta. */
  trace?: TraceEntry[];
}

/**
 * Preguntas sugeridas.
 *
 * No son decoración: son las cinco que demuestran cada capacidad distinta. La última
 * existe para mostrar lo que el chatbot **se niega** a responder — el dato es un
 * agregado global sin dimensión geográfica, y negarse es la respuesta correcta.
 */
const SUGGESTIONS = [
  "¿Cuál fue el peor incidente del periodo?",
  "¿Qué pasó el lunes 2?",
  "¿A qué hora suele estar el pico?",
  "Compará el viernes con el domingo",
  "¿Cuántas tiendas hay en Medellín?",
];

const GREETING =
  "Preguntame sobre la disponibilidad del 1 al 11 de febrero. Cada número que te dé sale de una función del dataset, nunca de mi memoria — y podés ver cuál.";

export default function Chat({ onFocus, focus }: ChatProps) {
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openTrace, setOpenTrace] = useState<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [messages, busy]);

  async function send(text: string) {
    const question = text.trim();
    if (!question || busy) return;

    // El historial se arma antes de la llamada para enviarlo completo: la API no
    // guarda estado, así que cada request lleva la conversación entera.
    const next: Msg[] = [...messages, { role: "user", content: question }];
    setMessages(next);
    setInput("");
    setBusy(true);
    setError(null);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: next.map(({ role, content }) => ({ role, content })),
        }),
      });
      const data = await res.json();

      if (!res.ok || data.error) {
        setError(data.error ?? "No pude consultar los datos.");
        return;
      }

      setMessages([...next, { role: "assistant", content: data.reply, trace: data.trace ?? [] }]);

      // Acá el chat deja de ser un widget al lado y pasa a manejar el dashboard.
      if (data.action) {
        onFocus({ date: data.action.date ?? null, anomalyId: data.action.anomalyId ?? null });
      }
    } catch {
      setError("No hay conexión con el servidor.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex h-[560px] flex-col rounded-xl border border-ink-line bg-ink-soft/40 p-4 lg:p-5">
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-200">Preguntale a los datos</h2>
        {(focus.date || focus.anomalyId) && (
          <span className="nums rounded-full border border-rappi/30 bg-rappi/10 px-2 py-0.5 text-[10px] text-rappi-soft">
            gráfico enfocado
          </span>
        )}
      </div>

      <div ref={scroller} className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
        {messages.length === 0 && (
          <>
            <p className="text-xs leading-relaxed text-slate-500">{GREETING}</p>
            <div className="flex flex-col gap-1.5 pt-1">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  onClick={() => send(s)}
                  className="rounded-lg border border-ink-line bg-ink/40 px-3 py-2 text-left text-xs text-slate-300 transition hover:border-rappi/40 hover:text-slate-100"
                >
                  {s}
                </button>
              ))}
            </div>
          </>
        )}

        {messages.map((m, i) => (
          <div key={i} className={m.role === "user" ? "flex justify-end" : ""}>
            <div
              className={
                m.role === "user"
                  ? "max-w-[85%] rounded-lg rounded-br-sm bg-rappi/15 px-3 py-2 text-xs text-slate-100"
                  : "max-w-[92%] text-xs leading-relaxed text-slate-300"
              }
            >
              <p className="whitespace-pre-wrap">{m.content}</p>

              {/* La trazabilidad expuesta: qué función produjo cada número. */}
              {m.role === "assistant" && m.trace && m.trace.length > 0 && (
                <div className="mt-1.5">
                  <button
                    onClick={() => setOpenTrace(openTrace === i ? null : i)}
                    className="text-[10px] text-slate-500 underline decoration-dotted hover:text-slate-300"
                  >
                    {openTrace === i ? "ocultar" : `calculado con ${m.trace.length} llamada${m.trace.length > 1 ? "s" : ""}`}
                  </button>
                  {openTrace === i && (
                    <ul className="nums mt-1.5 space-y-1 rounded-lg border border-ink-line/70 bg-ink/50 p-2 text-[10px] text-slate-500">
                      {m.trace.map((t, k) => (
                        <li key={k}>
                          <code className="text-slate-400">{t.tool}</code>
                          {"("}
                          {Object.entries(t.input)
                            .filter(([, v]) => v !== null && v !== undefined)
                            .map(([key, v]) => `${key}: ${JSON.stringify(v)}`)
                            .join(", ")}
                          {")"}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </div>
        ))}

        {busy && <p className="text-xs text-slate-500">Consultando los datos…</p>}
        {error && (
          <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {error}
          </p>
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
        className="mt-3 flex gap-2"
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="¿Qué pasó el martes 10?"
          disabled={busy}
          className="min-w-0 flex-1 rounded-lg border border-ink-line bg-ink/60 px-3 py-2 text-xs text-slate-100 outline-none transition placeholder:text-slate-600 focus:border-rappi/50 disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={busy || input.trim() === ""}
          className="rounded-lg bg-rappi px-3 py-2 text-xs font-medium text-white transition hover:bg-rappi-soft disabled:opacity-40"
        >
          Enviar
        </button>
      </form>
    </section>
  );
}
