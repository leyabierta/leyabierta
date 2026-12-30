import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import AskChat from "../components/AskChat.tsx";
import { type Citation, renderMarkdownWithCitations } from "../lib/citations";

const cite = (article: string, extra: Partial<Citation> = {}): Citation => ({
	normId: "BOE-A-2000-323",
	normTitle: "Ley de Enjuiciamiento Civil",
	articleTitle: article,
	anchor: `articulo-${article.match(/\d+/)?.[0]}`,
	verified: true,
	...extra,
});
const html = (text: string, citations: Citation[]) =>
	renderToStaticMarkup(<>{renderMarkdownWithCitations(text, citations)}</>);
const links = (out: string) =>
	[...out.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);

describe("citations in the answer", () => {
	test("each article of a list links to its own text", () => {
		const out = html("Sí [BOE-A-2000-323, Artículos 556 y 518].", [
			cite("Artículo 556"),
			cite("Artículo 518"),
		]);
		expect(links(out)).toEqual([
			"/leyes/BOE-A-2000-323/texto/#articulo-556",
			"/leyes/BOE-A-2000-323/texto/#articulo-518",
		]);
		expect(out).not.toContain("[BOE");
	});

	test("reads the short form, also in answers saved earlier", () => {
		expect(
			links(html("Sí [BOE-A-2000-323, Art 556].", [cite("Art. 556")])),
		).toHaveLength(1);
	});

	test("an article the API did not return never links to another one", () => {
		const out = html("Sí [BOE-A-2000-323, Artículo 9].", [
			cite("Artículo 556"),
		]);
		expect(links(out)).toEqual([]);
		expect(out).toContain("[BOE-A-2000-323, Artículo 9]");
	});
});

test("a declined answer links its citations and shows no list of sources", () => {
	const saved = [
		{
			id: "1",
			question: "¿Quién hereda?",
			error: null,
			response: {
				answer: "Esa ley no lo dice [BOE-A-2000-323, Artículo 556].",
				citations: [cite("Artículo 556")],
				declined: true,
				meta: {
					articlesRetrieved: 1,
					temporalEnriched: false,
					latencyMs: 1,
					model: "m",
				},
			},
		},
	];
	const before = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
	Object.defineProperty(globalThis, "sessionStorage", {
		configurable: true,
		value: { getItem: () => JSON.stringify(saved) },
	});
	try {
		const out = renderToStaticMarkup(<AskChat />);
		expect(out).toContain("No puedo darte una respuesta fiable");
		expect(links(out)).toContain("/leyes/BOE-A-2000-323/texto/#articulo-556");
		expect(out).not.toContain("[BOE");
		expect(out).not.toContain("Fuentes citadas");
	} finally {
		if (before) Object.defineProperty(globalThis, "sessionStorage", before);
		else Reflect.deleteProperty(globalThis, "sessionStorage");
	}
});
