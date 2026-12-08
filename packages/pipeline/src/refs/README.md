# Linter estructural de referencias

Comprueba la **estructura** de una norma —qué bloques existen y qué citan— sin
interpretar el significado de ninguna frase. Si el artículo 35 no existe, un
texto que remite al artículo 35 está roto: eso se puede verificar con certeza.
Si dos artículos dicen cosas contradictorias, no: eso exige leerlos.

Esta carpeta implementa la fase estructural. La capa semántica está diseñada
más abajo y **no** está implementada.

## Uso

```bash
bun run refs                              # corpus entero, solo vigentes
bun run refs --limit 500                  # muestra determinista
bun run refs --norm BOE-A-2015-10566      # una norma
bun run refs --status all --jurisdiction es
bun run refs --out /tmp/findings.json     # informe JSON ordenado
bun run refs --db                         # además, vuelca a data/leyabierta.db
```

El informe es determinista: mismas normas de entrada, mismas filas en el mismo
orden (norma, bloque, tipo, posición). Se puede comparar con `diff` entre
ejecuciones.

## Hallazgos

| familia     | tipo               | base       | significa                                          |
| ----------- | ------------------ | ---------- | -------------------------------------------------- |
| `reference` | `dangling`         | structural | la cita apunta a un bloque que no existe            |
| `numbering` | `duplicate`        | structural | dos bloques con la misma designación                |
| `currency`  | `target-derogated` | mechanical | la norma citada figura como derogada                |
| `coverage`  | `not-in-corpus`    | mechanical | la norma citada no está en el corpus                |

`structural` significa que la comprobación es completa: o el bloque existe o
no. `mechanical` depende de metadatos (estado, cobertura) que pueden estar
incompletos; se informa como pista, no como error.

Cada hallazgo identifica `normId`, `blockId`, `citation` (texto tal cual),
`target` (clave normalizada), `offset`, `context` y `message`.

## Cómo se comprueba

### Designaciones

La identidad de un bloque no es su `blockId` del BOE (`a5`, `da-2`), sino su
designación oficial: *artículo 5 bis*, *disposición adicional decimotercera*.
`parseBlockDesignation` la extrae del título y `designationKey` la reduce a
`a:5bis` / `d:adicional:13`.

Se aceptan ordinales en palabras, cifras y cardinales de leyes antiguas:
`primera`, `13.ª`, `cuarenta y uno`, `ciento cuarenta y ocho`, `Art 151`,
`Art. 5`, `Artículo 588 bis a`, las formas fusionadas (`vigesimotercera`) y las
compuestas de dos palabras (`vigésimo tercero` = 23, no 20 ter; la lectura como
sufijo solo se aplica tras una cifra, `artículo 16 tercero` = 16 ter). La
numeración jerárquica conserva su forma:
`Artículo 621-1` es `a:621-1`, `Artículo 1.1-1` es `a:1.1-1` y `Artículo 000-1`
es título 000, artículo 1 (`a:0-1`); sin guion, `artículo 5.2` sigue siendo el
artículo 5.

Los sufijos se escriben de varias formas y se reducen a la misma clave:
`16 ter`, `16.BIS` y el ordinal `16 tercero` son `a:16ter`; `16 quinto` es
`a:16quinquies`. El encabezado duplicado por el BOE (`Artículo Artículo
seiscientos veinte bis`) también se reconoce.

Un bloque que agrupa varios artículos no es una designación: `Artículos 100 a
105` se registra como rango (`parseArticleRange`), de modo que una cita al
artículo 102 no se considera rota porque el BOE no le dio bloque propio.

### Extracción de citas

`extractCitations` reconoce tres clases —artículo, disposición y norma— con
listas (`artículos 34, 36.3 y 37`), rangos (`5 a 9`) y sufijos (`bis`, `ter`).
Cada cita lleva dos señales:

- `scope`: `internal` por defecto (convención del BOE) y `external` cuando el
  texto añade `de la Constitución`, `de la Ley 39/2015`, `del Real Decreto…`,
  o nombra la norma por siglas (`del RDPH`, `el TRLA, en su artículo 92`);
- `quoted`: la cita está dentro de `«…»`.

Una lista hereda el alcance de su final: en `artículos 15 a 22 del Reglamento
(UE)` los ocho números son externos, no solo el último.

### Resolución entre normas

El corpus identifica cada norma por su `shortTitle` (`Ley 39/2015`). El índice
lo reduce a `rango|número/año` y resuelve la cita sin depender de espacios,
guiones ni mayúsculas. Cuando el número y el año existen bajo varios rangos
(`Ley 3/2018` frente a `Ley Orgánica 3/2018`) la resolución es ambigua y **no
se informa**: un falso positivo cuesta más que un hallazgo omitido.

