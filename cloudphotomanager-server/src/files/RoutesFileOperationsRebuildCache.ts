import { OTelRequestSpan } from "@devopsplaybook.io/otel-utils-fastify";
import { FastifyInstance, RequestGenericInterface } from "fastify";
import { SyncQueueQueueItem } from "../sync/SyncQueue";
import { SyncQueueItemPriority } from "../model/SyncQueueItemPriority";
import { AuthGetUserSession, AuthIsAdmin } from "../users/Auth";
import { FileDataGet } from "./FileData";
import { BatchFileIdListValidate } from "./BatchValidation";

export class RoutesFileOperationsRebuildCache {
  //
  public async getRoutes(fastify: FastifyInstance): Promise<void> {
    //
    interface PostFilesRequest extends RequestGenericInterface {
      Params: {
        accountId: string;
      };
      Body: {
        fileIdList: string[];
      };
    }
    fastify.post<PostFilesRequest>("/", async (req, res) => {
      const span = OTelRequestSpan(req);
      const userSession = await AuthGetUserSession(req);
      if (!AuthIsAdmin(userSession)) {
        return res.status(403).send({ error: "Access Denied" });
      }

      const validation = BatchFileIdListValidate(req.body?.fileIdList);
      if ("error" in validation) {
        return res.status(400).send({ error: validation.error });
      }
      const fileIdList = validation.fileIdList;

      const accountId = req.params.accountId;
      // Validate every id before enqueuing anything, like the sibling batch
      // operations: an unknown id is a 404, an id from another account a 403.
      for (const fileId of fileIdList) {
        const file = await FileDataGet(span, fileId);
        if (!file) {
          return res.status(404).send({ error: "File not found" });
        }
        if (file.accountId !== accountId) {
          return res.status(403).send({ error: "Access Denied" });
        }
      }

      for (const fileId of fileIdList) {
        SyncQueueQueueItem(
          accountId,
          `fileCacheRebuild:${accountId}:${fileId}`,
          { fileId },
          "fileCacheRebuild",
          SyncQueueItemPriority.INTERACTIVE,
          [fileId],
        );
      }

      return res.status(202).send({});
    });
  }
}
