import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { z } from "zod";
import mime from "mime";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { GeminiImageService, ReferenceImage, ReferenceRole } from "../services/gemini-image.js";
import type { GimageConfig } from "../config/schema.js";
import { AspectRatioSchema, ThinkingLevelSchema, UpscaleResolutionSchema } from "../config/schema.js";
import { errorResult, filesResult } from "./helpers.js";
import { EDIT_MAX_IMAGE_BYTES } from "./edit-image.js";

/**
 * Tools for capabilities that are new in Nano Banana 3 (gemini-nano-banana-3, GA 2026-12-08).
 * All of them force model='nb3'.
 */

export type Nb3ToolsDeps = {
  service: Pick<GeminiImageService, "generate">;
  defaults: GimageConfig["defaults"];
};

type Loaded = { ok: true; refs: ReferenceImage[] } | { ok: false; result: CallToolResult };

async function loadImages(paths: string[], role?: ReferenceRole): Promise<Loaded> {
  const refs: ReferenceImage[] = [];
  for (const path of paths) {
    let buf: Buffer;
    try {
      buf = await readFile(path);
    } catch (cause) {
      return { ok: false, result: errorResult({ kind: "io", cause }) };
    }
    if (buf.length > EDIT_MAX_IMAGE_BYTES) {
      return {
        ok: false,
        result: errorResult({
          kind: "bad_request",
          status: 413,
          message: `Image ${path} is ${buf.length} bytes (max ${EDIT_MAX_IMAGE_BYTES})`,
        }),
      };
    }
    refs.push({ data: buf, mimeType: mime.getType(extname(path)) ?? "image/png", ...(role && { role }) });
  }
  return { ok: true, refs };
}

const imagePath = z.string().min(1);
const nb3Resolution = z.enum(["1K", "2K", "4K", "8K"]);
const nb3Thinking = ThinkingLevelSchema.optional().describe(
  "MINIMAL / MEDIUM (default) / HIGH. HIGH helps complex decompositions; LOW is sent as MEDIUM.",
);

// ───────────────────────────── upscale_image ─────────────────────────────

const upscaleShape = {
  imagePaths: z
    .array(imagePath)
    .min(1)
    .max(14)
    .describe("1–14 images to upscale. Returns one upscaled image per input, in input order."),
  resolution: UpscaleResolutionSchema.optional()
    .default("2K")
    .describe("Target size: 2K (default), 4K or 8K. 8K needs a 2K-class input. Billed at the output tier."),
};

export function makeUpscaleHandler(deps: Nb3ToolsDeps) {
  return async (args: { imagePaths: string[]; resolution: z.infer<typeof UpscaleResolutionSchema> }) => {
    const loaded = await loadImages(args.imagePaths);
    if (!loaded.ok) return loaded.result;
    const result = await deps.service.generate({
      prompt: "",
      resolution: args.resolution,
      numImages: 1,
      model: "nb3",
      task: "upscale",
      referenceImages: loaded.refs,
    });
    if (!result.ok) return errorResult(result.error);
    return filesResult(
      result.value.files,
      `Upscaled ${loaded.refs.length} image(s) to ${args.resolution} with Nano Banana 3 in ${result.value.durationMs}ms:`,
    );
  };
}

// ───────────────────────────── mask_edit_image ─────────────────────────────

const maskEditShape = {
  imagePath: imagePath.describe("Absolute path to the base image to edit (512×512 up to 2K-class, ratio ≤ 8:1)."),
  maskPath: imagePath.describe(
    "Absolute path to a PNG mask with the SAME pixel size as the base. White (>127) = editable, black = preserved pixel-for-pixel. Needs at least one white pixel.",
  ),
  prompt: z.string().min(1).max(4000).describe("What to put inside the white area of the mask."),
  referencePaths: z
    .array(imagePath)
    .max(12)
    .optional()
    .describe("Optional extra reference images (e.g. the object/character to insert into the masked area)."),
  resolution: nb3Resolution.optional().describe("Output size. Defaults to config (512 not supported)."),
  thinkingLevel: nb3Thinking,
  seed: z.number().int().optional(),
};

