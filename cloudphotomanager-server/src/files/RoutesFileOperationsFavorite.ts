import { FastifyInstance, RequestGenericInterface } from "fastify";
import { FileDataGet, FileDataUpdateFavorite } from "./FileData";
import { AuthGetUserSession, AuthIsAdmin } from "../users/Auth";
import { OTelRequestSpan } from "@devopsplaybook.io/otel-utils-fastify";
import { BatchFileIdListValidate } from "./BatchValidation";

export class RoutesFileOperationsFavorite {
  //
  public async getRoutes(fastify: FastifyInstance): Promise<void> {
    //
    interface PostFilesRequest extends RequestGenericInterface {
      Params: {
        accountId: string;
      };
      Body: {
        fileIdList: string[];
        favorite: boolean;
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
      if (typeof req.body?.favorite !== "boolean") {
        return res.status(400).send({ error: "Missing parameter: favorite" });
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

      for (const fileId of fileIdList) {
        await FileDataUpdateFavorite(span, fileId, req.body.favorite);
      }

      return res.status(200).send({});
    });
  }
}
