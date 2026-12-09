---
name: image-resolution-routing
description: Activate whenever calling generate_image, edit_image, batch_generate_image or the Nano Banana 3 tools (upscale_image, mask_edit_image, generate_svg_layers, decompose_layers, segment_objects). Decides model (Nano Banana 3 / Flash / Pro), resolution (512/1K/2K/4K/8K), aspect ratio, background, and whether to use the batch API — to control cost and quality.
---

# Choosing model, resolution, aspect, batch mode

Three Google models sit behind the same tools. Usually you leave `model: 'auto'` alone and give the right hints.

## Default behavior

If the request is ambiguous, default to:
- `model: 'auto'` (omit the field) → **Nano Banana 3**
- `resolution: '1K'`
- `aspectRatio: '1:1'`
- `numImages: 1`

Iterate cheap, then `upscale_image` the winner.

## The three models

| `model` | Model id | Use it for |
| --- | --- | --- |
| `nb3` (auto default) | `gemini-nano-banana-3` | Everything new. Best text, 14 refs, 1K–8K, transparency, masks, upscaling, SVG, layers, search grounding. |
| `flash` | `gemini-3.1-flash-image-preview` | 512 drafts (only model that renders 512). |
| `pro` | `gemini-3-pro-image-preview` | Ongoing series that started on Pro (keep consistency). Never chosen by auto any more. |

## Auto-routing (since Nano Banana 3)

| Trigger | Routes to |
| --- | --- |
| `resolution: '512'` | **Flash** |
| `resolution: '8K'`, `background` set, mask/upscale/SVG tools | **nb3** (forced) |
| everything else (text, 4K, many refs…) | **nb3** |

Explicit `model: 'flash'` / `model: 'pro'` behave exactly as before. Use them to keep an existing project's look.

**Price per image** (standard tier, USD):

| | 512 | 1K | 2K | 4K | 8K |
| --- | --- | --- | --- | --- | --- |
| nb3 | — | 0.034 | 0.050 | 0.113 | 0.340 |
| Flash | ~0.045 | ~0.067 | ~0.101 | ~0.15 | — |
| Pro | — | ~0.134 | ~0.134 | ~0.24 | — |

nb3 is the cheapest at 1K–4K **and** the strongest model. Thinking tokens ($7.50/1M on nb3) come on top. MINIMAL thinking is cheapest, HIGH is the most deliberate.

## Thinking level

| Model | Accepted | Notes |
| --- | --- | --- |
| nb3 | MINIMAL / MEDIUM (default) / HIGH | LOW is sent as MEDIUM. Thinking can't be turned off. |
| Flash | MINIMAL / LOW / MEDIUM / HIGH | |
| Pro | ignored | Locked at max. |

## Resolution decision

| Resolution | When to use |
| --- | --- |
| **512** | Throwaway drafts. Flash only. |
| **1K** | Default for new prompts. Web, social, internal. |
| **2K** | Blog hero, slides, email headers, handouts. |
| **4K** | Print, large displays, paid hero creative. |
| **8K** | nb3 only. Billboards, large-format print. Prefer `upscale_image` from a 2K winner. |

**Rule**: iterate at 1K, then `upscale_image` (2K/4K/8K) the final pick. Upscaling keeps the content and costs only the output tier. Re-generating at 4K re-rolls the image.

## Background (nb3)

- `background: 'transparent'` → real alpha PNG (stickers, logos, product cut-outs, manga SFX). Don't write "checkerboard" or "white background" in the prompt.
- `background: 'opaque'` → solid JPEG.
- omit / `'auto'` → model decides.

## Aspect ratio decision

| Use case | Aspect |
| --- | --- |
| Instagram/Twitter post | 1:1 |
| Blog hero, YouTube thumb, slide | 16:9 |
| Story, TikTok, reel | 9:16 |
| Pinterest / vertical magazine / manga page | 3:4 or 4:5 or 2:3 |
| Twitter header, email banner | 16:9 or 8:1 |
| Cinematic / desktop wallpaper | 21:9 |
| Web banner (full-width) | 8:1 or 4:1 |
| Vertical poster / webtoon strip | 1:8 or 1:4 |

Extreme ratios (8:1, 1:8, 4:1, 1:4) work on nb3 and Flash. Check one image at 1K before scaling.

## Number of images per call

- **1 (default)** for production.
- **2–4** only while exploring a new concept.

## Batch mode (when to use it)

`batch_generate_image` is async, ~24h delivery, **50% off** (nb3 1K = $0.017).

| | `generate_image` (sync) | `batch_generate_image` (async) |
| --- | --- | --- |
| Latency | seconds | up to 24h |
| Price | 1.0× | 0.5× |
| Max per call | numImages 1–4 | up to 100 requests |

Batch limits: **one model per job** (all requests must resolve to the same model), plain generation only (no `background`, 8K, `googleSearch` or the nb3 task tools).

**Pick batch when ALL of these hold:**
- You need ≥20 images.
- You can wait until tomorrow.
- You've validated the prompt template with 1–2 sync calls.

## Retry is automatic (don't roll your own)

Sync tools auto-retry on transient failures (timeout, network, 429, 5xx) up to 3 times. Permanent failures (auth, safety_block, bad_request, validation, no_image) fail immediately. **Never auto-retry on safety_block.**

## Cost-aware decision rules

- **Exploring options?** nb3 1K + numImages=4 once, then numImages=1.
- **One final hero?** 2K, then `upscale_image` to 4K only for print.
- **20+ similar images?** Validate at 1K, then `batch_generate_image`.
- **Same character / product across many images?** Anchor at 2K, then `edit_image` with that as reference (nb3: up to 4 characters + 10 objects).
- **Fix one small region?** `mask_edit_image` beats re-rolling the whole image.

## Hand-off

- Prompt structure / anti-patterns → `nano-banana-prompting`
- Marketing hero / OG / social → `marketing-hero`
- E-commerce product shots → `ecommerce-product-shot`
- Lifestyle product → `lifestyle-shot`
- Infographic / charts → `infographic`
- Same subject, N variants (color/angle/scene) → `generate-variants`
- New subject in the style of references → `style-transfer`
- Composite from named parts of multiple references → `combine-references`
- Upscale / enhance / restore → `upscale-or-restore`
- Blog article image set → `image-workflows-blog`
- Reacting to safety errors → `image-safety-handling`
