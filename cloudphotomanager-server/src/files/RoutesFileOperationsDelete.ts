import { FastifyInstance, RequestGenericInterface } from "fastify";
import { FileDataGet, FileDataTrash } from "./FileData";
import { SyncQueueBroadcastOperationComplete } from "../sync/SyncQueue";
import { AuthGetUserSession, AuthIsAdmin } from "../users/Auth";
import { OTelRequestSpan } from "@devopsplaybook.io/otel-utils-fastify";
import { BatchFileIdListValidate } from "./BatchValidation";

export class RoutesFileOperationsDelete {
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
    // Moves the files to the Trash (soft delete): the rows stay in the
    // database and the files stay in the cloud storage until the retention
    // purge enqueues the actual cloud fileDelete operations.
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

      for (const fileId of fileIdList) {
        const file = await FileDataGet(span, fileId);
        if (!file) {
          return res.status(404).send({ error: "File not found" });
        }
        if (file.accountId !== req.params.accountId) {
          return res.status(403).send({ error: "Access Denied" });
        }
      }

      let trashedCount = 0;
      const trashedFileIds: string[] = [];
      for (const fileId of fileIdList) {
        const rowsAffected = await FileDataTrash(
          span,
          fileId,
          req.params.accountId,
        );
        if (rowsAffected > 0) {
          trashedCount += rowsAffected;
          trashedFileIds.push(fileId);
        }
      }
      SyncQueueBroadcastOperationComplete("fileTrash", trashedFileIds);

      return res.status(200).send({ trashed: trashedCount });
    });
  }
}
