import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { loadBundledModule } from "../../helpers/load-bundled-module.mjs";

const modelA = { provider: "first", id: "model", name: "Model A" };
const modelB = { provider: "second", id: "model", name: "Model B" };

async function setupRegeneration(t, { firstPrompt = false } = {}) {
	const loaded = await loadBundledModule({
		entry: "src/provider/piViewProvider.ts",
		plugins: [{
			name: "mock-vscode",
			setup(build) {
				build.onResolve({ filter: /^vscode$/ }, () => ({ path: "vscode", namespace: "mock-vscode" }));
				build.onLoad({ filter: /.*/, namespace: "mock-vscode" }, () => ({
					contents: "export const workspace = { onDidChangeWorkspaceFolders: () => ({ dispose() {} }) };",
				}));
			},
		}],
	});
	t.after(loaded.dispose);
	const directory = await mkdtemp(path.join(os.tmpdir(), "pi-sidebar-regenerate-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const timestamp = "2026-01-01T00:00:00.000Z";
	const source = path.join(directory, "original.jsonl");
	const header = { type: "session", version: 3, id: "original", cwd: directory, timestamp };
	const previous = { type: "message", id: "u1", parentId: null, timestamp, message: { role: "user", content: "previous" } };
	const prompt = { type: "message", id: "u2", parentId: firstPrompt ? null : previous.id, timestamp, message: { role: "user", content: "try again" } };
	const stopped = { type: "message", id: "a2", parentId: prompt.id, timestamp, message: { role: "assistant", content: [], stopReason: "aborted" } };
	const history = firstPrompt ? [prompt, stopped] : [previous, prompt, stopped];
	await writeFile(source, [header, ...history].map((entry) => JSON.stringify(entry)).join("\n") + "\n");

	const provider = new loaded.module.PiViewProvider({ globalStorageUri: { fsPath: directory } }, { appendLine() {} });
	const actions = [];
	const prompts = [];
	const replacements = [];
	let model = modelA;
	let thinkingLevel = "low";
	let sessionFile = source;
	provider.models = [modelA, modelB];
	provider.thinkingLevels = ["off", "low", "high"];
	provider.post = async (message) => { actions.push(message); return true; };
	provider.sendSessionList = async () => {};
	provider.client = {
		isRunning: true,
		async request(command) {
			switch (command.type) {
				case "get_state":
					return { sessionFile, model, thinkingLevel };
				case "get_fork_messages":
					return { messages: history.filter((entry) => entry.message.role === "user").map((entry) => ({ entryId: entry.id, text: entry.message.content })) };
				case "switch_session": {
					const branch = (await readFile(command.sessionPath, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
					assert.deepEqual(branch.slice(1), [previous]);
					sessionFile = command.sessionPath;
					model = modelA;
					thinkingLevel = "low";
					replacements.push(command.type);
					return { cancelled: false };
				}
				case "new_session":
					sessionFile = path.join(directory, "new.jsonl");
					replacements.push(command.type);
					return { cancelled: false };
				case "set_model":
					await setImmediate();
					model = provider.models.find((candidate) => candidate.provider === command.provider && candidate.id === command.modelId);
					assert.ok(model);
					thinkingLevel = "low";
					return model;
				case "set_thinking_level":
					await setImmediate();
					thinkingLevel = command.level;
					return;
				case "prompt":
					prompts.push({ text: command.message, model, thinkingLevel });
					return;
				default:
					assert.fail(`Unexpected RPC: ${command.type}`);
			}
		},
	};
	return { provider, actions, prompts, replacements, promptOrdinal: firstPrompt ? 0 : 1 };
}

test("regeneration waits for the requested file even if another identity appears", async (t) => {
	const { provider, prompts } = await setupRegeneration(t);
	const request = provider.client.request;
	let switched = false;
	let polls = 0;
	provider.client.request = async (command) => {
		const result = await request(command);
		if (command.type === "switch_session") switched = true;
		if (switched && command.type === "get_state" && ++polls === 1)
			return { ...result, sessionFile: "unrelated.jsonl", sessionId: "other" };
		return result;
	};
	await provider.regeneratePrompt(1, "try again");
	assert.equal(polls, 2);
	assert.equal(prompts.length, 1);
});

for (const edit of [false, true]) {
	test(`${edit ? "edit" : "regenerate"} replays the selected prompt's original images`, async (t) => {
		const { provider, promptOrdinal } = await setupRegeneration(t, { firstPrompt: edit });
		const request = provider.client.request;
		const { sessionFile } = await request({ type: "get_state" });
		const images = [
			{ type: "image", data: "YQ==", mimeType: "image/png" },
			{ type: "image", data: "Yg==", mimeType: "image/jpeg" },
		];
		const rows = (await readFile(sessionFile, "utf8")).trim().split("\n").map(JSON.parse);
		rows.find((row) => row.id === "u2").message.content = [{ type: "text", text: "try again" }, ...images];
		await writeFile(sessionFile, rows.map((row) => JSON.stringify(row)).join("\n"));
		let replay;
		provider.client.request = async (command) => {
			if (command.type === "prompt") replay = command;
			return request(command);
		};
		if (edit) await provider.editPrompt(promptOrdinal, "try again", "edited");
		else await provider.regeneratePrompt(promptOrdinal, "try again");
		assert.deepEqual(replay, { type: "prompt", message: edit ? "edited" : "try again", images });
	});
}

test("cancelled rewrite stops before polling or sending", async (t) => {
	const { provider, actions, prompts } = await setupRegeneration(t);
	const request = provider.client.request;
	let cancelled = false;
	provider.client.request = async (command) => {
		assert.equal(cancelled, false, `unexpected RPC after cancellation: ${command.type}`);
		if (command.type !== "switch_session") return request(command);
		cancelled = true;
		return { cancelled: true };
	};
	await provider.webviewMessageRouter.dispatch({ type: "regeneratePrompt", actionId: "retry", promptOrdinal: 1, text: "try again" });
	assert.deepEqual(actions, [{ type: "actionResult", actionId: "retry", ok: true, cancelled: true }]);
	assert.deepEqual(prompts, []);
});

for (const firstPrompt of [false, true]) {
	test(`regenerate uses the newly selected model ${firstPrompt ? "in a fresh session" : "after restoring previous turns"}`, async (t) => {
		const { provider, actions, prompts, replacements, promptOrdinal } = await setupRegeneration(t, { firstPrompt });
		const changeModel = provider.webviewMessageRouter.dispatch({ type: "setModel", actionId: "model", provider: modelB.provider, modelId: modelB.id });
		const regenerate = provider.webviewMessageRouter.dispatch({ type: "regeneratePrompt", actionId: "retry", promptOrdinal, text: "try again" });
		await Promise.all([changeModel, regenerate]);
		assert.deepEqual(actions, [
			{ type: "actionResult", actionId: "model", ok: true },
			{ type: "actionResult", actionId: "retry", ok: true },
		]);
		assert.deepEqual(replacements, [firstPrompt ? "new_session" : "switch_session"]);
		assert.deepEqual(prompts, [{ text: "try again", model: modelB, thinkingLevel: "low" }]);
	});
}

for (const [scenario, firstPrompt, nextModel] of [
	["after restoring previous turns", false, modelA],
	["in a fresh session", true, modelA],
	["after restoring the newly selected model", false, modelB],
]) {
	test(`regenerate uses the newly selected thinking level ${scenario}`, async (t) => {
		const { provider, actions, prompts, promptOrdinal } = await setupRegeneration(t, { firstPrompt });
		if (nextModel !== modelA) {
			await provider.webviewMessageRouter.dispatch({ type: "setModel", actionId: "model", provider: nextModel.provider, modelId: nextModel.id });
			assert.deepEqual(actions.pop(), { type: "actionResult", actionId: "model", ok: true });
		}
		const changeThinking = provider.webviewMessageRouter.dispatch({ type: "setThinking", actionId: "thinking", level: "high" });
		const regenerate = provider.webviewMessageRouter.dispatch({ type: "regeneratePrompt", actionId: "retry", promptOrdinal, text: "try again" });
		await Promise.all([changeThinking, regenerate]);
		assert.deepEqual(actions, [
			{ type: "actionResult", actionId: "thinking", ok: true },
			{ type: "actionResult", actionId: "retry", ok: true },
		]);
		assert.deepEqual(prompts, [{ text: "try again", model: nextModel, thinkingLevel: "high" }]);
	});
}

test("the history window retains an old active file and a recently updated old file", async (t) => {
	const loaded = await loadBundledModule({ entry: "src/services/sessionStore.ts" });
	t.after(loaded.dispose);
	const cwd = loaded.temporaryDirectory;
	const files = Array.from({ length: 42 }, (_, i) => path.join(cwd, `${100 + i}.jsonl`));
	await Promise.all(files.map(async (file, index) => {
		const stamp = new Date(Date.UTC(2026, 0, index === 1 ? 60 : index + 1));
		await writeFile(file, JSON.stringify({ type: "session", cwd, timestamp: stamp.toISOString() }));
		await utimes(file, stamp, stamp);
	}));
	const sessions = await loaded.module.listProjectSessions(cwd, files[0], cwd);
	assert.equal(sessions.length, 40);
	assert.equal(sessions[0].path, files[1]);
	assert.deepEqual(sessions.filter((item) => item.active).map((item) => item.path), [files[0]]);
});

test("display cache follows file changes, workspace, deletion and current selection", async (t) => {
	const loaded = await loadBundledModule({ entry: "src/services/sessionStore.ts" });
	t.after(loaded.dispose);
	const cwd = loaded.temporaryDirectory;
	const file = path.join(cwd, "test.jsonl");
	const cache = new Map();
	const list = (active, workspace = cwd) => loaded.module.listProjectSessions(workspace, active, cwd, cache);
	const write = (name) => writeFile(file, [JSON.stringify({ type: "session", cwd }), JSON.stringify({ type: "session_info", name })].join("\n"));
	await write("first");
	assert.equal((await list(file))[0].active, true);
	const firstRead = cache.get(file).summary;
	assert.equal((await list())[0].active, false);
	assert.equal(cache.get(file).summary, firstRead);
	await write("updated title");
	assert.equal((await list())[0].title, "updated title");
	assert.notEqual(cache.get(file).summary, firstRead);
	assert.deepEqual(await list(undefined, "other"), []);
	await list();
	await rm(file);
	assert.deepEqual(await list(), []);
	assert.equal(cache.size, 0);
});

test("a pending history refresh does not delay replay", async (t) => {
	const { provider, prompts } = await setupRegeneration(t);
	let release;
	const pending = new Promise((resolve) => { release = resolve; });
	let started;
	const refreshing = new Promise((resolve) => { started = resolve; });
	provider.sendSessionList = () => { started(); return pending; };
	const replay = provider.regeneratePrompt(1, "try again");
	await Promise.race([refreshing, replay]);
	const sent = prompts.length;
	release();
	await replay;
	assert.equal(sent, 1);
});

test("an older history request cannot overwrite a newer list", async (t) => {
	const { provider, actions } = await setupRegeneration(t);
	delete provider.sendSessionList;
	const { sessionFile } = await provider.client.request({ type: "get_state" });
	const folder = { uri: { fsPath: path.dirname(sessionFile) } };
	provider.configuredSessionDirectory = () => folder.uri.fsPath;
	let release;
	provider.workspaceResources.requireWorkspaceFolder = () => new Promise((resolve) => { release = resolve; });
	const older = provider.sendSessionList();
	provider.workspaceResources.requireWorkspaceFolder = async () => folder;
	await provider.sendSessionList();
	release(folder);
	await older;
	assert.deepEqual(actions.map((message) => message.type), ["sessionList"]);
	assert.equal(actions[0].sessions.length, 1);
});
