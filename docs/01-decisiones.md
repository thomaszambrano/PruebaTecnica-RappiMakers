# 01 — Decisiones técnicas y por qué

El enunciado es explícito: *"Debes poder explicar todo lo que usas y por qué. Si no
entendiste lo que construiste, no cuenta."*

Cada decisión va con **la alternativa que se descartó y el motivo**. Una decisión sin
alternativa descartada no es una decisión, es un default.

---

## D1 — Next.js + TypeScript sobre Vercel

**Alternativas consideradas:** React + Vite con un backend aparte · Streamlit · Dash ·
HTML estático con JS plano.

**Elegido:** Next.js (App Router) + TypeScript, desplegado en Vercel.

**Por qué:**

1. **El chatbot necesita un backend.** La API key del LLM no puede llegar al browser:
   quien abra DevTools se la lleva y la gasta. Next.js resuelve esto con API routes en el
   mismo proyecto — un solo repo, un solo deploy, y la key vive en una variable de
   entorno del servidor.
2. **Vite + backend aparte** significaría dos deploys, configurar CORS y manejar dos
   URLs. Más piezas para el mismo resultado.
3. **Streamlit** habría sido más rápido para el dashboard, pero el chatbot con tool
   calling y control de UI queda forzado, y el resultado se ve como una herramienta
   interna, no como un producto.
4. **Vercel** es deploy automático desde GitHub sin configuración para Next.js. El
   enunciado lo nombra como opción válida.

**Costo que se acepta:** Next.js trae conceptos (Server vs Client Components) que hay
que entender para defenderlos. Se asume a propósito.

---

## D2 — Sin base de datos

**Alternativas:** Postgres (Supabase/Neon) · SQLite · DuckDB-wasm en el browser.

**Elegido:** JSON estático precomputado, versionado en el repo.

**Por qué:** el dataset es una **muestra histórica cerrada** — 10 días de febrero de
2026 que no van a cambiar nunca. No hay escrituras, no hay concurrencia, no hay usuarios
distintos con datos distintos.

Una base de datos aportaría: consultas ad-hoc flexibles. Costaría: un servicio más que
provisionar, credenciales que rotar, latencia de red por consulta, y un punto de falla
en una demo en vivo.

Para un dataset de 6 MB que se reduce a ~250 KB de agregados, **el precio no compra
nada**.

**Cuándo cambiaría:** si el dato fuera un stream en vivo, si hubiera dimensión por
tienda (millones de filas), o si varios usuarios necesitaran vistas distintas. Nada de
eso aplica acá, y decirlo es parte de la defensa.

---

## D3 — Precómputo en build, no en runtime

**Alternativas:** parsear los CSV en cada request · parsearlos en el cliente.

**Elegido:** `scripts/build-data.ts` corre una vez y emite `src/data/dataset.json`.

**Por qué:** el resultado del parseo es **idéntico en cada ejecución**, porque la entrada
nunca cambia. Repetir 6 MB de parseo por request es gasto puro: CPU, latencia y, en
serverless, tiempo facturado.

Beneficio secundario: el script **es la documentación ejecutable del análisis**. Imprime
duplicados, huecos e incidentes en cada corrida. Si esos números cambian, el dato de
entrada cambió.

---

## D4 — Downsample de 10 s a 1 minuto

**Alternativas:** servir los 67.141 puntos crudos · agregar a 5 min.

**Elegido:** promedio por minuto → ~14.900 puntos.

**Por qué:** es un **cálculo, no un gusto**. El incidente más corto detectado dura
**10 minutos**. A 1 minuto de resolución ese incidente sigue teniendo 10 muestras: la
señal se conserva entera.

Lo que se gana: el payload baja de ~1 MB a ~250 KB (~6×), y el gráfico deja de pelear
con 67 k puntos en un canvas de 1.200 px — donde, de todos modos, **55 puntos caerían en
el mismo píxel**.

Lo que se pierde: nada observable. A 5 min el incidente más corto quedaría con 2
muestras, y eso sí empieza a ser frágil.

**La resolución cruda se conserva en `data/raw/`**, así que la decisión es reversible.

---

## D5 — Baseline por franja horaria, no promedio global

**Alternativas:** umbral fijo (ej. "alertar bajo 1 M") · promedio global ± N desviaciones
· media móvil.

**Elegido:** mediana histórica por franja de 10 minutos del día (144 franjas).

**Por qué:** la señal tiene un **ciclo diario dominante** — 14 K tiendas a las 06:00,
5,57 M a las 16:00. Un umbral fijo es inútil: cualquier valor que dispare de madrugada
dispara siempre, y cualquiera que no, nunca detecta nada de tarde.

> 2 M tiendas visibles es **normal** a las 11:00 y es una **catástrofe** a las 16:00.
> La única referencia con sentido es *"¿cuánto suele haber a esta hora?"*.

**Mediana y no media, a propósito:** si un día hubo un incidente en esa franja, la media
queda contaminada por el propio incidente que debería detectar. La mediana lo ignora.

