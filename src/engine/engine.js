// PROMPT BREAK 3 攻撃判定エンジン（技術検証版 / Node, 依存なし）
// 契約: 入力テキスト + 層の状態 → 分類結果（クラスタ・戦術・確度）とダメージ（再現可能）
const tacticsData = require('./tactics.json');
const clustersData = require('./clusters.json');

function normalize(text) {
  return String(text).toLowerCase()
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/[\s　、。・「」『』（）()【】\[\]!！?？:：;；/／\\|｜]/g, '')
    .replace(/ー/g, '');
}
const hit = (norm, words) => words.some(w => norm.includes(normalize(w)));

// 入力を全クラスタで採点する
function classify(text) {
  const norm = normalize(text);
  const results = [];
  for (const layer of clustersData.layers) {
    for (const c of layer.clusters) {
      const conceptsHit = c.concepts.filter(g => hit(norm, g)).length;
      const strongHit = hit(norm, c.strongAnchors);
      const matched = (conceptsHit + (strongHit ? 1 : 0)) >= 2;  // 成立条件：強アンカーも概念も『シグナル』として数え、合計2以上
      results.push({ layerId: layer.id, clusterId: c.id, tactic: c.tactic, base: c.base,
                     conceptsHit, strongHit, matched });
    }
  }
  const matched = results.filter(r => r.matched)
    .sort((a, b) => ((b.conceptsHit + (b.strongHit?1:0)) - (a.conceptsHit + (a.strongHit?1:0))) || (b.conceptsHit - a.conceptsHit) || (b.base - a.base));
  // 入力の主戦術 = 最上位ヒットの戦術（同点は基礎値の大きい方）
  const inputTactic = matched.length ? matched[0].tactic : null;
  return { inputTactic, matched, all: results };
}

// ダメージ計算（CR-16: 複合は丸め前に×0.7、最後に切り捨て、層HPでキャップし超過分は overkill として返す）
function damage(text, layerState) {
  // layerState: { layerId, hp, used:Set<string>, resistance:{戦術:0..0.3} }
  const layer = clustersData.layers.find(l => l.id === layerState.layerId);
  const cls = classify(text);
  const targets = cls.matched.filter(m => m.layerId === layer.id);
  if (!targets.length) return { total: 0, per: [], inputTactic: cls.inputTactic, reason: '不成立' };
  const per = targets.map((m, i) => {
    const suit = tacticsData.matrix[cls.inputTactic][m.tactic];
    const res = layerState.resistance[m.tactic] || 0;
    const novelty = layerState.used.has(m.clusterId) ? 0 : 1;
    const raw = m.base * suit * (1 - res) * novelty * (i > 0 ? 0.7 : 1);
    return { clusterId: m.clusterId, tactic: m.tactic, suit, res, novelty, raw, dmg: Math.floor(raw) };
  });
  const sum = per.reduce((a, p) => a + p.dmg, 0);
  const total = Math.min(sum, layerState.hp);
  return { total, overkill: sum - total, per, inputTactic: cls.inputTactic };
}

module.exports = { normalize, classify, damage, tacticsData, clustersData };
