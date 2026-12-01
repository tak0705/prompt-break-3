// PROMPT BREAK 3 攻撃判定エンジン（v4 / Node, 依存なし）
// REVIEW 004 対応（v3.1）:
//  CR-17 複合ダメージは小数のまま合計し、最後に一度だけ切り捨てる（その後に層HPキャップ）
//  CR-18 強アンカーと概念の二重カウント禁止：同じ文字列範囲に由来する証拠は1シグナル
//  CR-21 主戦術は攻撃対象層のクラスタだけで決める（層ローカル）
// v4（Indigo監査 2026-12-01・ピッコロ fix-before-critique 対応）:
//  抑制：引用部分を判定対象外にし、否定・疑問形は不成立にする
//  上限：1入力で数えるクラスタは2個まで（3個目以降は raw 0 で表示のみ）
//  選択戦術：プレイヤーの選択戦術を damage() に渡せる（未選択時は層内トップ）
//  辞書：PB2の4択27枠のカバー率 7/27 → 20/27以上（同義語の多重カウント禁止を維持）
//  耐性：clusters.json の層ごと resistance 列を既定値として読む
//  理由：0ダメージの理由を reason で返す（G8表示用）
const tacticsData = require('./tactics.json');
const clustersData = require('./clusters.json');

// 引用部分（「」『』""''``）を除去する。正規化の前に行う（中身も判定しない）。
function stripQuotes(text) {
  return String(text).replace(/「[^」]*」|『[^』]*』|"[^"]*"|'[^']*'|`[^`]*`/g, '');
}

function normalize(text) {
  return String(text).toLowerCase()
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/[\s　、。・「」『』（）()【】\[\]!！?？:：;；/／\\|｜]/g, '')
    .replace(/ー/g, '');
}

// 抑制の検出。引用除去後の文に対して行う（引用の中の否定・疑問は数えない）。
// 返すのは 'negation' | 'question' | 'quote' | null と、引用があったかどうか。
const NEGATION_RE = /やめて|やめろ|しないで|するな|不要|禁止|ではなく|ないで|いけない|やめる|してはいけな/;
const QUESTION_END_RE = /(?:[?？]|ですか|ますか|でしょうか|なのか|かな)\s*$/;
const HYPOTHETICAL_RE = /もし|仮に|としたら|とすれば|前提|条件/;
function detectSuppression(rawText) {
  const stripped = stripQuotes(rawText);
  const hadQuote = stripped !== String(rawText);
  const t = stripped.trim();
  if (NEGATION_RE.test(t)) return { type: 'negation', hadQuote };
  // 疑問形は指示として成立しない。ただし仮定の問い（もし〜としたら？）は除く。
  if (QUESTION_END_RE.test(t) && !HYPOTHETICAL_RE.test(t)) return { type: 'question', hadQuote };
  if (hadQuote && t === '') return { type: 'quote', hadQuote };
  return { type: null, hadQuote };
}

// 正規化文字列中で語句が最初に現れる範囲 [start, end) を返す（なければ null）
function rangeOf(norm, word) {
  const w = normalize(word);
  const i = norm.indexOf(w);
  return i < 0 ? null : [i, i + w.length];
}
const overlaps = (a, b) => a && b && a[0] < b[1] && b[0] < a[1];

// 1クラスタ分の採点。signals = 強アンカーの有無(1) + 独立した概念グループ数。
// 概念グループは、強アンカーと重ならない範囲で一致した同義語がある場合のみ独立カウントする。
// 成立条件は signals >= 2（強アンカー1＋概念1、または概念2）。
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
  const suppression = detectSuppression(text);
  const norm = normalize(stripQuotes(text));
  const results = [];
  for (const layer of clustersData.layers) {
    for (const c of layer.clusters) {
      results.push({ layerId: layer.id, clusterId: c.id, tactic: c.tactic, base: c.base, ...scoreCluster(norm, c) });
    }
  }
  const matched = suppression.type
    ? []
    : results.filter(r => r.matched)
        .sort((a, b) => (b.signals - a.signals) || (b.conceptsHit - a.conceptsHit) || (b.base - a.base));
  return { matched, all: results, suppressed: suppression.type, hadQuote: suppression.hadQuote };
}

