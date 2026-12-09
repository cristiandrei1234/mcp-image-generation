import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  GoogleGenAI,
  ApiError,
  Background as SdkBackground,
  ImageReferenceType,
  ImageTask,
  PersonGeneration,
  ThinkingLevel,
} from "@google/genai";
import mime from "mime";
import { err, ok, type Result } from "../infra/result.js";
import type { GeminiError } from "../infra/errors.js";
import type { Logger } from "../infra/logger.js";
import type {
  AspectRatio,
  Background,
  ModelChoice,
  PersonGeneration as PersonGenInput,
  Resolution,
  ThinkingLevel as ThinkingLevelInput,
} from "../config/schema.js";

export const FLASH_MODEL_ID = "gemini-3.1-flash-image-preview";
export const PRO_MODEL_ID = "gemini-3-pro-image-preview";
/** Nano Banana 3 (GA 2026-12-08, paid tier only). */
export const NB3_MODEL_ID = "gemini-nano-banana-3";
/** @deprecated Use FLASH_MODEL_ID. Kept for backwards-compat with imports. */
export const MODEL_ID = FLASH_MODEL_ID;

/**
 * Nano Banana 3's new imageConfig fields (background, task) and Part.imageMetadata
 * are only accepted on the v1alpha surface of generateContent (verified 2026-12-09:
 * v1beta rejects them with "Unknown name"). All nb3 sync calls go through v1alpha.
 */
export const NB3_API_VERSION = "v1alpha";

export type ResolvedModel = "flash" | "pro" | "nb3";

/** Optional role of a reference image (Nano Banana 3 hard-mask editing). */
export type ReferenceRole = "base" | "mask";

export interface ReferenceImage {
  data: Buffer;
  mimeType: string;
  role?: ReferenceRole;
}

/** Nano Banana 3 explicit image task. */
export type ImageTaskInput = "upscale" | "svg_layering";

export interface GenerateOpts {
  /** Text prompt. Must be empty for task='upscale' (the API rejects text there). */
  prompt: string;
  /** Omitted for task='upscale' (the API keeps the input aspect ratio). */
  aspectRatio?: AspectRatio;
  resolution: Resolution;
  numImages: number;
  seed?: number;
  thinkingLevel?: ThinkingLevelInput;
  personGeneration?: PersonGenInput;
  referenceImages?: ReadonlyArray<ReferenceImage>;
  /** Model preference. Default 'auto'. */
  model?: ModelChoice;
  /** Hint: image needs readable text rendered inside it. */
  hasText?: boolean;
  /** nb3 only: output background transparency. */
  background?: Background;
  /** nb3 only: explicit task (upscale / svg_layering). */
  task?: ImageTaskInput;
  /** Ground the generation in Google Search (web, or web + image search). */
  googleSearch?: "web" | "web_and_image";
}

/** True when the request uses a feature only Nano Banana 3 supports. */
export function needsNb3(opts: {
  resolution: Resolution;
  background?: Background;
  task?: ImageTaskInput;
  hasMask?: boolean;
}): boolean {
  return (
    opts.resolution === "8K" ||
    (opts.background !== undefined && opts.background !== "auto") ||
    opts.task !== undefined ||
    opts.hasMask === true
  );
}

/**
 * Picks the model. Explicit choices always win (flash/pro behave exactly as before).
 *
 * auto (since Nano Banana 3, 2026-12-09):
 *   • resolution 512 → flash (only Flash renders 512)
 *   • anything else  → nb3 (newer, cheaper per image than Flash/Pro preview,
 *                       better text, 14 refs, 8K, transparency, masks)
 */
export function chooseModel(opts: {
  model?: ModelChoice;
  hasText?: boolean;
  resolution: Resolution;
  referenceImageCount?: number;
  background?: Background;
  task?: ImageTaskInput;
  hasMask?: boolean;
}): ResolvedModel {
  if (opts.model === "flash") return "flash";
  if (opts.model === "pro") return "pro";
  if (opts.model === "nb3") return "nb3";
  if (needsNb3(opts)) return "nb3";
  if (opts.resolution === "512") return "flash";
  return "nb3";
}

export function modelIdFor(resolved: ResolvedModel): string {
  if (resolved === "pro") return PRO_MODEL_ID;
  if (resolved === "nb3") return NB3_MODEL_ID;
  return FLASH_MODEL_ID;
}

