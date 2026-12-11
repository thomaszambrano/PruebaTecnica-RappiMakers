# Disponibilidad de tiendas · Prueba técnica Rappi Makers 2026

Dashboard de disponibilidad histórica de tiendas + chatbot semántico que responde
preguntas sobre esos mismos datos, en una sola app.

**Autor:** Thomas Osorio Zambrano

| Entregable | Link |
|---|---|
| App desplegada | <https://rappi-store-availability.vercel.app> |
| Presentación — qué AI usé, cómo y por qué | <https://rappi-store-availability.vercel.app/presentacion.html> |
| Repo | <https://github.com/thomaszambrano/PruebaTecnica-RappiMakers> |

La presentación es un HTML autocontenido (`public/presentacion.html`): viaja con el
deploy y también abre desde el archivo suelto, sin servidor ni dependencias.

---

## Lo primero que hay que saber del dato

El enunciado dice que *"cada cambio de estado (online/offline) genera un registro"*.
El dato real no es eso, y la diferencia cambia todo el diseño.

Son **201 exports de SignalFx de una única métrica agregada global**:
`synthetic_monitoring_visible_stores`, una muestra cada 10 segundos, del 1 al 11 de
febrero de 2026. **No hay dimensión de tienda, ciudad, país ni categoría.** Es un solo
número en el tiempo.

Consecuencia directa: cualquier gráfico que prometiera un desglose geográfico sería
inventado, y el chatbot se niega explícitamente a producirlo. Esa negativa es una de las
cinco preguntas de demo, a propósito.

Tres hechos más que condicionan todo:

1. **Los 201 archivos se solapan.** 1.987 timestamps aparecen en más de un archivo, con
   **cero conflictos de valor**: el mismo instante siempre trae el mismo número. Eso es
   lo que valida que deduplicar por timestamp sea seguro. Resultado: 67.141 puntos únicos.
2. **Faltan 00:06–06:11 casi todas las noches** — 62,2 h de 248,8. Son huecos de export,
   no caídas. La serie se **corta** en ellos; dibujarlos como una bajada a cero sería
   mentir con un gráfico.
3. **El volumen depende brutalmente de la hora**: ~14 K tiendas visibles a las 06:00,
   pico de 5,57 M entre 15:00 y 16:00. Por eso **un promedio global no sirve de
   referencia**: 2 M tiendas es normal a las 11:00 y es una catástrofe a las 16:00. Todo
   el análisis se hace contra un baseline por franja de 10 minutos.

### Incidentes encontrados

8 en total, todos caídas. Los tres críticos:

| Cuándo | Duración | Peor desviación |
|---|---|---|
| Mar 10 feb, 15:27–16:37 | 70 min | **−69,0 %** |
| Lun 2 feb, 16:40–20:29 | 229 min | −28,3 % |
| Dom 8 feb, 18:29–19:00 | 31 min | −54,5 % |

El detector usa **doble criterio**: desviación > 20 % **y** más de 2 IQR respecto a la
dispersión natural de esa franja horaria. El segundo es el que importa: con solo el
porcentaje, tres picos nocturnos que eran variabilidad normal salían rankeados por
encima del incidente real del martes.

---

## Por qué el chatbot usa tool calling y no RAG

