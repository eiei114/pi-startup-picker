import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { default: extension } = await import("../extensions/index.ts");

const ORIGINAL_AGENT_DIR = process.env.PI_CODING_AGENT_DIR;

/**
 * The extension reads both stores through getAgentDir() at call time, so pointing
 * PI_CODING_AGENT_DIR at a temp dir keeps the /new guard tests off the user's real
 * settings and recent files. The env var and the directory are restored after the
 * test so nothing leaks into the rest of the run.
 */
async function enableNewSessionPicker(t) {
	const dir = await mkdtemp(join(tmpdir(), "pi-startup-picker-entry-"));
	process.env.PI_CODING_AGENT_DIR = dir;
	await writeFile(
		join(dir, "pi-startup-picker-settings.json"),
		JSON.stringify({ showOnNewSession: true }),
		"utf8",
	);

	t.after(async () => {
		if (ORIGINAL_AGENT_DIR === undefined) {
			delete process.env.PI_CODING_AGENT_DIR;
		} else {
			process.env.PI_CODING_AGENT_DIR = ORIGINAL_AGENT_DIR;
		}
		await rm(dir, { recursive: true, force: true });
	});
}

function createModel(provider, id, name = id) {
	return { provider, id, name };
}

function createHarness({ models = [], hasUI = true, mode = "tui", selectAnswers = [] } = {}) {
	const commands = [];
	const events = {};
	const setModelCalls = [];
	const notifications = [];
	const selectCalls = [];
	const answers = [...selectAnswers];

	extension({
		on(event, handler) {
			events[event] = handler;
		},
		registerCommand(name, definition) {
			commands.push({ name, ...definition });
		},
		setModel: async (model) => {
			setModelCalls.push(model);
			return true;
		},
	});

	const ctx = {
		hasUI,
		mode,
		model: createModel("openai", "gpt-5.4", "GPT-5.4"),
		modelRegistry: {
			getAvailable: () => models,
			getProviderDisplayName: (provider) => provider.toUpperCase(),
		},
		sessionManager: {
			getSessionId: () => "session-id",
		},
		ui: {
			select: async (title, options) => {
				selectCalls.push({ title, options });
				return answers.shift();
			},
			notify: (message, level) => notifications.push({ message, level }),
		},
	};

	return { events, commands, setModelCalls, ctx, notifications, selectCalls };
}

test("extension registers the about and settings commands", () => {
	const harness = createHarness();

	assert.deepEqual(harness.commands.map((command) => command.name), [
		"startup-picker:about",
		"startup-picker:settings",
	]);
	assert.equal(typeof harness.events.session_start, "function");
	assert.equal(typeof harness.commands[0].handler, "function");
	assert.equal(typeof harness.commands[1].handler, "function");
});

test("resume, fork and reload never open the picker or warn", async () => {
	for (const reason of ["resume", "fork", "reload"]) {
		const harness = createHarness({ models: [createModel("openai", "gpt-5.4", "GPT-5.4")] });

		await harness.events.session_start({ type: "session_start", reason }, harness.ctx);

		assert.equal(harness.setModelCalls.length, 0, reason);
		assert.deepEqual(harness.notifications, [], reason);
	}
});

test("a deferred startup notice never becomes an unhandled rejection after a session replacement", async () => {
	const rejections = [];
	const onRejection = (reason) => rejections.push(reason);
	process.on("unhandledRejection", onRejection);

	try {
		const harness = createHarness({ models: [], mode: "rpc" });
		// Pi invalidates a captured ctx after newSession/fork/switchSession/reload: its
		// `ui` getter runs runner.assertActive() and throws this exact shape.
		harness.ctx.ui.notify = () => {
			throw new Error("extension ctx is stale after session replacement or reload");
		};

		await harness.events.session_start({ type: "session_start", reason: "startup" }, harness.ctx);
		await new Promise((done) => setTimeout(done, 50));

		assert.deepEqual(rejections, []);
	} finally {
		process.off("unhandledRejection", onRejection);
	}
});

test("a rejecting deferred startup picker is swallowed when the ctx is already stale", async () => {
	const rejections = [];
	const onRejection = (reason) => rejections.push(reason);
	process.on("unhandledRejection", onRejection);

	try {
		const harness = createHarness({ models: [createModel("openai", "gpt-5.4", "GPT-5.4")], mode: "rpc" });
		harness.ctx.ui.select = async () => {
			throw new Error("extension ctx is stale after session replacement or reload");
		};
		harness.ctx.ui.notify = () => {
			throw new Error("extension ctx is stale after session replacement or reload");
		};

		await harness.events.session_start({ type: "session_start", reason: "startup" }, harness.ctx);
		await new Promise((done) => setTimeout(done, 50));

		assert.deepEqual(rejections, []);
	} finally {
		process.off("unhandledRejection", onRejection);
	}
});