**Validación:** el método encontró el caso obvio (mar 10, −69 % en hora pico) **y** uno
que un umbral fijo habría dejado pasar: el lunes 2 con una degradación lenta de −28 %
sostenida casi 4 horas. Nunca bajó lo suficiente para disparar una alarma instantánea,
pero operó buena parte del día por debajo de lo normal.

---

## D5b — Doble criterio: porcentaje **y** desviación robusta (IQR)

Esta decisión salió de un error real durante la construcción, y por eso vale contarla.

**El problema:** la primera versión del detector usaba sólo "desviación > 20 % respecto
a la mediana de la franja". Resultado: los **tres incidentes más críticos** del ranking
eran picos de +137 % a +156 % en la ventana 23:40–00:03, en tres días distintos
(jue 5, vie 6, sáb 7). El incidente real del martes 10 quedaba **cuarto**.

**El diagnóstico:** un umbral porcentual fijo asume que **la varianza es constante a lo
largo del día**, y no lo es. A las 16:00 los once días se parecen muchísimo entre sí. En
la rampa de cierre nocturna, en cambio, cada día baja a su propio ritmo: la dispersión
natural de esa franja es enorme. Un +130 % a las 23:50 es variabilidad normal; un −30 %
a las 16:00 es una emergencia. El porcentaje solo no distingue.

**La solución:** normalizar la desviación por la dispersión **de cada franja**:

```
spread      = max(IQR / 1.349, mediana × 0.02)
robustScore = (valor − mediana_franja) / spread
```

Se exige `|robustScore| > 2` **además** del 20 %. Donde la variabilidad natural es alta,
hace falta mucho más para llamar la atención.

**Por qué mediana e IQR y no media y desviación estándar:** es el mismo principio del
z-score, pero media y desviación estándar son sensibles a los outliers que justamente
queremos detectar — un incidente grande infla la desviación estándar y se esconde a sí
mismo. Se divide por 1.349 porque en una distribución normal IQR = 1.349 σ, así que el
score queda en unidades comparables a un z-score convencional.

**Calibración:** con umbral 3 el detector era tan estricto que **partía en dos** el
incidente del 10 de febrero. Con sólo 11 días de historia por franja el IQR es ruidoso,
así que se bajó a 2. También se subió la tolerancia de continuidad de 3 a 15 min para
que un punto que vuelve al rango no fragmente un episodio largo.

**Resultado:** de 18 incidentes con artefactos en el podio, a **8 incidentes, todos
caídas reales, cero artefactos**. El martes 10 quedó primero.

**Severidad por magnitud × duración:** una caída del 25 % sostenida 4 horas le cuesta
más al negocio que una del 50 % que dura 10 minutos. Por eso un episodio de ≥60 min
escala de severidad aunque su magnitud sea menor — así el lunes 2 aparece como crítico.

---

## D6 — El chatbot usa tool calling, no RAG

Esta es **la decisión central del proyecto** y la que más peso tiene en la presentación.

**Alternativas evaluadas:**

### (a) RAG sobre los datos — descartado

Vectorizar los datos, recuperar los fragmentos más similares a la pregunta, pasárselos
al LLM.

**Por qué no:** RAG resuelve *"encontrar el pasaje relevante en un corpus de texto"*.
Acá las preguntas son **agregaciones numéricas sobre una serie de tiempo**:

- "¿Cuál fue el peor día?" → requiere **ordenar** todos los días.
- "¿Cuánto cayó el martes vs el promedio?" → requiere **comparar** dos agregados.
- "¿Cuántos incidentes hubo en hora pico?" → requiere **filtrar y contar**.

La similitud coseno **no sabe sumar, ordenar ni comparar**. Un embedding de
`"2026-02-10T15:26, 1600223"` no está "más cerca" de la pregunta *"¿cuál fue la peor
caída?"* que cualquier otro punto. RAG recuperaría fragmentos plausibles y el modelo
inventaría el agregado.

### (b) Todo el dataset en el prompt — descartado

**Por qué no:** 14.900 puntos no caben cómodamente, cuestan en cada mensaje, y —lo
decisivo— **los LLM son malos aritméticos sobre tablas largas**. Pedirle a un modelo que
calcule la mediana de 14 mil números es pedirle que alucine con confianza.

### (c) Text-to-SQL — descartado

Sólido, pero exige una DB (ver D2), y una consulta mal generada falla de forma opaca
para el usuario.

### (d) Tool calling sobre capa analítica determinista — **ELEGIDO**

Flujo:

```
Pregunta en lenguaje natural
   ↓
LLM recibe la pregunta + catálogo de funciones tipadas
   ↓
Elige qué función llamar y con qué argumentos   ← esto es lo "semántico"
   ↓
TypeScript ejecuta el cálculo                   ← acá se produce el número
   ↓
LLM recibe el resultado y lo redacta en prosa
```

**La propiedad que garantiza:** todo número en una respuesta es **trazable a una
llamada de función**. El modelo **nunca ve los datos crudos** — solo el resultado de un
cálculo determinista. No puede inventar una cifra porque no tiene de dónde.

