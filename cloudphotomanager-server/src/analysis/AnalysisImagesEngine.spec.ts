import { pipeline } from "@huggingface/transformers";
import {
  AnalysisImagesEngineClassify,
  AnalysisImagesEngineDispose,
  AnalysisImagesEngineEnsurePipeline,
  AnalysisImagesEngineInit,
} from "./AnalysisImagesEngine";

jest.mock("@huggingface/transformers", () => ({
  pipeline: jest.fn(),
  env: {},
}));
const mockedPipeline = pipeline as jest.Mock;

const CONFIG = {
  model: "Xenova/efficientnet-b0",
  modelPath: "",
  cacheDir: "/tmp/models",
  hfEndpoint: "",
};

describe("AnalysisImagesEngine", () => {
  beforeEach(async () => {
    await AnalysisImagesEngineDispose();
    mockedPipeline.mockReset();
  });

  afterEach(async () => {
    await AnalysisImagesEngineDispose();
  });

  it("loads the configured model once even for concurrent callers", async () => {
    const fakePipe = jest.fn();
    mockedPipeline.mockResolvedValue(fakePipe);
    AnalysisImagesEngineInit(CONFIG);

    await Promise.all([
      AnalysisImagesEngineEnsurePipeline(),
      AnalysisImagesEngineEnsurePipeline(),
    ]);

    expect(mockedPipeline).toHaveBeenCalledTimes(1);
    expect(mockedPipeline).toHaveBeenCalledWith(
      "image-classification",
      "Xenova/efficientnet-b0",
    );
  });

  it("asks for the top 5 labels and copies out only label and score", async () => {
    const fakePipe = jest.fn().mockResolvedValue([
      { label: "a", score: 0.9 },
      { label: "b", score: 0.8 },
      { label: "c", score: 0.7 },
      { label: "d", score: 0.6 },
      { label: "e", score: 0.5 },
      { label: "f", score: 0.4 },
    ]);
    mockedPipeline.mockResolvedValue(fakePipe);
    AnalysisImagesEngineInit(CONFIG);

    await AnalysisImagesEngineEnsurePipeline();
    const labels = await AnalysisImagesEngineClassify("/tmp/photo.jpg");

    expect(fakePipe).toHaveBeenCalledWith("/tmp/photo.jpg", { top_k: 5 });
    expect(labels).toEqual([
      { label: "a", score: 0.9 },
      { label: "b", score: 0.8 },
      { label: "c", score: 0.7 },
      { label: "d", score: 0.6 },
      { label: "e", score: 0.5 },
    ]);
  });

  it("rejects with a clear message when the model cannot be loaded", async () => {
    mockedPipeline.mockRejectedValue(new Error("download failed"));
    AnalysisImagesEngineInit(CONFIG);

    await expect(AnalysisImagesEngineEnsurePipeline()).rejects.toThrow(
      /could not be loaded/,
    );
  });
});
