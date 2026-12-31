import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { env } from "$env/dynamic/private";
import { collections } from "$lib/server/database";
import { ML_ASSISTANT_MODE } from "$lib/utils/mlAssistantFlag";
import type { ObjectId } from "mongodb";
import type { Conversation } from "$lib/types/Conversation";
import type { BuiltinTool } from "./textGeneration/builtinTools/types";

// The operator selects the Docker runtime once at startup. Neither the
// browser nor a tool call can supply a Docker context, image or runtime.
export function localCompute(locals?: Pick<App.Locals, "isAdmin">): Conversation["mlCompute"] {
	const runtime = env.ML_ASSISTANT_DOCKER_RUNTIME;
	if (!ML_ASSISTANT_MODE || !locals?.isAdmin || !runtime) return;
	if (runtime !== "runc" && runtime !== "runsc") {
		throw new Error("ML_ASSISTANT_DOCKER_RUNTIME must be runc or runsc");
	}
	return { dockerRuntime: runtime };
}

const exec = promisify(execFile);
const launches = new Map<string, Promise<string>>();
const docker = (args: string[], signal?: AbortSignal) =>
	exec("docker", args, { signal, timeout: 65_000, maxBuffer: 1_048_576 });

async function start(conversationId: ObjectId, runtime: string) {
	const active = await collections.conversations.findOne({
		_id: conversationId,
		"mlCompute.dockerRuntime": runtime,
		"mlCompute.deleting": { $ne: true },
	});
	if (!active) throw new Error("Local compute unavailable");
	const id = conversationId.toString();
	const label = `ml-intern.conversation=${id}`;
	const { stdout: existing } = await docker(["ps", "-aq", "--filter", `label=${label}`]);
	if (existing.trim()) return existing.trim();

	const { stdout } = await docker(["info", "--format", "{{json .Runtimes}}"]);
	const { stdout: container } = await docker([
		"run",
		"--detach",
		"--rm",
		"--init",
		`--runtime=${runtime}`,
		...(JSON.parse(stdout).nvidia ? ["--gpus", "all"] : []),
		`--label=${label}`,
		`--name=ml-intern-${id}`,
		"--user=1000:1000",
		"--cap-drop=ALL",
		"--security-opt=no-new-privileges",
		"--workdir=/src",
		"--env=HOME=/src",
		"--tmpfs=/src:rw,exec,uid=1000,gid=1000",
		"--publish=127.0.0.1::7860",
		"nikolaik/python-nodejs:python3.11-nodejs20",
		"sleep",
		"infinity",
	]);
	return container.trim();
}

// Wait for an in-flight launch, then remove only the requested conversations'
// containers. One Docker lookup covers both a single Stop and bulk deletion.
export async function stopCompute(ids: ObjectId[]) {
	if (!ids.length) return;
	const keys = new Set(ids.map((id) => id.toString()));
	await Promise.allSettled([...keys].map((key) => launches.get(key)));
	const { stdout } = await docker([
		"ps",
		"-a",
		"--filter",
		"label=ml-intern.conversation",
		"--format",
		'{{.ID}} {{.Label "ml-intern.conversation"}}',
	]);
	const containers = stdout
		.trim()
		.split("\n")
		.map((line) => line.split(" "))
		.filter(([, id]) => keys.has(id))
		.map(([container]) => container);
	if (containers.length) await docker(["rm", "--force", "--volumes", ...containers]);
}

const commandInput = z
	.object({
		command: z.string().min(1).max(16384),
		timeoutSeconds: z.number().int().min(0).max(55).optional(),
	})
	.strict();

export function computeTool(
	conv: Pick<Conversation, "_id">,
	target: NonNullable<Conversation["mlCompute"]>
): BuiltinTool {
	const key = conv._id.toString();
	const name = "sandbox_exec";
	const description =
		"Run a shell command in this conversation's Docker sandbox. Files persist under /src until stopped. For a local Space, serve on 0.0.0.0:7860 and use the returned host port.";
	return {
		name,
		exemptFromToolRestraint: true,
		preprompt:
			"You are ML Intern. Use sandbox_exec to run and verify experiments in this conversation's local workspace.",
		definition: {
			type: "function",
			function: {
				name,
				description,
				parameters: {
					type: "object",
					additionalProperties: false,
					required: ["command"],
					properties: {
						command: { type: "string", maxLength: 16384 },
						timeoutSeconds: {
							type: "integer",
							minimum: 0,
							maximum: 55,
							description: "Defaults to 30 seconds.",
						},
					},
				},
			},
		},
		async execute(args, { abortSignal }) {
			abortSignal?.throwIfAborted();
			const input = commandInput.parse(args);
			// Concurrent tool calls in a turn must share a single launch.
			let launch = launches.get(key);
			if (!launch) {
				launch = start(conv._id, target.dockerRuntime).finally(() => launches.delete(key));
				launches.set(key, launch);
			}
			const id = await launch;
			abortSignal?.throwIfAborted();
			const { stdout } = await docker(["port", id, "7860/tcp"], abortSignal);
			const port = stdout.trim();
			try {
				const args = [
					"exec",
					id,
					"timeout",
					"--kill-after=2s",
					String(input.timeoutSeconds || 30),
					"sh",
					"-c",
					input.command,
				];
				const result = await docker(args, abortSignal);
				return { resultText: JSON.stringify({ ...result, exitCode: 0, port }) };
			} catch (err) {
				const failure = err as { code?: number; stdout?: string; stderr?: string };
				if (typeof failure.code !== "number") throw err;
				const { code: exitCode, stdout, stderr } = failure;
				const result = { stdout, stderr, exitCode, timedOut: exitCode === 124, port };
				return { resultText: JSON.stringify(result) };
			}
		},
	};
}
