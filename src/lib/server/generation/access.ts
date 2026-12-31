import { error } from "@sveltejs/kit";
import type { Conversation } from "$lib/types/Conversation";
import { config } from "$lib/server/config";
import { isCodexRelay } from "$lib/server/endpoints/openai/codexStream";
import { localCompute } from "$lib/server/mlCompute";

// Queued turns and resumed tools can enter generation without an HTTP request.
export function assertGenerationAccess(conv: Conversation, locals?: App.Locals) {
	if (isCodexRelay(config.OPENAI_BASE_URL) && !locals?.isAdmin) {
		error(403, "This relay requires the operator session.");
	}
	if (
		conv.mlCompute &&
		(conv.mlCompute.deleting ||
			!conv.mlCompute.dockerRuntime ||
			conv.mlCompute.dockerRuntime !== localCompute(locals)?.dockerRuntime)
	) {
		error(403, "Local compute unavailable");
	}
}
