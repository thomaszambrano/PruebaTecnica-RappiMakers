# Contexto del proyecto — Prueba Técnica Rappi Makers 2026

Este archivo lo lee Claude Code automáticamente al abrir la carpeta. Contiene todo lo
necesario para retomar el trabajo sin volver a explicar el problema.

## Qué es esto

Prueba técnica para Rappi (AI Interns 2026). Dos componentes en una sola app web:

1. **Dashboard de visualización** de disponibilidad histórica de tiendas.
2. **Chatbot semántico** que responde preguntas sobre esos mismos datos.

Entregables: link desplegado (Vercel), repo de GitHub, y una presentación que explique
**qué herramientas de AI se usaron, cómo y por qué**.

Regla explícita del enunciado: *"Debes poder explicar todo lo que usas y por qué.
Si no entendiste lo que construiste, no cuenta."* → Todo el código lleva comentarios
que explican la **decisión**, no la sintaxis.

Autor: Thomas Osorio Zambrano.

## El dato (lo más importante de entender)

El enunciado dice "cada cambio de estado (online/offline) genera un registro". **El dato
real no es eso.** Son 201 exports de SignalFx de **una sola métrica agregada global**:

- Métrica: `synthetic_monitoring_visible_stores`
- Resolución: una muestra cada **10 segundos**
- Rango: **1 al 11 de febrero de 2026** (~10,4 días)
- Formato: **ancho** — una fila por serie, una columna por timestamp
  (`Plot name, metric (sf_metric), Value Prefix, Value Suffix, <timestamp>, <timestamp>, ...`)
- Cada archivo cubre ~1 hora (≈360 columnas)

Detalle que importa: **los 201 archivos se solapan entre sí.** Al unificar hay 1.987
timestamps duplicados y **cero conflictos de valor** — el mismo instante siempre trae el
mismo número. Eso valida que el merge por timestamp es seguro. Resultado: **67.141 puntos
únicos**.

No hay dimensión de tienda, ciudad ni país. Es un único número global en el tiempo.
Cualquier gráfico que prometa desglose por tienda sería inventado.

### Forma de la señal

Ciclo diario dominante. Mediana por hora (Bogotá):

| Hora | Mediana | Hora | Mediana |
|------|---------|------|---------|
| 06:00 | 14 K | 15:00 | 5,52 M |
| 08:00 | 346 K | 16:00 | **5,57 M** (pico) |
| 10:00 | 2,18 M | 18:00 | 5,20 M |
| 12:00 | 3,85 M | 21:00 | 3,78 M |
| 14:00 | 5,28 M | 23:00 | 1,63 M |

Arranca casi en cero a las 06:00, sube todo el día, hace pico entre 15:00 y 16:00 con
5–6 M tiendas visibles, y baja hasta casi cero a medianoche.

**Consecuencia de diseño:** un promedio global no sirve como referencia. 2 M tiendas es
normal a las 11:00 y es una catástrofe a las 16:00. Todo el análisis se hace contra un
**baseline por franja horaria**.

### Huecos de cobertura (no son caídas)

Todas las noches falta la ventana **00:06 → 06:11** porque nadie exportó ese rango.
Son 62,2 h sin dato de 248,8 h totales (medidas sobre la serie a 1 min). Hay que **distinguirlas visualmente de una caída
real a cero**, o el dashboard miente.

### Incidentes reales encontrados

Comparando cada punto contra la mediana histórica de su franja de 10 minutos:

| Cuándo | Duración | Peor desviación | Severidad |
|--------|----------|-----------------|-----------|
| **Mar 10 feb, 15:27–16:37** | 70 min | **−69 %** | crítico |
| **Lun 2 feb, 16:40–20:29** | 229 min | −28,3 % | crítico |
| **Dom 8 feb, 18:29–19:00** | 31 min | −54,5 % | crítico |

8 incidentes en total, **todos caídas**. El del **martes 10 en plena hora pico** es el
titular del dashboard y la mejor pregunta de demo para el chatbot.

