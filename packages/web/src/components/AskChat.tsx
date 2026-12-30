/**
 * AskChat — React island for the /pregunta page.
 *
 * Citizens ask legal questions and get answers grounded in real articles.
 * Supports multi-turn conversation with scrollable history.
 * Uses SSE streaming for real-time text display.
 */

import {
	lazy,
	type ReactNode,
	Suspense,
	useEffect,
	useRef,
	useState,
} from "react";
import { config } from "../config/env";
import { track } from "../lib/analytics";
import {
	type Citation,
	citationHref,
	renderMarkdownWithCitations,
	streamingText,
	TextWithCitations,
} from "../lib/citations";

// ── Lottie (lazy-loaded to avoid blocking first paint, ~30KB) ──
const DotLottieReact = lazy(async () => {
	const mod = await import("@lottiefiles/dotlottie-react");
	return { default: mod.DotLottieReact };
});

interface AskMeta {
	articlesRetrieved: number;
	temporalEnriched: boolean;
	latencyMs: number;
	model: string;
}

interface AskResponse {
	answer: string;
	citations: Citation[];
	declined: boolean;
	declineReason?: "not_legal" | "not_found";
	tldr?: string;
	nextQuestions?: string[];
	suggestedQuestions?: string[];
	meta: AskMeta;
}

type ProgressStep = "analyzing" | "retrieving" | "ranking" | "writing";

const PROGRESS_ORDER: ProgressStep[] = [
	"analyzing",
	"retrieving",
	"ranking",
	"writing",
];

const PROGRESS_STEPS = new Set(PROGRESS_ORDER);

// ── Progress metadata types (discriminated union, mirrors API) ──

export interface ProgressMetaAnalyzing {
	jurisdiction?: string;
	materias?: string[];
}

export interface ProgressMetaRetrieving {
	corpusSize: number;
	candidatesCount?: number;
}

export interface ProgressMetaRanking {
	finalistsCount: number;
}

export interface ProgressMetaWriting {
	citationsExpected: number;
}

export type ProgressMeta =
	| ProgressMetaAnalyzing
	| ProgressMetaRetrieving
	| ProgressMetaRanking
	| ProgressMetaWriting;

/**
 * Returns a dynamic, human-readable label for a progress step.
 * Falls back gracefully when meta is missing or partial.
 */
export function getProgressLabel(
	step: ProgressStep,
	meta?: ProgressMeta,
): string {
	const fmt = new Intl.NumberFormat("es-ES");

	if (step === "analyzing") {
		const m = meta as ProgressMetaAnalyzing | undefined;
		const jurisdiction = m?.jurisdiction;
		const materia =
			m?.materias && m.materias.length > 0 ? m.materias[0] : undefined;
		if (jurisdiction && materia) {
			return `Analizando tu pregunta · ${jurisdiction} · **${materia.toLowerCase()}**`;
		}
		if (jurisdiction) {
			return `Analizando tu pregunta · **${jurisdiction}**`;
		}
		if (materia) {
			return `Analizando tu pregunta · **${materia.toLowerCase()}**`;
		}
		return "Analizando tu pregunta";
	}

	if (step === "retrieving") {
		const m = meta as ProgressMetaRetrieving | undefined;
		const corpus = m?.corpusSize && m.corpusSize > 0 ? m.corpusSize : undefined;
		const candidates =
			m?.candidatesCount && m.candidatesCount > 0
				? m.candidatesCount
				: undefined;
		if (candidates && corpus) {
			return `**${fmt.format(candidates)} candidatos encontrados** entre ${fmt.format(corpus)} artículos`;
		}
		if (corpus) {
			return `Buscando entre **${fmt.format(corpus)} artículos**…`;
		}
		return "Buscando artículos relevantes";
	}

	if (step === "ranking") {
		const m = meta as ProgressMetaRanking | undefined;
		const count =
			m?.finalistsCount && m.finalistsCount > 0 ? m.finalistsCount : undefined;
		if (count) {
			return `Seleccionando las **${count} fuentes** más fiables`;
		}
		return "Seleccionando las fuentes más fiables";
	}

	// writing
	const m = meta as ProgressMetaWriting | undefined;
	const cites =
		m?.citationsExpected && m.citationsExpected > 0
			? m.citationsExpected
			: undefined;
	if (cites) {
		return `Redactando la respuesta · citando **${cites} artículos**`;
	}
	return "Redactando la respuesta";
}

export interface Turn {
	id: string;
	question: string;
	/** Complete question the API answers, when the typed one was a follow-up. */
	interpretedQuestion?: string;
	response: AskResponse | null;
	/** The answer in simpler words, once asked for. */
	simpler?: string;
	showSimpler?: boolean;
	error: string | null;
	/** "limit" = the question quota was reached (429), shown as a notice. */
	errorKind?: "limit";
	currentStep?: ProgressStep;
	progressMeta?: Partial<Record<ProgressStep, ProgressMeta>>;
}

/** Limits of `previous` in POST /v1/ask/stream. */
const MAX_PREVIOUS_QUESTION = 1000;
const MAX_PREVIOUS_ANSWER = 500;

/**
 * What the API needs to understand a follow-up: the last answered question and
 * its short answer, never the whole conversation. `meta.model` is empty until
 * an answer is complete.
 */
export function previousTurn(
	turns: Turn[],
): { question: string; answer?: string } | undefined {
	const last = turns.findLast((t) => !t.error && t.response?.meta.model);
	if (!last?.response) return undefined;
	return {
		question: (last.interpretedQuestion ?? last.question).slice(
			0,
			MAX_PREVIOUS_QUESTION,
		),
		answer: last.response.tldr?.slice(0, MAX_PREVIOUS_ANSWER) || undefined,
	};
}

