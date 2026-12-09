import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { successResult } from "./helpers.js";
import { FLASH_MODEL_ID, NB3_MODEL_ID, PRO_MODEL_ID } from "../services/gemini-image.js";

const CAPABILITIES_TEXT = `IMAGE GENERATION CAPABILITIES (v0.2 — Nano Banana 3 added 2026-12-09)

Three models (model = auto | nb3 | flash | pro):
  • Nano Banana 3  — ${NB3_MODEL_ID}   ('nb3', DEFAULT under auto)
      GA 2026-12-08, paid tier only. Thinking always on (MINIMAL / MEDIUM default / HIGH).
      Price/image: $0.034 (1K) / $0.050 (2K) / $0.113 (4K) / $0.340 (8K). Batch = half.
      Input $1.50 / 1M tokens. Thinking/text output $7.50 / 1M.
      Strengths: best text rendering, up to 14 refs (10 objects + 4 characters), 1K–8K,
                 transparent backgrounds, hard-mask edits, direct upscaling, layered SVG,
                 layer decomposition, object segmentation, depth/normals/segmentation maps,
                 Google Web + Image Search grounding.
      Not supported: 512, thinking LOW (sent as MEDIUM).
  • Nano Banana 2 Flash — ${FLASH_MODEL_ID}   ('flash')
      Only model that renders 512 drafts. ~$0.045 (512) / $0.067 (1K) / $0.10 (2K).
      Thinking MINIMAL | LOW | MEDIUM | HIGH.
  • Nano Banana Pro — ${PRO_MODEL_ID}   ('pro')
      Kept for existing projects. ~$0.134 (1K/2K) / $0.24 (4K). Thinking locked at max
      (thinkingLevel is accepted and ignored).

Auto-routing (model='auto'):
  • resolution=512                                → flash
  • everything else (incl. text, many refs, 4K)   → nb3
  • nb3-only features (8K, background, masks, upscale, SVG) always force nb3
  Explicit 'flash' / 'pro' behave exactly as before.

Aspect ratios: 1:1, 2:3, 3:2, 3:4, 4:3, 4:5, 5:4, 9:16, 16:9, 21:9, 1:4, 4:1, 1:8, 8:1.

Resolutions: 512 (flash only) · 1K · 2K · 4K · 8K (nb3 only).
  Iterate at 1K, pick the winner, then upscale_image to 4K/8K (no content drift).

Reference images: 1–14 per call.
  • nb3   : up to 10 objects + 4 characters (14 total)
  • Flash : up to 4 humans / 10 objects / 14 total
  • Pro   : up to 5 humans / 6 objects / 14 total

New parameters on generate_image / edit_image:
  background   auto | transparent | opaque   (nb3) — transparent = real alpha PNG.
               Don't write "checkerboard"/"white background" in the prompt.
  googleSearch web | web_and_image           (nb3/pro) — grounded facts / real-world visuals.
               5,000 free searches/month, then $14 / 1,000.

Person generation policy: ALLOW_ALL | ALLOW_ADULT | DONT_ALLOW.

Reliability:
  Sync tools are retried up to 3 times (timeout, network, 429, 5xx, 408).
  NOT retried on: auth, safety_block, bad_request, validation, no_image, parse, io.

Negative prompts: no negative_prompt field. Use semantic positives or a final
"Do not include: …" line.

Safety: Layer 1 configurable categories; Layer 2 IMAGE_SAFETY is permanent. Never auto-retry
a safety_block — reframe. All outputs carry a SynthID watermark.

Output files: <cwd>/Generations/Images/ — nb2_*.{jpg,png} (flash/pro), nb3_*.{jpg,png,svg} (nb3).

Tools:
  generate_image        Text → image (sync).
  edit_image            Image(s) + text → image (sync): edits, reframes, style transfer,
                        compositing, multi-turn refinement. With nb3 also prompt-only perception:
                        "instance segmentation in solid colors", "monocular depth map",
                        "3D surface normals".
  upscale_image         [nb3] Direct upscale of 1–14 images to 2K/4K/8K, content unchanged, no prompt.
  mask_edit_image       [nb3] Inpaint only the white area of a same-size PNG mask; black stays pixel-exact.
  generate_svg_layers   [nb3] Editable layered .svg (groups + live text) + PNG preview.
  decompose_layers      [nb3] Split an image into 3–6 registered RGBA layers (0 = inpainted background).
  segment_objects       [nb3] Named objects → one transparent PNG each.
  batch_generate_image  Async batch (≤100 requests, ~24h, 50% price). One model per job; plain
                        generation only (no background/8K/search/tasks).
  batch_get_job         Poll a batch job; downloads images when SUCCEEDED.
  batch_list_jobs       Recent batch jobs.
  list_capabilities     This message.

Routing cheat-sheet:
  • Text in the image / infographic / poster   → generate_image (auto → nb3), hasText=true
  • Sticker, logo, product cut-out             → generate_image background='transparent'
  • Fix one region without touching the rest   → mask_edit_image
  • Final print/large display                  → upscale_image 4K or 8K
  • Logo/icon you'll edit in Figma/Illustrator → generate_svg_layers
  • Re-composite / animate parts of an image   → decompose_layers or segment_objects
  • Real place / product / current event       → googleSearch='web_and_image'
  • Ongoing Pro-based series (consistency)     → keep model='pro'; try nb3 on a test panel first
  • 50+ images, can wait                        → batch_generate_image (50% off)
`;

export { CAPABILITIES_TEXT };

export function registerListCapabilities(server: McpServer): void {
  server.registerTool(
    "list_capabilities",
    {
      title: "List image generation capabilities",
      description:
        "Returns the full reference for this MCP server: supported models (Nano Banana 3, Flash, Pro), new Nano Banana 3 tools, auto-routing rules, aspect ratios, resolutions, reference-image budgets, retry behavior, and safety policies. Call this when unsure how to configure generate_image, edit_image, or the batch tools.",
      inputSchema: {},
    },
    async () => successResult(CAPABILITIES_TEXT),
  );
}
