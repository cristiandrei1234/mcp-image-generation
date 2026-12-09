import { describe, expect, it } from "vitest";
import { buildGenerateContentArgs, NB3_MODEL_ID, validateCombination } from "../../../src/services/gemini-image.js";

const base = {
  prompt: "a cat",
  aspectRatio: "16:9" as const,
  resolution: "2K" as const,
  numImages: 1,
};

describe("buildGenerateContentArgs", () => {
  it("auto uses Nano Banana 3 and IMAGE modality", () => {
    const args = buildGenerateContentArgs(base);
    expect(args.model).toBe(NB3_MODEL_ID);
    expect(args.config.responseModalities).toEqual(["IMAGE"]);
  });

  it("maps aspectRatio and resolution into imageConfig", () => {
    const args = buildGenerateContentArgs(base);
    expect(args.config.imageConfig.aspectRatio).toBe("16:9");
    expect(args.config.imageConfig.imageSize).toBe("2K");
  });

  it("omits seed/thinkingConfig/personGeneration when absent", () => {
    const args = buildGenerateContentArgs(base);
    expect(args.config.seed).toBeUndefined();
    expect(args.config.thinkingConfig).toBeUndefined();
    expect(args.config.imageConfig.personGeneration).toBeUndefined();
  });

  it("includes seed when provided", () => {
    const args = buildGenerateContentArgs({ ...base, seed: 7 });
    expect(args.config.seed).toBe(7);
  });

  it("maps thinkingLevel HIGH → enum value", () => {
    const args = buildGenerateContentArgs({ ...base, thinkingLevel: "HIGH" });
    expect(args.config.thinkingConfig?.thinkingLevel).toBe("HIGH");
  });

  it("maps personGeneration DONT_ALLOW → enum", () => {
    const args = buildGenerateContentArgs({ ...base, personGeneration: "DONT_ALLOW" });
    expect(args.config.imageConfig.personGeneration).toBe("DONT_ALLOW");
  });

  it("text-only request has a single text part", () => {
    const args = buildGenerateContentArgs(base);
    expect(args.contents[0]!.parts).toHaveLength(1);
    expect(args.contents[0]!.parts[0]).toMatchObject({ text: "a cat" });
  });

  it("reference images precede the text part", () => {
    const args = buildGenerateContentArgs({
      ...base,
      referenceImages: [
        { data: Buffer.from([1, 2, 3]), mimeType: "image/png" },
        { data: Buffer.from([4, 5]), mimeType: "image/jpeg" },
      ],
    });
    const parts = args.contents[0]!.parts;
    expect(parts).toHaveLength(3);
    expect(parts[0]).toHaveProperty("inlineData");
    expect((parts[0] as { inlineData: { mimeType: string } }).inlineData.mimeType).toBe("image/png");
    expect(parts[2]).toMatchObject({ text: "a cat" });
  });

  it("base64-encodes reference image buffers", () => {
    const args = buildGenerateContentArgs({
      ...base,
      referenceImages: [{ data: Buffer.from("hello"), mimeType: "image/png" }],
    });
    const part = args.contents[0]!.parts[0] as { inlineData: { data: string } };
    expect(Buffer.from(part.inlineData.data, "base64").toString()).toBe("hello");
  });

  it("candidateCount tracks numImages", () => {
    const args = buildGenerateContentArgs({ ...base, numImages: 4 });
    expect(args.config.candidateCount).toBe(4);
  });

  describe("Nano Banana 3 features", () => {
    const png = { data: Buffer.from("x"), mimeType: "image/png" };

    it("maps background=transparent and leaves it out for flash/pro", () => {
      expect(buildGenerateContentArgs({ ...base, background: "transparent" }).config.imageConfig.background).toBe("TRANSPARENT");
      expect(buildGenerateContentArgs({ ...base, model: "pro" }).config.imageConfig.background).toBeUndefined();
    });

    it("maps LOW thinking to MEDIUM on nb3 but keeps LOW on flash", () => {
      expect(buildGenerateContentArgs({ ...base, thinkingLevel: "LOW" }).config.thinkingConfig?.thinkingLevel).toBe("MEDIUM");
      expect(buildGenerateContentArgs({ ...base, model: "flash", thinkingLevel: "LOW" }).config.thinkingConfig?.thinkingLevel).toBe("LOW");
    });

    it("pro still never receives thinkingConfig", () => {
      expect(buildGenerateContentArgs({ ...base, model: "pro", thinkingLevel: "HIGH" }).config.thinkingConfig).toBeUndefined();
    });

    it("upscale: no text part, no aspectRatio, task UPSCALE, no thinking", () => {
      const args = buildGenerateContentArgs({
        prompt: "", resolution: "4K", numImages: 1, task: "upscale", thinkingLevel: "HIGH", referenceImages: [png],
      });
      expect(args.model).toBe(NB3_MODEL_ID);
      expect(args.config.imageConfig.task).toBe("UPSCALE");
      expect(args.config.imageConfig.aspectRatio).toBeUndefined();
      expect(args.config.thinkingConfig).toBeUndefined();
      expect(args.contents[0]!.parts.some((p) => "text" in p)).toBe(false);
    });

    it("mask roles become imageMetadata.referenceType", () => {
      const args = buildGenerateContentArgs({
        ...base, referenceImages: [{ ...png, role: "base" }, { ...png, role: "mask" }],
      });
      const parts = args.contents[0]!.parts as Array<{ imageMetadata?: { referenceType: string } }>;
      expect(parts[0]!.imageMetadata?.referenceType).toBe("BASE_IMAGE");
      expect(parts[1]!.imageMetadata?.referenceType).toBe("MASK");
    });

    it("googleSearch adds the tool (with image search when asked)", () => {
      expect(buildGenerateContentArgs({ ...base, googleSearch: "web" }).config.tools).toEqual([{ googleSearch: {} }]);
      expect(buildGenerateContentArgs({ ...base, googleSearch: "web_and_image" }).config.tools?.[0]?.googleSearch.searchTypes)
        .toEqual({ webSearch: {}, imageSearch: {} });
    });

    it("validateCombination rejects nb3-only features on flash/pro and 512 on nb3", () => {
      expect(validateCombination({ ...base, resolution: "8K" }, "pro")).toMatch(/8K/);
      expect(validateCombination({ ...base, background: "transparent" }, "flash")).toMatch(/Nano Banana 3/);
      expect(validateCombination({ ...base, resolution: "512" }, "nb3")).toMatch(/512/);
      expect(validateCombination({ ...base, model: "pro", resolution: "2K", thinkingLevel: "HIGH" }, "pro")).toBeUndefined();
      expect(validateCombination({ prompt: "x", resolution: "2K", numImages: 1, task: "upscale", referenceImages: [png] }, "nb3")).toMatch(/no text/);
    });
  });
});