const API_BASE =
	typeof document !== "undefined"
		? (document.documentElement.dataset.api ?? config.api.baseUrl)
		: config.api.baseUrl;

const EXAMPLE_CATEGORIES: { name: string; questions: string[] }[] = [
	{
		name: "Vivienda",
		questions: [
			"¿Cuánto preaviso tiene que dar mi casero para subirme el alquiler?",
			"¿Pueden echarme si llevo 3 años en el piso?",
		],
	},
	{
		name: "Trabajo",
		questions: [
			"¿Cuántos días de vacaciones me corresponden por ley?",
			"¿Me pueden despedir estando embarazada?",
		],
	},
	{
		name: "Familia",
		questions: [
			"¿Cuánto dura el permiso de paternidad en 2026?",
			"¿Cómo se reparte una herencia sin testamento?",
		],
	},
	{
		name: "Consumidor",
		questions: [
			"¿Qué derechos tengo si un producto sale defectuoso?",
			"¿Puedo cancelar una compra online en 14 días?",
		],
	},
];

/**
 * Convert a DOM node tree (from markdown-it output, parsed via DOMParser) into
 * a React element tree. Text nodes go through `renderTextWithCitations` so the
 * `[BOE-A-XXXX-XXXX, Artículo N]` patterns become tooltipped links even when
 * they appear inside list items, paragraphs, headings, etc.
 */
function _domToReact(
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
		const rendered = _domToReact(child, citationMap, `${keyPrefix}-${i}`);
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

function AnswerWithCitations({
	text,
	citations,
	streaming = false,
}: {
	text: string;
	citations: Citation[];
	streaming?: boolean;
}) {
	return renderMarkdownWithCitations(
		streaming ? streamingText(text) : text,
		citations,
	);
}

/** The answer and the button that explains it in simpler words. */
function AnswerText({
	turn,
	streaming,
	onChange,
}: {
	turn: Turn;
	streaming: boolean;
	onChange: (change: Pick<Turn, "simpler" | "showSimpler">) => void;
}) {
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");
	const areaRef = useRef<HTMLDivElement>(null);
	const textRef = useRef<HTMLDivElement>(null);
	const response = turn.response;
	if (!response) return null;
	const { answer, citations, meta } = response;

	function show(change: Pick<Turn, "simpler" | "showSimpler">) {
		// Someone who is already writing or reading something else stays there.
		// A disabled button loses the focus, so it is on the page itself.
		const active = document.activeElement;
		const stillHere =
			(!active ||
				active === document.body ||
				areaRef.current?.contains(active)) &&
			(areaRef.current?.getBoundingClientRect().bottom ?? 0) > 0;
		onChange(change);
		if (!stillHere) return;
		// The button is below the text: go back to where it starts.
		requestAnimationFrame(() => {
			const box = textRef.current;
			box?.focus({ preventScroll: true });
			if (box && box.getBoundingClientRect().top < 80) box.scrollIntoView();
		});
	}

	async function explain() {
		if (turn.simpler) return show({ showSimpler: true });
		setPending(true);
		setError("");
		try {
			const res = await fetch(`${API_BASE}/v1/ask/simplify`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					question: (turn.interpretedQuestion ?? turn.question).slice(
						0,
						MAX_PREVIOUS_QUESTION,
					),
					answer,
				}),
			});
			const body = (await res.json()) as {
				answer?: string;
				error?: string;
				reason?: QuotaReason;
			};
			if (res.ok && body.answer) {
				show({ simpler: body.answer, showSimpler: true });
				track("answer_simplified");
			} else {
				setError(
					// The general limiter answers 429 in English, without a reason.
					body.error && (body.reason || res.status === 503)
						? body.error
						: res.status === 429
							? QUOTA_FALLBACK_MESSAGES.per_minute
							: "Ha ocurrido un error. Inténtalo de nuevo.",
				);
			}
		} catch {
			setError(
				"No se ha podido conectar con el servidor. Comprueba tu conexión.",
			);
		} finally {
			setPending(false);
		}
	}

	const simpler = turn.showSimpler ? turn.simpler : undefined;
	return (
		<div ref={areaRef}>
			<div className="ask-answer-text" ref={textRef} tabIndex={-1}>
				<AnswerWithCitations
					text={simpler ?? answer}
					citations={citations}
					streaming={streaming}
				/>
			</div>
			{/* `meta.model` is empty until the answer is complete. */}
			{meta.model && citations.length > 0 && (
				<div className="ask-simpler">
					<button
						type="button"
						className="ask-simpler-btn"
						onClick={() => (simpler ? show({ showSimpler: false }) : explain())}
						disabled={pending}
					>
						{pending
							? "Escribiéndolo más fácil…"
							: simpler
								? "Ver la respuesta original"
								: "Explícamelo más fácil"}
					</button>
					<span className="ask-simpler-error" role="status">
						{error}
					</span>
				</div>
			)}
		</div>
	);
}

// ── SSE parsing ──

async function* parseSSE(
	response: Response,
): AsyncGenerator<{ event: string; data: string }> {
	const reader = response.body!.getReader();
	const decoder = new TextDecoder();
	let buffer = "";

	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });

		const events = buffer.split("\n\n");
		buffer = events.pop()!;

		for (const eventStr of events) {
			if (!eventStr.trim()) continue;
			const lines = eventStr.split("\n");
			let event = "message";
			let data = "";
			for (const line of lines) {
				if (line.startsWith("event: ")) event = line.slice(7);
				if (line.startsWith("data: ")) data = line.slice(6);
			}
			yield { event, data };
		}
	}
}

