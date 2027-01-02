# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

### Alquiler: los decretos derogados ya no se presentan como vigentes

- **La ficha del Real Decreto-ley 27/2026 dice que está derogado** y explica qué reglas se aplican hoy. El Congreso lo derogó el 2 de octubre de 2026, el mismo día en que entraba en vigor, pero la ficha seguía anunciando prórrogas de 5 años e indemnización. Desaparece también el aviso que ponía en la página de la Ley de Arrendamientos Urbanos (LAU).
- **Titulares y resúmenes corregidos** (`scripts/ad-hoc/correct-rental-decree-texts.ts`): los reales decretos-leyes 26, 27 y 28/2026 y sus derogaciones aparecían como reformas en vigor que obligaban a indemnizar, y once resúmenes de artículos de la LAU describían el texto anterior al Real Decreto-ley 29/2026, en vigor desde el 8 de octubre.

### Servidor: contenedores aislados y sin vías a root

- **GitHub ya no ejecuta nada en el servidor:** la imagen de la API se construye en runners de GitHub y el servidor la descarga solo (`ops/server/`). Desaparecen el runner self-hosted y Watchtower, que tenía `docker.sock`.
- **Cada contenedor recibe solo lo suyo:** umami y su base de datos dejan de recibir la clave de OpenRouter y el token de push a `leyes`; la base de datos no tiene salida a internet y la API no la alcanza.
- **Sin capabilities, sin escalada y con la raíz de solo lectura** (umami no, porque reescribe su script al arrancar). El usuario del pipeline usa Docker a través de una lista cerrada de operaciones.

### Numeración jerárquica de los códigos: anclas, índice y linter

- **`articulo-3-1-3` es el ancla de «Artículo 3.1-3».** Las anclas de artículo se construían capturando solo `\d+(\.\d+)?`, así que el articulado jerárquico de los códigos catalán y valenciano (1.556 títulos en 2 leyes) aterrizaba en el artículo equivocado: 226 de los 1.035 ids jerárquicos del Decreto Legislativo 1/2008 no correspondían a su número y el resto dependía de un contador por posición, hasta el punto de que tres artículos distintos apuntaban a `#articulo-3-1`. La regla vive ahora en `packages/shared/src/article-designation.ts` (ruta numérica completa, sufijos latinos, ancla) y la comparten el renderizador de la página de texto y el `anchor` que usa la API. Los enlaces ya publicados siguen funcionando: cada encabezado expone su id anterior en `data-legacy-anchor` y la página redirige el hash antiguo.
- **El índice del texto deja de repetir «Art. 1»:** la etiqueta toma la designación completa («Art. 3.1-3», «Art. 9 bis»), incluidas las subrutas con guion.
- **El linter ya no denuncia referencias que existen.** Con numeración jerárquica solo se comparaba el primer número: «artículo 1.1.3» y el bloque «Artículo 1.1-3» eran artículos distintos. Ahora se compara la ruta normalizada (`1.1.3`, `1.1-3` y `1-1-3` dan la misma clave), se acepta la cita al nivel padre («el artículo 13» con bloques 13.1-1…13.1-9) y se reconocen los títulos sin punto tras el número («Artículo 3.1.3 Exención»). En las dos únicas leyes afectadas desaparecen los 14 «dangling» falsos, y los 7 «duplicados» que quedan son reales (el BOE publica dos veces «Artículo 35.1-1 [sic]»). En todo el corpus vigente: 475 → 460 referencias rotas y 143 → 132 numeraciones repetidas, sin ningún hallazgo nuevo de otra clase.
- **Un bloque que agrupa articulado no compite por la numeración.** «Artículos 800» o «Artículos 3 bis.2-1 a 3 bis.2-8» siguen aportando la designación (una cita al artículo 3 bis resuelve), pero no cuentan como el enésimo «artículo 3 bis» repetido; con rutas distintas, «Artículo 28.1.1» y «Artículo 28.1.4» tampoco son la misma numeración.
- **Llegar desde una tarjeta resalta la cita.** La tarjeta enlaza con `?cita=<texto>` y la página marca esa frase dentro del artículo —en el articulado, nunca en el resumen con IA—; sin JavaScript, el ancla correcta sigue aterrizando en el artículo. Esas peticiones no se guardan en la caché del edge: la frase viene de la URL y una entrada por valor dejaría a cualquiera llenar la caché. La tarjeta, además, cortaba la cita en el primer número («artículo 3» dentro de «Artículo 3.1.3»), así que resaltaba un encabezado que no era el citado.

