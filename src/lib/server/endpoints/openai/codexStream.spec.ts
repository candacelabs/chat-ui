import { expect, it } from "vitest";
import type OpenAI from "openai";
import { codexStream } from "./codexStream";

async function relay(events: Record<string, unknown>[]) {
	const client = {
		post: async () => ({
			controller: new AbortController(),
			async *[Symbol.asyncIterator]() {
				yield* events;
			},
		}),
	};
	const stream = await codexStream(client as unknown as OpenAI, [], []);
	return Array.fromAsync(stream);
}

it("forwards refusal text and finishes only on completion", async () => {
	const chunks = await relay([
		{ type: "response.refusal.delta", delta: "declined" },
		{ type: "response.completed" },
	]);
	expect(chunks[0].choices[0].delta.content).toBe("declined");
	expect(chunks[1].choices[0].finish_reason).toBe("stop");
});

it.each(["eof", "response.incomplete"])(
	"rejects %s after a tool call was received",
	async (end) => {
		const call = {
			type: "response.output_item.done",
			output_index: 0,
			item: { type: "function_call", name: "sandbox_exec", call_id: "call_1", arguments: "{}" },
		};
		const events = end === "eof" ? [call] : [call, { type: end }];
		await expect(relay(events)).rejects.toThrow("The Codex relay failed the request.");
	}
);
