# 02 — Plan de construcción paso a paso

Estado vivo del proyecto. Cada paso dice **qué archivo toca**, **qué debe quedar
funcionando** y **cómo se verifica**.

Leyenda: `[x]` hecho · `[~]` en curso · `[ ]` pendiente

---

## Paso 0 — Análisis exploratorio `[x]`

Perfilar los 201 CSV antes de escribir la app.

**Resultado:** `docs/00-hallazgos-datos.md`

**Hallazgos que condicionan todo lo demás:**
- Una sola métrica global `synthetic_monitoring_visible_stores`, sin dimensión de tienda.
- 67.141 puntos únicos, 1.987 duplicados, **0 conflictos**.
- Ciclo diario dominante → el baseline debe ser por franja horaria.
- Huecos nocturnos de 6 h → hay que romper la serie.
- 8 incidentes reales, el peor el **mar 10 feb, −69 % durante 70 min en hora pico**.

---

## Paso 1 — Scaffolding `[x]`

```
rappi-dashboard/
├── CLAUDE.md                  # contexto que Claude Code autocarga
├── docs/
│   ├── 00-hallazgos-datos.md
│   ├── 01-decisiones.md
│   └── 02-plan-construccion.md
├── data/raw/                  # 201 CSV originales
├── scripts/build-data.ts      # pipeline de ingesta
├── src/
│   ├── app/
│   │   ├── api/chat/route.ts  # endpoint del chatbot
│   │   ├── layout.tsx
│   │   └── page.tsx
│   ├── components/
│   ├── lib/
│   └── data/dataset.json      # generado, no editar a mano
└── package.json
```

**Verificación:** `npm install` termina sin errores.

---

## Paso 2 — Pipeline de ingesta `[x]`

**Archivo:** `scripts/build-data.ts`

Lee los 201 CSV → deduplica por timestamp → downsample a 1 min → calcula baseline,
anomalías y agregados → escribe `src/data/dataset.json`.

Subtareas:
- [x] Parser de CSV que respeta comillas (los headers tienen comas adentro del paréntesis)
- [x] Parseo de timestamps de SignalFx (descartar el sufijo localizado)
- [x] Deduplicación con reporte de conflictos
- [x] Downsample a 1 min por promedio
- [x] Detección de huecos > 2 min
- [x] Baseline: mediana + IQR por franja de 10 min
- [x] Detector de anomalías: doble criterio (±20 % **y** >2 IQR), ≥10 min, baseline ≥ 50 K
- [x] Severidad por magnitud × duración
- [x] Agregados por día y perfil horario

**Verificación:**
```bash
npm run build:data
```
Debe imprimir: 201 archivos, 67.141 puntos únicos, **0 duplicados en conflicto**,
11.209 puntos a 1 min, 14 huecos, **8 incidentes**.

El detector pasó por una corrección importante durante la construcción (ver D5b en
`docs/01-decisiones.md`): la primera versión rankeaba tres artefactos nocturnos por
encima del incidente real. **Buen material para la presentación.**

> **Pendiente de calibración:** el umbral de 2 IQR se ajustó con sólo 11 días de
> historia por franja. Con más datos convendría subirlo. Si se cambia, verificar que el
> incidente del 10 feb siga saliendo como **un solo episodio** de ~70 min y no
> fragmentado.

---

## Paso 3 — Capa analítica determinista `[ ]`

**Archivo:** `src/lib/analytics.ts`

Funciones TypeScript puras sobre `dataset.json`. **Es la pieza central del proyecto:**
el dashboard la usa para pintar y el chatbot la expone como herramientas al LLM. Una
sola fuente de verdad → el chat y el gráfico nunca pueden contradecirse.

Funciones:
- [ ] `getOverview()` — rango, pico, mediana, totales, conteo de incidentes
- [ ] `getSeries({ from, to })` — serie temporal con cortes en los huecos
- [ ] `getDailySummary({ date? })` — métricas por día
- [ ] `getHourlyProfile()` — curva mediana por hora + p25/p75
- [ ] `findAnomalies({ from?, to?, minSeverity?, type? })` — incidentes filtrados
- [ ] `comparePeriods({ a, b })` — comparación entre dos rangos
- [ ] `getValueAt({ timestamp })` — valor puntual vs su baseline

Reglas: sin efectos secundarios, sin `Date.now()`, sin acceso a red. Mismo input →
mismo output, siempre. Eso es lo que hace auditables las respuestas del chatbot.

**Verificación:** los números que devuelve coinciden con `docs/00-hallazgos-datos.md`.

