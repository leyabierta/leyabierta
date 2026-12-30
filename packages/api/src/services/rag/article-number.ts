/**
 * Which article a title or reference names. The BOE writes them as "Artículo
 * 394. …", "Artículo 14 bis" or in words ("Artículo ochenta y ocho"), and a
 * citation may add an apartado ("394.2"), so they are compared by number.
 */

export const fold = (s: string) =>
	s
		.normalize("NFD")
		.replace(/\p{Diacritic}/gu, "")
		.toLowerCase()
		.replace(/\s+/g, " ")
		.trim();

/** Amounts in words, folded. "y" and "mil" are read by whoever adds them up. */
export const CARDINALS: Record<string, number> = {
	uno: 1,
	un: 1,
	dos: 2,
	tres: 3,
	cuatro: 4,
	cinco: 5,
	seis: 6,
	siete: 7,
	ocho: 8,
	nueve: 9,
	diez: 10,
	once: 11,
	doce: 12,
	trece: 13,
	catorce: 14,
	quince: 15,
	dieciseis: 16,
	diecisiete: 17,
	dieciocho: 18,
	diecinueve: 19,
	veinte: 20,
	veintiuno: 21,
	veintiun: 21,
	veintidos: 22,
	veintitres: 23,
	veinticuatro: 24,
	veinticinco: 25,
	veintiseis: 26,
	veintisiete: 27,
	veintiocho: 28,
	veintinueve: 29,
	treinta: 30,
	cuarenta: 40,
	cincuenta: 50,
	sesenta: 60,
	setenta: 70,
	ochenta: 80,
	noventa: 90,
	cien: 100,
	ciento: 100,
	doscientos: 200,
	trescientos: 300,
	cuatrocientos: 400,
	quinientos: 500,
	seiscientos: 600,
	setecientos: 700,
	ochocientos: 800,
	novecientos: 900,
};

const WORDS: Record<string, number> = {
	...CARDINALS,
	primero: 1,
	segundo: 2,
	tercero: 3,
	cuarto: 4,
	quinto: 5,
	sexto: 6,
	septimo: 7,
	octavo: 8,
	noveno: 9,
	decimo: 10,
};

const SUFFIX = "(?:bis|ter|quater|quinquies|sexies|septies|octies|nonies)\\b";

/**
 * Key of the article a title or reference points to: "394", "394.1",
 * "14 bis", "211-1", or the folded title for dispositions and the like.
 */
export function articleKey(ref: string): string {
	const text = fold(ref);
	const rest = text
		.replace(/^(?:articulo|art\.?)\s*/, "")
		// "1.902" is article 1902, not apartado 902 of article 1.
		.replace(/^(\d)\.(\d{3})(?!\d)/, "$1$2");
	const digits = rest.match(
		new RegExp(`^(\\d+(?:[.\\-]\\d+)*)(?:\\s*(${SUFFIX}))?`),
	);
	if (digits) return [digits[1], digits[2]].filter(Boolean).join(" ");

	let total = 0;
	let read = 0;
	const words = rest.split(/[\s]+/);
	for (const [i, raw] of words.entries()) {
		// "septimo.2" is apartado 2 of article 7.
		const [, word = "", apartado] =
			raw.match(/^(.*?)(?:\.(\d+))?[.,;:]*$/) ?? [];
		if (word === "y" && read === i && i > 0) {
			read++;
			continue;
		}
		if (word === "mil") total = (total || 1) * 1000;
		else if (WORDS[word] !== undefined) total += WORDS[word]!;
		else break;
		read++;
		if (apartado) return `${total}.${apartado}`;
		if (word !== raw) break;
	}
	if (read > 0) {
		const suffix = words[read]?.match(new RegExp(`^${SUFFIX}`))?.[0];
		return [String(total), suffix].filter(Boolean).join(" ");
	}
	// Dispositions and similar: the label before the first period.
	return text.split(".")[0]!.trim();
}

/**
 * How the evidence names a block: "Art 1964" and "Artículo ochenta y ocho"
 * become "Artículo 1964" and "Artículo 88", so the model cites them the way
 * people write them. Anything else keeps its title.
 */
export function articleLabel(blockTitle: string): string {
	if (!/^art/i.test(blockTitle)) return blockTitle;
	if (/^art(?:[ií]culo|\.)?\s*\d/i.test(blockTitle)) {
		return blockTitle.replace(/^art(?:[ií]culo|\.)?\s*/i, "Artículo ");
	}
	const key = articleKey(blockTitle);
	return /^\d/.test(key) ? `Artículo ${key}` : blockTitle;
}

/** Same article, or `ref` naming an apartado of it ("394.1" → "394"). */
export function refersTo(ref: string, blockTitle: string): boolean {
	const a = articleKey(ref);
	const b = articleKey(blockTitle);
	return a === b || (/^\d/.test(b) && a.startsWith(`${b}.`));
}