// ── Component ──

const STORAGE_KEY = "leyabierta_ask_history";

interface AskQuotaInfo {
	remainingToday: number;
	limitPerDay: number;
}

type QuotaReason = "per_minute" | "per_day" | "global_day";

const QUOTA_FALLBACK_MESSAGES: Record<QuotaReason, string> = {
	per_minute: "Has hecho muchas preguntas seguidas. Espera un minuto.",
	per_day: "Has alcanzado el límite de preguntas al día. Vuelve mañana.",
	global_day:
		"El servicio de preguntas ha alcanzado su límite diario. Vuelve mañana.",
};

/** Read the API's 429 body ({ error, reason, remainingToday, limitPerDay }). */
async function readQuotaError(
	res: Response,
): Promise<{ message: string; quota: AskQuotaInfo | null }> {
	try {
		const body = (await res.json()) as {
			error?: string;
			reason?: QuotaReason;
			remainingToday?: number;
			limitPerDay?: number;
		};
		const reason = body.reason ?? "per_minute";
		const message =
			typeof body.error === "string" && body.error
				? body.error
				: QUOTA_FALLBACK_MESSAGES[reason];
		const quota =
			typeof body.limitPerDay === "number"
				? {
						// When the whole service is closed for the day, the person's
						// own remaining count is irrelevant.
						remainingToday:
							reason === "global_day" ? 0 : (body.remainingToday ?? 0),
						limitPerDay: body.limitPerDay,
					}
				: null;
		return { message, quota };
	} catch {
		// Generic limiter 429 (plain "Too many requests") or unreadable body.
		return { message: QUOTA_FALLBACK_MESSAGES.per_minute, quota: null };
	}
}

function quotaText(q: AskQuotaInfo): string {
	if (q.remainingToday <= 0) return "No te quedan preguntas por hoy.";
	if (q.remainingToday === 1) return "Te queda 1 pregunta hoy.";
	return `Te quedan ${q.remainingToday} de ${q.limitPerDay} preguntas hoy.`;
}

function loadTurns(): Turn[] {
	try {
		const raw = sessionStorage.getItem(STORAGE_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw);
		if (Array.isArray(parsed)) {
			// Add ids to any turns that don't have them (migration)
			return parsed.map((turn) =>
				turn.id ? turn : { ...turn, id: crypto.randomUUID() },
			);
		}
	} catch {
		/* ignore */
	}
	return [];
}

function saveTurns(turns: Turn[]) {
	try {
		const completed = turns.filter((t) => t.response || t.error).slice(-20);
		sessionStorage.setItem(STORAGE_KEY, JSON.stringify(completed));
	} catch {
		/* ignore */
	}
}

// ── Rotating facts ──

const LOADING_FACTS = [
	"El Boletín Oficial del Estado existe desde 1661. Es una de las publicaciones oficiales más antiguas del mundo.",
	"España tiene más de 12.000 leyes vigentes, desde estatales hasta autonómicas.",
	"La Constitución Española ha sido reformada solo dos veces desde su aprobación en 1978.",
	"Esta consulta solo usa legislación oficial vigente. Sin opiniones, sin invenciones.",
	"Cada artículo que citamos enlaza directamente al BOE. Puedes verificarlo todo.",
	"El sistema busca entre casi medio millón de fragmentos de artículos para encontrar los más relevantes.",
	"Las leyes autonómicas conviven con las estatales: hay 17 ordenamientos jurídicos regionales en España.",
	"El Código Civil español data de 1889 y sigue en vigor, aunque profundamente reformado.",
	"Ninguna respuesta aquí es asesoramiento jurídico. El sistema informa; los abogados asesoran.",
	"Los derechos fundamentales de la Constitución solo pueden modificarse con mayoría de dos tercios en ambas cámaras.",
	"Las leyes orgánicas regulan los derechos fundamentales y requieren mayoría absoluta del Congreso para aprobarse.",
	"El Estatuto de los Trabajadores lleva más de cuatro décadas regulando las relaciones laborales en España.",
	"Una ley puede modificar cientos de artículos de otras leyes en una sola publicación en el BOE.",
	"El sistema aplica búsqueda híbrida: semántica y por palabras clave, combinadas para mayor precisión.",
	"Las leyes no tienen autor: son aprobadas colectivamente por el Parlamento en nombre de la ciudadanía.",
	"El derecho a la vivienda quedó reconocido expresamente en la Constitución tras la reforma de 2011.",
	"Ley Abierta es código abierto. Puedes ver exactamente cómo funciona en GitHub.",
	"El derecho español distingue entre ley ordinaria, ley orgánica, decreto-ley y decreto legislativo.",
	"Las comunidades autónomas pueden legislar en materias transferidas, como sanidad o educación.",
	"El sistema clasifica cada artículo por materia para mejorar la relevancia de los resultados.",
	"Las disposiciones transitorias de una ley regulan la adaptación al nuevo régimen jurídico.",
	"España transpone continuamente directivas europeas: muchas leyes tienen origen en Bruselas.",
	"El Tribunal Constitucional puede anular leyes que contravengan la Constitución.",
	"Las reformas laborales de 2012 y 2021 cambiaron profundamente el Estatuto de los Trabajadores.",
	"El derecho al olvido digital fue reconocido en España antes de que existiera el RGPD europeo.",
	"El sistema verifica cada cita contra el texto real del artículo antes de mostrártela.",
	"Una consulta típica evalúa entre 50 y 80 artículos candidatos antes de seleccionar los más fiables.",
	"El Código Penal español ha sido reformado más de 30 veces desde su aprobación en 1995.",
	"Las leyes de protección de datos, consumidores y medio ambiente han crecido significativamente en la última década.",
	"Los datos legislativos de Ley Abierta se actualizan a diario desde el BOE.",
] as const;