function resolveFor(opts: GenerateOpts): ResolvedModel {
  return chooseModel({
    model: opts.model,
    hasText: opts.hasText,
    resolution: opts.resolution,
    referenceImageCount: opts.referenceImages?.length,
    background: opts.background,
    task: opts.task,
    hasMask: opts.referenceImages?.some((r) => r.role === "mask"),
  });
}

/** Validates model/feature combinations. Returns an error message or undefined. */
export function validateCombination(opts: GenerateOpts, resolved: ResolvedModel): string | undefined {
  const refs = opts.referenceImages ?? [];
  const hasMask = refs.some((r) => r.role === "mask");
  if (resolved !== "flash" && opts.resolution === "512") {
    return `Resolution 512 is only available on the Flash model. Use 1K+ for ${resolved}, or pass model='flash'.`;
  }
  if (resolved !== "nb3") {
    if (opts.resolution === "8K") return "Resolution 8K is only available on Nano Banana 3. Pass model='nb3' (or 'auto').";
    if (opts.background && opts.background !== "auto")
      return "background='transparent'/'opaque' is only available on Nano Banana 3. Pass model='nb3' (or 'auto').";
    if (opts.task) return `task='${opts.task}' is only available on Nano Banana 3. Pass model='nb3' (or 'auto').`;
    if (hasMask) return "Mask editing is only available on Nano Banana 3. Pass model='nb3' (or 'auto').";
  }
  if (opts.task === "upscale") {
    if (opts.prompt.trim().length > 0) return "task='upscale' takes no text prompt (the API rejects text).";
    if (opts.aspectRatio) return "task='upscale' keeps the input aspect ratio; do not pass aspectRatio.";
    if (!["2K", "4K", "8K"].includes(opts.resolution)) return "task='upscale' supports resolution 2K, 4K or 8K.";
    if (refs.length === 0) return "task='upscale' needs 1–14 input images.";
  }
  if (opts.background === "transparent" && opts.task === "svg_layering") {
    return "background='transparent' cannot be combined with task='svg_layering'.";
  }
  if (hasMask) {
    if (refs.filter((r) => r.role === "mask").length !== 1) return "Mask editing needs exactly one mask image.";
    if (refs.filter((r) => r.role === "base").length > 1) return "Mask editing accepts at most one base image.";
  }
  return undefined;
}

export interface GenerateValue {
  files: string[];
  textParts: string[];
  correlationId: string;
  durationMs: number;
  resolvedModel?: ResolvedModel;
}

const PERSON_MAP: Record<PersonGenInput, PersonGeneration> = {
  ALLOW_ALL: PersonGeneration.ALLOW_ALL,
  ALLOW_ADULT: PersonGeneration.ALLOW_ADULT,
  DONT_ALLOW: PersonGeneration.DONT_ALLOW,
};

const THINKING_MAP: Record<ThinkingLevelInput, ThinkingLevel> = {
  MINIMAL: ThinkingLevel.MINIMAL,
  LOW: ThinkingLevel.LOW,
  MEDIUM: ThinkingLevel.MEDIUM,
  HIGH: ThinkingLevel.HIGH,
};

const BACKGROUND_MAP: Record<Background, SdkBackground> = {
  auto: SdkBackground.AUTO,
  transparent: SdkBackground.TRANSPARENT,
  opaque: SdkBackground.OPAQUE,
};

const TASK_MAP: Record<ImageTaskInput, ImageTask> = {
  upscale: ImageTask.UPSCALE,
  svg_layering: ImageTask.SVG_LAYERING,
};

/** File-name prefix per model. Flash/Pro keep the historical `nb2_` prefix. */
export function filePrefixFor(resolved: ResolvedModel): string {
  return resolved === "nb3" ? "nb3" : "nb2";
}

export class GeminiImageService {
  private client: GoogleGenAI;
  private nb3ClientCache?: GoogleGenAI;

  constructor(
    private apiKey: string,
    private logger: Logger,
    private outputDir: string,
  ) {
    this.client = new GoogleGenAI({ apiKey });
  }

  /** Created lazily so Flash/Pro-only sessions never touch the v1alpha surface. */
  private get nb3Client(): GoogleGenAI {
    this.nb3ClientCache ??= new GoogleGenAI({ apiKey: this.apiKey, httpOptions: { apiVersion: NB3_API_VERSION } });
    return this.nb3ClientCache;
  }

