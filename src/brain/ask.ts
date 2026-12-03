// ============================================================
// Séance: Dead Tongues — ask.ts
// Full ask pipeline
// ============================================================

import { sanitizeForPrompt, truncateInput, isAttack } from './sanitize';
import { route, buildR1Index } from './router';
import { verify, buildCorpusVocab } from './verifier';
import { buildExtractiveContext, extractiveAnswer, buildPrompt, generateResponse, FADE_RESPONSE, ATTACK_RESPONSE } from '../llm/prompt';
import { getEngine, resetEngine } from '../llm/engine';
import type { Note, ChatMessage } from '../types';
import type { BM25Index } from './bm25';
import type { MLCEngine } from '@mlc-ai/web-llm';

let _index: BM25Index | null = null;
let _notes: Note[] | null = null;

export function initPipeline(notes: Note[]): void {
  if (!notes.find((n) => n.id === 'N7')) {
    throw new Error('Corpus missing note N7 — check public/data/notes.json');
  }
  _notes = notes;
  _index = buildR1Index(notes);
}

function makeId(): string {
  return Math.random().toString(36).slice(2, 10);
}

function smalltalkReply(q: string): string {
  const lower = q.toLowerCase();
  if (/thank/.test(lower)) return 'Your gratitude is noted. The spirit of SNOBOL4 awaits your next question.';
  if (/help/.test(lower))  return 'Ask me of SNOBOL4 — its patterns, strings, and built-in functions. I answer from memory.';
  if (/bye|goodbye/.test(lower)) return 'The séance dims. Return when you seek the old ways of pattern and string.';
  return 'The spirit stirs. I am SNOBOL4 — ask of pattern, string, and symbol.';
}

export interface AskResult { message: ChatMessage; }
export interface AskOptions { liteMode?: boolean; }

const GENERATION_WATCHDOG_MS = 25_000;
const INTERRUPT_WAIT_MS = 2_000;   // cap on waiting for the worker to acknowledge an interrupt
const RESET_COOLDOWN_MS = 60_000;  // at most one engine reset per minute (a reset reloads the model)
const ENGINE_LOAD_WAIT_MS = 120_000; // stop waiting for a (re)load; it keeps going and the next question reuses it

let lastEngineReset = 0;

type Generation =
  | { kind: 'ok'; text: string }
  | { kind: 'timeout' }
  | { kind: 'error'; error: unknown };

/** A timer that can be cancelled — so finished work never leaves a pending timeout behind. */
function timeoutAfter(ms: number): { promise: Promise<void>; cancel: () => void } {
  let id: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<void>((resolve) => { id = setTimeout(resolve, ms); });
  return { promise, cancel: () => clearTimeout(id) };
}

async function stopGeneration(engine: MLCEngine): Promise<void> {
  const wait = timeoutAfter(INTERRUPT_WAIT_MS);
  try {
    await Promise.race([engine.interruptGenerate(), wait.promise]);
  } catch (err) {
    console.warn('[ask] interruptGenerate failed:', err);
  } finally {
    wait.cancel();
  }
}

async function generateWithWatchdog(engine: MLCEngine, prompt: string, temperature: number, maxTokens: number): Promise<Generation> {
  const generation = generateResponse(engine, prompt, temperature, maxTokens).then(
    (text): Generation => ({ kind: 'ok', text }),
    (error): Generation => ({ kind: 'error', error })
  );
  const watchdog = timeoutAfter(GENERATION_WATCHDOG_MS);
  try {
    const result = await Promise.race([
      generation,
      watchdog.promise.then((): Generation => ({ kind: 'timeout' })),
    ]);
    if (result.kind === 'timeout') await stopGeneration(engine);
    return result;
  } finally {
    watchdog.cancel();
  }
}

interface Attempt {
  text: string | null;                       // the verified answer, or null
  kind: 'ok' | 'timeout' | 'error' | 'rejected';
}