// ── Static SVG fallback (shown when prefers-reduced-motion is active) ──
function DocScanFallback() {
	return (
		<svg
			width="120"
			height="120"
			viewBox="0 0 160 160"
			fill="none"
			xmlns="http://www.w3.org/2000/svg"
			aria-hidden="true"
			className="ask-lottie-fallback"
		>
			{/* Document */}
			<rect
				x="44"
				y="36"
				width="72"
				height="88"
				rx="6"
				fill="#edf2f7"
				stroke="#1a365d"
				strokeWidth="2.5"
			/>
			{/* Lines inside document */}
			<line
				x1="58"
				y1="60"
				x2="102"
				y2="60"
				stroke="#1a365d"
				strokeWidth="2"
				strokeOpacity="0.35"
				strokeLinecap="round"
			/>
			<line
				x1="58"
				y1="72"
				x2="102"
				y2="72"
				stroke="#1a365d"
				strokeWidth="2"
				strokeOpacity="0.35"
				strokeLinecap="round"
			/>
			<line
				x1="58"
				y1="84"
				x2="86"
				y2="84"
				stroke="#1a365d"
				strokeWidth="2"
				strokeOpacity="0.35"
				strokeLinecap="round"
			/>
			{/* Magnifier */}
			<circle
				cx="105"
				cy="105"
				r="14"
				fill="#e6eef8"
				stroke="#1a365d"
				strokeWidth="2.5"
			/>
			<line
				x1="115"
				y1="115"
				x2="127"
				y2="127"
				stroke="#1a365d"
				strokeWidth="3"
				strokeLinecap="round"
			/>
		</svg>
	);
}

// ── Loading composition: Lottie + stepper + rotating facts ──
function RotatingFact() {
	const [idx, setIdx] = useState(() =>
		Math.floor(Math.random() * LOADING_FACTS.length),
	);
	const [visible, setVisible] = useState(true);

	useEffect(() => {
		const interval = setInterval(() => {
			setVisible(false);
			setTimeout(() => {
				setIdx((prev) => (prev + 1) % LOADING_FACTS.length);
				setVisible(true);
			}, 400);
		}, 3500);
		return () => clearInterval(interval);
	}, []);

	return (
		<p
			className={`ask-fact-text${visible ? " ask-fact-visible" : " ask-fact-hidden"}`}
			aria-live="polite"
			aria-atomic="true"
		>
			{LOADING_FACTS[idx]}
		</p>
	);
}

// ── Progress stepper ──

function StepIcon({
	step,
	state,
}: {
	step: ProgressStep;
	state: "done" | "active" | "pending";
}) {
	if (state === "done") {
		return (
			<svg
				className="ask-step-icon ask-step-icon-done"
				width="22"
				height="22"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				strokeWidth="2.5"
				strokeLinecap="round"
				strokeLinejoin="round"
				aria-hidden="true"
			>
				<polyline points="20 6 9 17 4 12" />
			</svg>
		);
	}

	const animClass = state === "active" ? " ask-step-anim" : "";

	if (step === "analyzing") {
		// Magnifying glass with a soft pulse on the lens.
		return (
			<svg
				className={`ask-step-icon ask-step-icon-analyzing${animClass}`}
				width="22"
				height="22"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				strokeWidth="2"
				strokeLinecap="round"
				strokeLinejoin="round"
				aria-hidden="true"
			>
				<circle cx="11" cy="11" r="7" className="ask-step-lens" />
				<line x1="21" y1="21" x2="16.65" y2="16.65" />
			</svg>
		);
	}

	if (step === "retrieving") {
		// Stack of three documents that gently shift up/down.
		return (
			<svg
				className={`ask-step-icon ask-step-icon-retrieving${animClass}`}
				width="22"
				height="22"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.6"
				strokeLinecap="round"
				strokeLinejoin="round"
				aria-hidden="true"
			>
				<rect
					x="6"
					y="3"
					width="12"
					height="14"
					rx="1.5"
					className="ask-doc ask-doc-1"
				/>
				<rect
					x="6"
					y="5"
					width="12"
					height="14"
					rx="1.5"
					className="ask-doc ask-doc-2"
				/>
				<rect
					x="6"
					y="7"
					width="12"
					height="14"
					rx="1.5"
					className="ask-doc ask-doc-3"
				/>
			</svg>
		);
	}

	if (step === "ranking") {
		// Three bars that scale vertically at staggered phases.
		return (
			<svg
				className={`ask-step-icon ask-step-icon-ranking${animClass}`}
				width="22"
				height="22"
				viewBox="0 0 24 24"
				fill="currentColor"
				stroke="none"
				aria-hidden="true"
			>
				<rect
					x="4"
					y="14"
					width="4"
					height="6"
					rx="1"
					className="ask-bar ask-bar-1"
				/>
				<rect
					x="10"
					y="10"
					width="4"
					height="10"
					rx="1"
					className="ask-bar ask-bar-2"
				/>
				<rect
					x="16"
					y="6"
					width="4"
					height="14"
					rx="1"
					className="ask-bar ask-bar-3"
				/>
			</svg>
		);
	}

	// writing — pen + a blinking underline cursor.
	return (
		<svg
			className={`ask-step-icon ask-step-icon-writing${animClass}`}
			width="22"
			height="22"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="M16 3l5 5-11 11H5v-5L16 3z" />
			<line
				x1="5"
				y1="22"
				x2="14"
				y2="22"
				className="ask-cursor"
				strokeWidth="2.5"
			/>
		</svg>
	);
}

