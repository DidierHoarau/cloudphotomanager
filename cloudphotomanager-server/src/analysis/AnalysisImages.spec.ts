import { StandardTracer } from "@devopsplaybook.io/otel-utils";
import { Config } from "../Config";
import { OTelSetTracer } from "../OTelContext";
import {
  AnalysisImagesGetLabels,
  AnalysisImagesInit,
  AnalysisImagesIsModelError,
  AnalysisImagesModelError,
} from "./AnalysisImages";
import { AnalysisImagesWorkerClient } from "./AnalysisImagesWorkerClient";

jest.mock("./AnalysisImagesWorkerClient", () => ({
  AnalysisImagesWorkerClient: jest.fn(),
}));

const MockedClient = AnalysisImagesWorkerClient as unknown as jest.Mock;
const mockConfigure = jest.fn();
const mockClassify = jest.fn();
const mockDispose = jest.fn();

function buildConfig(fields: {
  IMAGE_CLASSIFICATION_ENABLED: boolean;
  IMAGE_CLASSIFICATION_MODEL?: string;
}): Config {
  return {
    IMAGE_CLASSIFICATION_ENABLED: fields.IMAGE_CLASSIFICATION_ENABLED,
    IMAGE_CLASSIFICATION_MODEL:
      fields.IMAGE_CLASSIFICATION_MODEL ?? "Xenova/efficientnet-b0",
    VERSION: "0.0.0",
  } as unknown as Config;
}

describe("AnalysisImages", () => {
  beforeAll(() => {
    OTelSetTracer(
      new StandardTracer({
        SERVICE_ID: "cloudphotomanager-server-test",
        VERSION: "0.0.0",
      }),
    );
  });

  beforeEach(() => {
    MockedClient.mockReset();
    mockConfigure.mockReset();
    mockClassify.mockReset();
    mockDispose.mockReset().mockResolvedValue(undefined);
    MockedClient.mockImplementation(() => ({
      configure: mockConfigure,
      classify: mockClassify,
      dispose: mockDispose,
    }));
  });

  it("returns no labels and never calls the client when classification is disabled", async () => {
    await AnalysisImagesInit(
      undefined as any,
      buildConfig({ IMAGE_CLASSIFICATION_ENABLED: false }),
    );

    const labels = await AnalysisImagesGetLabels(
      undefined as any,
      "/tmp/photo.jpg",
    );

    expect(labels).toEqual([]);
    expect(mockClassify).not.toHaveBeenCalled();
  });

  it("configures the worker client and delegates classification when enabled", async () => {
    mockClassify.mockResolvedValue([{ label: "dog", score: 0.9 }]);
    await AnalysisImagesInit(
      undefined as any,
      buildConfig({
        IMAGE_CLASSIFICATION_ENABLED: true,
        IMAGE_CLASSIFICATION_MODEL: "Xenova/efficientnet-b0",
      }),
    );

    const labels = await AnalysisImagesGetLabels(
      undefined as any,
      "/tmp/photo.jpg",
    );

    expect(mockConfigure).toHaveBeenCalledWith(
      expect.objectContaining({ model: "Xenova/efficientnet-b0" }),
    );
    expect(mockClassify).toHaveBeenCalledWith("/tmp/photo.jpg");
    expect(labels).toEqual([{ label: "dog", score: 0.9 }]);
  });

  it("propagates a model error from the worker client", async () => {
    const modelError = new AnalysisImagesModelError("model unavailable");
    mockClassify.mockRejectedValue(modelError);
    await AnalysisImagesInit(
      undefined as any,
      buildConfig({ IMAGE_CLASSIFICATION_ENABLED: true }),
    );

    let caught: unknown;
    try {
      await AnalysisImagesGetLabels(undefined as any, "/tmp/photo.jpg");
    } catch (err) {
      caught = err;
    }

    expect(caught).toBe(modelError);
    expect(AnalysisImagesIsModelError(caught)).toBe(true);
  });

  it("disposes the previous client on re-init", async () => {
    await AnalysisImagesInit(
      undefined as any,
      buildConfig({ IMAGE_CLASSIFICATION_ENABLED: true }),
    );
    mockDispose.mockClear();
    await AnalysisImagesInit(
      undefined as any,
      buildConfig({ IMAGE_CLASSIFICATION_ENABLED: true }),
    );

    expect(mockDispose).toHaveBeenCalledTimes(1);
  });
});
