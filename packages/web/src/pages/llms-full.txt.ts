/**
 * llms-full.txt — Extended LLM-optimized site description with full API
 * reference and data coverage details. Generated at build time.
 */

import { getCollection } from "astro:content";
import type { APIRoute } from "astro";
import { effectiveLastUpdated } from "../lib/law-dates.ts";

export const prerender = true;

/** Display names for jurisdiction codes */
const JURISDICTION_LABELS: Record<string, string> = {
	es: "España (estatal)",
	"es-ct": "Cataluña",
	"es-pv": "País Vasco",
	"es-an": "Andalucía",
	"es-ga": "Galicia",
	"es-md": "Comunidad de Madrid",
	"es-vc": "Comunitat Valenciana",
	"es-ar": "Aragón",
	"es-cl": "Castilla y León",
	"es-cm": "Castilla-La Mancha",
	"es-cn": "Canarias",
	"es-ex": "Extremadura",
	"es-ib": "Illes Balears",
	"es-ri": "La Rioja",
	"es-na": "Navarra",
	"es-as": "Asturias",
	"es-cb": "Cantabria",
	"es-mc": "Región de Murcia",
};

/** Format a number with Spanish locale (dots as thousands separator) */
function fmt(n: number): string {
	return n.toLocaleString("es-ES");
}