/**
 * Render a progress label that may contain **bold** markdown spans.
 * Only the variable parts use bold, so screen readers read the full sentence.
 */
function renderProgressLabel(raw: string): ReactNode {
	// Split on **text** markers and render bold spans inline.
	const parts = raw.split(/\*\*([^*]+)\*\*/g);
	if (parts.length === 1) return raw;
	return (
		<>
			{parts.map((part, i) =>
				// biome-ignore lint/suspicious/noArrayIndexKey: static split segments
				i % 2 === 0 ? part : <strong key={i}>{part}</strong>,
			)}
		</>
	);
}

function AskProgressStepper({
	current,
	progressMeta,
}: {
	current: ProgressStep;
	progressMeta?: Partial<Record<ProgressStep, ProgressMeta>>;
}) {
	const currentIdx = PROGRESS_ORDER.indexOf(current);

	// prefers-reduced-motion detection
	const prefersReducedMotion =
		typeof window !== "undefined" &&
		window.matchMedia("(prefers-reduced-motion: reduce)").matches;

	return (
		<div
			className="ask-progress-stepper"
			role="status"
			aria-live="polite"
			aria-atomic="false"
			aria-label="Progreso de la respuesta"
		>
			<div className="ask-loading-composition">
				{/* Lottie hero visual — lazy-loaded, fallback for reduced-motion */}
				<div className="ask-lottie-wrap" aria-hidden="true">
					{prefersReducedMotion ? (
						<DocScanFallback />
					) : (
						<Suspense fallback={<DocScanFallback />}>
							<DotLottieReact
								src="/lottie/doc-scan.lottie"
								loop
								autoplay
								style={{ width: 140, height: 140 }}
							/>
						</Suspense>
					)}
				</div>

				{/* Stepper + fact column */}
				<div className="ask-loading-right">
					<ol className="ask-progress-list">
						{PROGRESS_ORDER.map((step, idx) => {
							const state =
								idx < currentIdx
									? "done"
									: idx === currentIdx
										? "active"
										: "pending";
							const meta = progressMeta?.[step];
							const label = getProgressLabel(step, meta);
							return (
								<li
									key={step}
									className={`ask-progress-item ask-progress-${state}`}
								>
									<span className="ask-progress-icon-wrap" aria-hidden="true">
										<StepIcon step={step} state={state} />
									</span>
									<span
										className={`ask-progress-label${state === "active" ? " ask-progress-label-active" : ""}`}
									>
										{renderProgressLabel(label)}
									</span>
								</li>
							);
						})}
					</ol>

					{/* Rotating facts */}
					<div className="ask-facts-wrap">
						<span className="ask-facts-kicker">¿Sabías que…?</span>
						<RotatingFact />
					</div>
				</div>
			</div>
		</div>
	);
}

// ── Per-turn feedback + share actions ──

function TurnActions({ turn }: { turn: Turn }) {
	const [feedback, setFeedback] = useState<"up" | "down" | null>(null);
	const [shared, setShared] = useState(false);

	async function handleShare() {
		const text = turn.question;
		const shareData = {
			title: "Ley Abierta",
			text,
			url: typeof location !== "undefined" ? location.href : "",
		};
		if (typeof navigator === "undefined") return;
		const nav = navigator as Navigator & {
			share?: (d: ShareData) => Promise<void>;
		};
		try {
			if (typeof nav.share === "function") {
				await nav.share(shareData);
				return;
			}
			if (nav.clipboard) {
				await nav.clipboard.writeText(`${text}\n${shareData.url}`);
				setShared(true);
				setTimeout(() => setShared(false), 1800);
			}
		} catch {
			/* user cancelled or unavailable */
		}
	}

	return (
		<div className="ask-turn-actions">
			<span className="ask-turn-actions-label">¿Te ha sido útil?</span>
			<button
				type="button"
				className="ask-action-btn"
				aria-pressed={feedback === "up"}
				onClick={() => setFeedback(feedback === "up" ? null : "up")}
			>
				<span aria-hidden="true">👍</span> Sí
			</button>
			<button
				type="button"
				className="ask-action-btn"
				aria-pressed={feedback === "down"}
				onClick={() => setFeedback(feedback === "down" ? null : "down")}
			>
				<span aria-hidden="true">👎</span> No
			</button>
			<span className="ask-action-spacer" />
			<button
				type="button"
				className="ask-action-btn"
				onClick={handleShare}
				aria-label="Compartir"
			>
				<svg
					width="13"
					height="13"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth="2"
					strokeLinecap="round"
					strokeLinejoin="round"
					aria-hidden="true"
				>
					<circle cx="18" cy="5" r="3" />
					<circle cx="6" cy="12" r="3" />
					<circle cx="18" cy="19" r="3" />
					<line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
					<line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
				</svg>
				{shared ? "Copiado" : "Compartir"}
			</button>
		</div>
	);
}

