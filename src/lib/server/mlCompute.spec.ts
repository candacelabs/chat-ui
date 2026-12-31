import { afterEach, expect, it, vi } from "vitest";
import { env } from "$env/dynamic/private";
import { localCompute } from "./mlCompute";

vi.mock("$lib/utils/mlAssistantFlag", () => ({ ML_ASSISTANT_MODE: true }));

const original = env.ML_ASSISTANT_DOCKER_RUNTIME;
afterEach(() => {
	env.ML_ASSISTANT_DOCKER_RUNTIME = original;
});

it.each(["runc", "runsc"])("only offers %s to admins when configured", (runtime) => {
	env.ML_ASSISTANT_DOCKER_RUNTIME = runtime;
	expect(localCompute({ isAdmin: true })).toEqual({ dockerRuntime: runtime });
	expect(localCompute({ isAdmin: false })).toBeUndefined();
});

it("keeps the default Hub behavior when unset and rejects unrecognized runtimes", () => {
	env.ML_ASSISTANT_DOCKER_RUNTIME = "";
	expect(localCompute({ isAdmin: true })).toBeUndefined();
	env.ML_ASSISTANT_DOCKER_RUNTIME = "other";
	expect(() => localCompute({ isAdmin: true })).toThrow("ML_ASSISTANT_DOCKER_RUNTIME");
});