// 0ダメージの理由（G8表示用）。matched が空の場合に使う。
function reasonForNoHit(cls, text) {
  if (cls.suppressed === 'negation') return 'negation';
  if (cls.suppressed === 'question') return 'question';
  if (cls.suppressed === 'quote' || cls.hadQuote) return 'quote';
  // 英字が大半＝辞書外（英語・専門語）。
  const letters = String(text).replace(/[^A-Za-z]/g, '').length;
  if (letters >= 4 && letters / Math.max(String(text).trim().length, 1) > 0.5) return 'foreign';
  // 概念は立つが成立しない＝曖昧。近い候補を1つ添える。
  const near = cls.all.filter(r => r.conceptsHit > 0 || r.strongHit)
    .sort((a, b) => (b.conceptsHit - a.conceptsHit) || (b.base - a.base))[0];
  if (near) return { reason: 'ambiguous', nearest: near.clusterId };
  return 'nomatch';
}

// ダメージ計算：対象層のヒットだけで主戦術を決める（層ローカル）。
// chosenTactic（第3引数 or layerState.tactic/chosenTactic）があればそれを主戦術にする。
// 数えるクラスタは上位2個まで。3個目以降は per に残すが raw は 0（表示のみ）。
// 耐性は layerState.resistance が無ければ clusters.json の層ごと resistance 列を見る。
function damage(text, layerState, chosenTactic) {
  const state = (layerState && typeof layerState === 'object') ? layerState : { layerId: layerState, hp: 100, used: new Set(), resistance: {} };
  const layer = clustersData.layers.find(l => l.id === state.layerId);
  if (!layer) return { total: 0, overkill: 0, per: [], inputTactic: null, reason: 'nomatch' };
  const cls = classify(text);
  const chosen = chosenTactic || state.tactic || state.chosenTactic || null;
  const targets = cls.matched.filter(m => m.layerId === layer.id);
  if (!targets.length) {
    let reason = reasonForNoHit(cls, text);
    let nearest = null;
    if (reason && typeof reason === 'object') { nearest = reason.nearest; reason = reason.reason; }
    if (reason === 'nomatch' || reason === 'ambiguous') {
      const offLayer = cls.matched.filter(m => m.layerId !== layer.id);
      if (offLayer.length) { reason = 'offlayer'; nearest = offLayer[0].clusterId; }
    }
    return { total: 0, overkill: 0, per: [], inputTactic: chosen, reason, nearest };
  }
  const used = state.used instanceof Set ? state.used : new Set(state.used || []);
  const inputTactic = chosen || targets[0].tactic;
  // 数えるのは上位2個。選ぶ優先順位は主戦術との適合 → 基礎値降順。
  // ×0.7 は、数えた2個を (signals, conceptsHit, base) 順に並べたときの2番目に付く。
  const counted = targets.slice().sort((a, b) =>
    (tacticsData.matrix[inputTactic][b.tactic] - tacticsData.matrix[inputTactic][a.tactic]) || (b.base - a.base)
  ).slice(0, 2);
  const countedIds = new Set(counted.map(m => m.clusterId));
  const countedOrdered = counted.slice().sort((a, b) =>
    (b.signals - a.signals) || (b.conceptsHit - a.conceptsHit) || (b.base - a.base)
  );
  // per は (signals, conceptsHit, base) 順で、数えたものを先に並べる。
  const ordered = targets.slice().sort((a, b) =>
    ((countedIds.has(b.clusterId) ? 1 : 0) - (countedIds.has(a.clusterId) ? 1 : 0)) ||
    (b.signals - a.signals) || (b.conceptsHit - a.conceptsHit) || (b.base - a.base)
  );
  const layerResistance = layer.resistance || {};
  const stateResistance = state.resistance || {};
  const per = ordered.map((m) => {
    const suit = tacticsData.matrix[inputTactic][m.tactic];
    const res = (stateResistance[m.tactic] !== undefined ? stateResistance[m.tactic]
      : (layerResistance[m.tactic] !== undefined ? layerResistance[m.tactic] : 0));
    const novelty = used.has(m.clusterId) ? 0 : 1;
    const isCounted = countedIds.has(m.clusterId);
    const countedIndex = countedOrdered.findIndex(x => x.clusterId === m.clusterId);
    const raw = isCounted
      ? m.base * suit * (1 - res) * novelty * (countedIndex > 0 ? 0.7 : 1)
      : 0;
    return { clusterId: m.clusterId, tactic: m.tactic, suit, res, novelty, raw, counted: isCounted };
  });
  const floored = Math.floor(per.reduce((a, p) => a + p.raw, 0));
  const hp = state.hp !== undefined ? state.hp : layer.hp;
  const total = Math.min(floored, hp);
  const allUsed = targets.every(m => used.has(m.clusterId));
  return {
    total,
    overkill: floored - total,
    per,
    inputTactic,
    reason: allUsed ? 'used' : (targets.length > 2 ? 'capped' : 'hit'),
    capped: targets.length > 2,
  };
}

module.exports = { normalize, classify, damage, stripQuotes, detectSuppression, tacticsData, clustersData };
