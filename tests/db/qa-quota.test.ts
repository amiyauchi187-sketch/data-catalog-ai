// 開発用 Supabase プロジェクトで、質問の回数の上限（consume_qa_question）を確かめる。AIは呼ばない。
// .env.local に接続情報、テスト用アカウント、ALLOW_DB_TESTS=1 があるときだけ動く（無ければスキップ）。
// 上限まで使い切るのはスチュワードB（TEST_STEWARD2）だけにする。閲覧者の回数を使い切ると、その日は画面で質問できなくなるため。
// 数えた回数は日付ごとに残る（翌日には数え直しになる）。

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { QA_DAILY_LIMIT } from '../../src/lib/qa/quota.ts';

const env = process.env;
const REQUIRED = [
  'NEXT_PUBLIC_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  'TEST_VIEWER_EMAIL',
  'TEST_VIEWER_PASSWORD',
  'TEST_STEWARD2_EMAIL',
  'TEST_STEWARD2_PASSWORD',
];
const missing = REQUIRED.filter((key) => !env[key]);
const skip =
  env.ALLOW_DB_TESTS !== '1'
    ? 'ALLOW_DB_TESTS=1 が無いためスキップ（開発用プロジェクトでだけ動かす）'
    : missing.length > 0
      ? `環境変数が足りないためスキップ: ${missing.join(', ')}`
      : false;

function anonClient(): SupabaseClient {
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL!, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function signIn(emailKey: string, passwordKey: string): Promise<SupabaseClient> {
  const client = anonClient();
  const { error } = await client.auth.signInWithPassword({ email: env[emailKey]!, password: env[passwordKey]! });
  if (error) throw new Error(`${emailKey} でログインできませんでした`);
  return client;
}

describe('質問の回数の上限', { skip }, () => {
  test('1回ごとに残りが1つ減り、上限に達したら日本語のエラーで断る', async () => {
    const steward2 = await signIn('TEST_STEWARD2_EMAIL', 'TEST_STEWARD2_PASSWORD');
    const remainings: number[] = [];
    let limitError: { code?: string; message: string } | null = null;
    // その日にすでに使っていても、上限+1回呼べば必ず上限に達する
    for (let i = 0; i <= QA_DAILY_LIMIT; i++) {
      const { data, error } = await steward2.rpc('consume_qa_question');
      if (error) {
        limitError = error;
        break;
      }
      remainings.push(data as number);
    }
    assert.ok(limitError, '上限を超えても断られませんでした');
    assert.equal(limitError.code, 'P0001');
    assert.match(limitError.message, new RegExp(`上限（${QA_DAILY_LIMIT}回）に達しました`));
    remainings.forEach((r, i) => {
      if (i > 0) assert.equal(r, remainings[i - 1] - 1);
    });
    if (remainings.length > 0) assert.equal(remainings.at(-1), 0);

    // 上限に達したあとも、呼ぶたびに断る（回数は増えない）
    const again = await steward2.rpc('consume_qa_question');
    assert.equal(again.error?.code, 'P0001');
    await steward2.auth.signOut();
  });

  test('回数の表は、ログイン済みでも直接読み書きできない', async () => {
    const viewer = await signIn('TEST_VIEWER_EMAIL', 'TEST_VIEWER_PASSWORD');
    const read = await viewer.from('qa_usage').select('*');
    assert.ok(read.error, '回数の表を読めてしまいました');
    const write = await viewer.from('qa_usage').insert({ user_id: '00000000-0000-0000-0000-000000000000', day: '2026-01-01', count: 0 });
    assert.ok(write.error, '回数の表に書けてしまいました');
    await viewer.auth.signOut();
  });

  test('ログインしていなければ、回数を数える関数も上限の関数も呼べない', async () => {
    const anon = anonClient();
    const consume = await anon.rpc('consume_qa_question');
    assert.ok(consume.error, 'ログインせずに回数を数えられてしまいました');
    const limit = await anon.rpc('qa_daily_limit');
    assert.ok(limit.error, 'ログインせずに上限を読めてしまいました');
  });
});
