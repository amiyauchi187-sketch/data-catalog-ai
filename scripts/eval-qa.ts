// 質問への回答（5.7）の評価。本物のAPIを呼ぶので npm test には含めず、手で実行する。
//   node --env-file=.env.local scripts/eval-qa.ts --planner claude-haiku-4-5 --answerer claude-sonnet-5-5
//   （カンマ区切りで複数のモデルを渡すと、すべての組み合わせを実行する。--yes で確認を省く）
//
// - eval/qa-cases.json の全問を、閲覧者とスチュワードの両方で実行する
// - 開発用DBに、サンプルの5データセットが公開中になっていること（npm run seed:dev）を前提にする
// - DBは読むだけで、何も書き換えない
// - 結果は eval/results/<日時>.json に保存する（gitには含めない）。表は Markdown で画面に出す

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { askQuestion } from '../src/lib/qa/ask.ts';
import type { ModelCall } from '../src/lib/qa/claude-call.ts';
import { createQa } from '../src/lib/qa/create-qa.ts';
import {
  evaluate,
  parseCases,
  rate,
  summarizeUsage,
  toDbNames,
  type CaseOutcome,
  type EvalCase,
  type EvalMetrics,
  type ModelUsage,
  type Ratio,
} from '../src/lib/qa/evaluate.ts';
import { resolveModel, type QaModel } from '../src/lib/qa/models.ts';
import { QA_PROMPT_VERSION } from '../src/lib/qa/prompt.ts';

const env = process.env;
const REQUIRED = [
  'NEXT_PUBLIC_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  'ANTHROPIC_API_KEY',
  'TEST_VIEWER_EMAIL',
  'TEST_VIEWER_PASSWORD',
  'TEST_STEWARD_EMAIL',
  'TEST_STEWARD_PASSWORD',
];
const ROLES = [
  { key: 'viewer', label: '閲覧者', email: 'TEST_VIEWER_EMAIL', password: 'TEST_VIEWER_PASSWORD' },
  { key: 'steward', label: 'スチュワード', email: 'TEST_STEWARD_EMAIL', password: 'TEST_STEWARD_PASSWORD' },
] as const;
const MAX_CALLS_PER_QUESTION = 2;

type Role = (typeof ROLES)[number];
type Combo = { planner: QaModel; answerer: QaModel };
type RunRecord = CaseOutcome & { answer?: string; keywords: string[]; calls: ModelCall[] };
type RoleRun = { role: Role['key']; records: RunRecord[]; metrics: EvalMetrics; usage: ModelUsage[] };
type ComboRun = Combo & { roles: RoleRun[] };

// ---- 準備 ----

function checkEnv(): void {
  if (env.ALLOW_DB_TESTS !== '1') {
    throw new Error('ALLOW_DB_TESTS=1 がないため止めました（開発用プロジェクトでだけ動かします）');
  }
  if (env.AI_SUGGESTER === 'fake') throw new Error('AI_SUGGESTER=fake のままでは本物のAIを評価できません');
  const missing = REQUIRED.filter((key) => !env[key]);
  if (missing.length > 0) throw new Error(`環境変数が足りません: ${missing.join(', ')}`);
}

/** --planner a,b --answerer c --yes を読む */
function parseArgs(argv: string[]): { combos: Combo[]; yes: boolean } {
  const value = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const list = (name: string, fallback: string, label: string): QaModel[] =>
    (value(name) ?? fallback).split(',').map((m) => resolveModel(m, fallback as QaModel, label));
  const planners = list('--planner', 'claude-haiku-4-5', 'planner');
  const answerers = list('--answerer', 'claude-sonnet-5-5', 'answerer');
  const combos = planners.flatMap((planner) => answerers.map((answerer) => ({ planner, answerer })));
  return { combos, yes: argv.includes('--yes') };
}

function loadCases(): { cases: EvalCase[]; datasets: Record<string, string> } {
  return parseCases(JSON.parse(readFileSync('eval/qa-cases.json', 'utf8')));
}