export function makeMaskEditHandler(deps: Nb3ToolsDeps) {
  return async (args: {
    imagePath: string;
    maskPath: string;
    prompt: string;
    referencePaths?: string[];
    resolution?: z.infer<typeof nb3Resolution>;
    thinkingLevel?: z.infer<typeof ThinkingLevelSchema>;
    seed?: number;
  }) => {
    const base = await loadImages([args.imagePath], "base");
    if (!base.ok) return base.result;
    const mask = await loadImages([args.maskPath], "mask");
    if (!mask.ok) return mask.result;
    const extra = await loadImages(args.referencePaths ?? []);
    if (!extra.ok) return extra.result;
    const result = await deps.service.generate({
      prompt: args.prompt,
      resolution: args.resolution ?? nb3Default(deps.defaults.resolution),
      numImages: 1,
      seed: args.seed,
      thinkingLevel: args.thinkingLevel,
      model: "nb3",
      referenceImages: [...base.refs, ...mask.refs, ...extra.refs],
    });
    if (!result.ok) return errorResult(result.error);
    return filesResult(result.value.files, `Mask edit done with Nano Banana 3 in ${result.value.durationMs}ms:`);
  };
}

// ───────────────────────────── generate_svg_layers ─────────────────────────────

const svgShape = {
  prompt: z
    .string()
    .min(1)
    .max(4000)
    .describe(
      "What to draw (or how to vectorize the input). Best for logos, icons, flat illustrations, posters with live text.",
    ),
  imagePaths: z
    .array(imagePath)
    .max(14)
    .optional()
    .describe("Optional source/reference images (e.g. a raster logo to turn into layered SVG)."),
  aspectRatio: AspectRatioSchema.optional(),
  resolution: nb3Resolution.optional().describe("Size of the PNG preview. Defaults to config."),
};

export function makeSvgLayersHandler(deps: Nb3ToolsDeps) {
  return async (args: {
    prompt: string;
    imagePaths?: string[];
    aspectRatio?: z.infer<typeof AspectRatioSchema>;
    resolution?: z.infer<typeof nb3Resolution>;
  }) => {
    const loaded = await loadImages(args.imagePaths ?? []);
    if (!loaded.ok) return loaded.result;
    const result = await deps.service.generate({
      prompt: args.prompt,
      aspectRatio: args.aspectRatio ?? deps.defaults.aspectRatio,
      resolution: args.resolution ?? nb3Default(deps.defaults.resolution),
      numImages: 1,
      model: "nb3",
      task: "svg_layering",
      referenceImages: loaded.refs,
    });
    if (!result.ok) return errorResult(result.error);
    return filesResult(
      result.value.files,
      `Layered SVG (editable groups + live text) and flattened PNG preview, in ${result.value.durationMs}ms:`,
    );
  };
}

// ───────────────────────────── decompose_layers ─────────────────────────────

const decomposeShape = {
  imagePath: imagePath.describe("Absolute path to the image to split into layers."),
  numLayers: z
    .number()
    .int()
    .min(3)
    .max(6)
    .optional()
    .describe("How many layers (3–6). Omit to let the model decide."),
  instructions: z
    .string()
    .max(2000)
    .optional()
    .describe(
      "Optional guidance on what goes on which layer (e.g. 'characters on separate layers, speech bubbles on their own layer').",
    ),
  resolution: nb3Resolution.optional().default("2K"),
  thinkingLevel: nb3Thinking,
};

export function makeDecomposeHandler(deps: Nb3ToolsDeps) {
  return async (args: {
    imagePath: string;
    numLayers?: number;
    instructions?: string;
    resolution: z.infer<typeof nb3Resolution>;
    thinkingLevel?: z.infer<typeof ThinkingLevelSchema>;
  }) => {
    const loaded = await loadImages([args.imagePath]);
    if (!loaded.ok) return loaded.result;
    const count = args.numLayers ? `${args.numLayers} ` : "";
    const prompt =
      `Decompose this image into ${count}separate full-canvas registered layers. ` +
      `Layer 0 is the complete background with the foreground elements removed and inpainted. ` +
      `Each following layer is one foreground element on a fully transparent canvas, in back-to-front order, ` +
      `aligned pixel-for-pixel with the original.` +
      (args.instructions ? ` ${args.instructions}` : "");
    const result = await deps.service.generate({
      prompt,
      resolution: args.resolution,
      numImages: 1,
      thinkingLevel: args.thinkingLevel ?? "HIGH",
      model: "nb3",
      referenceImages: loaded.refs,
    });
    if (!result.ok) return errorResult(result.error);
    return filesResult(
      result.value.files,
      `Decomposed into ${result.value.files.length} layer(s) (index 0 = background, then back-to-front) in ${result.value.durationMs}ms:`,
    );
  };
}

// ───────────────────────────── segment_objects ─────────────────────────────