export default function AskChat() {
	const [turns, setTurns] = useState<Turn[]>(loadTurns);
	const [question, setQuestion] = useState("");
	const [loading, setLoading] = useState(false);
	const [quota, setQuota] = useState<AskQuotaInfo | null>(null);
	const inputRef = useRef<HTMLTextAreaElement>(null);
	const bottomRef = useRef<HTMLDivElement>(null);
	const abortRef = useRef<AbortController | null>(null);
	/** The next change of `turns` is not a new message: stay where we are. */
	const keepScroll = useRef(false);

	useEffect(() => {
		saveTurns(turns);
		if (keepScroll.current) {
			keepScroll.current = false;
			return;
		}
		bottomRef.current?.scrollIntoView({ behavior: "smooth" });
	}, [turns]);

	useEffect(() => {
		return () => {
			abortRef.current?.abort();
		};
	}, []);

	/** `context`: the turns the question continues, for a button of an older one. */
	async function handleSubmit(q?: string, context: Turn[] = turns) {
		const text = (q ?? question).trim();
		if (!text || text.length < 3 || loading) return;

		const turnIndex = turns.length;
		const turnId = crypto.randomUUID();
		setTurns((prev) => [
			...prev,
			{ id: turnId, question: text, response: null, error: null },
		]);
		setQuestion("");
		setLoading(true);

		try {
			abortRef.current?.abort();
			const controller = new AbortController();
			abortRef.current = controller;

			track("question_submitted", { question_length: text.length });
			const submitTime = performance.now();

			const res = await fetch(`${API_BASE}/v1/ask/stream`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					question: text,
					previous: previousTurn(context),
				}),
				signal: controller.signal,
			});

			if (res.status === 429) {
				const limit = await readQuotaError(res);
				if (limit.quota) setQuota(limit.quota);
				setTurns((prev) => {
					const updated = [...prev];
					updated[turnIndex] = {
						...updated[turnIndex],
						error: limit.message,
						errorKind: "limit",
					};
					return updated;
				});
				track("question_failed", { error_type: "rate_limited" });
				return;
			}
			if (!res.ok || !res.body) {
				setTurns((prev) => {
					const updated = [...prev];
					updated[turnIndex] = {
						...updated[turnIndex],
						error: "Ha ocurrido un error. Inténtalo de nuevo.",
					};
					return updated;
				});
				return;
			}

			// Initialize partial response for streaming
			let accumulated = "";
			setTurns((prev) => {
				const updated = [...prev];
				updated[turnIndex] = {
					...updated[turnIndex],
					response: {
						answer: "",
						citations: [],
						declined: false,
						meta: {
							articlesRetrieved: 0,
							temporalEnriched: false,
							latencyMs: 0,
							model: "",
						},
					},
				};
				return updated;
			});

			// Throttle re-renders via requestAnimationFrame
			let pendingText = "";
			let rafId: number | null = null;

			function flushText() {
				if (!pendingText) return;
				accumulated += pendingText;
				const snapshot = accumulated;
				pendingText = "";
				setTurns((prev) => {
					const updated = [...prev];
					const turn = updated[turnIndex];
					if (turn?.response) {
						updated[turnIndex] = {
							...turn,
							response: { ...turn.response, answer: snapshot },
						};
					}
					return updated;
				});
			}

			for await (const sseEvent of parseSSE(res)) {
				if (sseEvent.event === "quota") {
					try {
						const q = JSON.parse(sseEvent.data) as AskQuotaInfo;
						if (
							typeof q.remainingToday === "number" &&
							typeof q.limitPerDay === "number"
						) {
							setQuota(q);
						}
					} catch {
						/* ignore malformed quota events */
					}
				} else if (sseEvent.event === "interpreted") {
					const { interpretedQuestion } = JSON.parse(sseEvent.data) as {
						interpretedQuestion: string;
					};
					setTurns((prev) =>
						prev.map((t) =>
							t.id === turnId ? { ...t, interpretedQuestion } : t,
						),
					);
				} else if (sseEvent.event === "progress") {
					try {
						const progress = JSON.parse(sseEvent.data) as {
							step: ProgressStep;
							meta?: ProgressMeta;
						};
						if (PROGRESS_STEPS.has(progress.step)) {
							setTurns((prev) => {
								const updated = [...prev];
								const turn = updated[turnIndex];
								if (turn) {
									const newMeta: Partial<Record<ProgressStep, ProgressMeta>> = {
										...(turn.progressMeta ?? {}),
									};
									if (progress.meta !== undefined) {
										newMeta[progress.step] = progress.meta;
									}
									updated[turnIndex] = {
										...turn,
										currentStep: progress.step,
										progressMeta: newMeta,
									};
								}
								return updated;
							});
						}
					} catch {
						/* ignore malformed progress events */
					}
				} else if (sseEvent.event === "chunk") {
					pendingText += JSON.parse(sseEvent.data) as string;
					if (!rafId) {
						rafId = requestAnimationFrame(() => {
							flushText();
							rafId = null;
						});
					}
				} else if (sseEvent.event === "done") {
					if (rafId) {
						cancelAnimationFrame(rafId);
						rafId = null;
					}
					flushText();

					const done = JSON.parse(sseEvent.data) as {
						citations: Citation[];
						meta: AskMeta;
						declined: boolean;
						declineReason?: AskResponse["declineReason"];
						tldr?: string;
						nextQuestions?: string[];
						suggestedQuestions?: string[];
					};
					setTurns((prev) => {
						const updated = [...prev];
						const turn = updated[turnIndex];
						if (turn?.response) {
							updated[turnIndex] = {
								...turn,
								response: {
									answer: accumulated,
									citations: done.citations,
									declined: done.declined,
									declineReason: done.declineReason,
									tldr: done.tldr,
									nextQuestions: done.nextQuestions,
									suggestedQuestions: done.suggestedQuestions,
									meta: done.meta,
								},
							};
						}
						return updated;
					});
					track("question_completed", {
						latency_ms: Math.round(performance.now() - submitTime),
						citation_count: done.citations?.length ?? 0,
					});
				} else if (sseEvent.event === "error") {
					const err = JSON.parse(sseEvent.data) as { error: string };
					setTurns((prev) => {
						const updated = [...prev];
						updated[turnIndex] = {
							...updated[turnIndex],
							response: null,
							error: err.error,
						};
						return updated;
					});
					track("question_failed", { error_type: "sse_error" });
				}
			}
		} catch (err) {
			if (err instanceof Error && err.name === "AbortError") {
				// Expected on unmount or new submit — don't show error.
				return;
			}
			setTurns((prev) => {
				const updated = [...prev];
				updated[turnIndex] = {
					...updated[turnIndex],
					response: null,
					error:
						"No se ha podido conectar con el servidor. Comprueba tu conexión.",
				};
				return updated;
			});
		} finally {
			setLoading(false);
			inputRef.current?.focus();
		}
	}

	function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
		if (e.key === "Enter" && !e.shiftKey) {
			e.preventDefault();
			handleSubmit();
		}
	}

	function handleExample(q: string) {
		handleSubmit(q);
	}

	function handleReset() {
		setTurns([]);
		setQuestion("");
		sessionStorage.removeItem(STORAGE_KEY);
		inputRef.current?.focus();
	}

	const hasHistory = turns.length > 0;
	const lastTurn = turns.at(-1);
	const showStepper = loading && !lastTurn?.response?.answer;

	return (
		<div className="ask-chat">
			{!hasHistory && !loading && (
				<div className="ask-empty">
					<p className="ask-empty-eyebrow">Pregunta</p>
					<h1 className="ask-empty-h1">
						Pregunta lo que quieras saber sobre la ley.
					</h1>
					<p className="ask-empty-lede">
						Tu duda en lenguaje normal. Te respondemos citando los artículos
						concretos que aplican, con enlace al texto oficial.
					</p>
				</div>
			)}

			{hasHistory && (
				<div className="ask-conversation">
					{turns.map((turn, i) => (
						<div key={turn.id} className="ask-turn">
							<div className="ask-turn-question">
								<span className="ask-turn-label">Tu pregunta</span>
								<p>{turn.question}</p>
							</div>
							{turn.interpretedQuestion && (
								<p className="ask-turn-understood">
									Hemos entendido: {turn.interpretedQuestion}
								</p>
							)}

							{turn.response &&
								(turn.response.answer || turn.response.declined) && (
									<div
										className={`ask-turn-answer${turn.response.declined ? " ask-turn-declined" : ""}`}
									>
										{turn.response.declined ? (
											<>
												<p className="ask-declined-eyebrow">
													{turn.response.declineReason === "not_legal"
														? "Esto no es una consulta legal"
														: "Sin respuesta"}
												</p>
												<h2 className="ask-declined-heading">
													{turn.response.declineReason === "not_legal"
														? "Tu pregunta no trata de las leyes de España."
														: "No he encontrado una ley que responda a tu pregunta."}
												</h2>
												<div className="ask-declined-body">
													{turn.response.declineReason === "not_legal" ? (
														<p>
															Ley Abierta solo responde preguntas sobre leyes y
															derechos en España.
														</p>
													) : (
														<>
															<AnswerWithCitations
																text={turn.response.answer}
																citations={turn.response.citations}
															/>
															<p>Prueba a dar más detalles de tu situación.</p>
														</>
													)}
												</div>
												{turn.response.suggestedQuestions &&
													turn.response.suggestedQuestions.length > 0 && (
														<div className="ask-declined-suggestions">
															<p className="ask-declined-suggestions-label">
																¿Quizá querías saber…?
															</p>
															<div className="ask-declined-suggestions-list">
																{turn.response.suggestedQuestions.map((q) => (
																	<button
																		key={q}
																		type="button"
																		className="ask-declined-suggestion"
																		onClick={() =>
																			handleSubmit(q, turns.slice(0, i + 1))
																		}
																		disabled={loading}
																	>
																		→ {q}
																	</button>
																))}
															</div>
														</div>
													)}
											</>
										) : (
											<>
												{turn.response.tldr && (
													<div className="ask-tldr">
														<p className="ask-tldr-eyebrow">Respuesta corta</p>
														<p className="ask-tldr-body">
															{turn.response.tldr}
														</p>
													</div>
												)}
												<AnswerText
													turn={turn}
													streaming={loading && turn === lastTurn}
													onChange={(change) => {
														keepScroll.current = true;
														setTurns((prev) =>
															prev.map((t) =>
																t.id === turn.id ? { ...t, ...change } : t,
															),
														);
													}}
												/>

												{turn.response.nextQuestions &&
													turn.response.nextQuestions.length > 0 && (
														<div className="ask-next">
															<p className="ask-next-label">Continuar con</p>
															<div className="ask-next-chips">
																{turn.response.nextQuestions.map((q) => (
																	<button
																		key={q}
																		type="button"
																		className="ask-next-chip"
																		onClick={() =>
																			handleSubmit(q, turns.slice(0, i + 1))
																		}
																		disabled={loading}
																	>
																		{q}
																	</button>
																))}
															</div>
														</div>
													)}

												<TurnActions turn={turn} />

												{turn.response.citations.length > 0 && (
													<div className="ask-turn-citations">
														<p className="ask-turn-citations-label">
															Fuentes citadas:
														</p>
														<ul className="ask-citations-list">
															{turn.response.citations.map((c) => (
																<li
																	key={`${c.normId}-${c.articleTitle}`}
																	className={`ask-citation-card${c.verified === false ? " ask-citation-approx" : ""}`}
																>
																	<a
																		href={citationHref(c).href}
																		target="_blank"
																		rel="noopener noreferrer"
																		className="ask-citation-link"
																	>
																		<span className="ask-citation-norm">
																			{c.normId}
																		</span>
																		<span className="ask-citation-article">
																			{c.articleTitle}
																		</span>
																		<svg
																			className="ask-citation-chevron"
																			width="14"
																			height="14"
																			viewBox="0 0 24 24"
																			fill="none"
																			stroke="currentColor"
																			strokeWidth="2"
																			strokeLinecap="round"
																			strokeLinejoin="round"
																			aria-hidden="true"
																		>
																			<polyline points="9 18 15 12 9 6" />
																		</svg>
																	</a>
																</li>
															))}
														</ul>
													</div>
												)}

												{turn.response.meta.model && (
													<details className="ask-meta-details">
														<summary className="ask-meta-summary">
															{turn.response.meta.articlesRetrieved} artículos
															consultados en{" "}
															{(turn.response.meta.latencyMs / 1000).toFixed(1)}
															s
														</summary>
														<div className="ask-meta-content">
															<dl className="ask-meta-list">
																<div className="ask-meta-item">
																	<dt>Contexto temporal</dt>
																	<dd>
																		{turn.response.meta.temporalEnriched
																			? "Sí (incluye historial de cambios)"
																			: "No"}
																	</dd>
																</div>
																<div className="ask-meta-item">
																	<dt>Modelo</dt>
																	<dd>{turn.response.meta.model}</dd>
																</div>
															</dl>
														</div>
													</details>
												)}
											</>
										)}
									</div>
								)}

							{turn.response?.answer && !turn.response.declined && (
								<p className="ask-turn-disclaimer">
									Respuestas generadas automáticamente a partir del texto
									oficial. No son asesoramiento jurídico, para casos serios
									consulta con un profesional.
								</p>
							)}

							{turn.error &&
								(turn.errorKind === "limit" ? (
									<div className="ask-turn-limit" role="status">
										<p>{turn.error}</p>
									</div>
								) : (
									<div className="ask-turn-error">
										<p>{turn.error}</p>
									</div>
								))}
						</div>
					))}

					{showStepper &&
						(lastTurn?.currentStep ? (
							<AskProgressStepper
								current={lastTurn.currentStep}
								progressMeta={lastTurn.progressMeta}
							/>
						) : (
							<div className="ask-loading" role="status" aria-live="polite">
								<span className="ask-spinner-large" aria-hidden="true" />
								<p>Buscando en la legislación española…</p>
							</div>
						))}

					<div ref={bottomRef} />
				</div>
			)}

			<div className={`ask-input-area ${hasHistory ? "ask-input-sticky" : ""}`}>
				<label htmlFor="ask-question" className="sr-only">
					Tu pregunta sobre legislación española
				</label>
				<textarea
					ref={inputRef}
					id="ask-question"
					className="ask-textarea"
					value={question}
					onChange={(e) => setQuestion(e.target.value)}
					onKeyDown={handleKeyDown}
					placeholder={
						hasHistory
							? "Haz otra pregunta…"
							: "¿Mi casero puede subirme el alquiler un 10%?"
					}
					rows={hasHistory ? 1 : 2}
					maxLength={1000}
					disabled={loading}
					aria-describedby="ask-hint ask-privacy-note"
				/>
				<div className="ask-input-footer">
					<span id="ask-hint" className="ask-hint">
						{hasHistory ? (
							<button
								type="button"
								className="ask-reset-btn"
								onClick={handleReset}
							>
								Nueva conversación
							</button>
						) : (
							"Pulsa Enter para enviar"
						)}
					</span>
					<button
						type="button"
						className="btn btn-primary ask-submit"
						onClick={() => handleSubmit()}
						disabled={loading || question.trim().length < 3}
						aria-label="Enviar pregunta"
					>
						{loading && !showStepper ? (
							<span className="ask-spinner" aria-hidden="true" />
						) : (
							<svg
								width="18"
								height="18"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth="2"
								strokeLinecap="round"
								strokeLinejoin="round"
								aria-hidden="true"
							>
								<line x1="22" y1="2" x2="11" y2="13" />
								<polygon points="22 2 15 22 11 13 2 9 22 2" />
							</svg>
						)}
						Preguntar
					</button>
				</div>
				{/* Always mounted so screen readers pick up updates to the live region. */}
				<p className="ask-quota" aria-live="polite" aria-atomic="true">
					{quota ? quotaText(quota) : ""}
				</p>
			</div>

			<p id="ask-privacy-note" className="ask-privacy-note">
				<strong>No escribas datos personales</strong> (nombres, DNI, datos de
				salud…). Las respuestas las genera una IA y no son asesoramiento
				jurídico. Tu pregunta la procesa un servicio de IA externo que no la
				guarda; nosotros la borramos a los 90 días.{" "}
				<a href="/privacidad/#preguntas">Más información</a>
			</p>

			{!hasHistory && !loading && (
				<>
					<p className="ask-empty-hint">
						Pulsa Enter para enviar · O elige uno de los ejemplos
					</p>
					<div className="ask-examples">
						<p className="ask-examples-label">Ejemplos por área</p>
						<div className="ask-categories">
							{EXAMPLE_CATEGORIES.map((cat) => (
								<div key={cat.name}>
									<p className="ask-category-name">{cat.name}</p>
									{cat.questions.map((q) => (
										<button
											key={q}
											type="button"
											className="ask-example-btn"
											onClick={() => handleExample(q)}
										>
											{q}
										</button>
									))}
								</div>
							))}
						</div>
					</div>
					<div className="ask-empty-trust">
						<span>Solo legislación española vigente</span>
						<span>Citas verificables al BOE</span>
						<span>Gratuito y open source</span>
					</div>
				</>
			)}
		</div>
	);
}
