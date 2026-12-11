/**
 * Presentación de los hallazgos del linter estructural.
 *
 * El linter escribe filas planas (`family`, `kind`, `citation`, `context`…);
 * aquí viven las decisiones de cómo se leen en la web: qué etiqueta y tono
 * tiene cada tipo, en qué orden se muestran, cómo se resalta la cita dentro de
 * su contexto y cómo se enlaza la norma citada. Nada de esto altera el dato:
 * solo lo hace legible.
 */

import type { BuildFinding } from "./manifest.ts";

export type FindingTone = "danger" | "warning" | "accent" | "neutral";

export interface FindingKindMeta {
	/** Nombre corto, el que aparece en el distintivo de cada tarjeta. */
	label: string;
	/** Qué significa, en una frase, para la leyenda. */
	description: string;
	tone: FindingTone;
	/** `true` cuando la comprobación es completa sobre el texto. */
	structural: boolean;
}

export const FINDING_KIND_META: Record<string, FindingKindMeta> = {
	dangling: {
		label: "Referencia rota",
		description:
			"El texto cita un artículo o una disposición que no existe en la ley citada. Conviene comprobar la cita en el BOE: puede haber quedado desfasada.",
		tone: "danger",
		structural: true,
	},
	duplicate: {
		label: "Numeración repetida",
		description:
			"El BOE numera dos partes del texto con el mismo número de artículo. Conviene comprobar cuál de las dos está vigente.",
		tone: "warning",
		structural: true,
	},
	"target-derogated": {
		label: "Ley derogada citada",
		description:
			"La ley que se cita aquí figura como derogada en nuestro archivo: la remisión puede apuntar a una norma que ya no está en vigor.",
		tone: "accent",
		structural: false,
	},
	"not-in-corpus": {
		label: "Ley no analizada",
		description:
			"La ley citada no está entre las que analizamos, así que no podemos comprobar qué dice. La cita puede ser correcta: solo no la hemos verificado.",
		// Rojo: una cita que no se puede verificar es una pista que el lector
		// debe ver, no un detalle neutro.
		tone: "danger",
		structural: false,
	},
};

/** Orden de lectura: primero lo que rompe el texto, después las pistas. */
const KIND_ORDER = [
	"dangling",
	"duplicate",
	"target-derogated",
	"not-in-corpus",
];

function kindRank(kind: string): number {
	const index = KIND_ORDER.indexOf(kind);
	return index === -1 ? KIND_ORDER.length : index;
}

/**
 * Orden estable de los hallazgos: estructurales antes que mecánicos, y dentro
 * de cada clase, por posición en el texto. La API ya los ordena, pero la
 * presentación no debe depender del orden de llegada.
 */
export function sortFindings(
	findings: readonly BuildFinding[],
): BuildFinding[] {
	return [...findings].sort((a, b) => {
		if (a.basis !== b.basis) return a.basis === "structural" ? -1 : 1;
		const byKind = kindRank(a.kind) - kindRank(b.kind);
		if (byKind !== 0) return byKind;
		return a.char_offset - b.char_offset;
	});
}

export function countBases(findings: readonly BuildFinding[]): {
	structural: number;
	mechanical: number;
} {
	let structural = 0;
	for (const finding of findings) {
		if (finding.basis === "structural") structural++;
	}
	return { structural, mechanical: findings.length - structural };
}

/** `Ley 30/1992#a:384` → `{ shortTitle: "Ley 30/1992", designation: "a:384" }`. */
export function parseFindingTarget(target: string): {
	shortTitle: string;
	designation: string | null;
} {
	const hash = target.indexOf("#");
	if (hash === -1) return { shortTitle: target, designation: null };
	return {
		shortTitle: target.slice(0, hash),
		designation: target.slice(hash + 1) || null,
	};
}

/**
 * Título corto canónico a partir del título completo del BOE:
 * "Ley 30/1992, de 26 de noviembre, de…" → "Ley 30/1992". Devuelve null para
 * títulos sin número/año, que no pueden casar con una cita del linter.
 */
export function deriveShortTitle(title: string): string | null {
	const head = title.split(",")[0]?.trim() ?? "";
	if (!head) return null;
	return /\d{1,6}\s*\/\s*\d{4}$/.test(head) ? head : null;
}

function fold(value: string): string {
	return value
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/\s+/g, " ")
		.trim();
}

/**
 * Índice `título corto` → id de la ley, para enlazar la norma citada. Una
 * clave repetida (dos leyes autonómicas homónimas) se marca como ambigua y no
 * se enlaza: adivinar llevaría a la ley equivocada.
 */
export function buildLawLinkIndex(
	laws: Iterable<{ id: string; titulo: string }>,
): Map<string, string> {
	const seen = new Map<string, string | null>();
	for (const law of laws) {
		const shortTitle = deriveShortTitle(law.titulo);
		if (!shortTitle) continue;
		const key = fold(shortTitle);
		const current = seen.get(key);
		if (current === undefined) seen.set(key, law.id);
		// Distinta ley con el mismo título corto: homónima, no se enlaza.
		else if (current !== law.id) seen.set(key, null);
	}
	const links = new Map<string, string>();
	for (const [key, id] of seen) {
		if (id) links.set(key, id);
	}
	return links;
}

export function lawLinkFor(
	links: ReadonlyMap<string, string>,
	shortTitle: string,
): string | null {
	return links.get(fold(shortTitle)) ?? null;
}

/** `true` si la cita está en el propio bloque (referencia interna). */
export function isInternalTarget(target: string): boolean {
	return !target.includes("#");
}

const escapeRegExp = (value: string): string =>
	value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Parte el contexto en tres trozos para resaltar la cita. El contexto del
 * linter conserva el texto original salvo los espacios colapsados, así que la
 * búsqueda tolera diferencias de espaciado; si la cita no aparece (contexto
 * de una numeración duplicada, p. ej.), se devuelve el contexto entero.
 */
export function splitContext(
	context: string,
	citation: string,
): { before: string; match: string | null; after: string } {
	// La cita de una norma llega entre comillas («Ley 30/1992») y en el
	// contexto aparece sin ellas; se prueban las dos formas.
	const candidates = [
		citation.trim(),
		citation
			.trim()
			.replace(/^[«“"']+|[»”"']+$/g, "")
			.trim(),
	].filter(Boolean);
	const suffix =
		"(?:bis|ter|qu[áa]ter|quater|quinquies|sexies|septies|octies|nonies|decies)";
	for (const candidate of candidates) {
		const body = escapeRegExp(candidate).replace(/\s+/g, "\\s+");
		// La cita tiene que terminar donde termina la designación: "artículo 3"
		// no puede marcar el principio de "Artículo 3.1.3" (el caso que hacía
		// que una tarjeta citara el 3.1.3 mientras decía que no existía el 3),
		// ni el de "artículo 3 bis".
		const pattern = new RegExp(
			`(?<![0-9a-záéíóúüñ])${body}(?![0-9a-záéíóúüñ]|[.\\-]?\\d|\\s*${suffix}\\b)`,
			"i",
		);
		const found = pattern.exec(context);
		if (found) {
			return {
				before: context.slice(0, found.index),
				match: found[0],
				after: context.slice(found.index + found[0].length),
			};
		}
	}
	return { before: context, match: null, after: "" };
}
