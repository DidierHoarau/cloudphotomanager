import { OTelRequestSpan } from "@devopsplaybook.io/otel-utils-fastify";
import { FastifyInstance, RequestGenericInterface } from "fastify";
import { AccountCapabilities } from "../model/AccountCapabilities";
import { AccountDefinition } from "../model/AccountDefinition";
import { OTelLogger } from "../OTelContext";
import { SchedulerStartAccountSync } from "../sync/Scheduler";
import { AuthGetUserSession, AuthIsAdmin } from "../users/Auth";
import {
  UserPermissionContextFolderIdsGet,
  UserPermissionContextGet,
} from "../users/UserPermissionCheck";
import {
  AccountDataAdd,
  AccountDataDelete,
  AccountDataGet,
  AccountDataList,
  AccountDataUpdate,
} from "./AccountData";
import { AccountFactoryGetAccountFromDefinition } from "./AccountFactory";

const logger = OTelLogger().createModuleLogger("AccountRoutes");

const CAPABILITIES_NONE: AccountCapabilities = {
  downloadFileOriginal: false,
  downloadPhotoThumbnail: false,
  downloadPhotoPreview: false,
  downloadVideoThumbnail: false,
  downloadVideoPreview: false,
};

type AccountDefinitionPublic = Omit<AccountDefinition, "infoPrivate">;

// Provider secrets must never leave the server, so create and update
// responses never include `infoPrivate`.
function AccountDefinitionToPublic(
  accountDefinition: AccountDefinition,
): AccountDefinitionPublic {
  const { id, name, rootpath, info } = accountDefinition;
  return { id, name, rootpath, info };
}

// Read shape for authenticated users. Non-admins get only what the gallery
// consumes (id, name, type, capabilities); the full definition (root path,
// provider info) is reserved for admins. `infoPrivate` is never included.
type AccountDefinitionRead = {
  id: string;
  name: string;
  type: string;
  capabilities: AccountCapabilities;
  rootpath?: string;
  info?: any;
};

function AccountDefinitionToRead(
  accountDefinition: AccountDefinition,
  capabilities: AccountCapabilities,
  includeFullDefinition: boolean,
): AccountDefinitionRead {
  const dto: AccountDefinitionRead = {
    id: accountDefinition.id,
    name: accountDefinition.name,
    type: accountDefinition.info?.type,
    capabilities,
  };
  if (includeFullDefinition) {
    dto.rootpath = accountDefinition.rootpath;
    dto.info = accountDefinition.info;
  }
  return dto;
}

// The web needs to know what an account can do (e.g. whether original files
// can be downloaded) without reading account internals. Unknown account
// types degrade to no capabilities rather than failing the listing.
async function AccountCapabilitiesForDefinition(
  span: any,
  accountDefinition: AccountDefinition,
): Promise<AccountCapabilities> {
  try {
    const account = await AccountFactoryGetAccountFromDefinition(
      accountDefinition,
    );
    return account.getCapabilities();
  } catch (err) {
    logger.error("Error Getting Account Capabilities", err, span);
    return CAPABILITIES_NONE;
  }
}

export class AccountRoutes {
  constructor(private readonly dataDir?: string) {}