---

## Paso 4 — Dashboard `[ ]`

**Archivos:** `src/app/page.tsx`, `src/components/*`

- [ ] **Fila de KPIs** — pico del periodo, mediana, incidentes, cobertura
- [ ] **Serie temporal principal** (Recharts) con banda de baseline, incidentes
      resaltados y **cortes visibles en los huecos**
- [ ] **Perfil horario** — curva mediana con banda p25–p75
- [ ] **Comparación por día** — barras, fin de semana diferenciado
- [ ] **Tabla de incidentes** — ordenada por severidad, clickeable para enfocar el gráfico
- [ ] **Filtros** — rango de fechas, granularidad
- [ ] Nota visible sobre los **artefactos nocturnos** (D5) — honestidad sobre el método

**Verificación:** el incidente del mar 10 se ve a simple vista; los huecos nocturnos no
aparecen como línea continua.

---

## Paso 5 — Chatbot con tool calling `[ ]`

**Archivos:** `src/app/api/chat/route.ts`, `src/components/Chat.tsx`

- [ ] Definir el catálogo de herramientas (espejo del Paso 3) con JSON Schema
- [ ] Bucle de tool calling: el modelo puede encadenar varias llamadas antes de responder
- [ ] Prompt de sistema: contexto del dato + **instrucción de no inventar números** y de
      decir explícitamente qué no puede responder
- [ ] Acciones de UI en la respuesta (`focusRange`, `highlightAnomaly`) → D7
- [ ] UI de chat con preguntas sugeridas
- [ ] Mostrar qué herramienta se llamó (transparencia: el evaluador ve el mecanismo)

**Preguntas de prueba obligatorias:**
1. "¿Cuál fue el peor incidente del periodo?" → debe citar el mar 10, −69,0 %, 70 min
2. "¿Qué pasó el lunes 2?" → degradación sostenida de 229 min (3,8 h)
3. "¿A qué hora suele estar el pico?" → 15:00–16:00
4. "Compara el viernes con el domingo" → dos llamadas encadenadas
5. "¿Cuántas tiendas hay en Medellín?" → **debe decir que el dato no tiene esa dimensión**

La pregunta 5 es la más importante: prueba que el modelo **no inventa** cuando no puede
responder.

**Verificación:** ningún número de una respuesta sale de otro lado que no sea una llamada
de función.

---

## Paso 6 — Deploy `[ ]`

- [ ] `.gitignore` (excluir `.env.local`, `node_modules`, `.next`)
- [ ] `.env.example` con el nombre de la variable, sin el valor
- [ ] `README.md` — qué es, cómo correrlo, arquitectura en un diagrama
- [ ] Commit inicial y push a GitHub
- [ ] Importar el repo en Vercel
- [ ] Cargar `ANTHROPIC_API_KEY` en Vercel → Settings → Environment Variables
- [ ] Verificar el chatbot **en producción**, no sólo en local

**Trampa conocida:** si la key sólo está en `.env.local`, el dashboard despliega bien y
el chat falla en producción. `.env.local` no se sube al repo (correcto) y Vercel no lo
inventa. **Hay que cargarla a mano en Vercel.**

---

## Paso 7 — Presentación `[ ]`

Debe responder las tres preguntas del enunciado: **qué herramientas de AI, cómo las usé,
y por qué**.

Estructura propuesta:
1. **El dato** — qué es realmente y por qué no es lo que el enunciado insinúa
2. **El hallazgo** — el incidente del mar 10 y la degradación del lun 2
3. **La decisión central** — tool calling vs RAG, y por qué la similitud coseno no suma
4. **Demo** — la pregunta que el chatbot **se niega** a responder (prueba de no alucinar)
5. **Límites** — artefactos nocturnos, sin dimensión de tienda, qué haría distinto con
   más tiempo

Material fuente: `docs/01-decisiones.md` tiene la tabla resumen lista para una lámina.

---

## Orden de ejecución si el tiempo aprieta

Prioridad descendente — lo de arriba se entrega sí o sí:

1. Pipeline + capa analítica (Pasos 2–3) — **sin esto no hay nada**
2. Dashboard mínimo: KPIs + serie temporal + tabla de incidentes
3. Chatbot con 3–4 herramientas (overview, anomalías, resumen diario)
4. Deploy
5. Presentación
6. *Nice to have:* control de UI desde el chat, perfil horario, comparación de periodos

El chatbot con 4 herramientas bien hechas vale más que 8 a medias: lo que se evalúa es
el **criterio**, no el conteo.
