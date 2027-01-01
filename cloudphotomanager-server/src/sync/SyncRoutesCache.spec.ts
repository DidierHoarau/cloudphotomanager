import { SqlDbUtilsQuerySQL } from "@devopsplaybook.io/common-utils";
import {
  routeSpecAddUser,
  routeSpecAuthHeaders,
  routeSpecCreateAccount,
  routeSpecCreateFile,
  routeSpecCreateFolder,
  routeSpecSetup,
  routeSpecTokenFor,
  RouteSpecContext,
} from "../specTestUtils/RouteSpecHarness";
import { UserPermission } from "../model/UserPermission";

jest.mock("@devopsplaybook.io/common-utils", () => {
  const actual = jest.requireActual("@devopsplaybook.io/common-utils");
  return {
    ...actual,
    SqlDbUtilsQuerySQL: jest.fn(actual.SqlDbUtilsQuerySQL),
  };
});

jest.mock("../analysis/AnalysisImages", () => ({
  AnalysisImagesGetLabels: jest.fn().mockResolvedValue([]),
  AnalysisImagesInit: jest.fn(),
  AnalysisImagesIsModelError: jest.fn(() => false),
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const WebSocketClient = require("ws");

const queryMock = SqlDbUtilsQuerySQL as unknown as jest.Mock;

function queriesMatching(fragment: string): any[] {
  return queryMock.mock.calls.filter(
    (call: any[]) =>
      typeof call[1] === "string" && call[1].includes(fragment),
  );
}

class WsClient {
  public ws: any;
  public messages: any[] = [];
  public opened: Promise<void>;
  public closeCode: Promise<number>;

  constructor(url: string, headers?: Record<string, string>) {
    this.ws = new WebSocketClient(url, { headers });
    this.closeCode = new Promise<number>((resolve) =>
      this.ws.on("close", (code: number) => resolve(code)),
    );
    this.ws.on("message", (data: any) => {
      this.messages.push(JSON.parse(data.toString()));
    });
    this.opened = new Promise<void>((resolve, reject) => {
      this.ws.once("open", () => resolve());
      this.ws.once("error", reject);
    });
  }

  async waitFor(
    description: string,
    predicate: (message: any) => boolean,
    timeoutMs = 5000,
  ): Promise<any> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const found = this.messages.find(predicate);
      if (found) {
        return found;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`Timed out waiting for: ${description}`);
  }

  close(): void {
    this.ws.close();
  }
}

describe("SyncRoutes viewer session cache", () => {
  let ctx: RouteSpecContext;
  let wsBaseUrl: string;
  let accountId: string;
  let folderP: any;
  let folderQ: any;
  let fileP: any;
  let fileQ: any;
  let admin: any;
  let adminToken: string;

  beforeAll(async () => {
    ctx = await routeSpecSetup();
    const account = await routeSpecCreateAccount(ctx, "acct-sync-cache");
    accountId = account.id;
    folderP = await routeSpecCreateFolder(ctx, accountId, "/cache-p");
    folderQ = await routeSpecCreateFolder(ctx, accountId, "/cache-q");
    fileP = await routeSpecCreateFile(ctx, accountId, folderP, "cache-p.jpg");
    fileQ = await routeSpecCreateFile(ctx, accountId, folderQ, "cache-q.jpg");
    admin = await routeSpecAddUser(ctx, {
      name: "cache-admin",
      password: "pw-cache-admin",
      isAdmin: true,
    });
    adminToken = await routeSpecTokenFor(ctx, admin);
    await ctx.folderData.FolderDataCacheCountsFlush();
    wsBaseUrl = (await ctx.fastify.listen({ port: 0, host: "127.0.0.1" })).replace(
      /^http/,
      "ws",
    );
  });

  afterAll(async () => {
    await ctx.fastify.close();
  });

  async function connect(token: string): Promise<WsClient> {
    const client = new WsClient(`${wsBaseUrl}/api/sync/ws`, {
      ...routeSpecAuthHeaders(token),
    });
    await client.opened;
    await client.waitFor("queue_update", (m) => m.type === "queue_update");
    await client.waitFor("failures_update", (m) => m.type === "failures_update");
    return client;
  }

  it("issues no session or permission queries on repeated broadcasts", async () => {
    const user = await routeSpecAddUser(ctx, {
      name: "cache-viewer",
      password: "pw-cache-viewer",
      grants: [{ folderId: folderP.id, scope: "ro" }],
    });
    const token = await routeSpecTokenFor(ctx, user);
    const client = await connect(token);
    try {
      queryMock.mockClear();
      for (let index = 0; index < 3; index++) {
        ctx.syncQueue.SyncQueueBroadcastOperationComplete(
          "fileFavorite",
          [fileP.id],
          1,
        );
      }
      await client.waitFor(
        "three operation_complete messages",
        () =>
          client.messages.filter(
            (m) =>
              m.type === "operation_complete" &&
              m.fileIds?.includes(fileP.id),
          ).length >= 3,
      );

      expect(
        queriesMatching("SELECT * FROM users WHERE id = ?"),
      ).toHaveLength(0);
      expect(
        queriesMatching("SELECT * FROM users_permissions WHERE userId=?"),
      ).toHaveLength(0);
      expect(
        queriesMatching(
          "SELECT id, accountId, folderpath FROM folders WHERE id IN",
        ),
      ).toHaveLength(0);
      expect(
        queriesMatching("SELECT * FROM folders WHERE id = ?"),
      ).not.toHaveLength(0);
    } finally {
      client.close();
      await client.closeCode;
    }
  });

  it("closes sockets on permission change and a fresh connection sees the new grants", async () => {
    const user = await routeSpecAddUser(ctx, {
      name: "cache-revoked",
      password: "pw-cache-revoked",
      grants: [{ folderId: folderP.id, scope: "ro" }],
    });
    const token = await routeSpecTokenFor(ctx, user);
    const client = await connect(token);
    ctx.syncQueue.SyncQueueBroadcastOperationComplete(
      "fileFavorite",
      [fileP.id],
      1,
    );
    await client.waitFor(
      "old-grant operation message",
      (m) =>
        m.type === "operation_complete" && m.fileIds?.includes(fileP.id),
    );

    const update = await ctx.fastify.inject({
      method: "PUT",
      url: `/api/users/${user.id}/permissions`,
      headers: routeSpecAuthHeaders(adminToken),
      payload: {
        info: {
          isAdmin: false,
          folders: [{ folderId: folderQ.id, scope: "ro" }],
        },
      },
    });
    expect(update.statusCode).toBe(201);
    expect(await client.closeCode).toBe(1008);

    // The revoked token is rejected on reconnect.
    const revoked = new WsClient(`${wsBaseUrl}/api/sync/ws`, {
      ...routeSpecAuthHeaders(token),
    });
    expect(await revoked.closeCode).toBe(1008);

    const refreshedUser = await ctx.userData.UserDataGet(ctx.span, user.id);
    const freshToken = await routeSpecTokenFor(ctx, refreshedUser);
    const reconnect = await connect(freshToken);
    try {
      ctx.syncQueue.SyncQueueBroadcastOperationComplete(
        "fileFavorite",
        [fileP.id],
        1,
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(
        reconnect.messages.some(
          (m) =>
            m.type === "operation_complete" &&
            m.fileIds?.includes(fileP.id),
        ),
      ).toBe(false);

      ctx.syncQueue.SyncQueueBroadcastOperationComplete(
        "fileFavorite",
        [fileQ.id],
        1,
      );
      await reconnect.waitFor(
        "new-grant operation message",
        (m) =>
          m.type === "operation_complete" && m.fileIds?.includes(fileQ.id),
      );
    } finally {
      reconnect.close();
      await reconnect.closeCode;
    }
  });

  it("drops stale permission snapshots after a folder cache refresh", async () => {
    const user = await routeSpecAddUser(ctx, {
      name: "cache-stale",
      password: "pw-cache-stale",
      grants: [{ folderId: folderP.id, scope: "ro" }],
    });
    const token = await routeSpecTokenFor(ctx, user);
    const client = await connect(token);
    try {
      ctx.syncQueue.SyncQueueBroadcastOperationComplete(
        "fileFavorite",
        [fileP.id],
        1,
      );
      await client.waitFor(
        "initial old-grant visibility",
        (m) =>
          m.type === "operation_complete" && m.fileIds?.includes(fileP.id),
      );

      // Change the stored grants without revoking the session, then let the
      // folder cache refresh callback invalidate the viewer session cache.
      const permission = new UserPermission();
      permission.userId = user.id;
      permission.info.isAdmin = false;
      permission.info.folders = [{ folderId: folderQ.id, scope: "ro" }];
      await ctx.userPermissionData.UserPermissionDataUpdateForUser(
        ctx.span,
        user.id,
        permission,
      );
      const extraFolder = new (await import("../model/Folder")).Folder(
        accountId,
        "/cache-extra",
      );
      extraFolder.idCloud = `${ctx.rootPath}/cache-extra`;
      extraFolder.dateSync = new Date();
      extraFolder.dateUpdated = new Date();
      await ctx.folderData.FolderDataAdd(ctx.span, extraFolder);
      await ctx.folderData.FolderDataCacheCountsFlush();

      ctx.syncQueue.SyncQueueBroadcastOperationComplete(
        "fileFavorite",
        [fileP.id],
        1,
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      const filePMessages = client.messages.filter(
        (m) =>
          m.type === "operation_complete" && m.fileIds?.includes(fileP.id),
      );
      expect(filePMessages).toHaveLength(1);

      ctx.syncQueue.SyncQueueBroadcastOperationComplete(
        "fileFavorite",
        [fileQ.id],
        1,
      );
      await client.waitFor(
        "refreshed grant visibility",
        (m) =>
          m.type === "operation_complete" && m.fileIds?.includes(fileQ.id),
      );
    } finally {
      client.close();
      await client.closeCode;
    }
  });
});
