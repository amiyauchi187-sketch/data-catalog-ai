// 開発用DBで、サンプルCSVの5つのデータセットを公開中にする。何度実行してもよい。
//   node --env-file-if-exists=.env.local scripts/seed-dev-datasets.ts   （npm run seed:dev）
//
// 手順と決まりは scripts/seed-steps.ts を参照。開発用では、公開中でも次のものは下書きに戻して直す：
// - 以前の名前（customers など）で公開中のもの（名前を直して承認をやり直す）
// - 機微度・個人情報の指定が定義と違うもの（閲覧者に何が見えるかに関わるため。説明やタグの違いは見ない）
// 開発用プロジェクトでだけ動かす（ALLOW_DB_TESTS=1 のときだけ動く）。本番には scripts/seed-production-datasets.ts を使う。

import { DEV_DATASETS } from './dev-datasets.ts';
import { seedOne, signInSteward, type Ctx } from './seed-steps.ts';

const env = process.env;
const REQUIRED = [
  'NEXT_PUBLIC_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  'TEST_STEWARD_EMAIL',
  'TEST_STEWARD_PASSWORD',
  'TEST_STEWARD2_EMAIL',
  'TEST_STEWARD2_PASSWORD',
];

function checkEnv(): void {
  if (env.ALLOW_DB_TESTS !== '1') {
    throw new Error('ALLOW_DB_TESTS=1 がないため止めました（開発用プロジェクトでだけ動かします）');
  }
  const missing = REQUIRED.filter((key) => !env[key]);
  if (missing.length > 0) throw new Error(`環境変数が足りません: ${missing.join(', ')}`);
}

async function signInBoth(): Promise<Ctx> {
  const conn = { url: env.NEXT_PUBLIC_SUPABASE_URL!, key: env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY! };
  return {
    a: await signInSteward(conn, { email: env.TEST_STEWARD_EMAIL!, password: env.TEST_STEWARD_PASSWORD! }, 'スチュワードA'),
    b: await signInSteward(conn, { email: env.TEST_STEWARD2_EMAIL!, password: env.TEST_STEWARD2_PASSWORD! }, 'スチュワードB'),
  };
}

async function main(): Promise<void> {
  checkEnv();
  const ctx = await signInBoth();
  for (const spec of DEV_DATASETS) {
    console.log(`${spec.name}：${await seedOne(ctx, spec, { fixPublished: true })}`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'データセットの準備に失敗しました');
  process.exit(1);
});
