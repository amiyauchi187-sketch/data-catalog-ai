// 質問への回答（5.7）の評価の指標。純粋関数だけを置き、単体テストで確かめる。
// 本物のAPIを呼ぶ実行部分は scripts/eval-qa.ts にある。

import { COVERAGES, type Coverage } from './answer-schema.ts';
import type { ModelCall } from './claude-call.ts';

export type EvalCase = {
  id: number;
  question: string;
  /** 問題の中の呼び名（eval/qa-cases.json の datasets で開発用DBの名称に直す） */
  expected_datasets: string[];
  expected_coverage: Coverage;
  expected_missing_keywords?: string[];
};

/** 1問を1つの役割で実行した結果。エラーになった問題は coverage を 'error' にする */
export type CaseOutcome = {
  caseId: number;
  coverage: Coverage | 'error';
  /** 以下はすべて開発用DBでの名称 */
  expectedNames: string[];
  retrievedNames: string[];
  citedNames: string[];
  missingData: string[];
  error?: string;
};

export type Ratio = { hit: number; total: number };

export type ConfusionMatrix = Record<Coverage, Record<Coverage | 'error', number>>;

export type EvalMetrics = {
  coverageAccuracy: Ratio;
  confusion: ConfusionMatrix;
  retrievalRecall: Ratio;
  citationRecall: Ratio;
  citationPrecision: Ratio;
  missingMatch: Ratio;
  errors: number;
};

/** 問題の中の呼び名を、開発用DBの名称に直す。対応がなければ日本語のエラー */
export function toDbNames(names: string[], mapping: Record<string, string>): string[] {
  return names.map((name) => {
    const dbName = mapping[name];
    if (!dbName) throw new Error(`データセットの呼び名「${name}」の対応が eval/qa-cases.json の datasets にありません`);
    return dbName;
  });
}

/** 割合を 0〜1 で返す。分母が0なら null */
export function rate(r: Ratio): number | null {
  return r.total === 0 ? null : r.hit / r.total;
}

function countIn(names: string[], expected: string[]): number {
  const set = new Set(expected);
  return new Set(names.filter((n) => set.has(n))).size;
}

function emptyConfusion(): ConfusionMatrix {
  const row = (): Record<Coverage | 'error', number> => ({ full: 0, partial: 0, none: 0, error: 0 });
  return { full: row(), partial: row(), none: row() };
}

/** coverage の正解率と混同行列（行＝正解、列＝返した値） */
export function coverageMetrics(
  cases: EvalCase[],
  outcomes: CaseOutcome[],
): { accuracy: Ratio; confusion: ConfusionMatrix } {
  const confusion = emptyConfusion();
  let hit = 0;
  for (const o of outcomes) {
    const expected = findCase(cases, o.caseId).expected_coverage;
    confusion[expected][o.coverage] += 1;
    if (o.coverage === expected) hit += 1;
  }
  return { accuracy: { hit, total: outcomes.length }, confusion };
}

/** 検索の再現率：正解のデータセットのうち検索結果に入った割合（正解が「なし」の問題は除く） */
export function retrievalRecall(outcomes: CaseOutcome[]): Ratio {
  return sumRatios(outcomes.map((o) => ({ hit: countIn(o.retrievedNames, o.expectedNames), total: o.expectedNames.length })));
}

/** 引用の再現率：正解のデータセットのうち引用された割合 */
export function citationRecall(outcomes: CaseOutcome[]): Ratio {
  return sumRatios(outcomes.map((o) => ({ hit: countIn(o.citedNames, o.expectedNames), total: o.expectedNames.length })));
}

/** 引用の適合率：引用したデータセットのうち正解だった割合 */
export function citationPrecision(outcomes: CaseOutcome[]): Ratio {
  return sumRatios(outcomes.map((o) => ({ hit: countIn(o.citedNames, o.expectedNames), total: new Set(o.citedNames).size })));
}