const segmentShape = {
  imagePath: imagePath.describe("Absolute path to the source image."),
  objects: z
    .array(z.string().min(1).max(300))
    .min(1)
    .max(8)
    .describe("Objects to cut out, described in words (e.g. ['the red sneaker', 'the cat on the left']). One transparent PNG per object, in order."),
  highlightPath: imagePath
    .optional()
    .describe(
      "Optional: a copy of the image with a red box drawn around the target, for crowded scenes. Sent as the second image.",
    ),
  resolution: nb3Resolution.optional().describe("Output size. Defaults to config."),
};

export function makeSegmentHandler(deps: Nb3ToolsDeps) {
  return async (args: {
    imagePath: string;
    objects: string[];
    highlightPath?: string;
    resolution?: z.infer<typeof nb3Resolution>;
  }) => {
    const loaded = await loadImages(args.highlightPath ? [args.imagePath, args.highlightPath] : [args.imagePath]);
    if (!loaded.ok) return loaded.result;
    const list = args.objects.map((o, i) => `${i + 1}. ${o}`).join("\n");
    const prompt =
      `Extract each of the following objects from the first image as its own separate image, ` +
      `isolated on a transparent background, keeping its exact appearance, in this order:\n${list}` +
      (args.highlightPath ? `\nThe second image marks the target with a red box; do not include the box.` : "");
    const result = await deps.service.generate({
      prompt,
      resolution: args.resolution ?? nb3Default(deps.defaults.resolution),
      numImages: 1,
      model: "nb3",
      background: "transparent",
      referenceImages: loaded.refs,
    });
    if (!result.ok) return errorResult(result.error);
    return filesResult(
      result.value.files,
      `Segmented ${result.value.files.length} transparent cut-out(s) in ${result.value.durationMs}ms:`,
    );
  };
}

/** Config default may be 512 (Flash-only); nb3 tools fall back to 1K then. */
function nb3Default(res: GimageConfig["defaults"]["resolution"]): z.infer<typeof nb3Resolution> {
  return res === "512" ? "1K" : res;
}

export function registerNb3Tools(server: McpServer, deps: Nb3ToolsDeps): void {
  server.registerTool(
    "upscale_image",
    {
      title: "Upscale Image (Nano Banana 3)",
      description:
        "Direct upscaling with Nano Banana 3 (task=UPSCALE): sharpens 1–14 images to 2K/4K/8K WITHOUT changing their content or aspect ratio. No prompt. Cheaper and more faithful than re-generating at higher resolution. Price = output tier ($0.05 2K / $0.11 4K / $0.34 8K).",
      inputSchema: upscaleShape,
    },
    makeUpscaleHandler(deps),
  );
  server.registerTool(
    "mask_edit_image",
    {
      title: "Mask Edit Image (Nano Banana 3)",
      description:
        "Hard-mask inpainting with Nano Banana 3: only the white area of a same-size PNG mask is regenerated, everything black stays pixel-identical. Use for precise local fixes (a hand, a speech bubble, a face, a product label) where edit_image would drift.",
      inputSchema: maskEditShape,
    },
    makeMaskEditHandler(deps),
  );
  server.registerTool(
    "generate_svg_layers",
    {
      title: "Generate Layered SVG (Nano Banana 3)",
      description:
        "Nano Banana 3 task=SVG_LAYERING: produces an editable .svg (grouped layers, live text) plus a flattened PNG preview. From a prompt, or vectorize a raster input (logos, icons, flat art). Single-turn, no search grounding.",
      inputSchema: svgShape,
    },
    makeSvgLayersHandler(deps),
  );
  server.registerTool(
    "decompose_layers",
    {
      title: "Decompose Image into Layers (Nano Banana 3)",
      description:
        "Splits an image into 3–6 full-canvas, registered RGBA layers: layer 0 = inpainted background, then each foreground element on transparency (back-to-front). Great for compositing, parallax/animation, or re-arranging manga panels. Can take a few minutes.",
      inputSchema: decomposeShape,
    },
    makeDecomposeHandler(deps),
  );
  server.registerTool(
    "segment_objects",
    {
      title: "Segment Objects (Nano Banana 3)",
      description:
        "Cuts named objects out of an image as transparent PNGs (one per object, in order), using Nano Banana 3 with background=transparent. Describe targets in words; for crowded scenes pass a red-box highlight copy.",
      inputSchema: segmentShape,
    },
    makeSegmentHandler(deps),
  );
}
