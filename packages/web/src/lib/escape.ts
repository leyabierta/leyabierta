/**
 * HTML escaping helpers.
 *
 * `escapeHtml` lives in packages/shared because the API needs the exact same
 * escaping when it renders `/leyes/[id]/texto/` (packages/shared/src/
 * article-summaries.ts). Re-exported here so the ~30 web importers keep
 * importing `lib/escape.ts`.
 */

export { escapeHtml } from "../../../shared/src/escape.ts";

/** Safely serialize an object for use in `<script type="application/ld+json">`.
 *  Escapes `<` and `>` to prevent `</script>` injection. */
export function safeJsonLd(obj: unknown): string {
	return JSON.stringify(obj).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}
