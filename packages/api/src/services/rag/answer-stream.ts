/**
 * Reads only the `answer` and `declined` out of the synthesis JSON object
 * (`{"checks":"...","answer":"...","declined":"no"}`) while it arrives.
 * `checks` is the model's own comparison of figures and never leaves this file.
 */

import {
	OpenRouterError,
	type StreamDelta,
	type StreamDone,
} from "../openrouter.ts";

/** Not about Spanish law, or about it but with nothing found that answers it. */
export type DeclineReason = "not_legal" | "not_found";

export type SynthesisStreamEvent =
	StreamDelta | (StreamDone & { declineReason?: DeclineReason });

/**
 * Up to the opening quote of `answer`. The schema fixes the fields; a model
 * that ignores it may still write something before the object ("```json").
 */
const BEFORE_ANSWER =
	/^[^{]*\{\s*(?:"checks"\s*:\s*"(?:[^"\\]|\\.)*"\s*,\s*)?"answer"\s*:\s*"/s;
/** Whole characters and whole escapes: half an escape waits for the rest. */
const COMPLETE = /^(?:[^"\\]|\\u[\da-f]{4}|\\[^u])*/i;
const ESCAPE = /\\(?:u[\da-f]{4}|[^u])/gi;
/** Only the field decides; a missing or cut field means not declined. */
const DECLINED = /^\s*,\s*"declined"\s*:\s*"(not_legal|not_found)"\s*\}/;

/** Returns a function that takes each piece and gives the new answer text. */
export function answerReader(): ((piece: string) => string) & {
	declineReason: () => DeclineReason | undefined;
} {
	let mode: "before" | "answer" | "closed" = "before";
	let raw = "";
	let half = "";
	let tail = "";
	const read = (piece: string) => {
		if (mode === "closed") {
			tail += piece;
			return "";
		}
		raw += piece;
		if (mode === "before") {
			const start = BEFORE_ANSWER.exec(raw);
			// Never shown as it is: it may be the checks.
			if (!start) return "";
			raw = raw.slice(start[0].length);
			mode = "answer";
		}
		const ready = COMPLETE.exec(raw)?.[0] ?? "";
		raw = raw.slice(ready.length);
		if (raw.startsWith('"')) {
			mode = "closed";
			tail = raw.slice(1);
			raw = "";
		}
		const text = half + ready.replace(ESCAPE, (e) => JSON.parse(`"${e}"`));
		// Half an emoji waits for its other half.
		half = /[\uD800-\uDBFF]$/.test(text) ? text.slice(-1) : "";
		return half ? text.slice(0, -1) : text;
	};
	read.declineReason = () =>
		DECLINED.exec(tail)?.[1] as DeclineReason | undefined;
	return read;
}

/** The same events, with the text of `answer` only and `declined` on done. */
export async function* answerStream(
	events: AsyncIterable<StreamDelta | StreamDone>,
): AsyncGenerator<SynthesisStreamEvent> {
	const read = answerReader();
	let empty = true;
	for await (const event of events) {
		if (event.type === "delta") {
			const text = read(event.text);
			if (!text) continue;
			empty = false;
			yield { type: "delta", text };
		} else {
			const declineReason = read.declineReason();
			// Without this, a reader would get an empty answer as if it were good.
			// A declined one may be empty: its reason is enough.
			if (empty && !declineReason)
				throw new OpenRouterError("no_answer", "No answer in stream");
			yield { ...event, declineReason };
		}
	}
}
