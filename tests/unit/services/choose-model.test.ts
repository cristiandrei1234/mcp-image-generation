import { describe, expect, it } from "vitest";
import {
  chooseModel,
  modelIdFor,
  FLASH_MODEL_ID,
  PRO_MODEL_ID,
  NB3_MODEL_ID,
} from "../../../src/services/gemini-image.js";

describe("chooseModel", () => {
  describe("explicit choice always wins (backward compatible)", () => {
    it("model='flash' stays Flash even with nb3-ish hints", () => {
      expect(
        chooseModel({ model: "flash", hasText: true, resolution: "4K", referenceImageCount: 14 }),
      ).toBe("flash");
    });

    it("model='pro' stays Pro even with no hints", () => {
      expect(chooseModel({ model: "pro", resolution: "1K" })).toBe("pro");
      expect(chooseModel({ model: "pro", resolution: "2K", referenceImageCount: 6 })).toBe("pro");
    });

    it("model='nb3' is Nano Banana 3", () => {
      expect(chooseModel({ model: "nb3", resolution: "1K" })).toBe("nb3");
    });
  });

  describe("auto routing", () => {
    it("default is Nano Banana 3", () => {
      expect(chooseModel({ resolution: "1K" })).toBe("nb3");
      expect(chooseModel({ model: "auto", hasText: true, resolution: "2K", referenceImageCount: 8 })).toBe("nb3");
    });

    it("512 drafts go to Flash", () => {
      expect(chooseModel({ model: "auto", resolution: "512" })).toBe("flash");
    });

    it("nb3-only features force nb3 even at 512", () => {
      expect(chooseModel({ resolution: "512", background: "transparent" })).toBe("nb3");
      expect(chooseModel({ resolution: "8K" })).toBe("nb3");
      expect(chooseModel({ resolution: "2K", task: "upscale" })).toBe("nb3");
      expect(chooseModel({ resolution: "1K", hasMask: true })).toBe("nb3");
    });
  });

  describe("modelIdFor", () => {
    it("keeps the Flash/Pro preview ids unchanged", () => {
      expect(modelIdFor("flash")).toBe(FLASH_MODEL_ID);
      expect(FLASH_MODEL_ID).toBe("gemini-3.1-flash-image-preview");
      expect(modelIdFor("pro")).toBe(PRO_MODEL_ID);
      expect(PRO_MODEL_ID).toBe("gemini-3-pro-image-preview");
    });
    it("maps 'nb3' to gemini-nano-banana-3", () => {
      expect(modelIdFor("nb3")).toBe(NB3_MODEL_ID);
      expect(NB3_MODEL_ID).toBe("gemini-nano-banana-3");
    });
  });
});
