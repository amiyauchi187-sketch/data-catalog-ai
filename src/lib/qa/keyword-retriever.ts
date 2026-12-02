// キーワード検索で関係するデータセットを探す（DatasetRetriever の実装）。
// 質問からキーワードを取り出し、キーワードごとに search_datasets を呼んで結果を合わせ、当たった数で並べる。
// 検索は「キーワードが本文に含まれるか」の部分一致なので、キーワードの方が長い複合語（商品カテゴリ）は
// 列名（カテゴリ）に当たらない。0件のときだけ、漢字とカタカナの境目で分けた語で探し直す。

import type { ColumnSample, Domain } from '../../types/database.ts';
import type { CatalogReader, ColumnRow, DatasetRow } from './load-datasets.ts';
import { normalizeKeywords, type QueryPlanner } from './query-planner.ts';
import type { DatasetRetriever, RetrievedColumn, RetrievedDataset } from './retriever.ts';

/** ドメインが合ったときの加点。キーワード1つ分より小さくし、並べ替えの同点を崩すだけに使う */
const DOMAIN_BONUS = 0.5;

type Hit = { row: DatasetRow; score: number };

/** キーワードごとの検索結果を合わせ、当たったキーワードの数（＋ドメインの加点）で並べる */
export function mergeHits(resultsByKeyword: DatasetRow[][], domains: Domain[]): Hit[] {
  const hits = new Map<string, Hit>();
  for (const rows of resultsByKeyword) {
    for (const row of rows) {
      const hit = hits.get(row.id) ?? { row, score: 0 };
      hit.score += 1;
      hits.set(row.id, hit);
    }
  }
  for (const hit of hits.values()) {
    if (hit.row.domain && domains.includes(hit.row.domain)) hit.score += DOMAIN_BONUS;
  }
  return [...hits.values()].sort((a, b) => b.score - a.score || a.row.name.localeCompare(b.row.name, 'ja'));
}

type CharKind = 'han' | 'katakana' | 'other';

function charKind(ch: string): CharKind {
  if (/[\p{Script=Han}々]/u.test(ch)) return 'han';
  if (/[\p{Script=Katakana}ー]/u.test(ch)) return 'katakana';
  return 'other';
}

/** 文字の種類が同じところでまとめる（例：商品カテゴリ → 商品／カテゴリ） */
function splitByCharKind(word: string): { kind: CharKind; text: string }[] {
  const runs: { kind: CharKind; text: string }[] = [];
  for (const ch of word) {
    const kind = charKind(ch);
    const last = runs.at(-1);
    if (last && last.kind === kind) last.text += ch;
    else runs.push({ kind, text: ch });
  }
  return runs;
}

/**
 * 複合語を、漢字とカタカナの境目で分ける。分けられなければ空。
 * 英数字の部分（ID など）はどのデータセットにも当たるので使わない。1文字の部分とありふれた言葉も捨てる
 */
export function splitCompound(word: string): string[] {
  const runs = splitByCharKind(word);
  if (runs.length < 2) return [];
  const parts = runs.filter((r) => r.kind !== 'other' && [...r.text].length >= 2).map((r) => r.text);
  return normalizeKeywords(parts).filter((p) => p !== word);
}

function uniqueById(rows: DatasetRow[]): DatasetRow[] {
  return [...new Map(rows.map((r) => [r.id, r])).values()];
}

/** 1つのキーワードで探す。0件なら分けた語で探し直し、その結果を1つのキーワード分として返す */
export async function searchKeyword(
  reader: CatalogReader,
  keyword: string,
): Promise<{ rows: DatasetRow[]; terms: string[] }> {
  const rows = await reader.searchPublished(keyword);
  const parts = rows.length === 0 ? splitCompound(keyword) : [];
  if (parts.length === 0) return { rows, terms: [keyword] };
  const partRows = await Promise.all(parts.map((p) => reader.searchPublished(p)));
  return { rows: uniqueById(partRows.flat()), terms: [keyword, ...parts] };
}

/** 列とサンプルを、データセットごとの列の一覧にする。サンプルが返らなかった列（RLSで隠れた列）は空 */
export function groupColumns(columns: ColumnRow[], samples: ColumnSample[]): Map<string, RetrievedColumn[]> {
  const samplesByColumn = new Map(samples.map((s) => [s.column_id, s.sample_values]));
  const result = new Map<string, RetrievedColumn[]>();
  for (const c of [...columns].sort((a, b) => a.position - b.position)) {
    const column: RetrievedColumn = {
      name: c.name,
      data_type: c.data_type,
      description: c.description,
      samples: samplesByColumn.get(c.id) ?? [],
      is_pii: c.is_pii,
    };
    result.set(c.dataset_id, [...(result.get(c.dataset_id) ?? []), column]);
  }
  return result;
}

/** 見つかったデータセットに、列・サンプル・タグを付ける */
async function attachDetails(reader: CatalogReader, hits: Hit[]): Promise<RetrievedDataset[]> {
  const ids = hits.map((h) => h.row.id);
  const [columns, tags] = await Promise.all([reader.columns(ids), reader.tags(ids)]);
  const samples = await reader.samples(columns.map((c) => c.id));
  const columnsByDataset = groupColumns(columns, samples);
  return hits.map(({ row, score }) => ({
    ...row,
    tags: tags.get(row.id) ?? [],
    columns: columnsByDataset.get(row.id) ?? [],
    score,
  }));
}

export function createKeywordRetriever(reader: CatalogReader, planner: QueryPlanner): DatasetRetriever {
  return {
    async retrieve(question, { limit }) {
      const { plan, calls } = await planner.plan(question);
      const results = await Promise.all(plan.keywords.map((k) => searchKeyword(reader, k)));
      const hits = mergeHits(
        results.map((r) => r.rows),
        plan.domains,
      ).slice(0, limit);
      const datasets = hits.length > 0 ? await attachDetails(reader, hits) : [];
      // 確認用に、分けて探し直した語も含めて返す
      return { datasets, calls, keywords: results.flatMap((r) => r.terms) };
    },
  };
}
