import assert from "node:assert/strict";
import test from "node:test";
import { loadBundledModule } from "../../helpers/load-bundled-module.mjs";

test("header title preserves trimming, context stripping, title seed and truncation", async (t) => {
 const loaded = await loadBundledModule({ entry: "webview/ui/headerRenderer.ts" });
 t.after(loaded.dispose);
 const { sessionTitle, connectionLabel } = loaded.module;
 const state = { state: {}, messages: [], titleSeed: "", workspaceName: "workspace" };
 assert.equal(sessionTitle(state), "未命名");
 state.state.sessionName = "  named  ";
 assert.equal(sessionTitle(state), "named");
 state.state.sessionName = " ";
 state.messages = [{ role: "user", content: [{ type: "text", text: "fallback\nquestion" }] }];
 assert.equal(sessionTitle(state), "fallback question");
 state.titleSeed = "<pi-context>hidden selection</pi-context>  real\n prompt";
 assert.equal(sessionTitle(state), "real prompt");
 state.titleSeed = "x".repeat(80);
 assert.equal(sessionTitle(state), `${"x".repeat(53)}…`);
 assert.equal(connectionLabel({ connection: "ready", busy: true }), "pi 正在工作");
 assert.equal(connectionLabel({ connection: "starting" }), "pi 正在启动");
 assert.equal(connectionLabel({ connection: "no-workspace" }), "需要工作区");
 assert.equal(connectionLabel({ connection: "disconnected" }), "pi 已断开");
 assert.equal(connectionLabel({ connection: "disconnected", connectionDetail: "进程已退出" }), "进程已退出");
});

test("runtime rows show cache hit rate instead of cost and preserve unknown context", async (t) => {
 const loaded = await loadBundledModule({ entry: "webview/ui/runtimeRenderer.ts" });
 t.after(loaded.dispose);
 const { usageRows } = loaded.module;
 assert.deepEqual(usageRows(undefined), [["用量", "pi 暂未上报"]]);
 const rows = usageRows({ contextUsage: { tokens: null, percent: null, contextWindow: 200000 }, cost: 0, totalMessages: 0, toolCalls: 0, tokens: { input: 10, output: 2, cacheRead: 3, cacheWrite: 4, total: 19 } }, "en");
 assert.deepEqual(rows, [
  ["上下文", "下次回复后可用"],
  ["输入", "10"],
  ["输出", "2"],
  ["缓存读取", "3"],
  ["缓存写入", "4"],
  ["总 token", "19"],
  ["缓存命中率", "17.6%"],
  ["消息", "0"],
  ["工具调用", "0"],
 ]);
 const runtimeMeta = {};
 const state = { stats: { cost: 4, contextUsage: { percent: 32 } }, timeContext: { locale: "en" } };
 const renderer = loaded.module.createRuntimeRenderer({
  elements: { runtimeMeta, usagePanel: { hidden: true } }, state, usage: { displayStats: (stats) => stats },
 });
 for (const [tokens, expected] of [
  [{ input: 0, cacheRead: 0, cacheWrite: 0 }, undefined],
  [{ input: 10 }, undefined],
  [{ input: 10, cacheRead: 0 }, "0%"],
  [{ input: 0, cacheRead: 10 }, "100%"],
  [{ input: 2, cacheRead: 9, cacheWrite: 1, output: 300 }, "75%"],
 ]) {
  state.stats.tokens = tokens;
  renderer.renderRuntimeMeta();
  assert.equal(runtimeMeta.textContent, "上下文 32%");
  const details = Object.fromEntries(usageRows(state.stats));
  assert.equal(details["缓存命中率"], expected ?? "—");
  assert.equal("费用" in details, false);
 }
});

test("composer renderer preserves input caching, pending-submit and busy button behavior", async (t) => {
 const loaded = await loadBundledModule({ entry: "webview/composer/renderer.ts" });
 t.after(loaded.dispose);
 const node = () => ({ hidden: true, disabled: false, textContent: "", value: "", style: {}, childNodes: [], classList: { toggle() {}, remove() {}, add() {} }, setAttribute() {}, replaceChildren() {}, querySelector: () => ({ className: "" }) });
 const elements = Object.fromEntries(["input", "attachmentList", "promptEditor", "promptHighlights", "modelSelect", "modelSelectValue", "thinkingSelect", "thinkingSelectValue", "attachButton", "commandButton", "composerStatusRow", "sendButton", "sendHint", "composer", "composerTools"].map((key) => [key, node()]));
 let writes = 0;
 elements.promptHighlights.replaceChildren = () => { writes++; };
 elements.input.clientWidth = 100;
 elements.input.scrollLeft = 2;
 elements.input.scrollTop = 3;
 const state = { state: {}, commands: [], attachments: [], connection: "ready", busy: false, models: [], thinkingLevels: ["off"] };
 let pending = false;
 const renderer = loaded.module.createComposerRenderer({ elements, state,
  composer: { managedReferences: () => [], hasPendingReferences: false }, selectors: { syncSelected() {}, close() {} },
  isSubmitPending: () => pending, showSendHint() {}, hideSendHint() {}, dismissPopups() {}, scheduleRender() {}, post() {}, createCodicon() {},
 });
 renderer.renderComposerHighlights();
 renderer.renderComposerHighlights();
 assert.equal(writes, 1, "unchanged composer must not rebuild highlights");
 assert.equal(elements.promptHighlights.style.transform, "translate(-2px, -3px)");
 renderer.renderSendButton();
 assert.equal(elements.sendButton.disabled, false);
 pending = true;
 renderer.renderSendButton();
 assert.equal(elements.sendButton.disabled, true);
 state.busy = true;
 renderer.renderSendButton();
 assert.equal(elements.sendButton.disabled, false, "stop remains available while busy");
 assert.equal(elements.sendButton.title, "停止 pi");
 state.connection = "error";
 renderer.renderAvailability();
 renderer.renderSendButton();
 assert.equal(elements.input.disabled, true);
 assert.equal(elements.sendButton.disabled, true);
 renderer.renderStatusRow();
 assert.equal(elements.composerStatusRow.hidden, false);
});
