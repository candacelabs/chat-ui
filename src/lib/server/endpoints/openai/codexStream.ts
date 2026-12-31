import type OpenAI from "openai";
import type {
	ChatCompletionChunk,
	ChatCompletionMessageParam,
} from "openai/resources/chat/completions";
import type { ResponseInput, ResponseStreamEvent } from "openai/resources/responses/responses";
import { Stream } from "openai/streaming";
import type { OpenAiTool } from "$lib/server/mcp/tools";

export function isCodexRelay(baseURL?: string) {
	return baseURL?.replace(/\/$/, "").endsWith("/codex-api") ?? false;
}

// The existing CSF relay accepts stateless Responses requests. Keep the UI's
// normal tool loop and replay the tool call IDs with their corresponding outputs.
export async function codexStream(
	client: OpenAI,
	messages: ChatCompletionMessageParam[],
	tools: OpenAiTool[],
	signal?: AbortSignal
) {
	const input: ResponseInput = [];
	const instructions: string[] = [];
	for (const message of messages) {
		if (message.role === "tool") {
			input.push({
				type: "function_call_output",
				call_id: message.tool_call_id,
				output: String(message.content),
			});
			continue;
		}
		if (message.role === "function") continue;
		if (message.role === "system" || message.role === "developer") {
			instructions.push(String(message.content));
			continue;
		}
		if (message.content) {
			const content =
				typeof message.content === "string"
					? message.content
					: message.content.map((part) => {
							if (part.type === "image_url")
								return {
									type: "input_image" as const,
									image_url: part.image_url.url,
									detail: "auto" as const,
								};
							if (part.type === "text") return { type: "input_text" as const, text: part.text };
							throw new Error("Unsupported Codex input.");
						});
			input.push({ role: message.role, content });
		}
		if (message.role === "assistant") {
			for (const call of message.tool_calls ?? []) {
				input.push({ type: "function_call", call_id: call.id, ...call.function });
			}
		}
	}
	const events = await client.post<Record<string, unknown>, Stream<ResponseStreamEvent>>(
		"/responses",
		{
			body: {
				model: "gpt-6.2-sol",
				reasoning: { effort: "max" },
				store: false,
				stream: true,
				instructions: instructions.join("\n\n") || "Follow the user's instructions.",
				input,
				tools: tools.map((tool) => ({ type: "function", ...tool.function, strict: false })),
			},
			headers: { originator: "codex_cli_rs" },
			signal,
			stream: true,
		}
	);
	return new Stream(() => asChatChunks(events, signal), events.controller);
}

async function* asChatChunks(
	events: Stream<ResponseStreamEvent>,
	signal?: AbortSignal
): AsyncGenerator<ChatCompletionChunk> {
	for await (const event of events) {
		const delta: ChatCompletionChunk.Choice.Delta = {};
		if (event.type === "response.output_text.delta" || event.type === "response.refusal.delta")
			delta.content = event.delta;
		else if (event.type === "response.output_item.done" && event.item.type === "function_call") {
			const { call_id, name, arguments: args } = event.item;
			delta.tool_calls = [
				{
					index: event.output_index,
					id: call_id,
					type: "function",
					function: { name, arguments: args },
				},
			];
		} else if (
			event.type === "response.failed" ||
			event.type === "response.incomplete" ||
			event.type === "error"
		) {
			throw new Error("The Codex relay failed the request.");
		} else if (event.type !== "response.completed") continue;
		yield {
			id: "",
			model: "gpt-6.2-sol",
			created: 0,
			object: "chat.completion.chunk",
			choices: [
				{ index: 0, delta, finish_reason: event.type === "response.completed" ? "stop" : null },
			],
		};
		if (event.type === "response.completed") return;
	}
	signal?.throwIfAborted();
	throw new Error("The Codex relay failed the request.");
}