El LLM hace lo único que hace bien de verdad: **entender la intención y redactar**. La
aritmética la hace código, que es lo que sabe sumar.

**Lo "semántico" del chatbot está en el enrutamiento**, no en la recuperación: traducir
*"¿qué tan mal estuvo el martes?"* a `findAnomalies({ date: "2026-02-10" })`. Eso es
exactamente lo que un buscador por palabras clave no puede hacer.

**Costo aceptado:** sólo responde lo que las funciones cubren. Una pregunta fuera del
catálogo no se contesta — y eso es **preferible a contestarla mal**. El prompt del
sistema instruye al modelo a decir qué no puede responder en vez de improvisar.

---

## D7 — El chatbot controla el dashboard

**Alternativas:** chat aislado en un panel.

**Elegido:** cada respuesta puede traer una acción de UI (`focusRange`,
`highlightAnomaly`) que el frontend aplica.

**Por qué:** el enunciado pide un chatbot *"integrado"* que responda *"sobre los datos
mostrados en el dashboard"*. Un panel de chat que no toca el resto de la página es un
widget pegado al lado, no un componente integrado.

Al preguntar por el martes 10, el gráfico **se mueve solo** a ese rango y resalta el
incidente. La respuesta en texto y la evidencia visual quedan sincronizadas.

Cuesta poco: la función analítica ya devuelve el rango temporal; sólo hay que pasarlo al
estado del cliente.

---

## D8 — Zona horaria fija UTC−5

**Alternativas:** zona local del navegador · UTC · librería de timezones.

**Elegido:** offset fijo `America/Bogota` (UTC−5) en todo el stack.

**Por qué:**

1. **Los datos ya vienen en `GMT-0500`.** Convertir a otra zona sólo agrega
   oportunidades de error.
2. **Colombia no aplica horario de verano**, así que el offset fijo es correcto todo el
   año. No hace falta una librería de zonas.
3. **La zona del navegador sería un bug:** el mismo dashboard mostraría "el pico fue a
   las 16:00" en Bogotá y "a las 22:00" abierto desde Madrid. Un dashboard operativo
   debe verse **igual para todos**, en la hora del negocio.

Timestamps en **epoch segundos** en todo el stack; la conversión a hora local pasa sólo
en la capa de presentación.

---

## D9 — Los huecos de cobertura se rompen explícitamente

**Por qué:** faltan 62,4 h de 248,8 (el 25 %), casi todas en la ventana nocturna
00:06 → 06:11.

Si la serie se dibuja sin romper, el gráfico **une el último punto de las 00:06 con el
primero de las 06:11 con una línea recta que nunca existió**. Visualmente es
indistinguible de "las tiendas estuvieron disponibles toda la madrugada".

Se insertan cortes explícitos en la serie y se marcan en la UI. **Es una decisión de
honestidad del dato**, no de estética: un dashboard que dibuja datos que no midió es un
dashboard que miente.

---

## D10 — Claude (Anthropic) como LLM

**Alternativas:** GPT · Gemini · Llama vía Groq.

**Elegido:** Claude vía `@anthropic-ai/sdk`.

**Por qué:**

1. **Tool calling maduro y predecible** — es el mecanismo del que depende toda la
   arquitectura (D6).
2. **Key propia disponible**, sin fricción de setup.
3. Buen manejo de **múltiples llamadas encadenadas**: preguntas como *"compara el martes
   con el lunes"* requieren dos llamadas antes de responder.

**Qué tan acoplado está:** poco. La capa analítica (`src/lib/analytics.ts`) es
**agnóstica del proveedor** — son funciones TypeScript puras. Cambiar a GPT o Gemini
significa reescribir el adaptador de `/api/chat`, no la lógica. Eso es a propósito: el
valor del proyecto está en la capa analítica, no en qué modelo la invoca.

---

## Resumen para la presentación

| # | Decisión | Alternativa descartada | Razón de una línea |
|---|----------|------------------------|--------------------|
| D1 | Next.js + Vercel | Vite + backend aparte | La API key no puede llegar al browser |
| D2 | Sin base de datos | Postgres | Dataset histórico cerrado: una DB no compra nada |
| D3 | Precómputo en build | Parsear por request | El resultado es idéntico siempre |
| D4 | Downsample a 1 min | 67 k puntos crudos | El incidente más corto dura 10 min |
| D5 | Baseline por franja | Umbral fijo | 2 M es normal a las 11 y catástrofe a las 16 |
| D6 | **Tool calling** | **RAG** | **La similitud coseno no sabe sumar** |
| D7 | Chat controla la UI | Chat aislado | El enunciado pide "integrado" |
| D8 | UTC−5 fijo | Zona del navegador | El dashboard debe verse igual para todos |
| D9 | Romper los huecos | Interpolar | No dibujar datos que no se midieron |
| D10 | Claude | — | Tool calling maduro; la capa analítica es agnóstica |
