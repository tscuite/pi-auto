/**
 * Single auto virtual model (auto/auto): low tier = minimax-cn/DeepSeek-Flash, strong tier =
 * minimax-cn/MiniMax-M4. Level meaning: low = flash, high = pro,
 * every other level (medium, max, ...) = a difficulty classifier rates each message;
 * classifier failure falls back to pro (fail strong, not cheap). PI_ROUTER_CLASSIFIER picks
 * clef-flash (default, provider "knowline"; it must exist as a classifier model in the
 * catalog) or jev-1.13-free (provider "opencode").
 * Tool follow-ups and retries stick to the model that handled the turn, keeping the
 * prompt cache and thinking signature. Once a turn goes pro, later auto turns stay pro
 * (router state on the session branch); an explicit low pin resets it, high pins it,
 * image turns only pin the current turn.
 * Routing logic is pure and tested in tests/router.test.mjs via src/router-core.ts.
 */
import type { ExtensionAPI, ExtensionContext, ModelRoute, ModelRouteRequest } from "@earendil-works/pi-coding-agent";
import { ROUTERS, type RouterConfig, type RouterState, type Tier, type Verdict, choiceForLevel, hasImage, isOurs, lastUserText, nextState, pickModel, readVerdict, resolveTier } from "./router-core.ts";
import { redactText } from "./redact.ts";

/** Difficulty classifiers, selected with PI_ROUTER_CLASSIFIER. */
const CLASSIFIERS = {
	"clef-flash": { provider: "knowline", id: "clef-flash" },
	"jev-1.13-free": { provider: "opencode", id: "jev-1.13-free" },
} as const;
const DEFAULT_CLASSIFIER = "clef-flash";
const picked = process.env.PI_ROUTER_CLASSIFIER ?? DEFAULT_CLASSIFIER;
const CLASSIFIER = CLASSIFIERS[picked as keyof typeof CLASSIFIERS] ?? CLASSIFIERS[DEFAULT_CLASSIFIER];

const DOT = "●";
const RING = "○";
let blink: ReturnType<typeof setInterval> | undefined;

/** 分类请求进行中：灰点闪一下，结束后停在档位颜色。不落日志。 */
function startBlink(ctx: ExtensionContext): void {
	stopBlink();
	let solid = true;
	const draw = () => {
		// 实心/空心交替、同为暗灰：两帧都是 1 列，右侧 skills 不会左右抖动
		ctx.ui.setStatus("jev-router", ctx.ui.theme.fg("dim", solid ? DOT : RING));
		solid = !solid;
	};
	draw();
	blink = setInterval(draw, 160);
}

function stopBlink(): void {
	if (blink) clearInterval(blink);
	blink = undefined;
}

/** 档位色：flash 绿、pro 橙。分类中闪帧与异常空心圈不经过这里。 */
function paintTier(ctx: ExtensionContext, tier: Tier): void {
	if (ctx.hasUI) ctx.ui.setStatus("jev-router", ctx.ui.theme.fg(tier === "pro" ? "accent" : "success", DOT));
}

/** medium = auto: Jev rates the task text; complex work goes to the pro model. */
async function classifyTier(request: ModelRouteRequest<unknown>, ctx: ExtensionContext): Promise<Verdict> {
	const classifier = ctx.modelRegistry.findOfType("classifier", CLASSIFIER.provider, CLASSIFIER.id);
	if (process.env.PI_ROUTER_DEBUG) console.error("router: classifier =", CLASSIFIER.provider + "/" + CLASSIFIER.id, !!classifier);
	if (!classifier) return { tier: "pro", ok: false };
	if (ctx.hasUI) startBlink(ctx);
	try {
		const result = await ctx.modelRegistry.classify(
			classifier,
			{
				// 分类器是第三方端点：脱敏后再发，不必让它看到凭据与用户名
				state: { prompt: redactText(lastUserText(request.messages).slice(0, 16_000)) },
				questions: {
					complexity: {
						type: "choice",
						instructions: 'How demanding is the software engineering work requested in `prompt`?',
						criteria: {
							standard: "Ordinary features, fixes, reviews, or questions",
							complex: "Subtle design, cross-cutting changes, or hard debugging",
						},
					},
				},
			},
			{ signal: request.signal },
		);
		const verdict = readVerdict(result.stopReason, result.answers.complexity);
		// 成功才刷档位色；失败留空心灰圈，并且按 fail-strong 走 pro
		if (verdict.ok) paintTier(ctx, verdict.tier);
		else if (ctx.hasUI) ctx.ui.setStatus("jev-router", ctx.ui.theme.fg("dim", RING));
		return verdict;
	} catch (error) {
		if (process.env.PI_ROUTER_DEBUG) console.error("router: classify failed:", error);
		if (ctx.hasUI) ctx.ui.setStatus("jev-router", ctx.ui.theme.fg("dim", RING));
		return { tier: "pro", ok: false }; // 分类器不可用时默认强档，宁强勿弱
	} finally {
		stopBlink();
	}
}