La cita conserva además el título que el texto imprime tras el número
(`Ley 2/2006, de 3 de mayo, de Educación` → `de Educación`). Ese título
desambigua entre homónimas de la misma clave — la LOE y la Ley de los ópticos
son las dos `Ley 2/2006` — y descarta candidatas de otro rango. Se ignoran
meses y palabras de relleno; una candidata debe recoger dos palabras del
título (o todas, si la pista tiene una sola): una coincidencia genérica
(`personal`, `contratos`) no identifica una norma. Sin pista de título se
mantiene la preferencia por jurisdicción, pero una ley estatal nunca se
sustituye por una autonómica homónima: si la estatal no está en el corpus, la
cita queda sin resolver.

La jurisdicción no es el país. `Ley 5/1999` identifica siete leyes autonómicas
distintas; `resolveJurisdiction` (código ELI → prefijo del boletín →
departamento) distingue `es`, `es-ct`, `es-ar`… y la resolución prefiere la
misma jurisdicción que la norma analizada. Una norma inclasificable se queda
con jurisdicción vacía, nunca con `es` por defecto.

Las normas de la UE no se resuelven contra el corpus español: `Reglamento (UE)
2016/679` comparte número y año con `Real Decreto 679/2016`, y elegir esa
coincidencia inventaría citas rotas.

## Salvaguardas

Cada una responde a un patrón observado en el corpus y suprime un hallazgo, no
lo inventa:

- **texto entre `«…»`**: pertenece a la norma reformada, no a la que lo inserta;
- **bloques `(Derogado)`/`(Derogada)`**: sus referencias son históricas;
- **disposiciones derogatorias y "deroga" cerca de la cita**: citar lo que se
  deroga no es una referencia rota;
