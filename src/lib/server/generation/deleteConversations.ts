import type { ObjectId } from "mongodb";
import { collections } from "$lib/server/database";
import { deleteStoredFilesOf } from "$lib/server/files/toolImages";
import { deleteMlFilesOf } from "$lib/server/mlFiles/store";
import { deleteMlRegistry } from "$lib/server/mlRegistry/store";
import { deleteMlReviewsOf } from "$lib/server/mlReviews/store";
import { stopCompute } from "$lib/server/mlCompute";
import { cancelAllQueuedInputs } from "$lib/server/queuedInputs/store";
import { abortRunningTurn } from "./stopConversation";

/** Callers supply only conversation IDs they have already authorized. */
export async function deleteConversations(ids: ObjectId[]) {
	if (!ids.length) return 0;
	const filter = { _id: { $in: ids } };
	const local = { ...filter, mlCompute: { $exists: true } };
	const computeIds = await collections.conversations.distinct("_id", local);
	if (computeIds.length) {
		// Block late tool calls before waiting for launches. Retain the row until
		// Docker succeeds so a failed deletion can be retried by the owner.
		await collections.conversations.updateMany(local, { $set: { "mlCompute.deleting": true } });
		for (const id of computeIds) {
			await cancelAllQueuedInputs(id);
			await abortRunningTurn(id);
		}
		await stopCompute(computeIds);
	}
	const { deletedCount } = await collections.conversations.deleteMany(filter);
	await deleteMlRegistry(ids);
	await deleteMlReviewsOf(ids);
	await deleteMlFilesOf(ids);
	await deleteStoredFilesOf(ids);
	return deletedCount;
}
