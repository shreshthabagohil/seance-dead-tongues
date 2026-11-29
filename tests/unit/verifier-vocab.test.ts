/**
 * Verifier vocabulary fixes: single-digit numbers, glued tokens like
 * "user-defined", and the fixed ghost lead-ins from prompt.ts.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { verify, buildCorpusVocab } from '../../src/brain/verifier';
import type { Note } from '../../src/types';

const notes: Note[] = JSON.parse(readFileSync('public/data/notes.json', 'utf-8'));
const n7 = notes.find((n) => n.id === 'N7')!;

const LEAD_INS = [
  'In the language of pattern and string, ',
  'From the Bell Labs laboratory of 1967, ',
  'The spirit recalls: ',
  'Hear the old tongue speak — ',
  'From beyond the veil of time, ',
  'The ghost of SNOBOL4 intones: ',
];

describe('buildCorpusVocab', () => {
  it('keeps single-digit numbers from the note text', () => {
    const vocab = buildCorpusVocab([{ topic: 'x', text: 'It shipped as version 4 in the end.' }]);
    expect(vocab.has('4')).toBe(true);
  });

  it('adds the parts of glued tokens', () => {
    const vocab = buildCorpusVocab([{ topic: 'x', text: "Use DEFINE('name(params)') for user-defined functions." }]);
    for (const w of ['define', 'name', 'params', 'user', 'defined']) expect(vocab.has(w)).toBe(true);
  });
});

describe('verify – note text with every lead-in', () => {
  it('accepts each lead-in followed by a clean sentence from its own note', () => {
    const failures: string[] = [];
    for (const n of notes) {
      const vocab = buildCorpusVocab([n]);
      const sentences = n.text
        .split(/(?<=[.!?])\s+/)
        .filter((s) => { const c = s.split(/\s+/).length; return c >= 6 && c <= 40; });
      for (const s of sentences) {
        for (const lead of LEAD_INS) {
          const r = verify(lead + s, 'q', vocab, [n.text]);
          if (!r.ok) failures.push(`${n.id} | ${lead.slice(0, 14)} | ${r.reason}`);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('accepts an N7 answer that contains the digit 4', () => {
    const vocab = buildCorpusVocab([n7]);
    const sentence = n7.text.split(/(?<=[.!?])\s+/).find((s) => /\b4\b/.test(s))!;
    expect(sentence).toBeTruthy();
    expect(verify(`The spirit recalls: ${sentence}`, 'q', vocab, [n7.text]).ok).toBe(true);
  });
});

describe('verify – still rejects invented content', () => {
  const vocab = buildCorpusVocab([n7]);
  const run = (t: string) => verify(t, 'q', vocab, [n7.text]);

  it('rejects a number that is not in the notes', () => {
    expect(run('The spirit recalls: SNOBOL4 was created in 1999 by the ghost of an old language.').reason)
      .toMatch(/novel number: 1999/);
  });

  it('rejects a single-digit number that is not in the notes', () => {
    expect(run('The spirit recalls: SNOBOL4 has exactly 7 kinds of pattern in its old tongue.').ok).toBe(false);
  });

  it('rejects a proper noun that is not in the notes', () => {
    expect(run('The spirit recalls: Python handles strings better than the old tongue ever could.').reason)
      .toMatch(/novel proper noun: "Python"/);
  });

  it('rejects a hyphenated proper noun built from unknown parts', () => {
    expect(run('The spirit recalls: Zorp-flange is the pattern of the old tongue today.').ok).toBe(false);
  });
});