- **"nuevo artículo N"**: el artículo se está creando, no citando;
- **preámbulos**: citan la Constitución y otras leyes de forma retórica;
- **cláusulas de renumeración** ("las referencias normativas contenidas en
  otras disposiciones…"): los artículos citados son de la numeración anterior;
- **disposiciones modificativas**: dentro de "Se modifica la Ley X", "el
  artículo 9" es de la ley modificada; se comprueba contra ella, no contra la
  ley actual;
- **cláusula de modificación junto a la cita** ("El artículo 464 queda
  redactado como sigue", "se añade un apartado"): la cita es de la norma
  modificada aunque la frase no la nombre;
- **norma matriz frente a norma modificada**: en "El Reglamento del Dominio
  Público Hidráulico, aprobado por el Real Decreto 849/1986, queda modificado",
  la norma modificada es la que nombra la cláusula de modificación (la última
  cita antes de "queda modificado como sigue"), no la primera numérica del
  bloque, que puede ser solo la ley de la que el reglamento trae causa;
- **otro instrumento en el preámbulo de un decreto modificativo**: si la frase
  cita el Reglamento del Registro Civil de 1958 y a continuación "se modifica el
  artículo 205 del Código Civil", el 205 es del Código Civil, no del reglamento;
- **instrumento intermedio en el hueco de la cita**: "artículo 107 del Código
  Civil, modificado por la Ley 11/2003" o "del TRLA, por lo dispuesto en el Real
  Decreto 1620/2007" no enlazan el artículo con la norma numerada que sigue,
  ni cuando el hueco trae una sigla en mayúsculas o un conector ("de
  conformidad con", "sin perjuicio de", "y en");
- **"13.3 bis"**: el `bis` tras un apartado numera el apartado, no el artículo;
- **cita de norma sin título reconocible**: tras "Ley 39/2015" solo se toma
  como título lo que empieza como un título ("de …", "del …", "sobre …"); la
  frase que sigue ("regula el silencio") no desambigua ni descarta;
- **normas sin designaciones parseables**: no se comprueba lo que no se puede
  verificar;
- **encabezados de capítulo mal tipados**: un bloque `CAPÍTULO VI BIS` que el
  ingestor marca como precepto arrastra el texto del capítulo entero; sus citas
  no son remisiones de la norma y no se lintean;
- **guion numérico en citas antiguas** (`artículo 19-5-3.ª`): el guion numera
  apartados del artículo 19, no un subartículo; si el artículo base existe, la
  cita no se informa como rota;
- **comillas alrededor del nombre de la norma** (`de la «Ley 39/2015»`, `de la
  "Ley 35/2006"`): se ignoran al clasificar el alcance de la cita, para que la
  lista de artículos herede el alcance externo;
- **numeración por segmentos**: un JSON consolidado puede contener varios
  instrumentos (texto articulado tras la firma, anexo, estatutos, instrucciones
  técnicas complementarias). Preámbulos, firmas, anexos y encabezados que
  titulan un instrumento —incluidos `INSTRUCCIÓN TÉCNICA COMPLEMENTARIA`,
  `MIE APQ-N`, `MI-IP`, `PLIEGO`, `APÉNDICE`, con o sin comillas alrededor del
  título— delimitan segmentos; sus numeraciones repetidas no son duplicados;
- **fragmentos de artículo** (`Artículo 588 bis a`, `Artículo 398.a`): son el
  mismo artículo partido por el BOE; no cuentan como duplicados;
- **una fila por designación duplicada**, no una por bloque repetido: un texto
  con ochenta y cinco «artículo 1» es un problema, no ochenta y cuatro, y el
  mensaje enumera los bloques implicados.

## Límites conocidos

Lo que queda fuera se deja fuera a propósito:

- citas anafóricas (`en su artículo 5`, `el mencionado artículo`) sin sujeto
  resoluble;
- apartados y letras (`artículo 5.2`): se comprueba el artículo, no el nivel
  inferior;
- `[Sic]`: el BOE a veces repite la misma designación en un texto consolidado;
  se informa como duplicado porque lo es en el documento;
- `disposición adicional única` frente a `primera`: son designaciones
  distintas; el BOE numera como única la disposición sin hermanas y conserva
  ese nombre al añadir otras, así que no se informan como duplicado;
- huecos del corpus: si el caché de una norma solo tiene parte de sus bloques,
  una referencia interna legítima puede aparecer como `dangling`;
- subdivisiones numeradas de un artículo con sufijo (`Artículo 56 bis 1`): no
  se resuelven como designación; una cita a «56 bis» puede aparecer rota;
- tablas y anexos de presupuestos: «Artículo 48» o «Artículo 737» en una fila
  de cuadro son líneas presupuestarias, no remisiones normativas; las filas se
  detectan y no se lintean, pero una tabla con formato atípico puede colarse;
- disposiciones que citan el número de otra norma con un título que el corpus
  no recoge (título oficial distinto del impreso): se omiten por prudencia, no
  se informan como rotas;
- textos consolidados con dos secuencias intercaladas del mismo articulado
  (p. ej. la versión anterior y la vigente en el mismo JSON): las repeticiones
  se informan como `duplicate` porque lo son en el documento;
- derecho de la UE: directivas y reglamentos europeos no forman parte del
  corpus español y no generan `not-in-corpus`.

## M2 — superficie pública

El linter escribe en `ref_findings` (`norm_id`, `block_id`, `family`, `kind`,
`basis`, `citation`, `target`, `message`, `context`, `char_offset`) con
`bun run refs --db`. La API y la web leen esa tabla:

- `GET /v1/laws/:id/findings` — hallazgos de una norma, con el bloque y el
  contexto para poder señalarlos en el texto;
- `GET /v1/findings?kind=…&family=…&jurisdiction=…` — índice paginado;
- sección «Revisión estructural» en cada ley con hallazgos y página
  `/hallazgos/` con el resumen del corpus. Los datos llegan al build estático
  dentro del manifest de la API, no con una petición por página. Cada hallazgo
  se muestra como una tarjeta: la cita resaltada dentro de su contexto, el
  bloque donde está (enlazado al texto cuando se genera) y la norma citada
  enlazada a su ficha cuando el título corto no es ambiguo.

Los hallazgos `structural` se ordenan antes que los `mechanical` y la página
`/hallazgos/` ordena las leyes por hallazgos estructurales, no por el total:
una ley con veinte avisos de cobertura no es más problemática que una con dos
referencias rotas.

El pipeline diario ejecuta el linter como Step 3c (`bun run refs --status
vigente --db`) después del ingest y antes del build; es local, determinista y
no fatal: si falla, se conservan los hallazgos del día anterior.

La API solo lee: para actualizar los hallazgos hay que ejecutar el CLI contra
la base de datos del servicio y volver a generar el manifest del build.

## M3 — capa semántica (diseñada, no implementada)

La idea de un «linter jurídico» completo requiere comprobar significado:
contradicciones internas, remisiones que ya no encajan, conceptos que cambian
de definición entre artículos. Eso **no** es verificable de forma determinista
y se diseña con tres reglas:

1. **Propuesta, no veredicto.** Un modelo lee el bloque y propone candidatos
   (`kind`, cita textual, bloques implicados, razón). Nada se publica como
   hallazgo sin revisión.
2. **Verificación estructural obligatoria.** Todo candidato debe apoyarse en
   citas y bloques que existan; si la cita no se localiza en el texto, se
   descarta. La capa semántica se apoya en la estructural, no la sustituye.
3. **Lote fuera de línea y reproducible.** Se ejecuta sobre una versión
   concreta del corpus, guarda modelo, prompt y versión, y produce un fichero
   revisable. Nunca se ejecuta en la ruta de una petición web.

Salida propuesta: `ref_suggestions` separada de `ref_findings`, con estado
`pending | accepted | rejected`, para que un hallazgo semántico solo llegue al
público tras confirmación humana.