  async generate(opts: GenerateOpts): Promise<Result<GenerateValue, GeminiError>> {
    const correlationId = randomUUID();
    const startedAt = Date.now();
    const isEdit = (opts.referenceImages?.length ?? 0) > 0;

    const resolved = resolveFor(opts);
    const invalid = validateCombination(opts, resolved);
    if (invalid) {
      return err({ kind: "bad_request", status: 400, message: invalid });
    }

    this.logger.info("gemini:start", {
      correlationId,
      mode: opts.task ?? (isEdit ? "edit" : "generate"),
      resolvedModel: resolved,
      requestedModel: opts.model ?? "auto",
      hasTextHint: opts.hasText ?? false,
      aspectRatio: opts.aspectRatio,
      resolution: opts.resolution,
      numImages: opts.numImages,
      hasSeed: opts.seed !== undefined,
      thinkingLevel: opts.thinkingLevel,
      personGeneration: opts.personGeneration,
      background: opts.background,
      googleSearch: opts.googleSearch,
      promptLength: opts.prompt.length,
      referenceImageCount: opts.referenceImages?.length ?? 0,
    });

    const payload = buildGenerateContentArgs(opts, resolved);
    const client = resolved === "nb3" ? this.nb3Client : this.client;

    let stream: AsyncGenerator<Awaited<ReturnType<typeof client.models.generateContent>>>;
    try {
      stream = await client.models.generateContentStream(payload as never);
    } catch (cause) {
      return err(this.mapError(cause, correlationId, startedAt));
    }

    const files: string[] = [];
    const textParts: string[] = [];
    const prefix = filePrefixFor(resolved);

    try {
      for await (const chunk of stream) {
        for (const candidate of chunk.candidates ?? []) {
          for (const part of candidate.content?.parts ?? []) {
            // Interim "thought" images/text are not final output (and are not billed on nb3).
            if (part.thought) continue;
            const inline = part.inlineData;
            if (inline?.data) {
              const mt = inline.mimeType ?? "image/png";
              const ext = mt === "image/svg+xml" ? "svg" : (mime.getExtension(mt) ?? "png");
              const fname = `${prefix}_${Date.now()}_${files.length}.${ext}`;
              const fpath = join(this.outputDir, fname);
              try {
                await writeFile(fpath, Buffer.from(inline.data, "base64"));
              } catch (cause) {
                return err({ kind: "io", cause });
              }
              files.push(fpath);
            } else if (part.text) {
              textParts.push(part.text);
            }
          }
        }
      }
    } catch (cause) {
      return err(this.mapError(cause, correlationId, startedAt));
    }

    const durationMs = Date.now() - startedAt;

    if (files.length === 0) {
      const reason =
        textParts.length > 0
          ? `Model returned text instead of image: ${textParts.join(" ").slice(0, 300)}`
          : "Stream finished with no image parts";
      this.logger.warn("gemini:no_image", { correlationId, durationMs, textChars: textParts.join("").length });
      return err({ kind: "no_image", reason });
    }

    this.logger.info("gemini:ok", { correlationId, files: files.length, durationMs, resolvedModel: resolved });
    return ok({ files, textParts, correlationId, durationMs, resolvedModel: resolved });
  }

  private mapError(cause: unknown, correlationId: string, startedAt: number): GeminiError {
    const durationMs = Date.now() - startedAt;
    const classified = classifyGeminiError(cause, durationMs);
    this.logError(classified, { correlationId, durationMs, cause });
    return classified;
  }

  private logError(error: GeminiError, ctx: { correlationId: string; durationMs: number; cause: unknown }): void {
    switch (error.kind) {
      case "timeout":
        this.logger.error("gemini:timeout", { correlationId: ctx.correlationId, durationMs: ctx.durationMs });
        return;
      case "aborted":
        this.logger.error("gemini:aborted", { correlationId: ctx.correlationId, durationMs: ctx.durationMs });
        return;
      case "auth":
      case "quota":
      case "safety_block":
      case "bad_request":
      case "http":
        this.logger.error("gemini:api_error", {
          correlationId: ctx.correlationId,
          durationMs: ctx.durationMs,
          kind: error.kind,
          ...("status" in error && { status: error.status }),
        });
        return;
      case "network":
        this.logger.error("gemini:network", {
          correlationId: ctx.correlationId,
          durationMs: ctx.durationMs,
          cause: ctx.cause instanceof Error ? ctx.cause.message : String(ctx.cause),
        });
        return;
      default:
        return;
    }
  }
}

