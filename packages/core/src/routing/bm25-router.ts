export const ROUTING_POLICY_VERSION = 13;

export const BM25_DEFAULTS = Object.freeze({
  MAX_CANDIDATES: 5,
  MAX_SELECTED: 8,
  MAX_CONTEXT_BYTES: 32000,
  AUTO_ADMIT_MIN_BM25: 20,
  MIN_TERMS: 3,
  MARGIN: 1.5,
  MIN_ANCHOR_TERMS: 1,
});

export interface SkillCatalogEntry {
  id: string;
  name: string;
  description?: string;
  tags?: readonly string[];
  anchorTerms?: readonly string[];
  content?: string;
  bytes?: number;
}

export interface ScoredSkill {
  entry: SkillCatalogEntry;
  score: number;
  anchorMatches: number;
  bytes: number;
}

export interface SkillRoutingOptions {
  maxCandidates?: number;
  maxSelected?: number;
  maxContextBytes?: number;
  autoAdmitMinBm25?: number;
  minTerms?: number;
  margin?: number;
  minAnchorTerms?: number;
  k1?: number;
  b?: number;
}

const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "into",
  "onto",
  "your",
  "our",
  "are",
  "was",
  "were",
  "has",
  "have",
  "had",
  "not",
  "but",
  "can",
  "will",
  "use",
]);

export function tokenizeRoutingText(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_+-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
}

function countTermFreqs(tokens: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of tokens) {
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  return counts;
}

function entryByteSize(entry: SkillCatalogEntry): number {
  if (typeof entry.bytes === "number" && Number.isFinite(entry.bytes) && entry.bytes >= 0) {
    return Math.floor(entry.bytes);
  }
  const payload = entry.content ?? `${entry.name}\n${entry.description ?? ""}`;
  return Buffer.byteLength(payload, "utf8");
}

function fieldBm25(
  tf: number,
  docLen: number,
  avgDocLen: number,
  k1: number,
  b: number,
): number {
  if (tf <= 0) {
    return 0;
  }
  const safeAvg = avgDocLen > 0 ? avgDocLen : 1;
  const denom = tf + k1 * (1 - b + (b * docLen) / safeAvg);
  return (tf * (k1 + 1)) / denom;
}

/**
 * Deterministic `lean@1` BM25F skill router (`ROUTING_POLICY_VERSION = 13`).
 * Enforces `MIN_TERMS`, `MIN_ANCHOR_TERMS`, `AUTO_ADMIT_MIN_BM25`, `MARGIN`,
 * `MAX_SELECTED`, and `MAX_CONTEXT_BYTES` with zero network or RNG dependency.
 */
