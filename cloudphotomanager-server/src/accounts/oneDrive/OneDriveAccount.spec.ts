import { Span } from "@opentelemetry/sdk-trace";
import axios from "axios";
import { AccountDefinition } from "../../model/AccountDefinition";
import { File } from "../../model/File";
import { AccountDataUpdateTokens } from "../AccountData";
import { OneDriveAccount } from "./OneDriveAccount";

jest.mock("axios", () => {
  const actual = jest.requireActual("axios");
  const axiosMock: any = Object.assign(jest.fn(), {
    isAxiosError: actual.isAxiosError,
    get: jest.fn(),
    post: jest.fn(),
  });
  return { __esModule: true, default: axiosMock };
});

jest.mock("../AccountData", () => ({
  AccountDataUpdateTokens: jest.fn(),
}));

jest.mock("../../OTelContext", () => ({
  OTelLogger: () => ({
    createModuleLogger: () => ({
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }),
  }),
  OTelTracer: () => ({
    startSpan: () => mockSpan,
  }),
}));

const mockSpan = { end: jest.fn() } as unknown as Span;
const mockedAxiosPost = axios.post as unknown as jest.Mock;
const mockedAxiosGet = axios.get as unknown as jest.Mock;
const mockedPersist = AccountDataUpdateTokens as unknown as jest.Mock;

function accountDefinition(refreshToken = "old-refresh-token"): AccountDefinition {
  const definition = new AccountDefinition();
  definition.id = "account-1";
  definition.name = "OneDrive";
  definition.info = { type: "oneDrive" };
  definition.infoPrivate = { refreshToken };
  return definition;
}

function tokenResponse(overrides: Record<string, any> = {}): any {
  return {
    data: {
      access_token: "new-access-token",
      refresh_token: "rotated-refresh-token",
      expires_in: "3600",
      ...overrides,
    },
  };
}

describe("OneDriveAccount token refresh", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    mockedPersist.mockResolvedValue(undefined);
  });

  it("persists the rotated refresh token returned by Microsoft", async () => {
    const definition = accountDefinition();
    const account = new OneDriveAccount(definition);
    mockedAxiosPost.mockResolvedValue(tokenResponse());

    const token = await account.getToken(mockSpan);

    expect(token).toBe("new-access-token");
    expect(definition.infoPrivate.refreshToken).toBe("rotated-refresh-token");
    expect(mockedPersist).toHaveBeenCalledWith(
      mockSpan,
      "account-1",
      definition.infoPrivate,
    );
  });

  it("sends the stored refresh token to the token endpoint", async () => {
    const account = new OneDriveAccount(accountDefinition("stored-token"));
    mockedAxiosPost.mockResolvedValue(tokenResponse());

    await account.getToken(mockSpan);

    const body = mockedAxiosPost.mock.calls[0][1] as URLSearchParams;
    expect(body.get("grant_type")).toBe("refresh_token");
    expect(body.get("refresh_token")).toBe("stored-token");
    expect(mockedAxiosPost.mock.calls[0][2]).toEqual({ timeout: 30000 });
  });

  it("reuses the access token while it is valid", async () => {
    const account = new OneDriveAccount(accountDefinition());
    mockedAxiosPost.mockResolvedValue(tokenResponse());

    await account.getToken(mockSpan);
    await account.getToken(mockSpan);

    expect(mockedAxiosPost).toHaveBeenCalledTimes(1);
  });

  it("shares one refresh between concurrent callers", async () => {
    const account = new OneDriveAccount(accountDefinition());
    let resolvePost: (value: any) => void = () => {};
    mockedAxiosPost.mockReturnValue(
      new Promise((resolve) => {
        resolvePost = resolve;
      }),
    );

    const first = account.getToken(mockSpan);
    const second = account.getToken(mockSpan);
    resolvePost(tokenResponse());

    await expect(Promise.all([first, second])).resolves.toEqual([
      "new-access-token",
      "new-access-token",
    ]);
    expect(mockedAxiosPost).toHaveBeenCalledTimes(1);
  });

  it("keeps working when persisting the token fails", async () => {
    const account = new OneDriveAccount(accountDefinition());
    mockedAxiosPost.mockResolvedValue(tokenResponse());
    mockedPersist.mockRejectedValue(new Error("database is locked"));

    await expect(account.getToken(mockSpan)).resolves.toBe("new-access-token");
  });

  it("reports an actionable error when Microsoft rejects the refresh token", async () => {
    const account = new OneDriveAccount(accountDefinition());
    mockedAxiosPost.mockRejectedValue(
      Object.assign(new Error("Request failed with status code 400"), {
        isAxiosError: true,
        response: {
          status: 400,
          data: {
            error: "invalid_grant",
            error_description: "AADSTS70000: The refresh token is not valid",
          },
        },
      }),
    );

    await expect(account.getToken(mockSpan)).rejects.toThrow(
      /OneDrive authorization failed.*reconnect the account.*invalid_grant/,
    );
  });

  it("fails clearly when the account has no refresh token", async () => {
    const definition = accountDefinition("");
    const account = new OneDriveAccount(definition);

    await expect(account.getToken(mockSpan)).rejects.toThrow(
      /missing refresh token/,
    );
    expect(mockedAxiosPost).not.toHaveBeenCalled();
  });

  it("bounds validate token-endpoint requests with a 30 s timeout", async () => {
    const account = new OneDriveAccount(accountDefinition());
    mockedAxiosPost.mockResolvedValue(tokenResponse());

    await account.validate(mockSpan);

    expect(mockedAxiosPost).toHaveBeenCalled();
    expect(mockedAxiosPost.mock.calls[0][2]).toEqual({ timeout: 30000 });
  });

  it("updates file metadata with timeout and forwarded signal", async () => {
    const account = new OneDriveAccount(accountDefinition());
    const controller = new AbortController();
    const file = new File("account-1", "folder-1", "photo.jpg");
    file.idCloud = "item-123";
    mockedAxiosPost.mockResolvedValue(tokenResponse());
    mockedAxiosGet.mockResolvedValueOnce({
      data: {
        photo: { takenDateTime: "2024-01-02T03:04:05Z" },
        image: { width: 100 },
        lastModifiedDateTime: "2024-01-03T00:00:00Z",
        file: { hashes: { sha256Hash: "hash-abc" } },
      },
    });

    await account.updateFileMetadata(mockSpan, file, controller.signal);

    expect(file.hash).toBe("hash-abc");
    expect(file.metadata).toEqual({
      photo: { takenDateTime: "2024-01-02T03:04:05Z" },
      image: { width: 100 },
    });
    const [url, config] = mockedAxiosGet.mock.calls[0];
    expect(url).toBe(
      "https://graph.microsoft.com/v1.0/me/drive/items/item-123",
    );
    expect(config.headers.Authorization).toBe("Bearer new-access-token");
    expect(config.timeout).toBe(30000);
    expect(config.signal).toBe(controller.signal);
    expect(mockSpan.end).toHaveBeenCalled();
  });

  it("ends the metadata span when the request fails", async () => {
    const account = new OneDriveAccount(accountDefinition());
    const file = new File("account-1", "folder-1", "photo.jpg");
    file.idCloud = "item-123";
    mockedAxiosPost.mockResolvedValue(tokenResponse());
    mockedAxiosGet.mockRejectedValueOnce(
      Object.assign(new Error("boom"), { response: { status: 400 } }),
    );

    await expect(account.updateFileMetadata(mockSpan, file)).rejects.toThrow(
      "boom",
    );
    expect(mockSpan.end).toHaveBeenCalled();
  });
});