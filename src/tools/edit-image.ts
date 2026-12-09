import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { z } from "zod";
import mime from "mime";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { GeminiImageService } from "../services/gemini-image.js";
import type { GimageConfig } from "../config/schema.js";
import {
  AspectRatioSchema,
  ModelChoiceSchema,
  PersonGenerationSchema,
  ResolutionSchema,
  ThinkingLevelSchema,
  BackgroundSchema,
} from "../config/schema.js";
import { errorResult, filesResult } from "./helpers.js";

const inputShape = {
  imagePaths: z
    .array(z.string().min(1))
    .min(1)
    .max(14)
    .describe(
      "Absolute paths to 1–14 source images on disk (PNG/JPG/WebP). Used as visual reference: edit (1–2 images), style transfer (1–3), character consistency (up to 4 on Flash, 5 on Pro), object/product consistency (up to 10 on Flash/nb3, 6 on Pro), or compositing (any mix up to 14). nb3: up to 10 object + 4 character refs, 14 total.",
    ),
  prompt: z
    .string()
    .min(1)
    .max(4000)
    .describe(
      "What to change. Be specific and aim for one change at a time. Mention what should STAY the same (e.g. 'keep her face unchanged, change the dress from blue to red').",
    ),
  aspectRatio: AspectRatioSchema.optional().describe(
    "Output shape. Defaults to config. Use when you want to reframe (e.g. hero 16:9 → Pinterest 3:4).",
  ),
  resolution: ResolutionSchema.optional().describe("Output resolution. Defaults to config. 8K is nb3-only; 512 is Flash-only."),
  numImages: z
    .number()
    .int()
    .min(1)
    .max(4)
    .default(1)
    .describe("How many edited variants to generate."),
  seed: z.number().int().optional(),
  thinkingLevel: ThinkingLevelSchema.optional(),
  personGeneration: PersonGenerationSchema.optional(),
  model: ModelChoiceSchema.optional().default("auto").describe(
    "auto → nb3 (Nano Banana 3) unless resolution=512 (→ flash). 'flash' / 'pro' keep their previous behavior exactly; 'nb3' forces Nano Banana 3.",
  ),
  hasText: z.boolean().optional(),
  background: BackgroundSchema.optional().describe(
    "Nano Banana 3 only (auto-routes to nb3). 'transparent' = real alpha PNG cut-out (stickers, logos, product cut-outs; do NOT write 'checkerboard' or 'white background' in the prompt). 'opaque' forces a solid JPEG. 'auto' (default) lets the model decide.",
  ),
  googleSearch: z.enum(["web", "web_and_image"]).optional().describe(
    "Ground the image in Google Search (nb3 / pro): 'web' for facts (weather, scores, current events, real products), 'web_and_image' adds Google Image Search for visual accuracy of real places/objects. Billed per search beyond the free monthly quota.",
  ),
};

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

export const editImageInputShape = inputShape;
export const EDIT_MAX_IMAGE_BYTES = MAX_IMAGE_BYTES;

export type EditImageDeps = {
  service: Pick<GeminiImageService, "generate">;
  defaults: GimageConfig["defaults"];
};

export function makeEditImageHandler(deps: EditImageDeps) {
  return async (args: {
    imagePaths: string[];
    prompt: string;
    aspectRatio?: z.infer<typeof AspectRatioSchema>;
    resolution?: z.infer<typeof ResolutionSchema>;
    numImages: number;
    seed?: number;
    thinkingLevel?: z.infer<typeof ThinkingLevelSchema>;
    personGeneration?: z.infer<typeof PersonGenerationSchema>;
    model?: z.infer<typeof ModelChoiceSchema>;
    hasText?: boolean;
    background?: z.infer<typeof BackgroundSchema>;
    googleSearch?: "web" | "web_and_image";
  }) => {
    const refs: Array<{ data: Buffer; mimeType: string }> = [];
    for (const path of args.imagePaths) {
      let buf: Buffer;
      try {
        buf = await readFile(path);
      } catch (cause) {
        return errorResult({ kind: "io", cause });
      }
      if (buf.length > MAX_IMAGE_BYTES) {
        return errorResult({
          kind: "bad_request",
          status: 413,
          message: `Image ${path} is ${buf.length} bytes (max ${MAX_IMAGE_BYTES})`,
        });
      }
      const detected = mime.getType(extname(path)) ?? "image/png";
      refs.push({ data: buf, mimeType: detected });
    }

    const result = await deps.service.generate({
      prompt: args.prompt,
      aspectRatio: args.aspectRatio ?? deps.defaults.aspectRatio,
      resolution: args.resolution ?? deps.defaults.resolution,
      numImages: args.numImages,
      seed: args.seed,
      thinkingLevel: args.thinkingLevel,
      personGeneration: args.personGeneration,
      model: args.model,
      hasText: args.hasText,
      background: args.background,
      googleSearch: args.googleSearch,
      referenceImages: refs,
    });
    if (!result.ok) return errorResult(result.error);
    return filesResult(
      result.value.files,
      `Edited ${refs.length} reference image(s) into ${result.value.files.length} output(s) in ${result.value.durationMs}ms:`,
    );
  };
}

export function registerEditImage(server: McpServer, deps: EditImageDeps): void {
  server.registerTool(
    "edit_image",
    {
      title: "Edit Image",
      description: `Edit one or more source images using Google Nano Banana (3 by default; 'flash'/'pro' on request).

Supports natural-language edits while preserving subject identity. Use for:
- Reframing/aspect-ratio changes ("convert this hero to vertical 3:4")
- Object/background changes ("change the sky to a sunset", "remove the watermark")
- Style transfer (combine multiple reference images + a style description)
- Iterative refinement (call repeatedly with the previous output as input)

Nano Banana 3 also understands prompt-only perception edits: "segment every instance with a distinct solid color", "render a monocular metric depth map", "render 3D surface normals". For pixel-exact edits use mask_edit_image; for cut-outs use segment_objects or background='transparent'.

Tips: one change per call, mention what to keep unchanged, pass the previous output's file path as imagePaths for multi-turn refinement.`,
      inputSchema: inputShape,
    },
    makeEditImageHandler(deps),
  );
}
