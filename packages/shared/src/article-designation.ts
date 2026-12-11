/**
 * Designación de un artículo tal como la escribe el BOE: la ruta numérica y el
 * sufijo latino.
 *
 *   "Artículo 90"          → 90
 *   "Artículo 1 bis"       → 1-bis
 *   "Artículo 3.1-3"       → 3-1-3
 *   "Artículo 12.10-1"     → 12-10-1
 *   "Artículo 3 bis.1-2"   → 3-bis-1-2
 *   "Artículo 9.bis"       → 9-bis
 *
 * Vive en `shared` porque tres consumidores deben coincidir exactamente: los
 * ids de encabezado del texto, el ancla de las citas del Q&A y el linter de
 * referencias. Mientras cada uno tuvo su propia regex, un hallazgo enlazaba al
 * artículo equivocado ("Artículo 3.1-3" → `articulo-3-1`, que es el 3.1-1) y
 * una cita existente se denunciaba como rota ("artículo 1.1.3" se leía como
 * artículo 1).
 */

/**
 * Sufijos de artículo que el BOE usa como parte de la designación: los latinos
 * corrientes (`bis`, `ter`, `quáter`…) y la serie de `-decies`/`-vicies` que
 * aparece en las leyes de tasas antiguas (undecies, duovicies, tricies…).
 * El guard final evita comerse el principio de una palabra del título:
 * "Artículo 5 Bisagra" no es el artículo 5 bis.
 */
const SUFFIX = `(?:(?:bis|ter|qu[áa]ter|quater|quartum|quintum|sextum|cuarto|quinto|sexto|s[ée]ptimo|septimo|octavo|noveno|d[ée]cimo|decimo|quinquies|sexies|septies|octies|nonies|decies|sixties|[a-z]+decies|[a-z]*(?:vicies|tricies|quadragies|quinquagies|sexagies|septuagies|octogies|nonagies|centies))(?![a-záéíóúüñ]))`;

/**
 * Cuerpo de la designación, sin el "Artículo" delante. El sufijo puede ir en
 * medio de la ruta ("3 bis.1-2") o al final ("1.2-3 bis").
 */
const DESIGNATION_BODY = String.raw`\d{1,5}(?:\s?[.\-]\s?\d{1,5})*(?:[.\-]?\s*${SUFFIX})?(?:\s?[.\-]\s?\d{1,5})*`;

const ARTICLE_HEAD = String.raw`^\s*Art[ií]culo\s+`;
const BODY_AT_START = new RegExp(`^(${DESIGNATION_BODY})`, "i");
const ARTICLE_AT_START = new RegExp(
	`${ARTICLE_HEAD}(${DESIGNATION_BODY})`,
	"i",
);

/**
 * Regex con la designación completa en el grupo 1, conservando cómo la
 * escribió el BOE ("3.1-3", "1 bis"). El shell del texto lo replica inline
 * para etiquetar el índice; por eso no se construye con piezas exóticas.
 */
export const ARTICLE_DESIGNATION_RE = ARTICLE_AT_START;

export interface ParsedArticleDesignation {
	/** Designación tal como está escrita, con espacios colapsados. */
	readonly raw: string;
	/** Ruta canónica: "3.1-3" → "3-1-3"; "61 bis" → "61-bis". */
	readonly path: string;
	/** Primer número de la ruta (el artículo base). */
	readonly number: number;
}

/** Minúsculas, sin acentos, con `-` como único separador. */
function toPath(raw: string): string {
	return raw
		.toLowerCase()
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.replace(/[.\s]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-|-$/g, "");
}

function build(raw: string): ParsedArticleDesignation | null {
	const clean = raw.trim().replace(/\s+/g, " ");
	const path = toPath(clean);
	const number = Number(/^\d+/.exec(path)?.[0] ?? "");
	if (!clean || !Number.isFinite(number)) return null;
	return { raw: clean, path, number };
}

/**
 * Designación a partir de un texto que ya empieza en el número:
 * `"3.1-3. Exención"`, `"1 bis.1-2"`.
 */
export function parseDesignationBody(
	text: string,
): ParsedArticleDesignation | null {
	const m = BODY_AT_START.exec(text);
	return m?.[1] ? build(m[1]) : null;
}

/** Designación a partir de un título o cita: `"Artículo 3.1-3. Exención"`. */
export function parseArticleDesignation(
	text: string,
): ParsedArticleDesignation | null {
	const m = ARTICLE_AT_START.exec(text);
	return m?.[1] ? build(m[1]) : null;
}

/**
 * Designación según la regla anterior a 2026-12: solo el primer número y, como
 * mucho, un punto decimal y un sufijo corto. Solo sirve para no romper enlaces
 * ya publicados (`#articulo-3-1`); el render del texto la expone en
 * `data-legacy-anchor` y el shell redirige si el ancla nueva no existe.
 */
const LEGACY_RE =
	/^Art[ií]culo\s+(\d+(?:\.\d+)?(?:\s*(?:bis|ter|quater|quinquies|sexies|septies))?)/i;

export function legacyArticleDesignation(text: string): string | null {
	const m = LEGACY_RE.exec(text);
	if (!m?.[1]) return null;
	return `articulo-${toPath(m[1])}`;
}