function dispatch(
	request: ModelRouteRequest<RouterState>,
	ctx: ExtensionContext,
	config: RouterConfig,
	tier: Tier,
	lowPinned: boolean,
	latchPro: boolean,
): ModelRoute<RouterState> {
	const ref = pickModel(config, tier);
	const model = ctx.modelRegistry.find(ref.provider, ref.id);
	if (!model) throw new Error(`${config.provider}/auto: ${ref.provider}/${ref.id} is not in the catalog`);
	// 真 pro 首轮记状态 / 显式低档重置；fail-strong 不落棘轮；其余保持当前状态
	return { model, thinkingLevel: request.thinkingLevel, state: nextState(request.state, tier, lowPinned, latchPro) };
}

export default function (pi: ExtensionAPI) {
	for (const config of ROUTERS) {
		pi.registerVirtualModel<RouterState>({
			provider: config.provider,
			id: "auto",
			name: config.name,
			thinkingLevels: ["medium", "low", "high", "max"],
			contextWindow: 1_000_000,
			input: ["text", "image"],
			async route(request, ctx) {
				const imaged = hasImage(request.messages);
				const choice = choiceForLevel(request.thinkingLevel);
				let tier: Tier = imaged || choice === "flash" ? "flash" : choice === "pro" ? "pro" : "flash";
				// 这轮真的要问分类器：分类器自己刷状态（成功=档位色、失败=空心灰圈），下面就别再覆盖
				const classifying = request.reason === "user" && choice === "auto" && !imaged && !request.state?.pro;
				// 真 pro（锁档或分类判定）才落棘轮；fail-strong 的 pro 不算判定
				let latchPro = choice === "pro";
				if (request.reason === "user" && choice === "auto" && !imaged) {
					// 只升不降：本分支判到过 pro 就留在 pro，连分类请求也省掉
					const verdict = await resolveTier(request.state, () => classifyTier(request, ctx));
					tier = verdict.tier;
					latchPro = verdict.ok && verdict.tier === "pro";
				}
				// Compaction summaries and other out-of-loop requests run on the cheap model.
				if (request.reason === "direct") {
					paintTier(ctx, "flash");
					return dispatch(request, ctx, config, "flash", false, false);
				}
				// Non-user requests stick to the model that handled the turn: prompt cache + thinking signature.
				const sticky = request.reason === "retry" ? request.failed : request.previous;
				if (request.reason !== "user" && sticky && isOurs(sticky.model)) {
					// 粘住的模型也重刷同色：pro 轮的工具跟进/重试保持橙点
					const stickyTier: Tier =
						sticky.model.provider === config.flash.provider && sticky.model.id === config.flash.id ? "flash" : "pro";
					paintTier(ctx, stickyTier);
					return { model: sticky.model, thinkingLevel: sticky.thinkingLevel ?? request.thinkingLevel };
				}
				// 本档已定：钉 flash（带图/低档）、棘轮直通或 direct 请求也把圆点刷成对应颜色。
				// 分类器那轮不刷——失败时要把空心灰圈留住，否则「分类器挂了」看不出来。
				if (!classifying) paintTier(ctx, tier);
				// 显式 low（用户意图）重置棘轮；带图轮只是能力钉档，不动状态
				const lowPinned = request.reason === "user" && choice === "flash";
				return dispatch(request, ctx, config, tier, lowPinned, latchPro);
			},
		});
	}

	// 直接指定了具体模型时 Jev 不参与路由：圆点退成暗灰 ·
	const isAuto = (m: { provider: string; id: string } | undefined): boolean =>
		!!m && ROUTERS.some((r) => r.provider === m.provider && m.id === "auto");
	pi.on("model_select", (event, ctx) => {
		// 只有切到非 auto 模型才退成 ·；选中 auto 时保留当前点，别把 pro 的橙点刷没
		if (ctx.hasUI && !isAuto(event.model)) ctx.ui.setStatus("jev-router", ctx.ui.theme.fg("dim", "·"));
	});
	// 手动切 thinking level 立即刷档位色：高=锁 pro 橙、低=锁 flash 绿；auto 档留给下一轮路由定色
	pi.on("thinking_level_select", (event, ctx) => {
		if (!ctx.hasUI || !isAuto(ctx.model as { provider: string; id: string } | undefined)) return;
		const c = choiceForLevel(event.level);
		if (c === "pro") paintTier(ctx, "pro");
		else if (c === "flash") paintTier(ctx, "flash");
	});
	// 会话恢复不触发 model_select，启动时按当前模型初始化一次
	pi.on("session_start", (event, ctx) => {
		// 分类器缺失只会静默 fail-strong 走 pro，这里每次启动提醒一次；正常会话不打印
		if (!ctx.modelRegistry.findOfType("classifier", CLASSIFIER.provider, CLASSIFIER.id)) {
			console.error(`router: classifier ${CLASSIFIER.provider}/${CLASSIFIER.id} not found — auto routing will stay on the pro model`);
		}
		if (ctx.hasUI && !isAuto(ctx.model as { provider: string; id: string } | undefined)) {
			ctx.ui.setStatus("jev-router", ctx.ui.theme.fg("dim", "·"));
		}
	});
}
