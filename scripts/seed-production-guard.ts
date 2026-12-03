// 本番用のシード（scripts/seed-production-datasets.ts）を動かしてよいかの確認。純粋関数だけを置き、単体テストで確かめる。

export const PRODUCTION_REQUIRED = [
  'NEXT_PUBLIC_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  'SEED_STEWARD_EMAIL',
  'SEED_STEWARD_PASSWORD',
  'SEED_STEWARD2_EMAIL',
  'SEED_STEWARD2_PASSWORD',
] as const;

/** 実行の前に打ってもらう言葉 */
export const CONFIRM_WORD = '本番';

/**
 * 本番用の環境変数がそろっているかを確かめ、問題を日本語で返す。空なら動かしてよい。
 * 開発用の .env.local を取り違えて読んだときに動かないよう、ALLOW_DB_TESTS があれば止める
 */
export function productionEnvErrors(env: Record<string, string | undefined>): string[] {
  const errors: string[] = [];
  if (env.SEED_TARGET !== 'production') {
    errors.push('SEED_TARGET=production がないため止めました（本番用の環境変数ファイルを --env-file で渡してください）');
  }
  if (env.ALLOW_DB_TESTS) {
    errors.push('ALLOW_DB_TESTS が設定されています。開発用の環境変数を読んでいる可能性があるため止めました');
  }
  const missing = PRODUCTION_REQUIRED.filter((key) => !env[key]);
  if (missing.length > 0) errors.push(`環境変数が足りません: ${missing.join(', ')}`);
  return errors;
}

/** 確認の答えが、決めた言葉と一致したか（前後の空白は無視する） */
export function isConfirmed(answer: string): boolean {
  return answer.trim() === CONFIRM_WORD;
}
