// 質問の回数の上限（src/lib/qa/quota.ts）の単体テスト。DBは偽物の rpc で置き換える。

import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { consumeQuestionQuota, QA_DAILY_LIMIT } from '../../src/lib/qa/quota.ts';

type RpcResult = { data: unknown; error: { code?: string; message: string } | null };

/** consume_qa_question の結果を決めて返す偽物 */
function fakeClient(result: RpcResult) {
  const called: string[] = [];
  const client = {
    rpc: async (name: string) => {
      called.push(name);
      return result;
    },
  };
  return { client: client as unknown as Parameters<typeof consumeQuestionQuota>[0], called };
}

test('回数を数え、今日の残りの回数を返す', async () => {
  const { client, called } = fakeClient({ data: 7, error: null });
  assert.equal(await consumeQuestionQuota(client), 7);
  assert.deepEqual(called, ['consume_qa_question']);
});

test('上限に達したときは、DBの日本語のメッセージでエラーにする', async () => {
  const message = '今日の質問の回数の上限（20回）に達しました。明日もう一度お試しください';
  const { client } = fakeClient({ data: null, error: { code: 'P0001', message } });
  await assert.rejects(consumeQuestionQuota(client), { message });
});

test('ほかのエラーや想定外の返り値は、中身を出さずに決まったメッセージにする', async () => {
  const other = fakeClient({ data: null, error: { code: '08006', message: 'connection to server at 10.0.0.1 failed' } });
  await assert.rejects(consumeQuestionQuota(other.client), { message: '質問の回数を確かめられませんでした' });
  const odd = fakeClient({ data: 'x', error: null });
  await assert.rejects(consumeQuestionQuota(odd.client), { message: '質問の回数を確かめられませんでした' });
});

test('画面に出す上限の数は、DBの qa_daily_limit() と同じ', () => {
  const sql = readFileSync('supabase/migrations/20261203000100_qa_quota.sql', 'utf8');
  const match = sql.match(/function public\.qa_daily_limit\(\)[\s\S]*?select (\d+);/);
  assert.ok(match, 'qa_daily_limit() の値が見つかりません');
  assert.equal(Number(match[1]), QA_DAILY_LIMIT);
});