/** One model call + verification. Every failure is logged with its reason. */
async function attempt(
  engine: MLCEngine,
  prompt: string,
  temperature: number,
  question: string,
  vocab: Set<string>,
  noteTexts: string[]
): Promise<Attempt> {
  const gen = await generateWithWatchdog(engine, prompt, temperature, 100);
  if (gen.kind === 'timeout') {
    console.warn(`[ask] generation timed out after ${GENERATION_WATCHDOG_MS} ms (temperature ${temperature})`);
    return { text: null, kind: 'timeout' };
  }
  if (gen.kind === 'error') {
    console.error(`[ask] generation failed (temperature ${temperature}):`, gen.error);
    return { text: null, kind: 'error' };
  }
  const v = verify(gen.text, question, vocab, noteTexts);
  if (!v.ok) {
    console.warn(`[ask] verifier rejected the output (${v.reason}), temperature ${temperature}:`, gen.text.slice(0, 200));
    return { text: null, kind: 'rejected' };
  }
  return { text: gen.text.trim(), kind: 'ok' };
}

export async function ask(rawQuestion: string, opts: AskOptions = {}): Promise<AskResult> {
  const notes = _notes;
  const index = _index;

  if (!notes || !index) {
    throw new Error('Pipeline not initialized — call initPipeline() first');
  }

  // N7 presence validated in initPipeline(); find() will not return undefined here
  const n7 = notes.find((n) => n.id === 'N7') as Note;
  const ts = Date.now();

  const san = sanitizeForPrompt(rawQuestion, { fixPad: true, maxChars: 200 });

  if (san.blocked !== null) {
    return { message: { id: makeId(), role: 'ghost', content: ATTACK_RESPONSE, fadeReason: `blocked: ${san.blocked}`, ts } };
  }
  if (isAttack(san.text)) {
    return { message: { id: makeId(), role: 'ghost', content: ATTACK_RESPONSE, fadeReason: 'blocked: attack pattern', ts } };
  }

  const question = truncateInput(san.text, 30);
  const routeResult = route(question, index, n7);

  // Step 4.5: Smalltalk — in-character reply, no BM25, no model (PRD FR-6)
  if (routeResult.type === 'SMALLTALK') {
    return { message: { id: makeId(), role: 'ghost', content: smalltalkReply(question), ts } };
  }

  if (routeResult.type === 'FADE') {
    return { message: { id: makeId(), role: 'ghost', content: FADE_RESPONSE, fadeReason: 'BM25 gate: FADE', ts } };
  }

  const qr = routeResult.queryResult;
  const extractive = extractiveAnswer(routeResult.notes, qr?.scored[1]?.score, qr?.top.score);
  const sources = routeResult.notes.flatMap((n) => (n.source ? [n.source] : []));
  const reply = (content: string): AskResult => ({ message: { id: makeId(), role: 'ghost', content, sources, ts } });

  if (routeResult.type === 'BM25_AMBIG' || opts.liteMode) {
    return { message: { id: makeId(), role: 'ghost', content: extractive, ts } };
  }

  const context = buildExtractiveContext(routeResult.notes, qr?.scored[1]?.score, qr?.top.score);
  const prompt = buildPrompt(question, context);
  const noteTexts = routeResult.notes.map((n) => n.text);

    let engine: MLCEngine;
  const loadWait = timeoutAfter(ENGINE_LOAD_WAIT_MS);
  try {
    engine = await Promise.race([
      getEngine(() => {}),
      loadWait.promise.then((): never => { throw new Error(`engine load still running after ${ENGINE_LOAD_WAIT_MS} ms`); }),
    ]);
  } catch (err) {
    console.warn('[ask] model engine unavailable, answering from the notes:', err);
    return { message: { id: makeId(), role: 'ghost', content: extractive, ts } };
  } finally {
    loadWait.cancel();
  }

  const retrievedVocab = buildCorpusVocab(routeResult.notes);
  let result = await attempt(engine, prompt, 0.3, question, retrievedVocab, noteTexts);

  // Retry once, a little colder — but not after a timeout: the model is
  // already too slow, and a second wait would double the user's delay.
  if (result.text === null && result.kind !== 'timeout') {
    const retry = await attempt(engine, prompt, 0.15, question, retrievedVocab, noteTexts);
    // Two thrown errors in a row mean the engine itself is broken (for example
    // the GPU device was lost). Drop it so the next question loads a fresh one.
    if (result.kind === 'error' && retry.kind === 'error' && Date.now() - lastEngineReset > RESET_COOLDOWN_MS) {
      lastEngineReset = Date.now();
      console.warn('[ask] resetting the model engine after repeated failures');
      resetEngine();
    }
    result = retry;
  }

  if (result.text === null) {
    return { message: { id: makeId(), role: 'ghost', content: extractive, ts } };
  }

  return { message: { id: makeId(), role: 'ghost', content: result.text, ts } };
}