### El build de la web, en paralelo

- **12.439 páginas se renderizan en 4 hilos** (`experimental.parallelPrerender`). `astro build --timings` (nuevo en 7.4, ahora activado en el build de CI) puso la cifra sobre la mesa: de los 58 s del build, 48 s eran renderizado de páginas y el bundling era ruido, todo en un solo hilo. En local, con una llamada a la API por página, el build pasa de 5m18s a 1m08s.
- **Antes había que quitar del camino un fallo nuestro:** `getStaticPaths()` metía en los `props` de cada path un `Set` con los 12.419 identificadores (`allIds`) y el índice completo de títulos cortos (`lawLinks`). En serie es una referencia compartida; en paralelo los props viajan a un hilo de trabajo y el build moría con `JS heap out of memory` — 3.000 leyes construían, 12.419 no. Ahora se construyen una vez por proceso en `lib/law-index.ts` y la salida es idéntica.
- **Astro 7.1.1 → 7.5.0** (`@astrojs/react` 6.0.6). No se pasó por 7.4.14, el último que admitía la cuarentena de 3 días: rompe todas las páginas que renderizan el `<script>` de `Base.astro` (`Cannot find the built path for /src/layouts/Base.astro?astro&type=script`). `experimental.incrementalBuild` se descarta: el build ya son ~1 minuto, los datos vienen de los manifiestos de la API (el `cacheKey` tendría que hashear el manifiesto) y `deploy.yml` arranca con el content store frío a propósito, después de que una caché obsoleta publicara 12.000 fichas sin materias.

### Texto completo de cada ley, sin ficheros estáticos

