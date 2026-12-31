import { adminTokenManager } from "$lib/server/adminToken";
import { getCoupledCookieHash } from "$lib/server/auth";
import { z } from "zod";

const validateTokenSchema = z.object({
	token: z.string(),
});

export const POST = async ({ request, locals, cookies }) => {
	const { success, data } = validateTokenSchema.safeParse(await request.json());

	if (!success) {
		return new Response(JSON.stringify({ error: "Invalid token" }), { status: 400 });
	}

	if (
		await adminTokenManager.checkToken(
			data.token,
			locals.sessionId,
			await getCoupledCookieHash(cookies)
		)
	) {
		return new Response(JSON.stringify({ valid: true }));
	}

	return new Response(JSON.stringify({ valid: false }));
};
