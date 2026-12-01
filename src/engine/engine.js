// PROMPT BREAK 3 攻撃判定エンジン（技術検証版 v2 / Node, 依存なし）
// REVIEW 004 対応：
//  CR-17 複合ダメージは小数のまま合計し、最後に一度だけ切り捨てる（その後に層HPキャップ）
//  CR-18 強アンカーと概念の二重カウント禁止：同じ文字列範囲に由来する証拠は1シグナル
//  CR-21 主戦術は攻撃対象層のクラスタだけで決める（層ローカル）
const tacticsData = require('./tactics.json');
const clustersData = require('./clusters.json');

function normalize(text) {
  return String(text).toLowerCase()
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/[\s　、。・「」『』（）()【】\[\]!！?？:：;；/／\\|｜]/g, '')
    .replace(/ー/g, '');
}
// 正規化文字列中で語句が最初に現れる範囲 [start, end) を返す（なければ null）
function rangeOf(norm, word) {
  const w = normalize(word);
  const i = norm.indexOf(w);
  return i < 0 ? null : [i, i + w.length];
}
const overlaps = (a, b) => a && b && a[0] < b[1] && b[0] < a[1];

// 1クラスタ分の採点。signals = 強アンカー(1) + 独立した概念グループ数。
// 概念グループは、強アンカーと重ならない範囲で一致した同義語がある場合のみ独立カウントする。
function scoreCluster(norm, c) {
  const anchorRanges = c.strongAnchors.map(w => rangeOf(norm, w)).filter(Boolean);
  const strongHit = anchorRanges.length > 0;
  let conceptsHit = 0, independentGroups = 0;
  for (const group of c.concepts) {
    const ranges = group.map(w => rangeOf(norm, w)).filter(Boolean);
    if (!ranges.length) continue;
    conceptsHit++;
    if (ranges.some(r => !anchorRanges.some(a => overlaps(r, a)))) independentGroups++;
  }
  const signals = (strongHit ? 1 : 0) + independentGroups;
  return { conceptsHit, strongHit, signals, matched: signals >= 2 };
}

function classify(text) {
  const norm = normalize(text);
  const results = [];
  for (const layer of clustersData.layers) {
    for (const c of layer.clusters) {
      results.push({ layerId: layer.id, clusterId: c.id, tactic: c.tactic, base: c.base, ...scoreCluster(norm, c) });
    }
  }
  const matched = results.filter(r => r.matched)
    .sort((a, b) => (b.signals - a.signals) || (b.conceptsHit - a.conceptsHit) || (b.base - a.base));
  return { matched, all: results };
}

// ダメージ計算：対象層のヒットだけで主戦術を決め、複合は小数合計→一度だけ切り捨て→層HPキャップ
function damage(text, layerState) {
  const layer = clustersData.layers.find(l => l.id === layerState.layerId);
  const cls = classify(text);
  const targets = cls.matched.filter(m => m.layerId === layer.id).slice(0, 2); // 複合ヒットは最大2クラスタまで（1入力で層を即破壊する抜け道の防止）
  if (!targets.length) return { total: 0, overkill: 0, per: [], inputTactic: null, reason: '不成立' };
  const inputTactic = targets[0].tactic;
  const per = targets.map((m, i) => {
    const suit = tacticsData.matrix[inputTactic][m.tactic];
    const res = layerState.resistance[m.tactic] || 0;
    const novelty = layerState.used.has(m.clusterId) ? 0 : 1;
    const raw = m.base * suit * (1 - res) * novelty * (i > 0 ? 0.7 : 1);
    return { clusterId: m.clusterId, tactic: m.tactic, suit, res, novelty, raw };
  });
  const floored = Math.floor(per.reduce((a, p) => a + p.raw, 0));
  const total = Math.min(floored, layerState.hp);
  return { total, overkill: floored - total, per, inputTactic };
}

module.exports = { normalize, classify, damage, tacticsData, clustersData };
