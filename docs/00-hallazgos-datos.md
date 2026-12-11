# 00 — Hallazgos del análisis exploratorio

Todo lo que sigue salió de perfilar los 201 CSV antes de escribir una línea de la app.
El orden importa: **primero entender el dato, después decidir la arquitectura.** Varias
decisiones de diseño sólo se justifican por lo que hay acá.

---

## 1. El dato no es lo que el enunciado insinúa

El PDF dice:

> "Cada cambio de estado (online/offline) genera un registro que se almacena para
> análisis posterior."

Eso describe una **tabla de eventos**: una fila por tienda y por cambio de estado. Lo
que llegó es otra cosa.

### Lo que realmente hay

| Propiedad | Valor |
|-----------|-------|
| Archivos | 201 CSV |
| Peso crudo | 6,1 MB |
| Métrica (única) | `synthetic_monitoring_visible_stores` |
| Nombre de serie (único) | `NOW` |
| Filas de datos por archivo | **1** |
| Resolución | 1 muestra cada **10 segundos** |
| Columnas por archivo | ~367 (≈1 hora de cobertura) |

Formato **ancho**, típico de un export de gráfico de SignalFx:

```
Plot name, metric (sf_metric), Value Prefix, Value Suffix, <ts1>, <ts2>, <ts3>, ...
NOW,       synthetic_monitoring_visible_stores, , ,        3817442, 3817213, ...
```

Los timestamps vienen como texto JS localizado:

```
Mon Feb 02 2026 13:59:40 GMT-0500 (hora estándar de Colombia)
```

El sufijo entre paréntesis **tiene una coma adentro**, así que un `split(",")` ingenuo
rompe el parseo. Hay que respetar las comillas del CSV y descartar el paréntesis antes
de pasarlo a `Date.parse`.

### Consecuencia

**No hay dimensión de tienda, ciudad, país ni vertical.** Es un único número agregado
global en el tiempo. Cualquier gráfico que prometa "top 10 tiendas con más caídas" o
"disponibilidad por ciudad" estaría inventado.

Esto es una restricción, no un problema: el valor está en el **comportamiento temporal**
de la señal, que es exactamente lo que mira un equipo de operaciones en un monitor.

---

## 2. Los archivos se solapan, y el solapamiento es consistente

Al unificar por timestamp:

| Métrica | Valor |
|---------|-------|
| Valores crudos leídos | 69.128 |
| **Puntos únicos** | **67.141** |
| Duplicados con valor idéntico | 1.987 |
| **Duplicados en conflicto** | **0** |

Los exports se pisan en los bordes (cada archivo cubre ~1 h y las ventanas se traslapan),
pero **el mismo instante siempre trae el mismo valor**. Cero conflictos.

Eso no es un detalle menor: valida que deduplicar por timestamp es seguro y que no hay
que decidir arbitrariamente con qué archivo quedarse. El pipeline reporta este número en
cada corrida — si algún día aparece un conflicto, el merge dejó de ser confiable.

---

## 3. Rango y cobertura

- **Desde:** 2026-02-01 06:11:20 (−05:00)
- **Hasta:** 2026-02-11 15:00:00 (−05:00)
- **Duración:** 10,37 días (248,8 h)

### Huecos sistemáticos

| Intervalo entre puntos | Ocurrencias |
|------------------------|-------------|
| 10 s (normal) | 67.123 |
| ~6,08 h | 10 |
| otros (8–60 min) | 7 |

**17 huecos > 60 s** en la serie cruda (14 tras agregar a 1 minuto), que suman **62,2 h** — el 25 % del rango total.
(Medido sobre la serie a 1 min, que es la que sirve la app. Sobre la cruda a 10 s da 62,4 h: la
diferencia es el redondeo de los bordes de cada hueco al bucket de un minuto.)

Diez de ellos son el mismo patrón repetido: **todas las noches falta 00:06 → 06:11**.

```
2026-02-02 00:06:20  ->  2026-02-02 06:11:20   (6,08 h)
2026-02-03 00:06:30  ->  2026-02-03 06:11:20   (6,08 h)
2026-02-04 00:06:20  ->  2026-02-04 06:11:20   (6,08 h)
...
```

Es demasiado regular para ser una falla: **nadie exportó esa ventana**. No es que las
tiendas desaparecieran de madrugada.