/** 足りないデータの一致：expected_missing_keywords のある問題で、その言葉が missing_data のどれかに含まれた割合 */
export function missingMatch(cases: EvalCase[], outcomes: CaseOutcome[]): Ratio {
  const ratios = outcomes.map((o) => {
    const keywords = findCase(cases, o.caseId).expected_missing_keywords ?? [];
    const hit = keywords.filter((k) => o.missingData.some((m) => m.includes(k))).length;
    return { hit, total: keywords.length };
  });
  return sumRatios(ratios);
}

export function evaluate(cases: EvalCase[], outcomes: CaseOutcome[]): EvalMetrics {
  const coverage = coverageMetrics(cases, outcomes);
  return {
    coverageAccuracy: coverage.accuracy,
    confusion: coverage.confusion,
    retrievalRecall: retrievalRecall(outcomes),
    citationRecall: citationRecall(outcomes),
    citationPrecision: citationPrecision(outcomes),
    missingMatch: missingMatch(cases, outcomes),
    errors: outcomes.filter((o) => o.coverage === 'error').length,
  };
}

function sumRatios(ratios: Ratio[]): Ratio {
  return ratios.reduce((acc, r) => ({ hit: acc.hit + r.hit, total: acc.total + r.total }), { hit: 0, total: 0 });
}

function findCase(cases: EvalCase[], id: number): EvalCase {
  const found = cases.find((c) => c.id === id);
  if (!found) throw new Error(`評価の問題 ${id} が見つかりません`);
  return found;
}

/** 問題ファイルの中身を確かめて型を付ける。形が違えば日本語のエラー */
export function parseCases(raw: unknown): { cases: EvalCase[]; datasets: Record<string, string> } {
  const obj = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  if (!Array.isArray(obj.cases)) throw new Error('評価の問題ファイルに cases がありません');
  if (typeof obj.datasets !== 'object' || obj.datasets === null) throw new Error('評価の問題ファイルに datasets がありません');
  for (const c of obj.cases as EvalCase[]) {
    if (!COVERAGES.includes(c.expected_coverage)) throw new Error(`問題 ${c.id} の expected_coverage が正しくありません`);
  }
  return { cases: obj.cases as EvalCase[], datasets: obj.datasets as Record<string, string> };
}

// ---- トークン数と費用 ----

/** 100万トークンあたりの料金（米ドル、Anthropic API の標準料金。2026-11 時点） */
export const PRICES_PER_MTOK: Record<string, { input: number; output: number }> = {
  'claude-haiku-4-5': { input: 1, output: 5 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-sonnet-5': { input: 2, output: 10 },
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-opus-5': { input: 5, output: 25 },
  'claude-opus-4-8': { input: 5, output: 25 },
};

export type ModelUsage = { model: string; calls: number; input_tokens: number; output_tokens: number; cost: number | null };

/** 1回分の費用（米ドル）。料金表にないモデルは null */
export function costOf(model: string, input: number, output: number): number | null {
  // 日付付きの名前で返ってきても料金表を引けるよう、末尾の日付を外す
  const price = PRICES_PER_MTOK[model] ?? PRICES_PER_MTOK[model.replace(/-\d{8}$/, '')];
  if (!price) return null;
  return (input * price.input + output * price.output) / 1_000_000;
}

/** モデルごとに呼び出し回数とトークン数を合計し、費用の目安を付ける */
export function summarizeUsage(calls: ModelCall[]): ModelUsage[] {
  const byModel = new Map<string, { calls: number; input_tokens: number; output_tokens: number }>();
  for (const c of calls) {
    const u = byModel.get(c.model) ?? { calls: 0, input_tokens: 0, output_tokens: 0 };
    u.calls += 1;
    u.input_tokens += c.input_tokens;
    u.output_tokens += c.output_tokens;
    byModel.set(c.model, u);
  }
  return [...byModel.entries()]
    .map(([model, u]) => ({ model, ...u, cost: costOf(model, u.input_tokens, u.output_tokens) }))
    .sort((a, b) => a.model.localeCompare(b.model));
}
