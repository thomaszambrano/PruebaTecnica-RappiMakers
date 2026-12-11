/**
 * Chatbot semántico sobre la serie de disponibilidad.
 *
 * ---------------------------------------------------------------------------
 * Por qué tool calling y no RAG (decisión D6, ver docs/01-decisiones.md)
 * ---------------------------------------------------------------------------
 * RAG recupera fragmentos de texto por similitud semántica. Acá las preguntas son
 * agregaciones numéricas sobre una serie de tiempo ("¿cuál fue el peor día?",
 * "¿cuánto cayó el martes?"). La similitud coseno no sabe sumar, no sabe ordenar y no
 * sabe comparar rangos de fechas. Meter la serie en el prompt tampoco: son 67.141
 * puntos, y un modelo que ve números crudos los promedia mal.
 *
 * Lo que sí hace el modelo es la parte genuinamente semántica: traducir
 * "¿qué pasó el martes?" a `find_anomalies({ date: "martes" })`. El cálculo lo hace
 * TypeScript. El modelo solo redacta el resultado.
 *
 * Propiedad que esto garantiza: **todo número de una respuesta es trazable a una
 * función.** El modelo nunca ve el dataset, solo la salida de un cálculo — así que no
 * tiene de dónde inventar una cifra. El campo `trace` de la respuesta lo hace visible
 * en la UI: no es decoración, es la evidencia de la afirmación anterior.
 */
import Anthropic from "@anthropic-ai/sdk";
import {
  comparePeriods,
  dateKey,
  datasetMeta,
  findAnomalies,
  getDailySummary,
  getHourlyProfile,
  getOverview,
  resolveDate,
} from "@/lib/analytics";

/**
 * Opus 5.5 con esfuerzo bajo.
 *
 * El trabajo cognitivo acá es elegir función y argumentos, no razonar matemática: la
 * matemática ya está resuelta y es determinista. Esfuerzo bajo mantiene la respuesta
 * en pocos segundos, que es lo que un chat necesita para no sentirse roto.
 */
const MODEL = "claude-opus-5-5";
const MAX_TOOL_ROUNDS = 6;

const client = new Anthropic();

/** Acción de UI que el modelo puede devolver junto a la respuesta. */
interface UiAction {
  date: string | null;
  anomalyId: string | null;
}

const SYSTEM = `Eres el asistente analítico de un dashboard de disponibilidad de tiendas de Rappi.
Respondes en español, en tono directo y breve (2-4 frases).
Texto plano: nada de markdown (ni **negritas**, ni ##, ni viñetas). La UI lo renderiza tal cual,
así que un asterisco se ve como un asterisco.

EL DATO (esto es todo lo que existe):
- Una única métrica agregada global: synthetic_monitoring_visible_stores — cuántas tiendas
  están visibles en la app en un instante.
- Periodo: ${dateKey(datasetMeta.from)} a ${dateKey(datasetMeta.to)}, zona horaria America/Bogota (UTC-5).
- NO hay dimensión de tienda, ciudad, país, categoría ni usuario. Es un solo número en el tiempo.

REGLAS DURAS:
1. Todo número que escribas tiene que venir de una herramienta que llamaste en este turno.
   Nunca estimes, nunca redondees de memoria, nunca completes una cifra que no recibiste.
2. Si la pregunta pide un desglose que el dato no tiene (por ciudad, por tienda, por país,
   por tipo de comercio), di explícitamente que esta métrica es un agregado global y que
   ese desglose no existe en los datos. No ofrezcas una aproximación ni inventes una cifra.
   Esto no es una limitación tuya: es una propiedad del dataset.
3. Si una herramienta devuelve vacío o null, dilo. No rellenes con el día más parecido.
4. Hay huecos de cobertura casi todas las noches (00:06-06:11): nadie exportó esa ventana.
   Son huecos de export, NO caídas de servicio. Nunca los describas como una caída.
5. El volumen normal depende muchísimo de la hora (casi cero a las 06:00, pico ~5,5 M a las
   16:00). Por eso una desviación siempre se mide contra la mediana de su misma franja
   horaria, nunca contra un promedio global. Si te piden comparar valores absolutos de horas
   distintas, aclaralo.
6. Cuando la respuesta se refiera a un día o a un incidente concreto, llama a
   focus_dashboard para que el gráfico se mueva a ese rango. Es parte de responder.`;