type InputPart =
  | { text: string }
  | {
      inlineData: { mimeType: string; data: string };
      imageMetadata?: { referenceType: ImageReferenceType };
    };

export interface GenerateContentArgs {
  model: string;
  config: {
    responseModalities: string[];
    imageConfig: {
      aspectRatio?: string;
      imageSize: string;
      personGeneration?: PersonGeneration;
      background?: SdkBackground;
      task?: ImageTask;
    };
    thinkingConfig?: { thinkingLevel: ThinkingLevel };
    tools?: Array<{ googleSearch: { searchTypes?: { webSearch?: object; imageSearch?: object } } }>;
    seed?: number;
    candidateCount: number;
  };
  contents: Array<{
    role: string;
    parts: InputPart[];
  }>;
}

export function buildGenerateContentArgs(
  opts: GenerateOpts,
  resolved?: ResolvedModel,
): GenerateContentArgs {
  const resolvedModel: ResolvedModel = resolved ?? resolveFor(opts);
  const nb3 = resolvedModel === "nb3";

  const parts: InputPart[] = [];
  for (const ref of opts.referenceImages ?? []) {
    const inlineData = { mimeType: ref.mimeType, data: ref.data.toString("base64") };
    if (ref.role && nb3) {
      parts.push({
        inlineData,
        imageMetadata: {
          referenceType: ref.role === "mask" ? ImageReferenceType.MASK : ImageReferenceType.BASE_IMAGE,
        },
      });
    } else {
      parts.push({ inlineData });
    }
  }
  if (opts.prompt.trim().length > 0) parts.push({ text: opts.prompt });

  // Pro is locked at max thinking; per research, do not pass thinkingConfig to it.
  // nb3 supports MINIMAL / MEDIUM (default) / HIGH only — LOW is mapped to MEDIUM.
  // The upscale task ignores thinking, so it is omitted there.
  let thinking: ThinkingLevelInput | undefined;
  if (resolvedModel === "flash") thinking = opts.thinkingLevel;
  if (nb3 && opts.task !== "upscale" && opts.thinkingLevel) {
    thinking = opts.thinkingLevel === "LOW" ? "MEDIUM" : opts.thinkingLevel;
  }

  // Tools are not supported on the upscale / svg_layering tasks.
  const tools =
    opts.googleSearch && opts.task === undefined
      ? [
          {
            googleSearch:
              opts.googleSearch === "web_and_image" ? { searchTypes: { webSearch: {}, imageSearch: {} } } : {},
          },
        ]
      : undefined;

  return {
    model: modelIdFor(resolvedModel),
    config: {
      responseModalities: ["IMAGE"],
      imageConfig: {
        ...(opts.aspectRatio && opts.task !== "upscale" && { aspectRatio: opts.aspectRatio }),
        imageSize: opts.resolution,
        ...(opts.personGeneration && { personGeneration: PERSON_MAP[opts.personGeneration] }),
        ...(nb3 && opts.background && opts.background !== "auto" && { background: BACKGROUND_MAP[opts.background] }),
        ...(nb3 && opts.task && { task: TASK_MAP[opts.task] }),
      },
      ...(thinking && {
        thinkingConfig: { thinkingLevel: THINKING_MAP[thinking] },
      }),
      ...(tools && { tools }),
      ...(opts.seed !== undefined && { seed: opts.seed }),
      candidateCount: opts.numImages,
    },
    contents: [{ role: "user", parts }],
  };
}

export function classifyGeminiError(cause: unknown, durationMs: number): GeminiError {
  if (cause instanceof DOMException) {
    if (cause.name === "TimeoutError") return { kind: "timeout", timeoutMs: durationMs };
    if (cause.name === "AbortError") return { kind: "aborted" };
  }

  if (cause instanceof ApiError) {
    const status = cause.status;
    const msg = cause.message ?? "";
    const isSafety = /safety|blocked|prohibited content|policy/i.test(msg);

    if (status === 401 || status === 403) {
      return { kind: "auth", status, message: msg };
    }
    if (status === 429) {
      return { kind: "quota" };
    }
    if (status === 400 && isSafety) {
      return { kind: "safety_block", reason: msg };
    }
    if (status >= 400 && status < 500) {
      return { kind: "bad_request", status, message: msg };
    }
    return {
      kind: "http",
      status,
      statusText: cause.name ?? "ApiError",
      body: msg,
    };
  }

  return { kind: "network", cause };
}