/** 呼び出し回数の見込みを出し、--yes がなければ確認する */
async function confirmRun(combos: Combo[], caseCount: number, yes: boolean): Promise<void> {
  const questions = combos.length * caseCount * ROLES.length;
  console.log(`組み合わせ ${combos.length} × 問題 ${caseCount} × 役割 ${ROLES.length} = 質問 ${questions} 回`);
  console.log(`AIの呼び出しは最大 ${questions * MAX_CALLS_PER_QUESTION} 回です（本物のAPIを呼びます）`);
  if (yes) return;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question('実行しますか？ (y/N) ');
  rl.close();
  if (answer.trim().toLowerCase() !== 'y') throw new Error('中止しました');
}

async function signIn(role: Role): Promise<SupabaseClient> {
  const client = createClient(env.NEXT_PUBLIC_SUPABASE_URL!, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await client.auth.signInWithPassword({ email: env[role.email]!, password: env[role.password]! });
  if (error) throw new Error(`${role.label}でログインできませんでした`);
  return client;
}

// ---- 実行 ----

/** 1問を実行する。エラーになっても止めず、coverage を 'error' として記録する */
async function runCase(
  c: EvalCase,
  expectedNames: string[],
  qa: ReturnType<typeof createQa>,
): Promise<RunRecord> {
  try {
    const result = await askQuestion(c.question, qa);
    return {
      caseId: c.id,
      coverage: result.coverage,
      expectedNames,
      retrievedNames: result.retrieved.map((d) => d.name),
      citedNames: result.sources.map((s) => s.name),
      missingData: result.missing_data,
      answer: result.answer,
      keywords: result.keywords,
      calls: result.calls,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : '不明なエラー';
    return { caseId: c.id, coverage: 'error', expectedNames, retrievedNames: [], citedNames: [], missingData: [], error: message, keywords: [], calls: [] };
  }
}

async function runRole(
  role: Role,
  combo: Combo,
  cases: EvalCase[],
  mapping: Record<string, string>,
): Promise<RoleRun> {
  const supabase = await signIn(role);
  const qa = createQa(supabase, env, combo);
  const records: RunRecord[] = [];
  for (const c of cases) {
    const record = await runCase(c, toDbNames(c.expected_datasets, mapping), qa);
    console.log(`  [${role.label}] 問${c.id}: ${record.coverage}${record.error ? `（${record.error}）` : ''}`);
    records.push(record);
  }
  await supabase.auth.signOut();
  return {
    role: role.key,
    records,
    metrics: evaluate(cases, records),
    usage: summarizeUsage(records.flatMap((r) => r.calls)),
  };
}

async function runCombo(combo: Combo, cases: EvalCase[], mapping: Record<string, string>): Promise<ComboRun> {
  console.log(`\nplanner=${combo.planner} answerer=${combo.answerer}`);
  const roles: RoleRun[] = [];
  for (const role of ROLES) roles.push(await runRole(role, combo, cases, mapping));
  return { ...combo, roles };
}

// ---- 表にする ----

function pct(r: Ratio): string {
  const v = rate(r);
  return v === null ? '－' : `${(v * 100).toFixed(0)}%（${r.hit}/${r.total}）`;
}

function roleLabel(key: Role['key']): string {
  return ROLES.find((r) => r.key === key)!.label;
}

function metricsTable(runs: ComboRun[]): string {
  const lines = [
    '| planner | answerer | 役割 | coverage正解率 | 検索の再現率 | 引用の再現率 | 引用の適合率 | 足りないデータの一致 | エラー |',
    '|---|---|---|---|---|---|---|---|---|',
  ];
  for (const run of runs) {
    for (const r of run.roles) {
      const m = r.metrics;
      lines.push(
        `| ${run.planner} | ${run.answerer} | ${roleLabel(r.role)} | ${pct(m.coverageAccuracy)} | ${pct(m.retrievalRecall)} | ${pct(m.citationRecall)} | ${pct(m.citationPrecision)} | ${pct(m.missingMatch)} | ${m.errors} |`,
      );
    }
  }
  return lines.join('\n');
}

function confusionTable(r: RoleRun): string {
  const lines = ['| 正解＼返した値 | full | partial | none | エラー |', '|---|---|---|---|---|'];
  for (const [expected, row] of Object.entries(r.metrics.confusion)) {
    lines.push(`| ${expected} | ${row.full} | ${row.partial} | ${row.none} | ${row.error} |`);
  }
  return lines.join('\n');
}

function caseTable(run: ComboRun, cases: EvalCase[]): string {
  const header = ['| # | 質問 | 正解 |', '|---|---|---|'];
  for (const r of run.roles) {
    header[0] += ` ${roleLabel(r.role)}：coverage | 検索 | 引用 |`;
    header[1] += '---|---|---|';
  }
  const rows = cases.map((c) => {
    let line = `| ${c.id} | ${c.question} | ${c.expected_coverage}：${c.expected_datasets.join('・') || 'なし'} |`;
    for (const r of run.roles) {
      const rec = r.records.find((x) => x.caseId === c.id)!;
      const mark = rec.coverage === c.expected_coverage ? '' : ' ✗';
      line += ` ${rec.coverage}${mark} | ${rec.retrievedNames.join('・') || '－'} | ${rec.citedNames.join('・') || '－'} |`;
    }
    return line;
  });
  return [...header, ...rows].join('\n');
}

function usageTable(runs: ComboRun[]): string {
  const lines = ['| planner | answerer | 役割 | モデル | 呼び出し | 入力トークン | 出力トークン | 費用の目安 |', '|---|---|---|---|---|---|---|---|'];
  let total = 0;
  for (const run of runs) {
    for (const r of run.roles) {
      for (const u of r.usage) {
        total += u.cost ?? 0;
        const cost = u.cost === null ? '料金表になし' : `$${u.cost.toFixed(4)}`;
        lines.push(`| ${run.planner} | ${run.answerer} | ${roleLabel(r.role)} | ${u.model} | ${u.calls} | ${u.input_tokens.toLocaleString()} | ${u.output_tokens.toLocaleString()} | ${cost} |`);
      }
    }
  }
  lines.push(`| 合計 | | | | | | | $${total.toFixed(4)} |`);
  return lines.join('\n');
}

/** 役割で結果が違う問題を挙げる（RLSか根拠の組み立てを疑う手がかり） */
function roleDiffs(run: ComboRun): string[] {
  const [a, b] = run.roles;
  return a.records.flatMap((ra) => {
    const rb = b.records.find((x) => x.caseId === ra.caseId)!;
    const same =
      ra.coverage === rb.coverage &&
      ra.retrievedNames.join() === rb.retrievedNames.join() &&
      ra.citedNames.join() === rb.citedNames.join();
    return same ? [] : [`問${ra.caseId}`];
  });
}

function toMarkdown(runs: ComboRun[], cases: EvalCase[]): string {
  const parts = ['### 指標', metricsTable(runs), '### トークン数と費用の目安', usageTable(runs)];
  for (const run of runs) {
    parts.push(`### 問題ごとの結果（planner=${run.planner}, answerer=${run.answerer}）`, caseTable(run, cases));
    for (const r of run.roles) parts.push(`coverage の混同行列（${roleLabel(r.role)}）`, confusionTable(r));
    const diffs = roleDiffs(run);
    parts.push(`役割で結果が違った問題：${diffs.length > 0 ? diffs.join('、') : 'なし'}`);
  }
  return parts.join('\n\n');
}

// ---- 保存 ----

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function saveResults(runs: ComboRun[], markdown: string): string {
  mkdirSync('eval/results', { recursive: true });
  const base = `eval/results/${timestamp()}`;
  const meta = { ranAt: new Date().toISOString(), promptVersion: QA_PROMPT_VERSION };
  writeFileSync(`${base}.json`, JSON.stringify({ ...meta, runs }, null, 2));
  writeFileSync(`${base}.md`, markdown);
  return base;
}

async function main(): Promise<void> {
  checkEnv();
  const { combos, yes } = parseArgs(process.argv.slice(2));
  const { cases, datasets } = loadCases();
  await confirmRun(combos, cases.length, yes);
  const runs: ComboRun[] = [];
  for (const combo of combos) runs.push(await runCombo(combo, cases, datasets));
  const markdown = toMarkdown(runs, cases);
  const base = saveResults(runs, markdown);
  console.log(`\n${markdown}\n\n結果を ${base}.json と ${base}.md に保存しました`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : '評価の実行に失敗しました');
  process.exit(1);
});
