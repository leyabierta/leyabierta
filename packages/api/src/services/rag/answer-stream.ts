/**
 * Reads only the `answer` out of the synthesis JSON object
 * (`{"checks":"...","answer":"..."}`) while it arrives. `checks` is the
 * model's own comparison of figures and never leaves this file.
 */

import {
	OpenRouterError,
	type StreamDelta,
	type StreamDone,
} from "../openrouter.ts";

/** Up to the opening quote of `answer`. The schema fixes the two fields. */
const BEFORE_ANSWER =
	/^\s*\{\s*(?:"checks"\s*:\s*"(?:[^"\\]|\\.)*"\s*,\s*)?"answer"\s*:\s*"/s;
/** Whole characters and whole escapes: half an escape waits for the rest. */
const COMPLETE = /^(?:[^"\\]|\\u[\da-f]{4}|\\[^u])*/i;
const ESCAPE = /\\(?:u[\da-f]{4}|[^u])/gi;

/** Returns a function that takes each piece and gives the new answer text. */
export function answerReader(): (piece: string) => string {
	let mode: "before" | "answer" | "plain" | "closed" = "before";
	let raw = "";
	let half = "";
	return (piece) => {
		if (mode === "closed") return "";
		raw += piece;
		if (mode === "before") {
			const start = BEFORE_ANSWER.exec(raw);
			if (start) {
				raw = raw.slice(start[0].length);
				mode = "answer";
			} else if (/^\s*[^\s{]/.test(raw)) {
				// The legacy NaN stream ignores the schema and may write plain text.
				mode = "plain";
			} else return "";
		}
		if (mode === "plain") {
			const text = raw;
			raw = "";
			return text;
		}
		const ready = COMPLETE.exec(raw)?.[0] ?? "";
		raw = raw.slice(ready.length);
		if (raw.startsWith('"')) mode = "closed";
		const text = half + ready.replace(ESCAPE, (e) => JSON.parse(`"${e}"`));
		// Half an emoji waits for its other half.
		half = /[\uD800-\uDBFF]$/.test(text) ? text.slice(-1) : "";
		return half ? text.slice(0, -1) : text;
	};
}

/** The same events, with the text of `answer` only. */
export async function* answerStream(
	events: AsyncIterable<StreamDelta | StreamDone>,
): AsyncGenerator<StreamDelta | StreamDone> {
	const read = answerReader();
	let empty = true;
	for await (const event of events) {
		if (event.type === "delta") {
			const text = read(event.text);
			if (!text) continue;
			empty = false;
			yield { type: "delta", text };
		} else {
			// Without this, a reader would get an empty answer as if it were good.
			if (empty) throw new OpenRouterError("no_answer", "No answer in stream");
			yield event;
		}
	}
}
