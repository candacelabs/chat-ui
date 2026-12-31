import { deleteConversations } from "$lib/server/generation/deleteConversations";
import { authCondition } from "$lib/server/auth";
import { collections } from "$lib/server/database";
import { validModelIdSchema } from "$lib/server/models";
import { applyConversationSettings } from "$lib/server/conversationSettings";
import { ObjectId } from "mongodb";
import { error } from "@sveltejs/kit";
import { z } from "zod";
export { generateConversationResponse as POST } from "$lib/server/generation/conversationRequest";

export async function DELETE({ locals, params }) {
	const convId = new ObjectId(params.id);

	const conv = await collections.conversations.findOne({
		_id: convId,
		...authCondition(locals),
	});

	if (!conv) {
		error(404, "Conversation not found");
	}

	await deleteConversations([conv._id]);

	return new Response();
}

export async function PATCH({ request, locals, params }) {
	const values = z
		.object({
			title: z.string().trim().min(1).max(100).optional(),
			model: validModelIdSchema.optional(),
		})
		.parse(await request.json());

	const convId = new ObjectId(params.id);

	const conv = await collections.conversations.findOne({
		_id: convId,
		...authCondition(locals),
	});

	if (!conv) {
		error(404, "Conversation not found");
	}

	await applyConversationSettings({ _id: convId }, values);

	return new Response();
}