const tools: Anthropic.Beta.BetaToolUnion[] = [
  {
    name: "get_overview",
    description:
      "Panorama del periodo completo: rango de fechas, cobertura, pico y cuándo ocurrió, mediana, p95, total de tienda-hora, conteo de incidentes y de huecos. Úsalo para preguntas generales del tipo '¿cómo se vio el periodo?' o '¿cuál fue el máximo?'.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    strict: true,
  },
  {
    name: "get_daily_summary",
    description:
      "Estadísticas por día: mediana, pico, mínimo, tienda-hora, muestras y conteo de incidentes. Sin argumento devuelve los 11 días del periodo; con `date` devuelve solo ese día.",
    input_schema: {
      type: "object",
      properties: {
        date: {
          type: ["string", "null"],
          description:
            "Referencia al día tal como la dijo el usuario: '2026-02-10', '10', 'martes' o 'martes 10'. Pasa el texto del usuario sin convertirlo tú.",
        },
      },
      required: ["date"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "get_hourly_profile",
    description:
      "Perfil de un día típico: mediana, p25 y p75 de tiendas visibles por cada hora del día, agregando todo el periodo. Úsalo para '¿a qué hora es el pico?' o '¿cuándo hay menos tráfico?'.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    strict: true,
  },
  {
    name: "find_anomalies",
    description:
      "Incidentes detectados (desviaciones contra la mediana de su misma franja de 10 minutos). Devuelve inicio, fin, duración, peor desviación %, valor observado vs esperado y severidad. Ya viene ordenado: el primero de la lista es la respuesta a '¿cuál fue el peor?'.",
    input_schema: {
      type: "object",
      properties: {
        date: {
          type: ["string", "null"],
          description: "Limita a un día. Mismo formato que get_daily_summary. null = todo el periodo.",
        },
        minSeverity: {
          // `anyOf` y no `type: ["string","null"]`: con `strict: true` la API rechaza un
          // enum cuyo `type` sea una unión. Es la forma de decir "este enum, o null".
          anyOf: [{ type: "string", enum: ["critical", "major", "minor"] }, { type: "null" }],
          description: "Severidad mínima. null = todas.",
        },
        sortBy: {
          anyOf: [
            { type: "string", enum: ["severity", "impact", "chronological"] },
            { type: "null" },
          ],
          description:
            "'severity' (default): la caída más profunda primero — la lectura intuitiva de 'el peor'. 'impact': magnitud x duración, responde '¿cuál costó más?'. 'chronological': en orden de tiempo. Si el usuario pregunta por el peor sin aclarar, usa 'severity' y, si la respuesta cambia con 'impact', menciona las dos lecturas.",
        },
        limit: { type: ["integer", "null"], description: "Máximo de incidentes a devolver." },
      },
      required: ["date", "minSeverity", "sortBy", "limit"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "compare_periods",
    description:
      "Compara dos días: mediana, pico, tienda-hora e incidentes de cada uno, más la diferencia porcentual entre ellos. Para '¿cómo le fue al viernes contra el domingo?'.",
    input_schema: {
      type: "object",
      properties: {
        a: { type: "string", description: "Primer día, formato de get_daily_summary." },
        b: { type: "string", description: "Segundo día." },
      },
      required: ["a", "b"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "focus_dashboard",
    description:
      "Mueve el dashboard al rango del que estás hablando. Llámalo cuando tu respuesta mencione un día o un incidente concreto, para que el usuario vea en el gráfico lo que le estás contando.",
    input_schema: {
      type: "object",
      properties: {
        date: {
          type: ["string", "null"],
          description: "Día a enfocar en formato YYYY-MM-DD, tal como viene en los resultados.",
        },
        anomalyId: {
          type: ["string", "null"],
          description: "Id del incidente a resaltar, tal como viene en find_anomalies.",
        },
      },
      required: ["date", "anomalyId"],
      additionalProperties: false,
    },
    strict: true,
  },
];

/**
 * Despacho de herramientas.
 *
 * Es el único lugar donde se calcula algo. Cada rama llama a una función de
 * `analytics.ts` — ninguna hace aritmética propia, para que el chat y el dashboard
 * nunca puedan mostrar dos verdades distintas.
 */
function runTool(name: string, input: Record<string, unknown>, action: UiAction): unknown {
  switch (name) {
    case "get_overview":
      return getOverview();

    case "get_daily_summary": {
      const date = typeof input.date === "string" ? input.date : undefined;
      const rows = getDailySummary(date ? { date } : {});
      // El vacío es informativo: significa "no entendí esa fecha", no "no pasó nada".
      if (date && rows.length === 0) {
        return { error: `No pude resolver "${date}" a un día del periodo.`, days: [] };
      }
      return { days: rows };
    }

    case "get_hourly_profile":
      return { hours: getHourlyProfile() };

    case "find_anomalies": {
      const found = findAnomalies({
        date: typeof input.date === "string" ? input.date : undefined,
        minSeverity: (input.minSeverity as "critical" | "major" | "minor" | null) ?? undefined,
        sortBy: (input.sortBy as "severity" | "impact" | "chronological" | null) ?? undefined,
        limit: typeof input.limit === "number" ? input.limit : undefined,
      });
      return { count: found.length, anomalies: found };
    }

    case "compare_periods": {
      const result = comparePeriods({ a: String(input.a), b: String(input.b) });
      return (
        result ?? {
          error: `No pude resolver "${input.a}" y/o "${input.b}" a días del periodo.`,
        }
      );
    }

    case "focus_dashboard": {
      // La acción se acumula fuera del modelo: se la devolvemos a la UI, no al LLM.
      const raw = typeof input.date === "string" ? input.date : null;
      if (raw) action.date = resolveDate(raw);
      if (typeof input.anomalyId === "string") action.anomalyId = input.anomalyId;
      return { ok: true, focused: { date: action.date, anomalyId: action.anomalyId } };
    }

    default:
      return { error: `Herramienta desconocida: ${name}` };
  }
}

interface TraceEntry {
  tool: string;
  input: Record<string, unknown>;
}

export async function POST(req: Request) {
  if (!process.env.ANTHROPIC_API_KEY) {
    return Response.json(
      { error: "Falta ANTHROPIC_API_KEY en el entorno del servidor." },
      { status: 500 }
    );
  }

  let history: { role: "user" | "assistant"; content: string }[];
  try {
    const body = await req.json();
    history = Array.isArray(body?.messages) ? body.messages : [];
  } catch {
    return Response.json({ error: "Cuerpo inválido." }, { status: 400 });
  }

  if (history.length === 0) {
    return Response.json({ error: "No hay mensajes." }, { status: 400 });
  }

  /**
   * El historial que llega del cliente es solo texto: se descartan los bloques de
   * razonamiento y de herramientas de turnos anteriores. Cada turno arranca su propio
   * ciclo de herramientas, así que el modelo nunca arrastra un resultado viejo que ya
   * no corresponde a la pregunta nueva.
   */
  const messages: Anthropic.Beta.BetaMessageParam[] = history
    .slice(-12)
    .filter((m) => typeof m.content === "string" && m.content.trim() !== "")
    .map((m) => ({ role: m.role, content: m.content }));

  const action: UiAction = { date: null, anomalyId: null };
  const trace: TraceEntry[] = [];

  try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const response = await client.beta.messages.create({
        model: MODEL,
        max_tokens: 2048,
        system: SYSTEM,
        tools,
        messages,
        // Esfuerzo bajo: elegir función es fácil, y la latencia de un chat se nota.
        output_config: { effort: "low" },
        // Si un clasificador de seguridad rechaza el turno, la API lo reintenta en otro
        // modelo dentro de la misma llamada en vez de dejar al usuario sin respuesta.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });

      if (response.stop_reason === "refusal") {
        return Response.json({
          reply: "No puedo responder eso. Preguntame sobre la disponibilidad del periodo.",
          action: null,
          trace,
        });
      }

      /**
       * Se reinyecta `response.content` completo, no solo el texto: los bloques de
       * razonamiento tienen que volver intactos dentro del mismo turno o la API los
       * descarta y el modelo pierde el hilo entre llamadas a herramientas.
       */
      messages.push({ role: "assistant", content: response.content });

      if (response.stop_reason !== "tool_use") {
        const reply = response.content
          .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
          .map((b) => b.text)
          .join("\n")
          .trim();

        return Response.json({
          reply: reply || "No pude redactar una respuesta. Intentá de nuevo.",
          action: action.date || action.anomalyId ? action : null,
          trace,
        });
      }

      const calls = response.content.filter(
        (b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use"
      );

      // Todos los resultados vuelven en UN solo mensaje de usuario: partirlos en varios
      // le enseña al modelo a dejar de pedir herramientas en paralelo.
      const results: Anthropic.Beta.BetaContentBlockParam[] = calls.map((call) => {
        const input = (call.input ?? {}) as Record<string, unknown>;
        trace.push({ tool: call.name, input });
        try {
          return {
            type: "tool_result" as const,
            tool_use_id: call.id,
            content: JSON.stringify(runTool(call.name, input, action)),
          };
        } catch (err) {
          return {
            type: "tool_result" as const,
            tool_use_id: call.id,
            content: `Error ejecutando ${call.name}: ${(err as Error).message}`,
            is_error: true,
          };
        }
      });

      messages.push({ role: "user", content: results });
    }

    // Tope de seguridad: sin esto, un modelo que insiste en llamar herramientas deja
    // la request colgada y consumiendo tokens.
    return Response.json({
      reply:
        "Me enredé consultando los datos y no llegué a una respuesta. Probá con una pregunta más específica.",
      action: null,
      trace,
    });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) {
      return Response.json({ error: "La API key del servidor no es válida." }, { status: 500 });
    }
    if (err instanceof Anthropic.RateLimitError) {
      return Response.json(
        { error: "Demasiadas preguntas seguidas. Esperá unos segundos." },
        { status: 429 }
      );
    }
    if (err instanceof Anthropic.APIError) {
      console.error("[chat] API error", err.status, err.message);
      return Response.json({ error: "El modelo no respondió. Intentá de nuevo." }, { status: 502 });
    }
    console.error("[chat] error", err);
    return Response.json({ error: "Error inesperado en el servidor." }, { status: 500 });
  }
}