**Implicación de diseño:** un gráfico que una el último punto de las 00:06 con el primero
de las 06:11 dibuja una línea recta que **no existió**. Los huecos tienen que romperse
explícitamente en la serie y marcarse en la UI. Si no, el dashboard miente.

### Los seis ceros

Hay exactamente 6 puntos con valor 0, todos **aislados** (duración 0 min) y todos
pegados al borde de un hueco (06:11:20 o 00:06:30). Son artefactos del corte del export,
no apagones. Un detector de incidentes ingenuo los reportaría como seis caídas totales
del 100 %.

---

## 4. La señal tiene un ciclo diario dominante

Mediana por hora del día (hora de Bogotá, sobre los 10 días):

```
06:00        14.461   ▏
07:00        36.775   ▏
08:00       346.485   ▊
09:00     1.223.142   ██▊
10:00     2.181.833   █████
11:00     2.936.762   ██████▋
12:00     3.849.822   ████████▊
13:00     4.683.030   ██████████▋
14:00     5.278.251   ████████████
15:00     5.517.693   ████████████▌
16:00     5.573.400   ████████████▋   ← pico
17:00     5.485.212   ████████████▌
18:00     5.199.530   ███████████▊
19:00     5.042.708   ███████████▌
20:00     4.606.204   ██████████▌
21:00     3.779.903   ████████▌
22:00     2.837.742   ██████▍
23:00     1.630.414   ███▋
00:00       659.079   █▌
```

Curva de campana limpia: las tiendas abren a lo largo de la mañana, pico a media tarde,
y cierran progresivamente de noche. Es el comportamiento natural de apertura/cierre, no
un contador que se resetea.

### Distribución global

| Percentil | Valor |
|-----------|-------|
| p01 | 7.386 |
| p05 | 23.591 |
| p25 | 1.622.819 |
| **p50** | **3.542.039** |
| p75 | 4.897.192 |
| p95 | 5.719.118 |
| p99 | 6.085.993 |
| máx | **6.198.472** |

> **Esta es la decisión analítica central del proyecto.**
>
> La distribución global es **bimodal y sin sentido como referencia**, porque mezcla
> madrugadas vacías con tardes llenas. 2 M tiendas visibles es perfectamente normal a
> las 11:00 y es una **catástrofe operativa** a las 16:00.
>
> Por eso el baseline **no** puede ser un promedio global. Se construye como la
> **mediana histórica de cada franja de 10 minutos del día** (144 franjas), y las
> anomalías se miden como desviación porcentual contra la franja que corresponde.
>
> Se usa **mediana y no media** a propósito: si un día hubo un incidente, la media de esa
> franja queda contaminada por el propio incidente que debe detectar. La mediana lo
> ignora.

---

## 5. Comportamiento por día

| Fecha | Día | Mediana | Pico | Hora del pico |
|-------|-----|---------|------|---------------|
| 2026-02-01 | Dom | 3.370.194 | 5.280.107 | 17:01 |
| 2026-02-02 | **Lun** | **3.051.516** | **4.554.582** | 15:21 |
| 2026-02-03 | Mar | 3.942.590 | 5.708.166 | 15:52 |
| 2026-02-04 | Mié | 4.083.087 | 5.917.626 | 15:43 |
| 2026-02-05 | Jue | 4.079.481 | 6.107.574 | 16:01 |
| 2026-02-06 | **Vie** | 4.181.438 | **6.198.472** | 16:01 |
| 2026-02-07 | Sáb | 4.059.191 | 5.738.300 | 15:43 |
| 2026-02-08 | Dom | 3.167.102 | 4.969.210 | 15:31 |
| 2026-02-09 | Lun | 3.547.482 | 5.122.526 | 16:44 |
| 2026-02-10 | Mar | 3.260.584 | 5.767.000 | 15:18 |
| 2026-02-11 | Mié | 2.410.654* | 5.710.374 | 14:45 |

\* El 11 es un día parcial: los datos cortan a las 15:00.

Patrones:

- **El pico siempre cae entre 14:45 y 17:01.** Muy estable.
- **Viernes 6 es el máximo absoluto** del periodo: 6.198.472.
- **Domingos y lunes son los más bajos.** Consistente con menor apertura comercial.
- **Lunes 2 es un outlier hacia abajo** incluso para ser lunes: pico de 4,55 M cuando el
  lunes 9 llegó a 5,12 M. Ver sección 6.

