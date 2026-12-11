import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/**
 * El shell del texto trae tres `<script is:inline>`: el índice, los acentos del
 * índice y el resaltado de la cita del hallazgo. Astro no los typechequea ni los
 * compila, así que una errata en su JavaScript no rompe `typecheck` ni `build`:
 * llega a producción y la página se queda sin índice. Estas comprobaciones leen
 * el fichero de verdad, no una copia.
 */
const source = readFileSync(
	new URL("../pages/leyes/texto/index.astro", import.meta.url),
	"utf8",
);

const scripts = Array.from(
	source.matchAll(/<script is:inline>([\s\S]*?)<\/script>/g),
	(match) => match[1] ?? "",
);

describe("scripts del shell del texto", () => {
	test("se encuentra el JavaScript y es sintaxis válida", () => {
		expect(scripts.length).toBeGreaterThanOrEqual(2);
		for (const script of scripts) {
			// Compila sin ejecutar: `document` no existe aquí.
			expect(() => new Function(script)).not.toThrow();
		}
	});

	test("la etiqueta del índice conserva la ruta jerárquica", () => {
		const literal = /var ARTICLE_LABEL_RE = \/(.+)\/i;/.exec(source);
		expect(literal).not.toBeNull();
		const re = new RegExp(literal![1]!, "i");
		const label = (text: string) => re.exec(text)?.[1] ?? null;

		// Copia de packages/shared/src/article-designation.ts: si cambia una,
		// el índice vuelve a mostrar "Art. 3" para medio código.
		expect(label("Artículo 3.1-3. Exención.")).toBe("3.1-3");
		expect(label("Artículo 3.1.3 Exención")).toBe("3.1.3");
		expect(label("Artículo 28.1.1 Sujeto pasivo.")).toBe("28.1.1");
		expect(label("Artículo 3 bis.4-1. Hecho imponible.")).toBe("3 bis.4-1");
		expect(label("Artículo 9 bis.")).toBe("9 bis");
		expect(label("Disposición adicional primera")).toBeNull();
	});
});
