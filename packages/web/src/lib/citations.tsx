/**
 * Citation parsing and rendering utilities.
 *
 * This module provides utilities for parsing citation patterns in AI-generated text
 * and rendering them as interactive React components with tooltips.
 */

import MarkdownIt from "markdown-it";
import type { ReactNode } from "react";
import {
	parseInlineCitations,
	splitArticles,
} from "../../../shared/src/inline-citations.ts";
import { boeUrl, lawTextPath } from "./law-labels";

const md = new MarkdownIt({ html: false, breaks: true, linkify: false });

/**
 * Citation data structure.
 *
 * Contains information about a cited law and article.
 */
export interface Citation {
	/** Law identifier (e.g., "BOE-A-1978-31229") */
	normId: string;
	/** Law title */
	normTitle: string;
	/** Article title (e.g., "Artículo 1") */
	articleTitle: string;
	/** Predictable HTML anchor ID for deep-linking (e.g., "articulo-90") */
	anchor?: string;
	/** BOE block id of the article = its anchor on the BOE page (e.g. "a90") */
	blockId?: string;
	/** Citizen-friendly summary of the article */
	citizenSummary?: string;
	/** Whether the citation is verified or approximate */
	verified?: boolean;
}

/**
 * Build a nested Map for fast citation lookup by norm ID and article title.
 *
 * @param citations - Array of citations to index
 * @returns Nested Map: normId -> articleTitle -> Citation
 */
export function buildCitationMap(
	citations: Citation[],
): Map<string, Map<string, Citation>> {
	const map = new Map<string, Map<string, Citation>>();
	for (const c of citations) {
		if (!map.has(c.normId)) map.set(c.normId, new Map());
		// Same label as the inline reference, also for turns saved earlier.
		const label = splitArticles(c.articleTitle)[0] ?? c.articleTitle;
		map.get(c.normId)!.set(label.toLowerCase(), c);
	}
	return map;
}

/**
 * Where a cited article links to.
 *
 * Our own full-text page (`/leyes/<id>/texto/`, rendered at request time by the
 * API behind the Worker) when the API sent the article's anchor on it: that
 * `anchor` is built with `buildArticleAnchor`, the same rule as `articleAnchor`
 * in shared/law-text.ts, and the ids of the text page are exactly those. The
 * BOE fallback (`#<blockId>`) stays for citations whose anchor could not be
 * derived from the article title.
 */
export function citationHref(citation: Citation): {
	href: string;
	external: boolean;
} {
	const anchor = citation.anchor?.trim();
	return anchor
		? { href: lawTextPath(citation.normId, anchor), external: false }
		: { href: boeUrl(citation.normId, citation.blockId), external: true };
}

/**
 * Component wrapper for renderTextWithCitations to avoid inline render functions in JSX.
 */
export function TextWithCitations({
	text,
	citationMap,
	keyPrefix,
}: {
	text: string;
	citationMap: Map<string, Map<string, Citation>>;
	keyPrefix: string;
}) {
	const rendered = renderTextWithCitations(text, citationMap, keyPrefix);
	// Single string fragment: return as-is (React handles it fine).
	if (rendered.length === 1 && typeof rendered[0] === "string") {
		return rendered[0];
	}
	return <>{rendered}</>;
}