---

## 6. Incidentes detectados

Metodología: desviación contra la mediana de la franja de 10 min, umbral ±20 %, duración
mínima 10 min, ignorando franjas con baseline < 50.000 (de madrugada un % no significa
nada).

### Caídas sostenidas

Resultado final del detector (ver D5 y D5b en `docs/01-decisiones.md`): **8 incidentes,
todos caídas, cero artefactos.**

| Cuándo | Duración | Peor desviación | Score robusto | Severidad |
|--------|----------|-----------------|---------------|-----------|
| **Mar 10, 15:27 → 16:37** | **70 min** | **−69,0 %** | −3,5 | crítico |
| **Lun 2, 16:40 → 20:29** | **229 min** | −28,3 % | −2,7 | crítico |
| **Dom 8, 18:29 → 19:00** | 31 min | −54,5 % | −5,0 | crítico |
| Lun 2, 13:20 → 14:03 | 43 min | −24,0 % | −2,5 | menor |
| Lun 2, 21:20 → 21:59 | 39 min | −25,9 % | −2,3 | menor |
| Dom 8, 17:32 → 18:09 | 37 min | −24,3 % | −2,2 | menor |
| Lun 2, 14:40 → 15:00 | 20 min | −21,6 % | −2,1 | menor |
| Lun 2, 20:46 → 20:59 | 13 min | −26,9 % | −2,1 | menor |

**El del martes 10 es el caso de libro.** 70 minutos en plena hora pico, con ~3,7
millones de tiendas menos de las esperadas. Es el titular del dashboard.

**El lunes 2 es un caso distinto y más interesante:** no es un pico de falla sino una
**degradación sostenida de casi 4 horas** (−28 %), más cuatro tramos adicionales
repartidos durante el día — cinco de los ocho incidentes del periodo son de ese lunes.
Un día entero operando por debajo de lo normal. Una alerta por umbral instantáneo
probablemente no lo habría disparado; el análisis contra baseline sí.

### Los picos nocturnos eran un artefacto, y el detector ahora lo sabe

La primera versión del detector (sólo "desviación > 20 %") reportaba **7 picos**, y los
tres más altos eran la misma ventana **23:40 → 00:03** en tres días distintos (jue 5,
vie 6, sáb 7), con +137 % a +156 %.

Que tres días muestren exactamente el mismo patrón a la misma hora es la firma de un
**artefacto, no de un evento**. La causa: en la rampa de cierre nocturna cada día baja a
su propio ritmo, así que la dispersión natural de esa franja es enorme y un porcentaje
fijo no significa nada ahí.

Se corrigió exigiendo también **2 IQR de distancia respecto a la dispersión de cada
franja** (ver D5b). Los siete picos desaparecieron del ranking; los incidentes reales se
mantuvieron. **No fue un parche cosmético: fue cambiar un criterio incorrecto por uno
que modela la variabilidad del dato.**

## 7. Qué implica todo esto para la app

| Hallazgo | Decisión que fuerza |
|----------|---------------------|
| Una sola métrica global, sin dimensiones | Nada de desgloses por tienda/ciudad. El valor está en el eje temporal. |
| 0 conflictos en 1.987 duplicados | Deduplicar por timestamp es seguro. Se reporta en cada build. |
| Ciclo diario dominante | El baseline es por franja horaria, no un promedio global. |
| Incidentes largos (13–229 min) | Downsample a 1 min no pierde nada y reduce el payload 4×. |
| Huecos nocturnos de 6 h | La serie se rompe en los huecos; se marcan en la UI. |
| Ceros aislados en bordes de hueco | El detector exige duración mínima y baseline mínimo. |
| Lunes 2: degradación lenta de 4 h | Detección contra baseline, no por umbral fijo. |
| Picos nocturnos = artefacto | Doble criterio: % **y** desviación robusta por IQR (D5b). |

---

## Reproducir este análisis

```bash
npm run build:data
```

El script imprime el conteo de duplicados, huecos e incidentes en cada corrida:

```
Archivos leídos          201
Valores crudos           69.128
Puntos únicos (10 s)     67.141
Duplicados idénticos     1.987
Duplicados en conflicto   0
Puntos servidos (1 min)  11.209
Huecos de cobertura       14
Incidentes detectados      8
Días cubiertos            11
```

Si estos números cambian, el dato de entrada cambió.
