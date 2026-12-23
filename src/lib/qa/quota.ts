// 質問への回答（5.7）の回数の上限。DB関数 consume_qa_question() で、1人1日あたりの回数を数える。
// 上限と数え方はDBで決める（supabase/migrations/20261203000100_qa_quota.sql）。ここでは呼んで結果を読むだけ。

import type { SupabaseClient } from '@supabase/supabase-js';

type RpcClient = Pick<SupabaseClient, 'rpc'>;

/** 画面の案内に出す1日あたりの上限。DBの qa_daily_limit() と同じ値にする（一致は単体テストで確かめる） */
export const QA_DAILY_LIMIT = 20;

/** 上限に達したときのDBのエラーコード（raise exception の既定） */
const LIMIT_REACHED_CODE = 'P0001';

/**
 * 質問1回分を数え、今日の残りの回数を返す。上限に達していれば、DBの日本語のメッセージでエラーにする。
 * AIを呼ぶ前に呼ぶ（上限を超えた質問でAIの費用がかからないように）
 */
export async function consumeQuestionQuota(supabase: RpcClient): Promise<number> {
  const { data, error } = await supabase.rpc('consume_qa_question');
  if (error) {
    if (error.code === LIMIT_REACHED_CODE) throw new Error(error.message);
    throw new Error('質問の回数を確かめられませんでした');
  }
  if (typeof data !== 'number') throw new Error('質問の回数を確かめられませんでした');
  return data;
}