El detector usa **doble criterio**: desviación > 20 % **y** más de 2 IQR de distancia
respecto a la dispersión natural de esa franja horaria. El segundo es el que importa —
con sólo el porcentaje, tres picos nocturnos que eran variabilidad normal salían
rankeados por encima del incidente real. Ver D5 en `docs/01-decisiones.md`.

## Arquitectura

```
CSV crudos (201 archivos, 6 MB)
   ↓  scripts/build-data.ts   [se ejecuta en build, no en runtime]
src/data/dataset.json         [serie a 1 min + agregados precomputados]
   ↓
   ├─→ Dashboard (React Server Component → cliente)
   └─→ src/lib/analytics.ts   [capa determinista]
            ↓
       /api/chat  →  LLM con tool calling  →  respuesta + acción de UI
```

### Decisiones clave (el detalle está en `docs/01-decisiones.md`)

- **Next.js + TypeScript en Vercel.** Un repo, un deploy, y las API routes viven en el
  mismo proyecto → la API key del LLM nunca llega al browser.
- **Sin base de datos.** El dataset es una muestra histórica cerrada. Una DB sería costo
  de operación sin ningún beneficio.
- **Precómputo en build.** Nada cambia en producción, así que parsear 6 MB de CSV por
  request sería gasto puro.
- **Downsample a 1 minuto.** El incidente más corto dura 10 min, así que 1 min conserva
  toda la señal y baja el payload de ~1 MB a ~250 KB.
- **El chatbot NO usa RAG.** Ver abajo.

### Por qué tool calling y no RAG

RAG recupera fragmentos de texto por similitud semántica. Acá las preguntas son
**agregaciones numéricas sobre una serie de tiempo** ("¿cuál fue el peor día?",
"¿cuánto cayó el martes?"). La similitud coseno no sabe sumar, no sabe ordenar y no
sabe comparar rangos de fechas. Meter el CSV en el prompt tampoco: no cabe, y el modelo
alucina los números.

La solución es **tool calling sobre una capa analítica determinista**:

1. El LLM recibe la pregunta en lenguaje natural y un catálogo de funciones.
2. Elige qué función llamar y con qué argumentos → **eso es la parte "semántica"**:
   traducir intención a la operación analítica correcta.
3. **El cálculo lo hace TypeScript**, no el modelo.
4. El LLM solo redacta el resultado en prosa.

Propiedad que esto garantiza: **todo número en una respuesta es trazable a una función**.
El modelo no puede inventar una cifra porque nunca ve los datos crudos, solo el resultado
de un cálculo.

### El chatbot controla el dashboard

Cada respuesta puede traer una acción de UI (`focusRange`, `highlightAnomaly`). Al
preguntar por el martes 10, el gráfico se mueve solo a ese rango. Eso lo vuelve un
componente **integrado**, no un chat pegado al lado.

## Convenciones del repo

- **Zona horaria:** todo en `America/Bogota` (UTC−5). Colombia no aplica horario de
  verano, así que un offset fijo es correcto todo el año. Nunca usar la zona local del
  navegador: el dashboard debe verse igual desde cualquier parte.
- **Timestamps:** epoch en **segundos** en todo el stack.
- **Idioma:** UI y comentarios en español, identificadores de código en inglés.
- **Comentarios:** explican el *porqué* de la decisión, no el *qué* hace la línea.
- La API key del LLM vive en `.env.local`, **nunca** en el repo.

## Comandos

```bash
npm install
npm run build:data   # CSV crudos -> src/data/dataset.json (correr antes del primer dev)
npm run dev          # http://localhost:3000
npm run build        # build de producción
```

Variables de entorno (`.env.local`, y en Vercel → Settings → Environment Variables):

```
ANTHROPIC_API_KEY=sk-ant-...
```

## Estado

Ver `docs/02-plan-construccion.md` para el paso a paso y qué falta.
