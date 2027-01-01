import { CorsPolicyOriginsParse } from "./CorsPolicy";

describe("CorsPolicyOriginsParse", () => {
  it.each([undefined, null, 42, {}, "", "*", " * "])(
    "returns no origins for an unset, empty or wildcard value (%p)",
    (value) => {
      expect(CorsPolicyOriginsParse(value)).toEqual([]);
    },
  );

  it("parses a comma-separated list and trims entries", () => {
    expect(
      CorsPolicyOriginsParse("https://a.example,  https://b.example:8443  "),
    ).toEqual(["https://a.example", "https://b.example:8443"]);
  });

  it("drops empty entries and any wildcard entry", () => {
    expect(
      CorsPolicyOriginsParse(
        " https://a.example , , * , https://b.example , * , ",
      ),
    ).toEqual(["https://a.example", "https://b.example"]);
  });
});