/** One cited article: a link to its text with a tooltip. */
function CitationLink({
	citation,
	label,
}: {
	citation: Citation;
	label: string;
}) {
	const link = citationHref(citation);
	return (
		<span className="ask-cite-wrapper">
			<a
				href={link.href}
				target={link.external ? "_blank" : undefined}
				rel={link.external ? "noopener noreferrer" : undefined}
				className={`ask-cite-link${citation.verified === false ? " ask-cite-approx" : ""}`}
				title={
					citation.verified === false ? "Referencia aproximada" : undefined
				}
			>
				{label}
				{link.external && (
					<svg
						className="ask-cite-icon"
						width="12"
						height="12"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						strokeWidth="2.5"
						strokeLinecap="round"
						strokeLinejoin="round"
						aria-hidden="true"
					>
						<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
						<polyline points="15 3 21 3 21 9" />
						<line x1="10" y1="14" x2="21" y2="3" />
					</svg>
				)}
			</a>
			<span className="ask-cite-tooltip" role="tooltip">
				<span className="ask-cite-tooltip-norm">
					{citation.normTitle || citation.normId}
				</span>
				<span className="ask-cite-tooltip-article">
					{citation.articleTitle}
				</span>
				{citation.citizenSummary && (
					<span className="ask-cite-tooltip-summary">
						{citation.citizenSummary}
					</span>
				)}
				<span className="ask-cite-tooltip-action">
					{link.external ? "Ver en el BOE ↗" : "Leer el artículo completo"}
				</span>
			</span>
		</span>
	);
}

/**
 * Render a plain text run, splitting out citation matches and replacing them
 * with interactive React links + tooltips. Used both for the markdown path
 * (per text-node) and as a fallback during SSR / pre-hydration.
 *
 * @param text - Text to render
 * @param citationMap - Citation lookup map
 * @param keyPrefix - Key prefix for React elements
 * @returns Array of React nodes with citations converted to links
 */
function renderTextWithCitations(
	text: string,
	citationMap: Map<string, Map<string, Citation>>,
	keyPrefix: string,
): ReactNode[] {
	const parts: ReactNode[] = [];
	let lastIndex = 0;
	let matchIdx = 0;

	for (const { index, length, refs } of parseInlineCitations(text)) {
		if (index > lastIndex) {
			parts.push(text.slice(lastIndex, index));
		}
		const cited = refs.map((ref) => ({
			ref,
			citation: citationMap.get(ref.normId)?.get(ref.article.toLowerCase()),
		}));

		if (cited.some((c) => c.citation)) {
			for (const [i, { ref, citation }] of cited.entries()) {
				if (i > 0) parts.push(", ");
				parts.push(
					citation ? (
						<CitationLink
							key={`${keyPrefix}-cite-${matchIdx}-${i}`}
							citation={citation}
							label={ref.article}
						/>
					) : (
						`${ref.article} (${ref.normId})`
					),
				);
			}
		} else {
			parts.push(text.slice(index, index + length));
		}

		lastIndex = index + length;
		matchIdx++;
	}

	if (lastIndex < text.length) {
		parts.push(text.slice(lastIndex));
	}

	return parts;
}

/**
 * Convert a DOM node tree (from markdown-it output, parsed via DOMParser) into
 * a React element tree. Text nodes go through `renderTextWithCitations` so the
 * `[BOE-A-XXXX-XXXX, Artículo N]` patterns become tooltipped links even when
 * they appear inside list items, paragraphs, headings, etc.
 *
 * @param node - DOM node to convert
 * @param citationMap - Citation lookup map
 * @param keyPrefix - Key prefix for React elements
 * @returns React element or null
 */
