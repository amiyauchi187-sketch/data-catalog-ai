// 評価の指標（src/lib/qa/evaluate.ts）の単体テスト。データはすべて架空のもの。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  citationPrecision,
  citationRecall,
  costOf,
  evaluate,
  missingMatch,
  parseCases,
  rate,
  retrievalRecall,
  summarizeUsage,
  toDbNames,
  type CaseOutcome,
  type EvalCase,
} from '../../src/lib/qa/evaluate.ts';

const CASES: EvalCase[] = [
  { id: 1, question: '架空の質問1', expected_datasets: ['会員', '注文'], expected_coverage: 'full' },
  { id: 2, question: '架空の質問2', expected_datasets: [], expected_coverage: 'none' },
  { id: 3, question: '架空の質問3', expected_datasets: ['注文'], expected_coverage: 'partial', expected_missing_keywords: ['天気'] },
];

function outcome(caseId: number, over: Partial<CaseOutcome>): CaseOutcome {
  return { caseId, coverage: 'full', expectedNames: [], retrievedNames: [], citedNames: [], missingData: [], ...over };
}

const OUTCOMES: CaseOutcome[] = [
  outcome(1, { coverage: 'full', expectedNames: ['会員', '注文'], retrievedNames: ['会員', '店舗'], citedNames: ['会員', '店舗'] }),
  outcome(2, { coverage: 'full', retrievedNames: ['店舗'], citedNames: ['店舗'] }),
  outcome(3, { coverage: 'partial', expectedNames: ['注文'], retrievedNames: ['注文'], citedNames: ['注文'], missingData: ['日ごとの天気のデータ'] }),
];

test('呼び名を開発用DBの名称に直し、対応がなければエラー', () => {
  assert.deepEqual(toDbNames(['会員'], { 会員: 'members' }), ['members']);
  assert.throws(() => toDbNames(['商品'], { 会員: 'members' }), /商品/);
});

test('coverage の正解率と混同行列', () => {
  const m = evaluate(CASES, OUTCOMES);
  assert.deepEqual(m.coverageAccuracy, { hit: 2, total: 3 });
  assert.equal(m.confusion.none.full, 1);
  assert.equal(m.confusion.full.full, 1);
  assert.equal(m.errors, 0);
});

test('エラーになった問題は不正解として数え、混同行列のエラー列に入る', () => {
  const m = evaluate(CASES, [outcome(1, { coverage: 'error', expectedNames: ['会員', '注文'] })]);
  assert.deepEqual(m.coverageAccuracy, { hit: 0, total: 1 });
  assert.equal(m.confusion.full.error, 1);
  assert.equal(m.errors, 1);
  assert.deepEqual(m.retrievalRecall, { hit: 0, total: 2 });
});

test('検索の再現率は正解が「なし」の問題を分母に入れない', () => {
  assert.deepEqual(retrievalRecall(OUTCOMES), { hit: 2, total: 3 });
});

test('引用の再現率と適合率', () => {
  assert.deepEqual(citationRecall(OUTCOMES), { hit: 2, total: 3 });
  // 引用は 会員・店舗／店舗／注文 の4件、うち正解は 会員・注文 の2件
  assert.deepEqual(citationPrecision(OUTCOMES), { hit: 2, total: 4 });
});

test('足りないデータの一致は、言葉が missing_data のどれかに含まれるかで見る', () => {
  assert.deepEqual(missingMatch(CASES, OUTCOMES), { hit: 1, total: 1 });
  assert.deepEqual(missingMatch(CASES, [outcome(3, { missingData: ['来店数'] })]), { hit: 0, total: 1 });
});

test('割合は分母が0なら null', () => {
  assert.equal(rate({ hit: 0, total: 0 }), null);
  assert.equal(rate({ hit: 1, total: 4 }), 0.25);
});

test('問題ファイルの形を確かめる', () => {
  assert.throws(() => parseCases({ datasets: {} }), /cases/);
  assert.throws(() => parseCases({ cases: [] }), /datasets/);
  assert.throws(() => parseCases({ datasets: {}, cases: [{ id: 1, expected_coverage: 'maybe' }] }), /問題 1/);
  assert.equal(parseCases({ datasets: {}, cases: CASES }).cases.length, 3);
});

test('モデルごとにトークン数を合計し、費用の目安を付ける', () => {
  const usage = summarizeUsage([
    { model: 'claude-sonnet-5-5', input_tokens: 1000, output_tokens: 500 },
    { model: 'claude-haiku-4-5', input_tokens: 400, output_tokens: 100 },
    { model: 'claude-sonnet-5-5', input_tokens: 2000, output_tokens: 500 },
  ]);
  assert.deepEqual(usage.map((u) => [u.model, u.calls, u.input_tokens, u.output_tokens]), [
    ['claude-haiku-4-5', 1, 400, 100],
    ['claude-sonnet-5-5', 2, 3000, 1000],
  ]);
  // Sonnet 5.5：入力 $2、出力 $10（100万トークンあたり）
  assert.equal(usage[1].cost, (3000 * 2 + 1000 * 10) / 1_000_000);
});

test('料金表にないモデルは費用を null にし、日付付きの名前は日付を外して引く', () => {
  assert.equal(costOf('claude-unknown', 1, 1), null);
  assert.equal(costOf('claude-haiku-4-5-20251001', 1_000_000, 0), 1);
});