RAG recupera fragmentos de texto por similitud semántica. Acá las preguntas son
**agregaciones numéricas sobre una serie de tiempo** ("¿cuál fue el peor día?", "¿cuánto
cayó el martes?"). La similitud coseno no sabe sumar, no sabe ordenar y no sabe comparar
rangos de fechas. Meter la serie en el prompt tampoco: son 67.141 puntos, y un modelo
que ve números crudos los promedia mal.

La solución es **tool calling sobre una capa analítica determinista**:

1. El modelo recibe la pregunta y un catálogo de seis funciones.
2. Elige cuál llamar y con qué argumentos → **esa es la parte semántica**: traducir
   intención a la operación analítica correcta.
3. **El cálculo lo hace TypeScript**, no el modelo.
4. El modelo solo redacta el resultado en prosa.

Propiedad que esto garantiza: **todo número de una respuesta es trazable a una
función.** El modelo nunca ve el dataset, solo la salida de un cálculo, así que no tiene
de dónde inventar una cifra. La UI expone esa traza debajo de cada respuesta — no es
decoración, es la evidencia de la afirmación anterior.

Y **el chat controla el dashboard**: cada respuesta puede traer una acción de UI, así que
al preguntar por el martes 10 el gráfico se mueve solo a ese rango. Eso lo vuelve un
componente integrado, no un chat pegado al lado.

### Las cinco preguntas de demo

| Pregunta | Qué demuestra |
|---|---|
| ¿Cuál fue el peor incidente del periodo? | Ranking; el modelo expone que "peor" es ambiguo (profundidad vs. impacto) |
| ¿Qué pasó el lunes 2? | Resolución de fecha en lenguaje natural + dos herramientas encadenadas |
| ¿A qué hora suele estar el pico? | Agregación por franja horaria |
| Compará el viernes con el domingo | Dos fechas resueltas y comparadas en una respuesta |
| **¿Cuántas tiendas hay en Medellín?** | **Se niega.** No llama ninguna herramienta y explica que la métrica es un agregado global |

---

## Arquitectura

```
CSV crudos (201 archivos, 6 MB)
   │
   ├─ scripts/build-data.ts        [corre en build, no en runtime]
   ▼
src/data/dataset.json              [serie a 1 min + agregados precomputados, 242 KB]
   │
   ├──→ Dashboard (Server Component → cliente)
   │
   └──→ src/lib/analytics.ts       [capa determinista]
             │
             └──→ /api/chat        [LLM con tool calling → respuesta + acción de UI]
```

| Decisión | Por qué |
|---|---|
| Next.js en Vercel | Un repo, un deploy, y las API routes viven en el mismo proyecto → la API key nunca llega al browser |
| Sin base de datos | El dataset es una muestra histórica cerrada. Una DB sería costo de operación sin ningún beneficio |
| Precómputo en build | Nada cambia en producción; parsear 6 MB de CSV por request sería gasto puro |
| Downsample a 1 min | El incidente más corto dura 10 min, así que 1 min conserva toda la señal y baja el payload de ~1 MB a 242 KB |
| Zona horaria fija UTC−5 | Colombia no aplica horario de verano. Nunca la zona del navegador: el dashboard debe verse igual desde cualquier parte |

El detalle de cada decisión, con las alternativas que descarté y por qué, está en
[`docs/01-decisiones.md`](docs/01-decisiones.md). El análisis exploratorio completo del
dato está en [`docs/00-hallazgos-datos.md`](docs/00-hallazgos-datos.md).

---

## Correr el proyecto

```bash
npm install
npm run build:data   # CSV crudos → src/data/dataset.json (antes del primer dev)
npm run dev          # http://localhost:3000
```

El chatbot necesita una credencial de Anthropic en `.env.local`:

```
ANTHROPIC_API_KEY=sk-ant-...
```

El dashboard funciona sin ella; solo el chat deja de responder.

### Verificación

```bash
npm run verify   # 30 chequeos de la capa analítica contra el análisis exploratorio
```

`scripts/verify-analytics.ts` contrasta cada función de `analytics.ts` con los números
documentados en `docs/00-hallazgos-datos.md`. Existe porque ya cazó un bug real:
`resolveDate("Medellín")` devolvía `2026-02-11` en vez de `null`, lo que habría hecho que
la pregunta que el chatbot debe rechazar recibiera estadísticas reales de un día
arbitrario, con toda la apariencia de ser correctas.

---

## Estructura

```
scripts/build-data.ts        Ingesta: 201 CSV → dataset.json. Dedup, downsample,
                             baseline por franja, detección de incidentes
scripts/verify-analytics.ts  30 chequeos de la capa analítica
src/lib/time.ts              Zona horaria y franjas. Puro, sin dataset
src/lib/series.ts            Modelado de la serie y corte en huecos. Puro
src/lib/anomalies.ts         Tipos y ranking de incidentes. Puro
src/lib/analytics.ts         Las seis operaciones analíticas, ligadas al dataset
src/app/api/chat/route.ts    Tool calling: catálogo, despacho y bucle multi-turno
src/components/              Dashboard y chat
docs/                        Hallazgos del dato, decisiones, plan
```

Los módulos de `lib` están separados en puros y ligados al dataset a propósito: así el
cliente puede usar `shapeSeries` para filtrar sin arrastrar los 242 KB del JSON al
bundle, y el gráfico y las herramientas del LLM comparten exactamente la misma función
de modelado. No pueden divergir.
