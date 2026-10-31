import type { AsrConfig, AsrModel } from './asr.js';
import type { RecordingDetail } from './catalog.js';

export type MetricProfile = 'ru-basic-v1' | 'verbatim-v1';
export const profileRules: Record<MetricProfile, string> = {
  'ru-basic-v1': 'NFC; нижний регистр; ё=е; пунктуация разделяет слова; числа не переписываются; CER без пробелов; оговорки сохраняются.',
  'verbatim-v1': 'NFC; регистр и пунктуация сохраняются; пробельные последовательности сжимаются; CER без пробелов; числа не переписываются.',
};
export interface EditCounts { substitutions: number; deletions: number; insertions: number; reference: number }
export interface Score { words: EditCounts; characters: EditCounts }
export type ItemStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'skipped';
export interface EvaluationItem {
  ordinal: number; source: RecordingDetail; runId: string | null; status: ItemStatus;
  hypothesis: string; reason: string; score: Score | null; totalMs: number | null; coldModel: boolean | null;
}
export interface EvaluationReport {
  id: string; createdAt: string; finishedAt: string | null; status: 'running' | 'completed' | 'cancelled' | 'interrupted';
  profile: MetricProfile; rules: string; config: AsrConfig; mode: 'new' | 'latest'; items: EvaluationItem[];
}
export interface EvaluationRequest { ids: string[]; profile: MetricProfile; threads: 4 | 8; mode: 'new' | 'latest'; model?: AsrModel }

export function normalize(text: string, profile: MetricProfile): string {
  const nfc = text.normalize('NFC');
  if (profile === 'verbatim-v1') return nfc.trim().replace(/\s+/gu, ' ');
  if (profile !== 'ru-basic-v1') throw new Error('Неизвестный профиль нормализации.');
  // Keep decimal punctuation inside numbers: 2,5 must not silently become 25.
  return (nfc.toLocaleLowerCase('ru').replace(/ё/gu, 'е').match(/[+-]?\p{N}+(?:[.,:]\p{N}+)*(?:%|‰)?|[\p{L}\p{M}\p{N}]+/gu) ?? []).join(' ');
}

// Equal-cost ties: substitution, deletion, insertion. Rolling rows bound memory.
export function editCounts(reference: string[], hypothesis: string[]): EditCounts {
  const width = hypothesis.length + 1;
  let prev = Array.from({ length: 4 }, () => new Uint32Array(width));
  for (let j = 0; j < width; j++) { prev[0][j] = j; prev[3][j] = j; }
  for (let i = 1; i <= reference.length; i++) {
    const curr = Array.from({ length: 4 }, () => new Uint32Array(width));
    curr[0][0] = i; curr[2][0] = i;
    for (let j = 1; j < width; j++) {
      const mismatch = Number(reference[i - 1] !== hypothesis[j - 1]);
      let source = prev, index = j - 1, operation = mismatch ? 1 : 0;
      let cost = prev[0][j - 1] + mismatch;
      if (prev[0][j] + 1 < cost) { source = prev; index = j; operation = 2; cost = prev[0][j] + 1; }
      if (curr[0][j - 1] + 1 < cost) { source = curr; index = j - 1; operation = 3; cost = curr[0][j - 1] + 1; }
      curr[0][j] = cost;
      for (let k = 1; k < 4; k++) curr[k][j] = source[k][index] + Number(operation === k);
    }
    prev = curr;
  }
  const j = hypothesis.length;
  return { substitutions: prev[1][j], deletions: prev[2][j], insertions: prev[3][j], reference: reference.length };
}

export function scoreText(source: Pick<RecordingDetail, 'referenceStatus' | 'referenceText'>, text: string, profile: MetricProfile): { score: Score | null; reason: string } {
  if (source.referenceStatus !== 'verified') return { score: null, reason: source.referenceStatus === 'excluded' ? 'Исключено вручную' : 'Эталон не проверен по аудио' };
  if (/\[(?:неразборчиво|нрзб)\]/iu.test(source.referenceText)) return { score: null, reason: 'В эталоне есть неразборчивый фрагмент' };
  const reference = normalize(source.referenceText, profile), hypothesis = normalize(text, profile);
  if (!reference) return { score: null, reason: 'Эталон пуст после нормализации' };
  const rc = Array.from(reference.replace(/\s/gu, '')), hc = Array.from(hypothesis.replace(/\s/gu, ''));
  if (rc.length > 4000 || hc.length > 4000) return { score: null, reason: 'Текст превышает лимит оценки 4000 символов' };
  return { score: { words: editCounts(reference.split(' '), hypothesis ? hypothesis.split(' ') : []), characters: editCounts(rc, hc) }, reason: '' };
}

export const errorRate = (counts: EditCounts) => counts.reference ? (counts.substitutions + counts.deletions + counts.insertions) / counts.reference : null;
export function summarize(report: EvaluationReport) {
  const words: EditCounts = { substitutions: 0, deletions: 0, insertions: 0, reference: 0 }, characters = { ...words };
  const scored = report.items.filter(item => item.score);
  for (const item of scored) for (const key of ['substitutions', 'deletions', 'insertions', 'reference'] as const) {
    words[key] += item.score!.words[key]; characters[key] += item.score!.characters[key];
  }
  const latency = (cold: boolean) => {
    const times = report.items.filter(item => item.status === 'completed' && item.coldModel === cold && item.totalMs !== null).map(item => item.totalMs!).sort((a,b) => a-b);
    const n = times.length;
    return { n, median: n ? (times[Math.floor((n-1)/2)] + times[Math.floor(n/2)]) / 2 : null, p95: n ? times[Math.ceil(n * .95) - 1] : null };
  };
  return { words, characters, wer: errorRate(words), cer: errorRate(characters), scored: scored.length, selected: report.items.length,
    failures: report.items.filter(item => item.status === 'failed').length, cold: latency(true), warm: latency(false) };
}
