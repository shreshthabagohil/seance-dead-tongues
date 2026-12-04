/**
 * A model stuck in a loop must not count as a verified answer.
 * The two loops below are real outputs seen from Gemma 3 1B on the live site.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { verify, buildCorpusVocab } from '../../src/brain/verifier';
import type { Note } from '../../src/types';

const { getEngine, create } = vi.hoisted(() => ({ getEngine: vi.fn(), create: vi.fn() }));

vi.mock('../../src/llm/engine', () => ({
  getEngine: (...a: unknown[]) => getEngine(...a),
  resetEngine: vi.fn(),
}));

const notes: Note[] = JSON.parse(readFileSync('public/data/notes.json', 'utf-8'));
const n2 = notes.find((n) => n.id === 'N2')!;
const vocab = buildCorpusVocab([n2]);

const LOOP_WORD = Array(25).fill('REVERSE.').join(' ');
const LOOP_LEAD_IN =
  'Hear the old tongue speak — Hear the old tongue speak — Hear the old tongue speak — Hear the old tongue. ' +
  Array(9).fill('Hear the old.').join(' ');

afterEach(() => vi.restoreAllMocks());

describe('verify – repetition loops', () => {
  it.each([
    ['one word repeated', LOOP_WORD],
    ['the lead-in repeated', LOOP_LEAD_IN],
  ])('rejects %s', (_name, text) => {
    expect(verify(text, 'q', vocab, [n2.text])).toEqual({ ok: false, reason: 'repetition loop' });
  });

  it('still accepts a normal answer, even one that reuses a few small words', () => {
    const text = 'The spirit recalls: the SIZE function returns the length of the string as an integer.';
    expect(verify(text, 'q', vocab, [n2.text]).ok).toBe(true);
  });
});

describe('ask – a looping model answer falls back to the note text', () => {
  it('retries once, then answers from the note and logs the reason', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    create.mockResolvedValue({ choices: [{ message: { content: LOOP_WORD } }] });
    getEngine.mockResolvedValue({ chat: { completions: { create } }, interruptGenerate: vi.fn() });
    vi.resetModules();
    const { initPipeline, ask } = await import('../../src/brain/ask');
    initPipeline(notes);

    const r = await ask('what does the SIZE function return');

    expect(create).toHaveBeenCalledTimes(2);
    expect(r.message.content).not.toContain('REVERSE. REVERSE.');
    expect(r.message.content).toContain('The SIZE(s) function returns the length of string s');
    expect(vi.mocked(console.warn).mock.calls.join('\n')).toMatch(/repetition loop/);
  });
});
