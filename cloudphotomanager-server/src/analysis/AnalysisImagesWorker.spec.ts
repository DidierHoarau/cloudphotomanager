import {
  AnalysisImagesEngineClassify,
  AnalysisImagesEngineEnsurePipeline,
} from "./AnalysisImagesEngine";
import { AnalysisImagesWorkerHandleMessage } from "./AnalysisImagesWorker";

jest.mock("./AnalysisImagesEngine", () => ({
  AnalysisImagesEngineInit: jest.fn(),
  AnalysisImagesEngineEnsurePipeline: jest.fn(),
  AnalysisImagesEngineClassify: jest.fn(),
}));

const mockedEnsure = AnalysisImagesEngineEnsurePipeline as jest.Mock;
const mockedClassify = AnalysisImagesEngineClassify as jest.Mock;

describe("AnalysisImagesWorkerHandleMessage", () => {
  beforeEach(() => {
    mockedEnsure.mockReset();
    mockedClassify.mockReset();
  });

  it("returns the labels from a successful classification", async () => {
    mockedEnsure.mockResolvedValue(undefined);
    mockedClassify.mockResolvedValue([{ label: "dog", score: 0.9 }]);

    const response = await AnalysisImagesWorkerHandleMessage({
      type: "classify",
      id: 7,
      imagePath: "/tmp/photo.jpg",
    });

    expect(response).toEqual({
      type: "result",
      id: 7,
      labels: [{ label: "dog", score: 0.9 }],
    });
  });

  it("flags a pipeline/model acquisition failure as modelError", async () => {
    mockedEnsure.mockRejectedValue(new Error("model unavailable"));

    const response = await AnalysisImagesWorkerHandleMessage({
      type: "classify",
      id: 1,
      imagePath: "/tmp/photo.jpg",
    });

    expect(response).toEqual({
      type: "error",
      id: 1,
      message: "model unavailable",
      modelError: true,
    });
    expect(mockedClassify).not.toHaveBeenCalled();
  });

  it("flags a per-image inference failure as a generic error", async () => {
    mockedEnsure.mockResolvedValue(undefined);
    mockedClassify.mockRejectedValue(new Error("bad image"));

    const response = await AnalysisImagesWorkerHandleMessage({
      type: "classify",
      id: 2,
      imagePath: "/tmp/photo.jpg",
    });

    expect(response).toEqual({
      type: "error",
      id: 2,
      message: "bad image",
      modelError: false,
    });
  });
});