export function selectSkills(
  query: string,
  catalog: readonly SkillCatalogEntry[],
  options: SkillRoutingOptions = {},
): ScoredSkill[] {
  const minTerms = options.minTerms ?? BM25_DEFAULTS.MIN_TERMS;
  const minAnchorTerms =
    options.minAnchorTerms ?? BM25_DEFAULTS.MIN_ANCHOR_TERMS;
  const autoAdmitMinBm25 =
    options.autoAdmitMinBm25 ?? BM25_DEFAULTS.AUTO_ADMIT_MIN_BM25;
  const maxCandidates = options.maxCandidates ?? BM25_DEFAULTS.MAX_CANDIDATES;
  const maxSelected = options.maxSelected ?? BM25_DEFAULTS.MAX_SELECTED;
  const maxContextBytes =
    options.maxContextBytes ?? BM25_DEFAULTS.MAX_CONTEXT_BYTES;
  const margin = options.margin ?? BM25_DEFAULTS.MARGIN;
  const k1 = options.k1 ?? 1.5;
  const b = options.b ?? 0.75;

  const rawQueryTokens = tokenizeRoutingText(query);
  const queryTerms = [...new Set(rawQueryTokens)];

  if (queryTerms.length < minTerms || catalog.length === 0) {
    return [];
  }

  interface IndexedDoc {
    entry: SkillCatalogEntry;
    anchorTokens: string[];
    anchorFreq: Map<string, number>;
    anchorSet: Set<string>;
    nameTokens: string[];
    nameFreq: Map<string, number>;
    tagTokens: string[];
    tagFreq: Map<string, number>;
    bodyTokens: string[];
    bodyFreq: Map<string, number>;
    allTerms: Set<string>;
    bytes: number;
  }

  const docs: IndexedDoc[] = catalog.map((entry) => {
    const nameTokens = tokenizeRoutingText(`${entry.id} ${entry.name}`);
    const tagTokens = tokenizeRoutingText((entry.tags ?? []).join(" "));
    const explicitAnchors =
      entry.anchorTerms && entry.anchorTerms.length > 0
        ? tokenizeRoutingText(entry.anchorTerms.join(" "))
        : [...new Set([...nameTokens, ...tagTokens])];
    const bodyTokens = tokenizeRoutingText(
      `${entry.description ?? ""} ${entry.content ?? ""}`,
    );

    const allTerms = new Set<string>([
      ...explicitAnchors,
      ...nameTokens,
      ...tagTokens,
      ...bodyTokens,
    ]);

    return {
      entry,
      anchorTokens: explicitAnchors,
      anchorFreq: countTermFreqs(explicitAnchors),
      anchorSet: new Set(explicitAnchors),
      nameTokens,
      nameFreq: countTermFreqs(nameTokens),
      tagTokens,
      tagFreq: countTermFreqs(tagTokens),
      bodyTokens,
      bodyFreq: countTermFreqs(bodyTokens),
      allTerms,
      bytes: entryByteSize(entry),
    };
  });

  const n = docs.length;
  const avgAnchorLen =
    docs.reduce((sum, d) => sum + d.anchorTokens.length, 0) / n;
  const avgNameLen = docs.reduce((sum, d) => sum + d.nameTokens.length, 0) / n;
  const avgTagLen = docs.reduce((sum, d) => sum + d.tagTokens.length, 0) / n;
  const avgBodyLen = docs.reduce((sum, d) => sum + d.bodyTokens.length, 0) / n;

  const df = new Map<string, number>();
  for (const term of queryTerms) {
    let count = 0;
    for (const doc of docs) {
      if (doc.allTerms.has(term)) {
        count += 1;
      }
    }
    df.set(term, count);
  }

  const scored: ScoredSkill[] = [];
  for (const doc of docs) {
    let score = 0;
    let anchorMatches = 0;

    for (const term of queryTerms) {
      const docFreq = df.get(term) ?? 0;
      if (docFreq === 0) {
        continue;
      }
      const idf = Math.log((n - docFreq + 0.5) / (docFreq + 0.5) + 1) + 0.5;

      if (doc.anchorSet.has(term)) {
        anchorMatches += 1;
      }

      const anchorTermScore =
        6.0 *
        fieldBm25(
          doc.anchorFreq.get(term) ?? 0,
          doc.anchorTokens.length,
          avgAnchorLen,
          k1,
          b,
        );
      const nameTermScore =
        4.0 *
        fieldBm25(
          doc.nameFreq.get(term) ?? 0,
          doc.nameTokens.length,
          avgNameLen,
          k1,
          b,
        );
      const tagTermScore =
        3.0 *
        fieldBm25(
          doc.tagFreq.get(term) ?? 0,
          doc.tagTokens.length,
          avgTagLen,
          k1,
          b,
        );
      const bodyTermScore =
        1.5 *
        fieldBm25(
          doc.bodyFreq.get(term) ?? 0,
          doc.bodyTokens.length,
          avgBodyLen,
          k1,
          b,
        );

      score += idf * (anchorTermScore + nameTermScore + tagTermScore + bodyTermScore);
    }

    if (anchorMatches >= minAnchorTerms && score >= autoAdmitMinBm25) {
      scored.push({
        entry: doc.entry,
        score: Math.round(score * 1000) / 1000,
        anchorMatches,
        bytes: doc.bytes,
      });
    }
  }

  scored.sort((a, bItem) => {
    if (bItem.score !== a.score) {
      return bItem.score - a.score;
    }
    return a.entry.id.localeCompare(bItem.entry.id);
  });

  const rankedCandidates =
    maxCandidates > 0 ? scored.slice(0, maxCandidates) : [];

  const topScore = rankedCandidates[0]?.score ?? 0;
  if (topScore < autoAdmitMinBm25) {
    return [];
  }

  const selected: ScoredSkill[] = [];
  let usedBytes = 0;

  for (const candidate of rankedCandidates) {
    if (selected.length >= maxSelected) {
      break;
    }
    if (selected.length > 0 && candidate.score * margin < topScore) {
      continue;
    }
    if (usedBytes + candidate.bytes > maxContextBytes) {
      continue;
    }
    selected.push(candidate);
    usedBytes += candidate.bytes;
  }

  return selected;
}
