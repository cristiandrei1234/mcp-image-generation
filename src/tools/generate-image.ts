import { z } from "zod";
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
  prompt: z
    .string()
    .min(1)
    .max(4000)
    .describe(
      "Image description in English. Be specific about subject, action, setting, style, lighting, composition.",
    ),
  aspectRatio: AspectRatioSchema.optional().describe(
    "Image shape. Defaults to the config setting. Common: 1:1 (social), 16:9 (hero/slide), 9:16 (story), 4:3, 3:4, 21:9, 8:1, 1:8.",
  ),
  resolution: ResolutionSchema.optional().describe(
    "512=tiny drafts (Flash only), 1K=default iteration, 2K=blog hero/slides, 4K=print/large display, 8K=Nano Banana 3 only (auto-routes to nb3, ~$0.34/img). Iterate cheap, upscale only the winner (see upscale_image).",
  ),
  model: ModelChoiceSchema.optional().default("auto").describe(
    "auto (default) → Nano Banana 3 ('nb3', gemini-nano-banana-3: newest, $0.034/1K, best text, 14 refs, 8K, transparency). Only resolution=512 routes to Flash. Force with 'flash' (Nano Banana 2 Flash preview), 'pro' (Nano Banana Pro preview) or 'nb3'. Existing flash/pro calls behave exactly as before.",
  ),
  hasText: z.boolean().optional().describe(
    "Set true if the image must contain readable text (headlines, signs, infographics, posters). Under auto this goes to nb3 (strong text rendering). Use the exact text in quotes inside the prompt.",
  ),
  numImages: z
    .number()
    .int()
    .min(1)
    .max(4)
    .default(1)
    .describe("How many variants to generate in one call (1–4)."),
  seed: z
    .number()
    .int()
    .optional()
    .describe("Set for reproducible output (same prompt+seed → same image). Omit for variation."),
  thinkingLevel: ThinkingLevelSchema.optional().describe(
    "Reasoning effort. Flash: MINIMAL/LOW/MEDIUM/HIGH. nb3: MINIMAL/MEDIUM(default)/HIGH (LOW is sent as MEDIUM). Pro ignores it (locked at max). Higher = slower, more thinking tokens billed.",
  ),
  personGeneration: PersonGenerationSchema.optional().describe(
    "Policy for generating people: ALLOW_ALL (adults+children), ALLOW_ADULT (no children), DONT_ALLOW (no people).",
  ),
  background: BackgroundSchema.optional().describe(
    "Nano Banana 3 only (auto-routes to nb3). 'transparent' = real alpha PNG cut-out (stickers, logos, product cut-outs; do NOT write 'checkerboard' or 'white background' in the prompt). 'opaque' forces a solid JPEG. 'auto' (default) lets the model decide.",
  ),
  googleSearch: z.enum(["web", "web_and_image"]).optional().describe(
    "Ground the image in Google Search (nb3 / pro): 'web' for facts (weather, scores, current events, real products), 'web_and_image' adds Google Image Search for visual accuracy of real places/objects. Billed per search beyond the free monthly quota.",
  ),
};

export const generateImageInputShape = inputShape;

export type GenerateImageDeps = {
  service: Pick<GeminiImageService, "generate">;
  defaults: GimageConfig["defaults"];
};

export function makeGenerateImageHandler(deps: GenerateImageDeps) {
  return async (args: {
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
    });
    if (!result.ok) return errorResult(result.error);
    return filesResult(
      result.value.files,
      `Generated ${result.value.files.length} image(s) in ${result.value.durationMs}ms:`,
    );
  };
}

export function registerGenerateImage(server: McpServer, deps: GenerateImageDeps): void {
  server.registerTool(
    "generate_image",
    {
      title: "Generate Image",
      description: `Generate one or more images from a text prompt using Google's Nano Banana family.

Three models:
  • Nano Banana 3 ('nb3', gemini-nano-banana-3) — DEFAULT under auto. Newest (GA 2026-12-08), $0.034 (1K) / $0.05 (2K) / $0.11 (4K) / $0.34 (8K). Best text, 14 refs, 8K, transparent backgrounds, Google Search grounding.
  • Nano Banana 2 Flash ('flash') — only model with 512 drafts. Explicit choice or resolution=512.
  • Nano Banana Pro ('pro') — explicit choice only; kept for existing projects.

All are autoregressive (NOT diffusion): they reward long, descriptive briefs (80–250 words is the sweet spot). Avoid Midjourney-style keyword stuffing.

Use 'edit_image' for source-image edits or multi-turn refinement.
Nano Banana 3 extra tools: upscale_image, mask_edit_image, generate_svg_layers, decompose_layers, segment_objects.
Use 'list_capabilities' for the full reference.

Saves PNG files to <cwd>/Generations/Images/ and returns absolute file paths.`,
      inputSchema: inputShape,
    },
    makeGenerateImageHandler(deps),
  );
}