test("startup keeps its awaited flow and its existing no-model fallback warning", async () => {
	const harness = createHarness({ models: [] });

	await harness.events.session_start({ type: "session_start", reason: "startup" }, harness.ctx);

	assert.equal(harness.notifications.length, 1);
	assert.equal(harness.notifications[0].level, "warning");
	assert.match(harness.notifications[0].message, /No configured models are available for the startup picker/);
});

/**
 * Two `session_start` events for ONE `/new` (RPC mode binds the new session's
 * extensions twice) must open the picker once. Both events share the same ctx and
 * the same previousSessionFile, so the per-session guard built from
 * `getSessionId()` + `previousSessionFile` must suppress the second event.
 */
test("a repeated /new session_start pair opens the picker once", async (t) => {
	await enableNewSessionPicker(t);
	const harness = createHarness({
		models: [createModel("openai", "gpt-5.4", "GPT-5.4"), createModel("anthropic", "claude-sonnet-4", "Claude Sonnet 4")],
		selectAnswers: ["ANTHROPIC (anthropic)", "Claude Sonnet 4 (claude-sonnet-4)"],
	});
	const event = { type: "session_start", reason: "new", previousSessionFile: "/sessions/a.jsonl" };

	await harness.events.session_start(event, harness.ctx);
	await harness.events.session_start(event, harness.ctx);

	assert.equal(harness.selectCalls.length, 2, "one provider+model dialog pair, not two");
	assert.equal(harness.setModelCalls.length, 1, "the model is applied once");
	assert.deepEqual(harness.notifications, []);
});

/**
 * The guard is keyed by session, not global: a genuinely new `/new` (different
 * previousSessionFile, and separately a different session id) still opens the picker.
 */
test("a distinct /new after a guarded pair still opens the picker", async (t) => {
	await enableNewSessionPicker(t);
	// The first picker saves a recent entry, so later runs start on the recent-first
	// screen; "Browse all providers" keeps the following answers deterministic.
	const browsePath = ["Browse all providers", "ANTHROPIC (anthropic)", "Claude Sonnet 4 (claude-sonnet-4)"];
	const harness = createHarness({
		models: [createModel("openai", "gpt-5.4", "GPT-5.4"), createModel("anthropic", "claude-sonnet-4", "Claude Sonnet 4")],
		selectAnswers: ["ANTHROPIC (anthropic)", "Claude Sonnet 4 (claude-sonnet-4)", ...browsePath, ...browsePath],
	});
	const firstEvent = { type: "session_start", reason: "new", previousSessionFile: "/sessions/a.jsonl" };

	await harness.events.session_start(firstEvent, harness.ctx);
	await harness.events.session_start(firstEvent, harness.ctx);
	assert.equal(harness.selectCalls.length, 2, "the repeated pair opened one dialog pass");
	assert.equal(harness.setModelCalls.length, 1);

	await harness.events.session_start(
		{ type: "session_start", reason: "new", previousSessionFile: "/sessions/b.jsonl" },
		harness.ctx,
	);
	assert.equal(harness.selectCalls.length, 5, "a new /new opens the picker again");
	assert.equal(harness.setModelCalls.length, 2);

	// Same previousSessionFile but a different session id is also a distinct /new.
	harness.ctx.sessionManager.getSessionId = () => "next-session-id";
	await harness.events.session_start(firstEvent, harness.ctx);
	assert.equal(harness.selectCalls.length, 8);
	assert.equal(harness.setModelCalls.length, 3);
});

/**
 * RPC mode defers the picker through setTimeout, so the guard still has to apply
 * there: the duplicate event must not queue a second deferred picker.
 */
test("the /new guard applies to the deferred RPC handler", async (t) => {
	await enableNewSessionPicker(t);
	const harness = createHarness({
		models: [createModel("openai", "gpt-5.4", "GPT-5.4"), createModel("anthropic", "claude-sonnet-4", "Claude Sonnet 4")],
		mode: "rpc",
		selectAnswers: ["ANTHROPIC (anthropic)", "Claude Sonnet 4 (claude-sonnet-4)"],
	});
	const event = { type: "session_start", reason: "new", previousSessionFile: "/sessions/a.jsonl" };

	await harness.events.session_start(event, harness.ctx);
	await harness.events.session_start(event, harness.ctx);
	await new Promise((done) => setTimeout(done, 50));

	assert.equal(harness.selectCalls.length, 2);
	assert.equal(harness.setModelCalls.length, 1);
});
