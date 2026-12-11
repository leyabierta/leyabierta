/**
 * Law Markdown → HTML (heading ids, article anchors).
 *
 * The renderer lives in packages/shared/src/law-text.ts because the API renders
 * `/leyes/[id]/texto/` at request time with the very same rules the web build
 * uses. Re-exported here so `/leyes/[id]/` and its tests keep importing
 * `lib/law-text.ts`.
 */

export {
	articleAnchor,
	headingAnchor,
	lawBody,
	renderLawHtml,
} from "../../../shared/src/law-text.ts";
