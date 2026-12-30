/**
 * Pure routing logic for the per-provider auto virtual models (src/router.ts).
 * Tests import this module directly; keep it free of pi imports.
 */

export type Tier = "flash" | "pro";

export interface ModelRef {
	provider: string;
	id: string;
}

/**
 * One virtual model per model family: that family's cheap flash model and strong pro model.
 * `provider` is the listing provider (shows as provider/auto); it may differ from the
 * physical models' provider, e.g. glm/auto routes to zai-coding-cn models.
 */
export interface RouterConfig {
	provider: string;
	name: string;
	flash: ModelRef;
	pro: ModelRef;
}

export const ROUTERS: RouterConfig[] = [
	{
		provider: "auto",
		name: "Auto (minimax-cn flash / pro)",
		flash: { provider: "minimax-cn", id: "DeepSeek-Flash" },
		pro: { provider: "minimax-cn", id: "MiniMax-M4" },
	},
];

/** All physical models the routers dispatch to. */
const ALL = new Set(ROUTERS.flatMap((r) => [r.flash, r.pro]).map((m) => `${m.provider}/${m.id}`));

export function isOurs(ref: { provider: string; id: string } | undefined): boolean {
	return !!ref && ALL.has(`${ref.provider}/${ref.id}`);
}

/**
 * Level meaning is the router's own: low pins the cheap model, high pins the strong one,
 * every other level (medium, max, xhigh, ...) lets the classifier decide. This keeps the
 * global defaultThinkingLevel (max) from pinning these routers to the strong model.
 */
export type LevelChoice = Tier | "auto";

export function choiceForLevel(thinkingLevel: string | undefined): LevelChoice {
	if (thinkingLevel === "low" || thinkingLevel === "off" || thinkingLevel === "minimal") return "flash";
	if (thinkingLevel === "high") return "pro";
	return "auto";
}

/**
 * An image in the LATEST user message pins the flash tier for that turn: the pro models
 * are text-only and would only see placeholders. Later text-only turns return to the
 * normal tier choice — the recognition result is already text in the history by then.
 */
export function hasImage(messages: readonly { role: string; content: unknown }[]): boolean {
	let last: unknown;
	for (const m of messages) {
		if (m.role === "user") last = m.content;
	}
	return Array.isArray(last) && last.some((b) => (b as { type?: string } | null)?.type === "image");
}

/** Text of the last user message, input for the difficulty classifier. */
export function lastUserText(messages: readonly { role: string; content: unknown }[]): string {
	let text = "";
	for (const m of messages) {
		if (m.role !== "user") continue;
		text =
			typeof m.content === "string"
				? m.content
				: Array.isArray(m.content)
					? m.content
							.filter((b) => (b as { type?: string } | null)?.type === "text")
							.map((b) => (b as { text?: string }).text ?? "")
							.join("\n")
					: "";
	}
	return text;
}

/** Router state on the session branch: once a turn went pro, later turns stay pro. */
export interface RouterState {
	pro?: boolean;
}

/** Classifier outcome: tier plus whether it is a real verdict (fail-strong is not). */
export interface Verdict {
	tier: Tier;
	ok: boolean;
}

/**
 * Upgrade only: after a pro turn, later auto turns stay on pro and skip the classifier. Going back
 * to the weak tier saves a few cents of prompt re-read but risks rework on a long context, which
 * costs more. The ratcheted answer counts as ok so callers keep the latch.
 */
export async function resolveTier(state: RouterState | undefined, decide: () => Promise<Verdict>): Promise<Verdict> {
	if (state?.pro) return { tier: "pro", ok: true };
	return decide();
}

/**
 * State transition for one dispatched turn. A real pro verdict (high pin or classifier choice)
 * records {pro:true} on the first such turn (later ones return undefined = keep state, no churn);
 * fail-strong pro passes latchPro=false and does not latch. An explicit low pin (low/off/minimal)
 * clears the ratchet so later auto turns classify fresh; plain flash turns (image pin, classified
 * standard) keep the current state.
 */
export function nextState(state: RouterState | undefined, tier: Tier, lowPinned: boolean, latchPro: boolean): RouterState | undefined {
	// fail-strong 也派发 pro，但那不是判定：不落棘轮，下一轮照常再试分类器
	if (latchPro && tier === "pro") return state?.pro ? undefined : { pro: true };
	if (state?.pro && lowPinned) return {};
	return undefined;
}

/**
 * Classifier verdict → tier. Provider errors arrive as a result with `stopReason !== "stop"` and an
 * errorMessage, not as a throw, so anything that is not a usable choice answer is a failure: return
 * pro (fail strong) instead of silently falling to flash. `ok` drives the status dot.
 */
export function readVerdict(
	stopReason: string | undefined,
	answer: { type?: string; probabilities?: Record<string, number> } | undefined,
): { tier: Tier; ok: boolean } {
	if (stopReason !== "stop" || answer?.type !== "choice") return { tier: "pro", ok: false };
	return { tier: (answer.probabilities?.complex ?? 0) >= 0.5 ? "pro" : "flash", ok: true };
}

export function pickModel(config: RouterConfig, tier: Tier): ModelRef {
	return tier === "flash" ? config.flash : config.pro;
}
