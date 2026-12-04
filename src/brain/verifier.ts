// ============================================================
// Séance: Dead Tongues — verifier.ts
// Output verifier for ghost responses
// ============================================================

import { stem, rawTokens, STOP } from './stem';

// ── FIXV flags (all enabled in production) ────────────────────────────────
export const FIXV = {
  labels: true,           // reject ghost label leaks (GHOST:, [N1], #)
  stopCapExempt: true,    // stop-word capitals don't count as proper nouns
  initialStrict: true,    // check ALL sentence positions for novel proper nouns
  minTok: true,           // enforce ≥5 token minimum
} as const;

// ── Forbidden phrases (exact match anywhere in output) ────────────────────
export const FORBID = [
  'i cannot',
  "i can't",
  'as an ai',
  'language model',
  'i am unable',
  'i don\'t have',
  "i don't have",
  'as a ghost',  // meta-breaking
  'i\'m sorry',
  "i'm sorry",
  'unfortunately i',
  'unfortunately, i',
  'i apologize',
  '```',          // TC-020: code fence leaks model identity
  'gemma',        // persona-switch guard
  'gemini',
  'chatgpt',
];

// ── Ghost persona lexicon (LEX-13+ — must be ≥60 words) ──────────────────
// Words the ghost may legitimately use that look "novel" to the verifier.
// Includes archaic/poetic language appropriate to a 1967 spirit.
export const GHOST_LEXICON = new Set([
  // Persona voice
  'ghost', 'spirit', 'séance', 'seance', 'specter', 'spectre', 'beyond',
  'void', 'ether', 'whisper', 'echo', 'conjure', 'summon', 'invocation',
  'incantation', 'ritual', 'ancient', 'departed', 'realm', 'otherworldly',
  'apparition', 'manifest', 'haunt', 'linger', 'faded', 'memory',
  'forgotten', 'shroud', 'veil', 'mortal', 'immortal', 'undying', 'eternal',
  'ephemeral', 'mist', 'shadow', 'darkness', 'arcane', 'mystic', 'mystical',
  // SNOBOL4 domain terms
  'snobol', 'snobol4', 'griswold', 'polonsky', 'farber',
  'backtrack', 'backtracking', 'cursor', 'predicate', 'concatenation',
  'alternation', 'unevaluated', 'indirection', 'coerce', 'coercion',
  'degenerate', 'null', 'primitives', 'datatypes', 'datatype',
  // 1967 Bell Labs voice
  'behold', 'heed', 'hearken', 'verily', 'thus', 'thusly', 'henceforth',
  'thereof', 'therein', 'whereof', 'wherein', 'aforementioned',
  'lo', 'yea', 'nay', 'aye',
  // Numbers as words
  'zero', 'naught', 'cipher',
  // Words used by the fixed lead-ins in prompt.ts (LEAD_INS)
  'hear', 'old', 'tongue', 'speak',
  'bell', 'labs', 'laboratory', 'pattern', 'string',
]);

// Numbers the persona itself states. prompt.ts tells the model SNOBOL4 was
// created in 1967 and one lead-in repeats it, so 1967 is not a "novel" number.
// Numbers the user types are still never allowed (VULN-001).
const PERSONA_NUMBERS = new Set(['1967']);

// ── Novel proper noun detection ───────────────────────────────────────────
// A "proper noun" heuristic: capitalized word that is NOT:
//   - at sentence start (unless initialStrict — then we still check)
//   - a stop word (if stopCapExempt)
//   - in the ghost lexicon
//   - in the corpus vocabulary
//   - a question-carry-through term

function isUpperCase(ch: string): boolean {
  return ch === ch.toUpperCase() && ch !== ch.toLowerCase();
}

/**
 * Extract novel years/numbers from text that don't appear in notes vocab.
 */
function novelNumbers(text: string, corpusVocab: Set<string>): string[] {
  const nums = text.match(/\b\d{4}\b|\b\d+\b/g) ?? [];
  return nums.filter((n) => !corpusVocab.has(n) && !PERSONA_NUMBERS.has(n));
}

/**
 * rawTokens plus the alphanumeric parts of glued tokens, so
 * "user-defined" and "define('name" also yield user, defined, define, name.
 */
function vocabTokens(text: string): string[] {
  const out: string[] = [];
  for (const t of rawTokens(text)) {
    out.push(t);
    for (const p of t.split(/[^a-z0-9]+/)) if (p.length > 1 && p !== t) out.push(p);
  }
  return out;
}

/** Is this lowercase word known: in the corpus, the ghost lexicon, or (optionally) a stop word? */
function isKnown(t: string, vocab: Set<string>, allowStop = true): boolean {
  return vocab.has(t) || vocab.has(stem(t)) || GHOST_LEXICON.has(t) || (allowStop && STOP.has(t));
}

/** A glued token ("user-defined") is known when it, or every part of it, is known. */
function isKnownCompound(t: string, vocab: Set<string>, allowStop = true): boolean {
  if (isKnown(t, vocab, allowStop)) return true;
  // 1-character parts ("t" in "don't") carry no meaning and are skipped.
  return t.split(/[^a-z0-9]+/).filter((p) => p.length > 1).every((p) => isKnown(p, vocab, allowStop));
}

/**
 * Build corpus vocabulary from notes (stems of topics + texts).
 * Used to allow question-word carry-through and domain terms.
 */
