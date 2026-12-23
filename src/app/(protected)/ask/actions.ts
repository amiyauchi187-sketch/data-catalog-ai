'use server';

// 質問への回答（5.7）。ログイン中の利用者のセッションで探すので、RLSで見えるものだけが根拠になる。
// 質問と回答はDBに保存しない。質問の回数だけを、1人1日あたりの上限のために数える（src/lib/qa/quota.ts）。

import { createClient } from '@/lib/supabase/server';
import { getCurrentUser } from '@/lib/auth/require-user';
import { askQuestion, normalizeQuestion } from '@/lib/qa/ask';
import { createQa } from '@/lib/qa/create-qa';
import { toAskView, type AskState } from '@/lib/qa/ask-view';
import { consumeQuestionQuota } from '@/lib/qa/quota';

function fail(message: string): AskState {
  return { errors: [message] };
}

/** 例外を、画面に出してよい日本語のメッセージにする（lib/qa のエラーはAPIキーや送った内容を含まない） */
function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : '回答の作成に失敗しました';
}

export async function askAction(_prev: AskState, form: FormData): Promise<AskState> {
  const user = await getCurrentUser();
  if (!user) return fail('ログインしてください');

  let question: string;
  try {
    question = normalizeQuestion(form.get('question'));
  } catch (error) {
    return { errors: [toMessage(error)], question: String(form.get('question') ?? '') };
  }

  try {
    const supabase = await createClient();
    // AIを呼ぶ前に数える。上限に達していれば、ここで断る（AIの費用はかからない）
    const remaining = await consumeQuestionQuota(supabase);
    const result = await askQuestion(question, createQa(supabase, process.env));
    return { result: toAskView(question, result), remaining };
  } catch (error) {
    return { errors: [toMessage(error)], question };
  }
}