- **`/leyes/<id>/texto/` vuelve, para las 12.419 leyes.** Es el texto consolidado del BOE con el resumen en lenguaje sencillo de cada artículo al lado, y no es una página estática por ley: el Worker pide a la API el fragmento ya renderizado (`GET /v1/laws/:id/texto`, en Bun, hasta 8 MB para el código más grande) y lo inserta en una única plantilla estática (`/leyes/texto/`) **en streaming**, cabecera + cuerpo + pie, sin concatenar el texto. Así el despliegue sigue en ~12.500 ficheros en vez de ~25.000, que es lo que el tope de 20.000 assets del plan gratuito de Workers impedía (#183). El renderizador (Markdown → HTML, anclas `articulo-N`, inserción de resúmenes) se comparte desde `packages/shared` con las páginas de ley, así que los enlaces caen en el mismo ancla.
- **Es de consulta, no de posicionamiento:** `noindex, follow`, fuera de todos los sitemaps y `Disallow` en `robots.txt` (12.000 páginas que solo se rastrean para descartarlas gastan presupuesto de rastreo y cupo de peticiones). Lo que se indexa sigue siendo nuestro contenido propio en `/leyes/<id>/`. Si la API no responde, la página se sirve igual con un aviso y el enlace al texto oficial del BOE.
- **Enlazan a la página propia:** «Leer el texto completo», cada resumen de artículo, las tarjetas de hallazgo y las citas de `/pregunta` (cuando la cita trae el número de artículo; si solo trae el `blockId` del BOE, sigue yendo al BOE). `?tab=texto` y los antiguos `#articulo-N` / `#texto` se redirigen a ella.

### Bloques caducados: artículos duplicados y hallazgos fantasma

- **El lector del BOE ya no importa los bloques `fecha_caducidad` como vigentes.** El XML consolidado conserva, además del texto en vigor, los bloques que dejaron de estarlo al renumerarse el articulado. El parser los descartaba sin mirar el atributo, así que una ley reformada podía llevar dos «artículo 18»: el viejo (por ejemplo, «Del ejercicio de las profesiones colegiadas») y el nuevo. Afectaba a 66 leyes y 154 hallazgos de «numeración repetida» — BOE-A-2003-1813 mostraba 18 solo en esa ley — que el lector no podía comprobar en el BOE porque allí el bloque antiguo no se muestra.
- **El bloque caducado sigue en el modelo (`expiresAt`), pero no en el texto vigente:** el render lo incluye solo antes de su fecha de caducidad (la historia de 2002–2020 no se pierde), el recuento de artículos del frontmatter no lo cuenta, el linter no lo lintea ni lo usa como designación existente (una cita a ese artículo vuelve a detectarse como rota) y `ingest` borra sus filas de `blocks`/`versions`/`reform_blocks` en la base.
- **Tarjetas de hallazgo comprensibles:** cada tarjeta explica en una frase qué significa el hallazgo y qué supone, y enlaza el artículo al BOE (o al texto completo, que ahora existe para todas las leyes) incluso sin página de texto propia, que era el caso de producción: antes el bloque se quedaba sin enlace y el mensaje hablaba de `a1-13` y `a1-10`. Los mensajes del linter pasan a lenguaje ciudadano («artículo 384» no aparece en «Ley 30/1992») y las etiquetas «Norma derogada citada» / «Norma fuera del corpus» pasan a «Ley derogada citada» / «Ley no analizada».
- **`ingest` reconcilia en vez de solo insertar:** borra los bloques de la norma que el JSON ya no lista —con su resumen ciudadano, etiquetas, versiones y enlaces de reforma, que si no revientan con `FOREIGN KEY` y abortan la ley entera— y solo guarda el checksum de un fichero que se ingirió bien, para que un fallo no quede marcado como «sin cambios» y no se reintente nunca.
- **Reparación del corpus ya escrito:** `scripts/ad-hoc/reparse-texts.ts --all --apply` re-fetches cada ley con el parser nuevo y commitea solo las que cambian de texto; después, `ingest`, `refs --db`, embeddings y resúmenes de artículo.

## [0.5.0.0] - 2026-04-28

### Cuantización int8 del índice vectorial

- **El índice de embeddings pasa de 5,95 GB a 1,49 GB** (-75 %) gracias a cuantización int8 simétrica per-vector. Tiempo de carga del corpus tras un restart se reduce proporcionalmente y la presión de memoria del contenedor baja unos 4,5 GB. Sin pérdida medible de calidad: Recall@1/5/10 igual sobre las 50 queries ciudadanas (R@5 incluso sube de 62 % a 66 %, dentro del ruido del embedding API).
- **Nuevo kernel SIMD `dot_int8_f32`** en `vector-simd.c` con paths NEON (arm64) y AVX2 (x86_64), más fallback escalar. Test de paridad confirma error relativo máximo del 0,7 % vs float32 sobre 100 vectores × 10 queries.
- **Latencia de búsqueda híbrida cae a la mitad**: avg 2720 ms → 1307 ms (p50 2094 → 817 ms, p95 4236 → 2041 ms) gracias a que el corpus int8 cabe en una fracción del cache L2.
- **Nuevo formato `INT8VEC1`** con header detectable en el primer chunk del archivo. El loader prefiere `vectors-int8.bin` si existe, fallback automático a `vectors.bin` (float32) si no — facilita rollback con un único `rm`.
- **Sidecar `vectors-int8.norms.bin`** (1,9 MB) con las normas L2 de los vectores originales precomputadas, evita recálculo en arranque.
- **`sync-embeddings.ts` regenera ambos archivos automáticamente** tras cada sync, manteniendo SQLite como fuente de verdad y `vectors.bin` como red de seguridad durante el rollout.
- Plan de rollout y rollback documentado en `packages/api/research/INT8-ROLLOUT.md`.

## [0.4.0.0] - 2026-04-27

### Búsqueda híbrida en `/v1/laws` (Issue #40)

- **El motor de búsqueda ahora entiende lenguaje ciudadano.** Antes, una persona buscando «morir dignamente», «no me devuelven la fianza» o «horas extras que no me pagan» no encontraba la ley estatal correspondiente porque BM25 sólo casa palabras literales. Ahora la búsqueda combina BM25 con embeddings semánticos (Gemini-2 vía OpenRouter) y devuelve la norma correcta aunque el texto legal use jerga distinta.
- **Resultados medidos sobre 50 queries ciudadanas:** Recall@5 del 2 % al 62 %, Recall@10 del 6 % al 80 %. Categorías que pasaron de 0 % a 100 %: penal, violencia de género, violencia sexual, igualdad, identidad, vivienda. El conjunto de evaluación vive en `packages/api/research/datasets/citizen-queries.json`.
- **Arquitectura:** retrieval híbrido = BM25 + KNN sobre `vectors.bin` (483.983 embeddings, vía pool de Bun Workers existente con SharedArrayBuffer) + Reciprocal Rank Fusion. Tres listas se fusionan por RRF (k=60): BM25, max-pool de scores artículo→norma, y sum-pool con umbral cosine ≥ 0,5. Boost por rango legal: textos refundidos (LGSS, ET, IRPF) ×1.2, leyes orgánicas ×1.0, RD ×0.7, autonómicas ×0.6, órdenes ×0.4. LRU de 1000 embeddings de query para evitar pagar OpenRouter dos veces por la misma búsqueda.
- **Latencia:** ~80 ms cache hit en Cloudflare (mayoría del tráfico), ~800 ms LRU hit en proceso, ~3 s cold start (embed API + KNN).
- **Sin fallback silencioso a BM25.** Si OpenRouter o el pool de vectores no están disponibles, `/v1/laws` devuelve 503 con error descriptivo. Respuestas erróneas son peores que un 503 honesto.
- Scripts de evaluación reproducibles: `bun run packages/api/research/eval-citizen-bm25.ts` (baseline) y `bun run packages/api/research/eval-citizen-hybrid.ts` (modo híbrido).

## [0.3.0.0] - 2026-04-26

### Performance — Sprint 2: BM25 also runs on workers, OR fallback pruned

- **BM25 dispatched to the worker pool** — `vector-worker.ts` opens its own SQLite readonly handle and serves a new `bm25` message in addition to vector search. The five BM25 stages (main, synonym, namedLaw, coreLaw, recent) are dispatched concurrently from `runPipeline` and `runRetrieval` via `Promise.all`. Total wall ≈ max(stage_i) instead of sum(stage_i).
- **Document-frequency pruning** — adds `blocks_fts_vocab` (FTS5 builtin auxiliary virtual table, no extra storage) and a small cached lookup. Before falling back to OR, `bm25ArticleSearch` drops tokens whose document frequency exceeds 30 % of the corpus. Common Spanish words (`dura`, `tengo`, `días`) no longer dominate the postings traversal — the worst-case OR scan drops from ~50 s to ~5 s.
- **Per-stage resilience** — if the pool is unavailable on the platform, busy (`VECTOR_POOL_BUSY`), or crashes mid-FFI, the stage falls back to the in-process synchronous `bm25HybridSearch`. One degraded stage no longer sinks the other four.
- **`CORE_NORMS` extracted to a single module-level constant** — `runPipeline` and `runRetrieval` now reference the same array; the previous `CORE_NORMS_2` duplicate is gone.
- **`resetBlocksFtsCaches()`** clears the docfreq/total caches after `ensureBlocksFts` rebuilds the index. Called from `beforeEach` in tests for cross-test isolation.

### Numbers — prod after deploy

| Query | Sprint 1 | Sprint 2 |
|---|---:|---:|
| SMI 2025 | 7 s | 8.8 s |
| paternidad | 35 s | **10.2 s** |
| despido | 34 s | **16.4 s** |
| prescripción | 10 s | **8.8 s** |
| alquiler | 14 s | **11.7 s** |

Median warm latency: **22 s → 10.2 s** (Sprint 1 → Sprint 2). Total since pre-Sprint 1 baseline (~120 s): ~12× e2e improvement.

### Infrastructure

- `blocks_fts_vocab` virtual table created on the production DB. Tables that don't exist on Sprint 1 deployments degrade gracefully: `getDocfreq` returns 0 → no pruning → behavior identical to Sprint 1.

## [0.2.0.0] - 2026-04-26

### Performance — Sprint 1: RAG retrieval ~5× faster end-to-end

- **Adaptive AND/OR FTS5 in `bm25ArticleSearch`** — multi-token queries try AND first; fall back to OR only when the intersection is below the cardinality threshold. Kills the OR-explosion that produced 49 s BM25 timings on prod traces with generic-token questions.
- **SIMD brute-force cosine top-K** — `vector-simd.c` (AVX2 + FMA, 2-way unrolled FMA accumulator, in-loop min-heap) loaded via `Bun.dlopen`. Single-thread vector search drops from ~50 s to ~870 ms on the 484 k × 3072 prod corpus (~70× speedup, top-10 parity 5/5).
- **Worker pool sharing vectors via `SharedArrayBuffer`** — 4 Bun Workers reference one in-memory copy of the 5.6 GB index, no replication. 5 concurrent queries finish in ~1.7 s wall vs ~4.8 s sequential SIMD (2.9× concurrency speedup). Pool init failures fail boot loud, so watchtower keeps the previous container.
- **Pool-only production path** — `RAG_VECTOR_BACKEND` flag retired after validation; the in-process SIMD and pure-JS fallbacks are no longer in the production code path. `vectorSearchInMemory` and `vectorSearchSIMD` remain as parity-test fixtures only.
- **Multi-stage Dockerfile** — `gcc` + `libc6-dev` only in the `simd-builder` stage; runtime image stays slim and copies just the precompiled `.so`.

### Recall

- End-to-end on the 57-question omnibus gold set: R@5 = 96.5% (matches the prior baseline R@1 measured at vector top-1), R@10 = 100%, MRR 0.848, 0 declined, 0 errors.

### Infrastructure

- **CI deploy step rewritten** — the old `docker compose up -d api` step on the self-hosted runner raced with watchtower's 30 s poll and failed with "container name in use" when watchtower won. The job now does zero docker mutations: it polls `/health` and gates on the SHA matching `${{ github.sha }}`. Single-owner deploy lifecycle (watchtower).

### Closed

- Issue #20 (Optimizar latencia de retrieval <5s).

## [0.1.0.0] - 2026-04-05

### Added
- Omnibus law detection: norms with 15+ BOE materias are identified as omnibus laws
- Per-topic AI breakdowns: LLM decomposes omnibus laws into thematic axes with headlines and summaries
- "Tema no relacionado con el titulo" flag: neutral indicator for topics unrelated to the law's official title
- `/omnibus` listing page with filter chips (by sneaked topics, rank, date range)
- `/omnibus/detalle` page with per-topic cards and visual distinction for unrelated topics
- Omnibus badge on reform cards in `/mis-cambios` and `/cambios`
- Badge fallback: shows "(N materias)" for omnibus norms without AI-generated topics
- "Te afecta por: {topic}" on reform cards, connecting omnibus topics to the user's profile
- `related_materias` field in `omnibus_topics` table linking topics to BOE materias
- Batch `getMatchedTopics()` query for efficient topic-to-user matching
- Materia weighting: reforms sorted by match density (ratio of user materias / total materias)
- RSS feed for omnibus laws (`/feed-omnibus.xml`)
- `generate-omnibus-topics.ts` script with `--limit`, `--since`, `--force`, `--dry-run` flags
- `--omnibus-only` flag for `generate-reform-summaries.ts` to regenerate omnibus summaries
- Jurisdiction validation (regex) to prevent SQL injection
- TODOS.md with deferred items (auto-detect, landing counter, share cards)

### Changed
- Materia mappings refined: removed "Empleo" from `busco_empleo`, removed personal driving materias from `transporte` sector, removed "Educacion" from `hijos_menores`
- Personal reforms query uses CTE with match ratio instead of flat materia JOIN
- Reform ordering changed from date-only to match_ratio DESC, date DESC
- Navbar: "Mis cambios" renamed to "Mi situacion", "Resumenes" renamed to "Cambios recientes"

### Removed
- Digest system: removed digest routes, pages (`/resumenes`), DB functions, and zombie code
- `packages/web/src/lib/api.ts` (digest-only API client)
- `packages/api/src/routes/digests.ts`
