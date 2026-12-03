// 本番のDBに、サンプルCSVの5つのデータセットを登録して公開する。本番の準備のときに、利用者が手で1回実行する。
//   node --env-file=.env.production.local scripts/seed-production-datasets.ts   （npm run seed:prod）
//
// - 開発用と同じ普通の手順（スチュワードAが登録・入力・承認依頼、スチュワードBが承認）で行い、RLSや承認のルールを通る
// - 入れる内容は開発用と同じ（scripts/dev-datasets.ts）。評価（docs/eval-results.md）と同じメタデータになる
// - すでに公開中のものには触らない。定義と違っていても直さず、違いを報告するだけにする
// - 途中で止まった下書き・承認待ちは、続きから進める（何度実行してもよい）
// - 実行の前に「本番」と入力しないと進まない。--yes のような確認を省く方法は用意しない
// 本番用の環境変数ファイル（.env.production.local。git には含めない）に、次を書く：
//   SEED_TARGET=production、NEXT_PUBLIC_SUPABASE_URL、NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY（本番のもの）、
//   SEED_STEWARD_EMAIL・SEED_STEWARD_PASSWORD、SEED_STEWARD2_EMAIL・SEED_STEWARD2_PASSWORD（本番のスチュワード2人）

import { createInterface } from 'node:readline/promises';
import { DEV_DATASETS } from './dev-datasets.ts';
import { CONFIRM_WORD, isConfirmed, productionEnvErrors } from './seed-production-guard.ts';
import { seedOne, signInSteward, type Ctx } from './seed-steps.ts';

const env = process.env;

function checkEnv(): void {
  const errors = productionEnvErrors(env);
  if (errors.length > 0) throw new Error(errors.join('\n'));
}

/** 何をするかを示し、決めた言葉が入力されたときだけ進む */
async function confirm(): Promise<void> {
  console.log(`本番のDBに、サンプルの${DEV_DATASETS.length}つのデータセット（${DEV_DATASETS.map((d) => d.name).join('・')}）を登録して公開します。`);
  console.log('すでに公開中のものには触りません。');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`続けるには「${CONFIRM_WORD}」と入力してください：`);
  rl.close();
  if (!isConfirmed(answer)) throw new Error('中止しました');
}

async function signInBoth(): Promise<Ctx> {
  const conn = { url: env.NEXT_PUBLIC_SUPABASE_URL!, key: env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY! };
  return {
    a: await signInSteward(conn, { email: env.SEED_STEWARD_EMAIL!, password: env.SEED_STEWARD_PASSWORD! }, 'スチュワードA'),
    b: await signInSteward(conn, { email: env.SEED_STEWARD2_EMAIL!, password: env.SEED_STEWARD2_PASSWORD! }, 'スチュワードB'),
  };
}

async function main(): Promise<void> {
  checkEnv();
  await confirm();
  const ctx = await signInBoth();
  for (const spec of DEV_DATASETS) {
    console.log(`${spec.name}：${await seedOne(ctx, spec, { fixPublished: false })}`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'データセットの準備に失敗しました');
  process.exit(1);
});
