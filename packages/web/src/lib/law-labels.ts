/**
 * Citizen-facing labels shared by the law summary page, the text page and the
 * Worker (rank/status names, date formatting, BOE and text-page links).
 *
 * The module itself lives in packages/shared/src/law-labels.ts because the API
 * renders the text page header with the same labels the web build uses.
 * Re-exported here so the existing web imports keep working.
 */

export * from "../../../shared/src/law-labels.ts";
