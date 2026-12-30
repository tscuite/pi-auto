// Run: npm test (node --test "tests/**/*.test.mjs")
import assert from "node:assert/strict";
import { test } from "node:test";
import { ROUTERS, choiceForLevel, hasImage, isOurs, lastUserText, nextState, pickModel, readVerdict, resolveTier } from "../src/router-core.ts";

test("choiceForLevel: low pins flash, high pins pro, everything else lets the classifier decide", () => {
	assert.equal(choiceForLevel("low"), "flash");
	assert.equal(choiceForLevel("off"), "flash");
	assert.equal(choiceForLevel("minimal"), "flash");
	assert.equal(choiceForLevel("high"), "pro");
	// 全局 defaultThinkingLevel=max 不能把 auto 钉在强档
	assert.equal(choiceForLevel("max"), "auto");
	assert.equal(choiceForLevel("medium"), "auto");
	assert.equal(choiceForLevel("xhigh"), "auto");
	assert.equal(choiceForLevel(undefined), "auto");
});

test("hasImage: only the latest user message counts; earlier images release the pin", () => {
	const img = [{ type: "image", data: "x" }];
	assert.equal(hasImage([{ role: "user", content: "hi" }]), false);
	assert.equal(hasImage([{ role: "user", content: [{ type: "text", text: "hi" }] }]), false);
	assert.equal(hasImage([{ role: "user", content: img }]), true);
	// 识别完成后：最新消息是纯文本，恢复正常选档
	assert.equal(hasImage([{ role: "user", content: img }, { role: "assistant", content: "这是一只猫" }, { role: "user", content: "based on that, refactor X" }]), false);
	// 最新消息带图：钉 flash
	assert.equal(hasImage([{ role: "user", content: img }, { role: "assistant", content: "ok" }, { role: "user", content: img }]), true);
	assert.equal(hasImage([{ role: "assistant", content: img }]), false);
});

test("lastUserText: joins text blocks of the latest user message only", () => {
	assert.equal(lastUserText([{ role: "user", content: "hi" }, { role: "assistant", content: "ok" }, { role: "user", content: "second" }]), "second");
	assert.equal(lastUserText([{ role: "user", content: [{ type: "text", text: "a" }, { type: "image", data: "x" }, { type: "text", text: "b" }] }]), "a\nb");
	assert.equal(lastUserText([{ role: "assistant", content: "no user here" }]), "");
});

test("single auto router: minimax-cn flash / pro", () => {
	assert.equal(ROUTERS.length, 1);
	const r = ROUTERS[0];
	assert.equal(r.provider, "auto");
	assert.deepEqual(r.flash, { provider: "minimax-cn", id: "DeepSeek-Flash" });
	assert.deepEqual(r.pro, { provider: "minimax-cn", id: "MiniMax-M4" });
	assert.notEqual(r.flash.id, r.pro.id);
});

test("isOurs: only the two dispatched models, not other providers' same ids", () => {
	assert.equal(isOurs({ provider: "minimax-cn", id: "DeepSeek-Flash" }), true);
	assert.equal(isOurs({ provider: "minimax-cn", id: "MiniMax-M4" }), true);
	assert.equal(isOurs({ provider: "minimax-cn", id: "MiniMax-M4-Highspeed" }), false);
	assert.equal(isOurs({ provider: "deepseek", id: "deepseek-flash" }), false);
	assert.equal(isOurs({ provider: "ds", id: "deepseek-flash" }), false);
	assert.equal(isOurs(undefined), false);
});

test("resolveTier: 只升不降，已上 pro 就不再调分类器", async () => {
	let calls = 0;
	const decide = async (v) => {
		calls++;
		return v;
	};
	// 没判过 pro：照常分类；判到 flash 就留在 flash
	assert.deepEqual(await resolveTier(undefined, () => decide({ tier: "flash", ok: true })), { tier: "flash", ok: true });
	assert.equal(calls, 1);
	// 分类器报错：ok=false，但仍按 fail-strong 派发 pro
	assert.deepEqual(await resolveTier(undefined, () => decide({ tier: "pro", ok: false })), { tier: "pro", ok: false });
	assert.equal(calls, 2);
	// 本分支已上 pro：直接返 {pro, ok:true}，跳过分类请求（不闪灰点、不花一次调用）
	assert.deepEqual(await resolveTier({ pro: true }, () => decide({ tier: "flash", ok: true })), { tier: "pro", ok: true });
	assert.equal(calls, 2);
});

test("nextState: 真 pro 首轮记状态；fail-strong 不落棘轮；显式低档重置；带图/分类 flash 保持", () => {
	// 真判定（high 锁档 / 分类判 complex）第一次落到 pro：写 {pro:true}
	assert.deepEqual(nextState(undefined, "pro", false, true), { pro: true });
	// 已在 pro：返回 undefined，不每轮重写一条
	assert.equal(nextState({ pro: true }, "pro", false, true), undefined);
	// fail-strong 的 pro：错误不是判定，不落棘轮（上游挂时每轮都会重试分类器）
	assert.equal(nextState(undefined, "pro", false, false), undefined);
	// 带图轮 / 分类判 flash：钉档但不丢棘轮（下一轮自动档仍是 pro）
	assert.equal(nextState({ pro: true }, "flash", false, false), undefined);
	// 显式 low（用户意图）：重置棘轮，回到 auto 后重新分类
	assert.deepEqual(nextState({ pro: true }, "flash", true, false), {});
	// 没有棘轮时，低档也不写状态
	assert.equal(nextState({}, "flash", true, false), undefined);
	assert.equal(nextState(undefined, "flash", false, false), undefined);
});

test("readVerdict: 分类器报错（stopReason!=stop）走 fail-strong，别静默降 flash", () => {
	// 真实错误形状：classify() 不抛异常，返回 stopReason=error + errorMessage（451 Endpoint unavailable）
	const failed = readVerdict("error", undefined);
	assert.deepEqual(failed, { tier: "pro", ok: false });
	assert.deepEqual(readVerdict("aborted", undefined), { tier: "pro", ok: false });
	// stop 但没有可用 choice 答案，同样算失败
	assert.deepEqual(readVerdict("stop", undefined), { tier: "pro", ok: false });
	assert.deepEqual(readVerdict("stop", { type: "score" }), { tier: "pro", ok: false });
	// 正常判定：complex 概率过 0.5 上 pro
	assert.deepEqual(readVerdict("stop", { type: "choice", probabilities: { complex: 0.8, standard: 0.2 } }), { tier: "pro", ok: true });
	assert.deepEqual(readVerdict("stop", { type: "choice", probabilities: { complex: 0.3, standard: 0.7 } }), { tier: "flash", ok: true });
	// 缺 probabilities 视为 0.5 以下
	assert.deepEqual(readVerdict("stop", { type: "choice" }), { tier: "flash", ok: true });
});

test("pickModel returns the tier's model of that router", () => {
	const glm = ROUTERS[0];
	assert.deepEqual(pickModel(glm, "flash"), glm.flash);
	assert.deepEqual(pickModel(glm, "pro"), glm.pro);
});