  //
  public async getRoutes(fastify: FastifyInstance): Promise<void> {
    //
    fastify.get("/", async (req, res) => {
      const span = OTelRequestSpan(req);
      const userSession = await AuthGetUserSession(req);
      if (!userSession.isAuthenticated) {
        return res.status(403).send({ error: "Access Denied" });
      }
      const includeFullDefinition = AuthIsAdmin(userSession);
      const accounts = await AccountDataList(span);
      const accountsRead: AccountDefinitionRead[] = [];
      for (const account of accounts) {
        const capabilities = await AccountCapabilitiesForDefinition(
          span,
          account,
        );
        accountsRead.push(
          AccountDefinitionToRead(account, capabilities, includeFullDefinition),
        );
      }
      return res.status(200).send({ accounts: accountsRead });
    });

    interface GetAccount extends RequestGenericInterface {
      Params: {
        accountId: string;
      };
    }
    fastify.get<GetAccount>("/:accountId", async (req, res) => {
      const span = OTelRequestSpan(req);
      const userSession = await AuthGetUserSession(req);
      if (!userSession.isAuthenticated) {
        return res.status(403).send({ error: "Access Denied" });
      }
      let account: AccountDefinition;
      try {
        account = await AccountDataGet(span, req.params.accountId);
      } catch {
        return res.status(404).send({ error: "Account Not Found" });
      }
      // Metadata of an account the caller has no grant on is not disclosed:
      // only admins and users with a grant (any scope) may read it.
      if (!AuthIsAdmin(userSession)) {
        const permissionContext = await UserPermissionContextGet(
          span,
          userSession.userId,
        );
        const permittedFolderIds = await UserPermissionContextFolderIdsGet(
          span,
          permissionContext,
          req.params.accountId,
        );
        if (permittedFolderIds !== null && permittedFolderIds.length === 0) {
          return res.status(404).send({ error: "Account Not Found" });
        }
      }
      const capabilities = await AccountCapabilitiesForDefinition(
        span,
        account,
      );
      return res
        .status(200)
        .send(
          AccountDefinitionToRead(
            account,
            capabilities,
            AuthIsAdmin(userSession),
          ),
        );
    });

    interface PostAccountValidation extends RequestGenericInterface {
      Body: {
        name?: string;
        rootpath?: string;
        info: string;
        infoPrivate: any;
      };
    }
    fastify.post<PostAccountValidation>("/validation", async (req, res) => {
      const span = OTelRequestSpan(req);
      const userSession = await AuthGetUserSession(req);
      // The probe performs outbound network/filesystem flows configured by
      // the caller: admin only.
      if (!AuthIsAdmin(userSession)) {
        return res.status(403).send({ error: "Access Denied" });
      }
      const accountDefinition = new AccountDefinition();
      accountDefinition.name = req.body?.name || "validation";
      accountDefinition.rootpath = req.body?.rootpath;
      accountDefinition.info = req.body?.info;
      accountDefinition.infoPrivate = req.body?.infoPrivate;
      try {
        const account =
          await AccountFactoryGetAccountFromDefinition(accountDefinition);
        if (await account.validate(span)) {
          return res.status(200).send({});
        }
      } catch (err) {
        logger.error("Account validation error", err, span);
      }
      return res.status(400).send({ error: "Account Validation Failed" });
    });

    interface PostAccount extends RequestGenericInterface {
      Body: {
        name: string;
        rootpath: string;
        info: string;
        infoPrivate: any;
      };
    }
    fastify.post<PostAccount>("/", async (req, res) => {
      const span = OTelRequestSpan(req);
      const userSession = await AuthGetUserSession(req);
      if (!AuthIsAdmin(userSession)) {
        return res.status(403).send({ error: "Access Denied" });
      }
      const name = req.body?.name;
      if (typeof name !== "string" || name.trim().length === 0) {
        return res.status(400).send({ error: "Missing Paramter: Name" });
      }
      const accountDefinition = new AccountDefinition();
      accountDefinition.name = name;
      accountDefinition.rootpath = req.body.rootpath;
      accountDefinition.info = req.body.info;
      accountDefinition.infoPrivate = req.body.infoPrivate;
      const account =
        await AccountFactoryGetAccountFromDefinition(accountDefinition);
      if (!(await account.validate(span))) {
        return res.status(400).send({ error: "Account Validation Failed" });
      }
      await AccountDataAdd(span, account.getAccountDefinition());
      SchedulerStartAccountSync(span, account.getAccountDefinition()).catch(
        (err) => {
          logger.error("Error Synchronizing Account", err, span);
        }
      );
      return res
        .status(201)
        .send(AccountDefinitionToPublic(account.getAccountDefinition()));
    });

    interface PutAccount extends RequestGenericInterface {
      Params: {
        accountId: string;
      };
      Body: {
        name: string;
        rootpath: string;
        info: string;
        infoPrivate: any;
      };
    }
    fastify.put<PutAccount>("/:accountId", async (req, res) => {
      const span = OTelRequestSpan(req);
      const userSession = await AuthGetUserSession(req);
      if (!AuthIsAdmin(userSession)) {
        return res.status(403).send({ error: "Access Denied" });
      }
      const name = req.body?.name;
      if (typeof name !== "string" || name.trim().length === 0) {
        return res.status(400).send({ error: "Missing Paramter: Name" });
      }

      const accountDefinition = await AccountDataGet(
        span,
        req.params.accountId,
      ).catch(() => null);
      if (!accountDefinition) {
        return res.status(404).send({ error: "Account Not Found" });
      }
      accountDefinition.name = name;
      accountDefinition.rootpath = req.body.rootpath;
      accountDefinition.info = req.body.info;
      accountDefinition.infoPrivate = req.body.infoPrivate;
      const account =
        await AccountFactoryGetAccountFromDefinition(accountDefinition);
      if (!(await account.validate(span))) {
        return res.status(400).send({ error: "Account Validation Failed" });
      }
      await AccountDataUpdate(span, accountDefinition);
      SchedulerStartAccountSync(span, accountDefinition).catch((err) => {
        logger.error("Error Synchronizing Account", err, span);
      });
      return res.status(200).send(AccountDefinitionToPublic(accountDefinition));
    });

    interface DeleteAccount extends RequestGenericInterface {
      Params: {
        accountId: string;
      };
    }
    fastify.delete<DeleteAccount>("/:accountId", async (req, res) => {
      const span = OTelRequestSpan(req);
      const userSession = await AuthGetUserSession(req);
      if (!AuthIsAdmin(userSession)) {
        return res.status(403).send({ error: "Access Denied" });
      }
      const account = await AccountDataGet(
        span,
        req.params.accountId,
      ).catch(() => null);
      if (!account) {
        return res.status(404).send({ error: "Account Not Found" });
      }
      await AccountDataDelete(span, account.id, this.dataDir);
      return res.status(202).send({});
    });

    fastify.get("/onedrive/info", async (req, res) => {
      const userSession = await AuthGetUserSession(req);
      if (!AuthIsAdmin(userSession)) {
        return res.status(403).send({ error: "Access Denied" });
      }
      if (
        !process.env.ONEDRIVE_CLIENT_ID ||
        !process.env.ONEDRIVE_CLIENT_SECRET ||
        !process.env.ONEDRIVE_CALLBACK_SIGNIN
      ) {
        return res
          .status(500)
          .send({ error: "OneDrive Client Not Configured" });
      }
      return res.status(200).send({
        ONEDRIVE_CLIENT_ID: process.env.ONEDRIVE_CLIENT_ID,
        ONEDRIVE_CALLBACK_SIGNIN: process.env.ONEDRIVE_CALLBACK_SIGNIN,
      });
    });
  }
}
