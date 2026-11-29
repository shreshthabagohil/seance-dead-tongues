// ============================================================
// Séance: Dead Tongues — engine.ts
// WebLLM engine initialization and capability probe
// Model: gemma3-1b-it-q4f16_1-MLC (~711MB)
// ============================================================

import { CreateWebWorkerMLCEngine, type MLCEngine } from '@mlc-ai/web-llm';
import type { CapabilityResult } from '../types';

export const MODEL_ID = 'gemma3-1b-it-q4f16_1-MLC';

// ── Capability probe ──────────────────────────────────────────────────────

/**
 * Probe browser capabilities needed for WebLLM.
 * Returns a CapabilityResult with details on what is/isn't available.
 *
 * Probes:
 *   hasGpu        — navigator.gpu exists (WebGPU available)
 *   hasShaderF16  — adapter has 'shader-f16' feature (required for gemma3)
 *   hasStorage    — Cache API available (for model weight caching)
 *   hasModelInCache — model is already cached (skip download)
 */
export async function probeCapabilities(): Promise<CapabilityResult> {
  let hasGpu = false;
  let hasAdapter = false;
  let hasShaderF16 = false;
  let hasStorage = false;
  let hasModelInCache = false;

  // GPU check
  if (typeof navigator !== 'undefined' && 'gpu' in navigator) {
    hasGpu = true;
    try {
      const adapter = await (navigator as Navigator & { gpu: GPU }).gpu.requestAdapter();
      if (adapter) {
        hasAdapter = true;
        hasShaderF16 = adapter.features.has('shader-f16');
      }
    } catch (err) {
      console.warn('[engine] WebGPU adapter probe failed:', err);
    }
  }

  // Storage check (Cache API)
  if (typeof caches !== 'undefined') {
    hasStorage = true;
    // Check if model weights are cached
    try {
      const cacheNames = await caches.keys();
      // WebLLM caches under 'webllm/model' or similar
      for (const name of cacheNames) {
        if (name.includes('webllm') || name.includes('mlc') || name.includes(MODEL_ID)) {
          const cache = await caches.open(name);
          const keys = await cache.keys();
          if (keys.length > 0) {
            hasModelInCache = true;
            break;
          }
        }
      }
    } catch (err) {
      // Cache API exists but couldn't check — leave hasModelInCache false
      console.warn('[engine] Cache API probe failed:', err);
    }
  }

  let blocked: string | null = null;
  if (!hasGpu) blocked = 'WebGPU not available in this browser';
  else if (!hasAdapter) blocked = 'No WebGPU adapter available on this device';
  else if (!hasShaderF16) blocked = 'GPU adapter lacks shader-f16 feature (required for Gemma 3)';

  return { hasGpu, hasShaderF16, hasStorage, hasModelInCache, blocked };
}

// ── Engine singleton ──────────────────────────────────────────────────────

// Cache the in-flight promise (not the finished engine) so two quick calls
// share one worker instead of starting two ~711 MB loads.
let _enginePromise: Promise<MLCEngine> | null = null;

/**
 * Initialize (or return cached) WebLLM engine.
 *
 * @param onProgress  callback for download progress 0–100
 */
export function getEngine(
  onProgress: (pct: number) => void
): Promise<MLCEngine> {
  if (_enginePromise) return _enginePromise;

  const worker = new Worker(new URL('./llm.worker.ts', import.meta.url), { type: 'module' });

  _enginePromise = (
    CreateWebWorkerMLCEngine(
      worker,
      MODEL_ID,
      {
        initProgressCallback: (info) => {
          // info.progress is 0–1
          onProgress(Math.round(info.progress * 100));
        },
      },
      // chatOpts win over the model's mlc-chat-config.json AND the prebuilt
      // record's overrides. The record sets context_window_size: 4096 while the
      // model config ships sliding_window_size: 512; WebLLM throws
      // WindowSizeConfigurationError unless exactly one of them is -1.
      { context_window_size: 4096, sliding_window_size: -1 }
    ) as unknown as Promise<MLCEngine>
  ).catch((err) => {
    console.error('[engine] WebLLM engine failed to load:', err);
    worker.terminate();
    _enginePromise = null; // let the next call retry from scratch
    throw err;
  });

  return _enginePromise;
}