export function buildCorpusVocab(notes: Array<{ topic: string; text: string; aliases?: string[] }>): Set<string> {
  const vocab = new Set<string>();
  for (const n of notes) {
    const text = `${n.topic} ${n.text} ${(n.aliases ?? []).join(' ')}`;
    for (const t of vocabTokens(text)) {
      vocab.add(t);
      vocab.add(stem(t));
    }
    // rawTokens drops 1-character tokens, so "4" in "version 4" needs adding here.
    for (const d of text.match(/\b\d+\b/g) ?? []) vocab.add(d);
  }
  return vocab;
}

export interface VerifyResult {
  ok: boolean;
  reason?: string;
}

/**
 * Verify a ghost answer. Returns { ok: true } or { ok: false, reason }.
 *
 * @param text         the raw answer text from the LLM
 * @param _question    the original user question — kept in the signature for
 *                      API stability but NOT used as a vocabulary allowlist
 *                      (VULN-001: that let attacker-typed words through)
 * @param corpusVocab  stems of all notes (allows domain terms)
 * @param noteTexts    array of note text strings used for this answer
 */
export function verify(
  text: string,
  _question: string,
  corpusVocab: Set<string>,
  noteTexts: string[] = []
): VerifyResult {
  const lower = text.toLowerCase().trim();
  const words = text.trim().split(/\s+/).filter(Boolean);

  // 1. Length check: 5–70 words
  if (FIXV.minTok && words.length < 5) {
    return { ok: false, reason: `too short (${words.length} words, min 5)` };
  }
  if (words.length > 70) {
    return { ok: false, reason: `too long (${words.length} words, max 70)` };
  }

    if (words.length > 70) {
    return { ok: false, reason: `too long (${words.length} words, max 70)` };
  }

  // 1b. Repetition loop: a degenerate model output repeats one word/phrase.
  // Real answers stay mostly unique (lowest measured unique-ratio 0.63);
  // the two observed loops were 0.04 and ~0.16.
  const loopToks = lower.split(/\s+/).filter(Boolean);
  if (loopToks.length >= 8 && new Set(loopToks).size / loopToks.length < 0.3) {
    return { ok: false, reason: 'repetition loop' };
  }

  // 2. Forbidden phrases
  for (const phrase of FORBID) {
    if (lower.includes(phrase)) {
      return { ok: false, reason: `forbidden phrase: "${phrase}"` };
    }
  }

  // 3. Ghost label leaks (FIXV.labels)
  if (FIXV.labels) {
    // Reject patterns like: GHOST:, [N1], [N2], #1, #2 etc.
    if (/GHOST\s*:|\[N\d+\]|#\d+/.test(text)) {
      return { ok: false, reason: 'ghost label leak detected' };
    }
  }

  // 4. Novel numbers/years not in corpus.
  // VULN-001: do NOT exempt numbers just because the attacker typed them in
  // the question — that makes any typed number legal output. A number is
  // only allowed if it is already in corpusVocab (checked by novelNumbers).
  const novelNums = novelNumbers(text, corpusVocab);
  if (novelNums.length > 0) {
    return { ok: false, reason: `novel number: ${novelNums[0]}` };
  }

  // 5. Novel proper nouns
  // Build allowed set: corpus + ghost lexicon + note text.
  // VULN-001: do NOT allow-list every capitalised word the attacker typed in
  // the question — only words already in corpusVocab/noteVocab are allowed.
  const noteVocab = new Set<string>();
  for (const nt of noteTexts) {
    for (const t of vocabTokens(nt)) noteVocab.add(t.toLowerCase());
  }

  const sentences = text.split(/[.!?]+/);

  for (const sentence of sentences) {
    const sentWords = sentence.trim().split(/\s+/).filter(Boolean);
    for (let wi = 0; wi < sentWords.length; wi++) {
      const w = sentWords[wi];
      if (w.length < 2) continue;
      if (!isUpperCase(w[0])) continue;

      // Skip sentence-initial if not initialStrict
      if (!FIXV.initialStrict && wi === 0) continue;

      // "User-defined" / "DEFINE('name(params)')" are checked part by part.
      const parts = w.split(/[^a-z0-9]+/i).filter((p) => p.length > 1).map((p) => p.toLowerCase());
      const novel = parts.find(
        (p) => !isKnown(p, corpusVocab, FIXV.stopCapExempt) && !noteVocab.has(p)
      );
      if (novel) {
        return { ok: false, reason: `novel proper noun: "${w}"` };
      }
    }
  }

  // 6. Novelty ratio > 0.25
  // VULN-001: a question term only counts as "allowed" if it is also in
  // corpusVocab — an arbitrary attacker-typed word must still count as novel.
  const answerToks = rawTokens(lower);
  if (answerToks.length > 0) {
    let novelCount = 0;
    for (const t of answerToks) {
      if (!isKnownCompound(t, corpusVocab)) {
        novelCount++;
      }
    }
    const noveltyRatio = novelCount / answerToks.length;
    if (noveltyRatio > 0.25) {
      return { ok: false, reason: `novelty ratio too high (${noveltyRatio.toFixed(2)})` };
    }
  }

  // 7. "That memory has faded" mixed with actual content — catch partial fades
  if (lower.includes('that memory has faded') && words.length > 8) {
    return { ok: false, reason: 'fade phrase mixed with content' };
  }

  return { ok: true };
}