function domToReact(
	node: Node,
	citationMap: Map<string, Map<string, Citation>>,
	keyPrefix: string,
): ReactNode {
	if (node.nodeType === Node.TEXT_NODE) {
		const text = node.nodeValue ?? "";
		if (!text) return null;
		return (
			<TextWithCitations
				text={text}
				citationMap={citationMap}
				keyPrefix={keyPrefix}
			/>
		);
	}

	if (node.nodeType !== Node.ELEMENT_NODE) return null;

	const el = node as Element;
	const tag = el.tagName.toLowerCase();

	// Skip <script>/<style> defensively (markdown-it shouldn't emit these
	// with `html: false` but belt-and-braces).
	if (tag === "script" || tag === "style") return null;

	const children: ReactNode[] = [];
	for (let i = 0; i < el.childNodes.length; i++) {
		const child = el.childNodes[i];
		if (!child) continue;
		const rendered = domToReact(child, citationMap, `${keyPrefix}-${i}`);
		if (rendered !== null && rendered !== undefined) children.push(rendered);
	}

	const props: Record<string, unknown> = { key: keyPrefix };

	// Carry over href on links (markdown-it can still emit links from auto-
	// detected URLs even with linkify off — be safe).
	if (tag === "a") {
		const href = el.getAttribute("href");
		if (href) {
			props.href = href;
			props.target = "_blank";
			props.rel = "noopener noreferrer";
		}
	}

	// Self-closing tags
	if (tag === "br") return <br key={keyPrefix} />;
	if (tag === "hr") return <hr key={keyPrefix} />;

	// Allow-list of structural tags markdown-it produces. Anything outside
	// this set falls back to <span>.
	const allowed = new Set([
		"p",
		"strong",
		"em",
		"ul",
		"ol",
		"li",
		"h1",
		"h2",
		"h3",
		"h4",
		"h5",
		"h6",
		"code",
		"pre",
		"blockquote",
		"a",
		"br",
		"hr",
		"del",
		"s",
		"span",
		"div",
		"table",
		"thead",
		"tbody",
		"tr",
		"th",
		"td",
	]);
	const safeTag = allowed.has(tag) ? tag : "span";

	// biome-ignore lint/suspicious/noExplicitAny: dynamic tag name needs cast for React.createElement equivalent
	const Tag = safeTag as any;
	return (
		<Tag {...props} key={keyPrefix}>
			{children.length > 0 ? children : null}
		</Tag>
	);
}

/**
 * Text of an answer that is still being written, ready to render. Its citations
 * arrive at the end, so each one shows the articles it will link to instead of
 * its code, and a citation or a mark that is only half written waits.
 */
export function streamingText(text: string): string {
	let out = "";
	let from = 0;
	for (const { index, length, refs } of parseInlineCitations(text)) {
		out += text.slice(from, index) + refs.map((r) => r.article).join(", ");
		from = index + length;
	}
	out += text.slice(from);
	out = out
		.replace(/\[[^\]]*$/, "")
		.replace(/\*+$/, "")
		// A last line with only "-", "2." or "##" would turn into a heading or an
		// empty item for a moment.
		.replace(/(^|\n)[ \t]*(?:[-*+#]+|\d+\.?)[ \t]*$/, "$1")
		.trimEnd();
	// Close what the last line leaves open, so its marks never show.
	const line = out.slice(out.lastIndexOf("\n") + 1).replace(/^\s*\*\s/, "");
	const bold = line.split("**").length % 2 === 0 ? "**" : "";
	const italic = line.replaceAll("**", "").split("*").length % 2 === 0;
	return out + (italic ? "*" : "") + bold;
}

/**
 * Render markdown with citations converted to interactive React components.
 *
 * @param text - Markdown text to render
 * @param citations - Array of citations to link
 * @returns React node with rendered markdown and interactive citations
 */
export function renderMarkdownWithCitations(
	text: string,
	citations: Citation[],
): ReactNode {
	const citationMap = buildCitationMap(citations);

	// SSR / no DOMParser (shouldn't happen in this island, but be defensive):
	// render as a single paragraph with citation replacement only.
	if (typeof DOMParser === "undefined") {
		return (
			<p className="ask-answer-paragraph">
				<TextWithCitations
					text={text}
					citationMap={citationMap}
					keyPrefix="ssr"
				/>
			</p>
		);
	}

	const html = md.render(text);
	const doc = new DOMParser().parseFromString(
		`<div>${html}</div>`,
		"text/html",
	);
	const root = doc.body.firstElementChild;
	if (!root) return null;

	const children: ReactNode[] = [];
	for (let i = 0; i < root.childNodes.length; i++) {
		const child = root.childNodes[i];
		if (!child) continue;
		const rendered = domToReact(child, citationMap, `md-${i}`);
		if (rendered !== null && rendered !== undefined) children.push(rendered);
	}
	return <>{children}</>;
}