export const GET: APIRoute = async () => {
	const laws = await getCollection("laws");

	const totalLaws = fmt(laws.length);
	const jurisdictions = new Set(laws.map((l) => l.data.jurisdiccion));
	const jurisdictionCount = jurisdictions.size;

	// Jurisdiction counts
	const jurisdictionCounts = new Map<string, number>();
	for (const law of laws) {
		const j = law.data.jurisdiccion;
		jurisdictionCounts.set(j, (jurisdictionCounts.get(j) ?? 0) + 1);
	}
	const jurisdictionLines = [...jurisdictionCounts.entries()]
		.toSorted((a, b) => b[1] - a[1])
		.map(([code, count]) => {
			const label = JURISDICTION_LABELS[code] ?? code;
			return `- ${label} (${code}): ${fmt(count)} leyes`;
		})
		.join("\n");

	// Rank counts
	const rankCounts = new Map<string, number>();
	for (const law of laws) {
		const r = law.data.rango ?? "desconocido";
		rankCounts.set(r, (rankCounts.get(r) ?? 0) + 1);
	}
	const rankLines = [...rankCounts.entries()]
		.toSorted((a, b) => b[1] - a[1])
		.map(([rank, count]) => `- ${rank}: ${fmt(count)}`)
		.join("\n");

	// Temporal coverage
	let earliest = "9999-12-31";
	let latest = "0000-01-01";
	for (const law of laws) {
		const pub = law.data.fecha_publicacion;
		const upd = effectiveLastUpdated(law.data);
		if (pub && pub < earliest) earliest = pub;
		if (upd && upd > latest) latest = upd;
	}

	const body = `# Ley Abierta — Documentación completa

> Motor open source que convierte legislación oficial en archivos Markdown versionados con Git, y los expone a través de una API y web para que cualquier ciudadano pueda buscar, comparar versiones y entender cómo cambian las leyes que le afectan.

## Datos
- Más de ${totalLaws} leyes consolidadas desde 1835 hasta hoy
- ${jurisdictionCount} jurisdicciones: España (estatal) + 17 comunidades autónomas
- Fuente oficial: Agencia Estatal Boletín Oficial del Estado (BOE)

## Cuándo usar Ley Abierta

Encaja bien para:
- Texto vigente y consolidado de una ley o artículo español (estatal o de
  comunidad autónoma).
- Historial de reformas de una ley y comparación entre dos versiones
  (\`/v1/laws/:id/diff\`).
- Resúmenes en lenguaje llano de leyes y artículos, generados por IA a
  partir del texto oficial.
- Citas verificables a artículos concretos del BOE
  (\`[BOE-A-XXXX-XXXX, Artículo N]\`, cada una comprobada contra un artículo
  real).
- Preguntas en lenguaje natural sobre legislación española vía
  \`POST /v1/ask\`: la vía recomendada para un agente — pregunta directa,
  respuesta fundamentada y citada, en vez de buscar y leer manualmente.

No la uses para:
- Asesoría legal: no somos un despacho de abogados ni sustituimos una
  consulta jurídica; las respuestas de \`/v1/ask\` son informativas, no un
  dictamen.
- Derecho de la Unión Europea, tratados internacionales o legislación de
  otros países.
- Jurisprudencia o sentencias judiciales — no indexamos resoluciones de
  tribunales, solo texto normativo.
- Legislación no consolidada o derogada como fuente de derecho vigente
  (aparece marcada \`estado: "derogada"\`, mantenida solo con fines
  históricos).

Cómo llamarnos como agente:
- **Negociación de contenido en Markdown**: cualquier ficha de ley responde
  con \`Accept: text/markdown\` — \`GET https://leyabierta.es/leyes/:id/\` con
  esa cabecera devuelve el resumen ciudadano en Markdown limpio en vez de
  HTML, sin necesidad de parsear la página.
- **REST**: los endpoints descritos en "API REST — Referencia completa" más
  abajo, todos en JSON salvo los feeds (\`application/xml\`).
- **Especificación OpenAPI**: [\`https://leyabierta.es/openapi.json\`](https://leyabierta.es/openapi.json)
  (también en \`https://api.leyabierta.es/openapi.json\`) — parámetros y
  esquemas de respuesta completos, generados automáticamente.
- **Errores**: toda respuesta de error de la API es JSON estructurado
  \`{"error": "...", "code": "...", "hint": "..."}\` con el código HTTP
  correspondiente (nunca texto plano ni un cuerpo vacío).
- **Límites de peticiones** (por IP, ventana de 1 minuto): 60/min en general,
  30/min en búsqueda (\`GET /v1/laws?q=\`), 20/min en \`/v1/ask\` y
  \`/v1/ask/stream\`. Al superarlos, \`429\` con cabecera \`Retry-After\`.
- **Cuota de preguntas** (\`/v1/ask\`, \`/v1/ask/stream\`): cada pregunta
  consume crédito de IA, así que además del límite de peticiones hay una
  cuota por persona: 2 preguntas/min y 10/día, más un tope global de
  200/día para todo el sitio. Al superarla, \`429\` con
  \`{"error", "reason", "retryAfterSeconds", "remainingToday", "limitPerDay"}\`
  y \`Retry-After\`; las peticiones aceptadas devuelven
  \`X-RateLimit-Limit\`/\`X-RateLimit-Remaining\`.
- **Versionado**: la API se versiona en la URL (\`/v1\`). Una futura versión
  incompatible se serviría en \`/v2\` en paralelo; cualquier endpoint que se
  fuera a retirar lo anunciaría primero con las cabeceras \`Deprecation\` y
  \`Sunset\` (RFC 8594/9745) durante un periodo de aviso, con el detalle en
  [GitHub Releases/Discussions](https://github.com/leyabierta/leyabierta).
  Hoy no hay ningún endpoint obsoleto.

## Cobertura

### Jurisdicciones
${jurisdictionLines}

### Rangos normativos
${rankLines}

### Cobertura temporal
- Ley más antigua: ${earliest}
- Última actualización: ${latest}

## Páginas principales
- [Inicio](https://leyabierta.es/): Buscador de leyes, estadísticas, últimas reformas
- [Cambios legislativos](https://leyabierta.es/cambios/): Cronología de reformas recientes con resúmenes
- [Para mí](https://leyabierta.es/cambios/para-mi/): Cambios filtrados por tu situación (se guarda solo en tu navegador)
- [Sobre Ley Abierta](https://leyabierta.es/sobre/): Misión, datos, metodología
- [Desarrolladores](https://leyabierta.es/datos/): Portal de desarrolladores — API REST, repositorio Git, RSS, límites de uso, licencia

## API REST — Referencia completa

### Especificación OpenAPI
[\`https://leyabierta.es/openapi.json\`](https://leyabierta.es/openapi.json) (también en \`https://api.leyabierta.es/openapi.json\`). Describe todos los endpoints, parámetros y esquemas de respuesta en formato OpenAPI 3.0.

### Preguntar en lenguaje natural (RAG, recomendado)
\`POST /v1/ask\`

Cuerpo: \`{"question": "¿Cuántos días de vacaciones me corresponden?"}\`

Devuelve una respuesta en lenguaje llano fundamentada en la legislación vigente, con citas verificables a artículos concretos en formato \`[BOE-A-XXXX-XXXX, Artículo N]\`. Cada cita se comprueba contra un artículo real (verificación post-hoc). Es la vía preferente para un agente: pregunta directa → respuesta citada, en vez de buscar y leer manualmente. Streaming vía SSE disponible.

### Texto de cualquier ley en Markdown
Cualquier ficha de ley sirve su texto en Markdown limpio con la cabecera \`Accept: text/markdown\` (negociación de contenido), p.ej. \`GET https://leyabierta.es/leyes/:id/\` con \`Accept: text/markdown\`. Evita parsear HTML para citar el articulado. En HTML, \`/leyes/:id/\` es el resumen de la ley (resumen ciudadano, cambios y resúmenes por artículo generados con IA) y \`/leyes/:id/texto/\` es el texto consolidado completo, con el resumen de cada artículo al lado del artículo. Esa página lleva \`noindex\`: es para leer, no para citarla como fuente. El texto oficial sigue en \`https://www.boe.es/buscar/act.php?id=:id#a14\`, que es lo que hay que citar.

### Buscar leyes
\`GET /v1/laws\`

Parámetros:
- \`q\` (string): Texto de búsqueda (búsqueda full-text)
- \`country\` (string): Código de país (ej: "es")
- \`rank\` (string): Tipo de rango normativo (ej: "ley", "real_decreto")
- \`status\` (string): Estado de vigencia ("vigente", "derogada")
- \`materia\` (string): Categoría temática
- \`jurisdiction\` (string): Jurisdicción (ej: "es", "es-ct" para Cataluña)
- \`limit\` (number): Resultados por página (default: 20)
- \`offset\` (number): Desplazamiento para paginación

### Obtener una ley
\`GET /v1/laws/:id\`

Devuelve la ley completa con metadatos, artículos y reformas.

### Historial de reformas
\`GET /v1/laws/:id/history\`

Línea temporal de reformas con títulos de artículos afectados.

### Comparar versiones (diff)
\`GET /v1/laws/:id/diff?from=YYYY-MM-DD&to=YYYY-MM-DD\`

Diff unificado entre dos fechas.

### Versión en fecha concreta
\`GET /v1/laws/:id/versions/YYYY-MM-DD\`

Texto completo de la ley tal como era en una fecha específica.

### Análisis
\`GET /v1/laws/:id/analisis\`

Materias, notas y referencias cruzadas.

### Grafo de relaciones
\`GET /v1/laws/:id/graph\`

Datos del grafo de relaciones entre normas.

### Rangos normativos
\`GET /v1/ranks\`

Tipos de rango (constitución, ley orgánica, ley, real decreto, etc.) con conteos.

### Materias
\`GET /v1/materias\`

Categorías temáticas con conteos.

### Changelog
\`GET /v1/changelog?jurisdiccion=es&weeks=4&limit=50&offset=0\`

Reformas recientes con resúmenes generados por IA, de la más reciente a la más antigua. \`weeks\` admite hasta 12 (si pides más, se aplica 12 y la respuesta lo indica con \`weeks_clamped\`); \`limit\` hasta 100. Para paginar, suma \`limit\` a \`offset\` mientras \`has_more\` sea \`true\`.

### Reformas personalizadas
\`GET /v1/reforms/personal?materias=IRPF,Empleo&jurisdiction=es-vc\`

Reformas filtradas por materias y jurisdicción del usuario. La jurisdicción se pasa como \`jurisdiccion\` o \`jurisdiction\` (alias; si llegan las dos, gana \`jurisdiccion\`); por defecto \`es\`.

### Leyes ómnibus
\`GET /v1/omnibus\` — Lista de leyes ómnibus recientes
\`GET /v1/omnibus/:normId\` — Detalle con desglose por temas

### Hallazgos estructurales
\`GET /v1/laws/:id/findings\` — Hallazgos de una ley (citas a artículos inexistentes, numeraciones repetidas, normas citadas derogadas o fuera del corpus)
\`GET /v1/findings?kind=dangling&family=reference&jurisdiction=es&limit=50&offset=0\` — Índice entre leyes

Son comprobaciones automáticas sobre la estructura del texto, no sobre su significado: \`basis: "structural"\` indica una comprobación completa y \`basis: "mechanical"\` una que depende de metadatos del corpus y puede ser incompleta.

## Formato de datos

Cada ley tiene frontmatter YAML con:
- \`titulo\`: Título de la norma
- \`identificador\`: ID único (ej: "BOE-A-1978-31229")
- \`pais\`: Código de país
- \`jurisdiccion\`: Jurisdicción (ej: "es", "es-ct")
- \`rango\`: Tipo de norma
- \`fecha_publicacion\`: Fecha de publicación original (ISO 8601)
- \`ultima_actualizacion\`: Fecha de última reforma
- \`estado\`: "vigente" o "derogada"
- \`departamento\`: Órgano emisor
- \`fuente\`: URL al BOE
- \`articulos\`: Número de artículos
- \`reformas\`: Lista de reformas con fecha y fuente
- \`materias\`: Categorías temáticas
- \`referencias_posteriores\`: Normas que modifican o desarrollan esta ley

## Atribución
Fuente de datos: Agencia Estatal Boletín Oficial del Estado (boe.es). Contenido legislativo en dominio público. Código fuente bajo licencia AGPL-3.0.

## Código fuente
- [GitHub](https://github.com/leyabierta/leyabierta): Código fuente del proyecto (AGPL-3.0)
- [Repo de leyes](https://github.com/leyabierta/leyes): Legislación como Markdown + historial Git

## Optional
- [RSS](https://leyabierta.es/feed.xml): Feed de reformas recientes
- [Sitemap](https://leyabierta.es/sitemap.xml): Mapa del sitio
- [Privacidad](https://leyabierta.es/privacidad/): Política de privacidad
- [Aviso legal](https://leyabierta.es/aviso-legal/): Aviso legal y atribución
`;

	return new Response(body, {
		headers: { "Content-Type": "text/markdown; charset=utf-8" },
	});
};
