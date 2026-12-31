import { config } from "$lib/server/config";
import type { Session } from "$lib/types/Session";
import { logger } from "./logger";
import { v4 } from "uuid";
import { createHash } from "node:crypto";
import { addWeeks } from "date-fns";
import { collections } from "./database";

class AdminTokenManager {
	private token = v4();
	private readonly instanceId = v4();

	public get enabled() {
		// if open id is configured, disable the feature
		return config.ADMIN_CLI_LOGIN === "true";
	}
	private get tokenHash() {
		return createHash("sha256")
			.update(config.ADMIN_TOKEN || this.instanceId)
			.digest("hex");
	}

	public isAdmin(session: Session | null) {
		if (!this.enabled || !session?.admin || session.expiresAt <= new Date()) return false;
		// A configured token can survive a restart. Rotating it invalidates old grants.
		return session.adminTokenHash === this.tokenHash;
	}

	public async checkToken(
		token: string,
		sessionId: Session["sessionId"],
		coupledCookieHash?: string
	) {
		if (!this.enabled || !sessionId || token !== (config.ADMIN_TOKEN || this.token)) return false;
		this.token = v4();
		const now = new Date();
		await collections.sessions.updateOne(
			{ sessionId },
			{
				$setOnInsert: { createdAt: now, ...(coupledCookieHash ? { coupledCookieHash } : {}) },
				$set: {
					admin: true,
					adminTokenHash: this.tokenHash,
					updatedAt: now,
					expiresAt: addWeeks(now, 2),
				},
			},
			{ upsert: true }
		);
		logger.info("[ADMIN] Token validated");
		return true;
	}

	public displayToken() {
		// if admin token is set, don't display it
		if (!this.enabled || config.ADMIN_TOKEN) return;

		let port = process.env.PORT
			? parseInt(process.env.PORT)
			: process.argv.includes("--port")
				? parseInt(process.argv[process.argv.indexOf("--port") + 1])
				: undefined;

		if (!port) {
			const mode = process.argv.find((arg) => arg === "preview" || arg === "dev");
			if (mode === "preview") {
				port = 4173;
			} else if (mode === "dev") {
				port = 5173;
			} else {
				port = 3000;
			}
		}

		const url = (config.PUBLIC_ORIGIN || `http://localhost:${port}`) + "?token=";
		logger.info(`[ADMIN] You can login with ${url + this.token}`);
	}
}

export const adminTokenManager = new AdminTokenManager();
