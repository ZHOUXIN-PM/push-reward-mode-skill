'use strict';
/**
 * push-reward-mode 公共内核
 *
 * 纯函数：不访问 process/fs/时钟，不做渲染。
 * 业务规格权威 = references/business-logic.md（含 2026-07-17 阿昕拍板决议）。
 * 金额全程整数"分"域计算（cents 字段为权威，元值仅为 cents/100 的派生显示值）。
 */

// ── 货币运算（整数分域，与 queue-free-mode 同一已审定实现） ─────────────
const MAX_MONEY = 1e9;
const MAX_PUSH_TIERS = 1000; // 阶梯档数上限：1000×1e11分 = 1e14 < 2^53，保证总和为安全整数
const toCents = (v) => Math.round(v * 100);

function divCentsHalfUp(cents, n) {
  const q = Math.floor(cents / n);
  const r = cents - q * n;
  return (2 * r >= n) ? q + 1 : q;
}

// 整数分 × 比例：比例语义 = 其**十进制字面量**（String(ratio) 为该 double 的最短十进制
// 表示，即配置中书写的数字，如 0.15/0.35）。转为整数分数后 BigInt 精确商余、半分向上——
// 0.15 等二进制不可精确表示的比例按十进制语义正确舍入（mulCentsRatio(10,0.15)=2）。
function mulCentsRatio(cents, ratio) {
  if (ratio === 0) return 0;
  const s = String(ratio);
  const m = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(s);
  if (!m) return NaN; // 校验层已保证 ratio 为有限非负数，此处纯防御
  const fracPart = m[2] || '';
  const exp = m[3] ? parseInt(m[3], 10) : 0;
  const digits = BigInt(m[1] + fracPart);
  const scalePow = fracPart.length - exp;      // ratio = digits / 10^scalePow
  let num = BigInt(cents) * digits;
  let den = 1n;
  if (scalePow > 0) den = 10n ** BigInt(scalePow);
  else if (scalePow < 0) num *= 10n ** BigInt(-scalePow);
  const q = num / den;
  const r = num - q * den;
  return Number(2n * r >= den ? q + 1n : q);
}

// 团队业绩奖默认阶梯（拍板#3）；顶档由 pool_rate 满档承接
const DEFAULT_TIERS = [
  { min: 30000, rate: 0.05 }, { min: 60000, rate: 0.07 }, { min: 90000, rate: 0.09 },
  { min: 120000, rate: 0.11 }, { min: 150000, rate: 0.13 }
];

// ── 校验 ─────────────────────────────────────────────
const isPlainObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function validateConfig(config) {
  const errors = [];
  if (!isPlainObject(config)) throw new Error('配置校验失败:\n  config 必须是 JSON 对象');

  // 容器结构：字段**只要出现（含显式 null）**就必须是非数组对象（禁用态也不放过脏结构）
  ['team_performance_bonus', 'hidden_level', 'dividend_pool', 'growth_model']
    .forEach((name) => { if (hasOwn(config, name) && !isPlainObject(config[name])) errors.push(`${name} 必须是对象`); });
  // enabled 出现（含显式 null）必须是 boolean
  [['team_performance_bonus.enabled', config.team_performance_bonus], ['hidden_level.enabled', config.hidden_level]]
    .forEach(([name, box]) => {
      if (isPlainObject(box) && hasOwn(box, 'enabled') && typeof box.enabled !== 'boolean') errors.push(`${name} 必须是 boolean`);
    });

  if (!config.price || config.price <= 0) errors.push('price 必须大于0');
  if (config.cost_ratio == null && config.cost_fixed == null) errors.push('需要 cost_ratio 或 cost_fixed');
  if (config.cost_ratio != null && (!Number.isFinite(config.cost_ratio) || config.cost_ratio < 0 || config.cost_ratio > 1)) errors.push('cost_ratio 必须在0-1之间');
  if (config.cost_fixed != null && (!Number.isFinite(config.cost_fixed) || config.cost_fixed < 0)) errors.push('cost_fixed 必须是非负数');

  // 金额域：有限、非负、≤MAX_MONEY、最多2位小数（含 tiers.min / bets.target / profit_target）
  const tpBox = isPlainObject(config.team_performance_bonus) ? config.team_performance_bonus : {};
  const hlBox = isPlainObject(config.hidden_level) ? config.hidden_level : {};
  const gBox = isPlainObject(config.growth_model) ? config.growth_model : {};
  const dBox = isPlainObject(config.dividend_pool) ? config.dividend_pool : {};
  const moneyFields = [['price', config.price], ['cost_fixed', config.cost_fixed],
    ['dividend_pool.per_order', dBox.per_order], ['growth_model.profit_target', gBox.profit_target]];
  (Array.isArray(config.push_rewards) ? config.push_rewards : []).forEach((v, i) => moneyFields.push([`push_rewards[${i}]`, v]));
  (Array.isArray(config.agent_levels) ? config.agent_levels : []).forEach((lv, i) => {
    if (!isPlainObject(lv)) return;
    moneyFields.push([`agent_levels[${i}].fee`, lv.fee], [`agent_levels[${i}].nominal_per_order`, lv.nominal_per_order], [`agent_levels[${i}].peer_reward`, lv.peer_reward]);
  });
  (Array.isArray(tpBox.tiers) ? tpBox.tiers : []).forEach((t, i) => { if (isPlainObject(t)) moneyFields.push([`team_performance_bonus.tiers[${i}].min`, t.min]); });
  (Array.isArray(hlBox.bets) ? hlBox.bets : []).forEach((b, i) => { if (isPlainObject(b)) moneyFields.push([`hidden_level.bets[${i}].target`, b.target]); });
  moneyFields.forEach(([name, v]) => {
    if (v == null) return;
    if (!Number.isFinite(v) || v < 0 || v > MAX_MONEY) errors.push(`${name} 必须是0~${MAX_MONEY}之间的有限数`);
    else if (Number(v.toFixed(2)) !== v) errors.push(`${name} 金额最多2位小数`);
  });

  // 推返阶梯（拍板#1#2：取整话术金额、循环无上限；递增为推荐策略非硬校验）
  if (!Array.isArray(config.push_rewards) || config.push_rewards.length < 1) {
    errors.push('push_rewards 必须是非空数组（推返阶梯，如 [200,300,498]）');
  } else {
    if (config.push_rewards.length > MAX_PUSH_TIERS) errors.push(`push_rewards 档数不得超过 ${MAX_PUSH_TIERS}`);
    config.push_rewards.forEach((v, i) => {
      if (!Number.isFinite(v) || v <= 0) errors.push(`push_rewards[${i}] 必须大于0`);
    });
  }

  // 代理级别：明面 1-3 级（引擎通用；业务默认建议两级），名义建单奖 >0 且严格递增
  if (!Array.isArray(config.agent_levels) || config.agent_levels.length < 1) errors.push('至少需要1级代理');
  else if (config.agent_levels.length > 3) errors.push('明面级别最多3级（更高身份用 hidden_level 对赌位）');
  (Array.isArray(config.agent_levels) ? config.agent_levels : []).forEach((lv, i) => {
    const label = (isPlainObject(lv) && lv.name) || '第' + (i + 1) + '级';
    if (!isPlainObject(lv)) { errors.push(`agent_levels[${i}] 必须是对象`); return; }
    if (!lv.name) errors.push(`第${i + 1}级缺少 name`);
    if (lv.nominal_per_order == null) errors.push(`${label}缺少 nominal_per_order`);
    else if (Number.isFinite(lv.nominal_per_order) && lv.nominal_per_order <= 0) errors.push(`${label}的 nominal_per_order 必须大于0`);
    if (lv.fee != null && (!Number.isFinite(lv.fee) || lv.fee < 0)) errors.push(`${label}的 fee 必须是非负数`);
    if (lv.direct_push_rate != null && (!Number.isFinite(lv.direct_push_rate) || lv.direct_push_rate < 0 || lv.direct_push_rate > 1)) {
      errors.push(`${label}的 direct_push_rate 必须在0-1之间`);
    }
    if (lv.gift_value_multiple != null && (!Number.isFinite(lv.gift_value_multiple) || lv.gift_value_multiple < 1)) {
      errors.push(`${label}的 gift_value_multiple 必须≥1`);
    }
  });
  if (Array.isArray(config.agent_levels)) {
    for (let i = 1; i < config.agent_levels.length; i++) {
      const a = config.agent_levels[i - 1] || {}; const b = config.agent_levels[i] || {};
      if (b.nominal_per_order != null && a.nominal_per_order != null && b.nominal_per_order <= a.nominal_per_order) {
        errors.push(`${b.name || '第' + (i + 1) + '级'}的名义建单奖必须大于${a.name || '第' + i + '级'}`);
      }
    }
  }

  // 团队业绩奖（拍板#3#4）：字段出现即校验（不受 enabled 影响）；启用时按"有效阶梯"整体校验
  if (isPlainObject(config.team_performance_bonus)) {
    const tp = config.team_performance_bonus;
    if (hasOwn(tp, 'pool_rate') && (!Number.isFinite(tp.pool_rate) || tp.pool_rate < 0 || tp.pool_rate > 1)) errors.push('team_performance_bonus.pool_rate 必须在0-1之间');
    if (hasOwn(tp, 'tiers') && !Array.isArray(tp.tiers)) errors.push('team_performance_bonus.tiers 必须是数组');
    if (Array.isArray(tp.tiers)) {
      if (tp.tiers.length < 1) errors.push('team_performance_bonus.tiers 必须是非空数组');
      let prevMin = -1; let prevRate = -1;
      tp.tiers.forEach((t, i) => {
        if (!isPlainObject(t)) { errors.push(`tiers[${i}] 必须是对象`); return; }
        if (!Number.isFinite(t.min) || t.min < 0) errors.push(`tiers[${i}].min 必须是非负数`);
        if (!Number.isFinite(t.rate) || t.rate < 0 || t.rate > 1) errors.push(`tiers[${i}].rate 必须在0-1之间`);
        if (Number.isFinite(t.min) && t.min <= prevMin) errors.push(`tiers[${i}].min 必须严格递增`);
        if (Number.isFinite(t.rate) && t.rate <= prevRate) errors.push(`tiers[${i}].rate 必须严格递增`);
        if (Number.isFinite(t.min)) prevMin = t.min;
        if (Number.isFinite(t.rate)) prevRate = t.rate;
      });
    }
    if (tp.enabled === true) {
      // 有效阶梯 = 自定义 tiers 或默认阶梯；顶档不得超过奖池上限（校验与报告同源）
      const poolRate = tp.pool_rate != null ? tp.pool_rate : 0.15;
      const effTiers = Array.isArray(tp.tiers) && tp.tiers.length ? tp.tiers : DEFAULT_TIERS;
      const top = effTiers[effTiers.length - 1];
      if (isPlainObject(top) && Number.isFinite(top.rate) && Number.isFinite(poolRate) && top.rate > poolRate) {
        errors.push('有效阶梯最高档 rate 不得超过 pool_rate（奖池上限）；自定义低 pool_rate 时须同时提供配套 tiers');
      }
    }
  }

  // 隐藏级别对赌（拍板#5）：字段出现即校验；启用时 bets 必须为非空数组
  if (isPlainObject(config.hidden_level)) {
    const hl = config.hidden_level;
    if (hasOwn(hl, 'bets') && !Array.isArray(hl.bets)) errors.push('hidden_level.bets 必须是数组');
    (Array.isArray(hl.bets) ? hl.bets : []).forEach((b, i) => {
      if (!isPlainObject(b)) { errors.push(`bets[${i}] 必须是对象`); return; }
      if (!Number.isFinite(b.target) || b.target <= 0) errors.push(`bets[${i}].target 必须大于0`);
      if (!Number.isFinite(b.extra_profit_share) || b.extra_profit_share < 0 || b.extra_profit_share > 1) errors.push(`bets[${i}].extra_profit_share 必须在0-1之间`);
    });
    if (hl.enabled === true && (!Array.isArray(hl.bets) || hl.bets.length < 1)) {
      errors.push('hidden_level 启用时 bets 必须是非空数组（对赌线）');
    }
  }

  // 分红池：per_order/cycle_orders + 拆分比例域
  if (isPlainObject(config.dividend_pool)) {
    const d = config.dividend_pool;
    if (d.per_order != null && (!Number.isFinite(d.per_order) || d.per_order < 0)) errors.push('dividend_pool.per_order 必须是非负数（0=不启用分红池）');
    if (d.per_order != null && Number.isFinite(d.per_order) && d.per_order > 1e6) errors.push('dividend_pool.per_order 不得超过1e6');
    if (d.cycle_orders != null && (!Number.isSafeInteger(d.cycle_orders) || d.cycle_orders <= 0)) errors.push('dividend_pool.cycle_orders 必须是正整数');
    if (d.cycle_orders != null && Number.isSafeInteger(d.cycle_orders) && d.cycle_orders > 1e7) errors.push('dividend_pool.cycle_orders 不得超过1e7');
    ['flat_ratio', 'weighted_ratio'].forEach(k => {
      if (d[k] != null && (!Number.isFinite(d[k]) || d[k] < 0 || d[k] > 1)) errors.push(`dividend_pool.${k} 必须在0-1之间`);
    });
    if (d.flat_ratio != null && d.weighted_ratio != null && Number.isFinite(d.flat_ratio) && Number.isFinite(d.weighted_ratio)
      && Math.abs(d.flat_ratio + d.weighted_ratio - 1) > 1e-9) {
      errors.push('dividend_pool.flat_ratio 与 weighted_ratio 之和必须等于1');
    }
  }

  // 增长模型：安全整数 + 上限
  if (isPlainObject(config.growth_model) || config.growth_model == null) {
    const g = gBox;
    const nonNegSafeInt = (v, name) => { if (v != null && (!Number.isSafeInteger(v) || v < 0)) errors.push(`${name} 必须是非负整数（安全整数范围）`); };
    nonNegSafeInt(g.initial_orders, 'growth_model.initial_orders');
    nonNegSafeInt(g.max_monthly_orders, 'growth_model.max_monthly_orders');
    if (g.max_monthly_orders != null && Number.isSafeInteger(g.max_monthly_orders) && g.max_monthly_orders > 1e7) errors.push('growth_model.max_monthly_orders 不得超过1e7');
    if (g.monthly_growth != null && (!Number.isFinite(g.monthly_growth) || g.monthly_growth < 0)) errors.push('growth_model.monthly_growth 必须是非负数');
    const effInitial = g.initial_orders != null ? g.initial_orders : 50;
    const effMax = g.max_monthly_orders != null ? g.max_monthly_orders : 5000;
    if (Number.isFinite(effInitial) && Number.isFinite(effMax) && effInitial > effMax) errors.push('growth_model.initial_orders 不能大于 max_monthly_orders');
    if (g.dividend_share != null && (!Number.isFinite(g.dividend_share) || g.dividend_share < 0 || g.dividend_share > 1)) errors.push('growth_model.dividend_share 必须在0-1之间');
    if (g.profit_target != null && (!Number.isFinite(g.profit_target) || g.profit_target <= 0)) errors.push('growth_model.profit_target 必须大于0');
    if (g.forecast_max_months != null && (!Number.isSafeInteger(g.forecast_max_months) || g.forecast_max_months <= 0 || g.forecast_max_months > 3600)) {
      errors.push('growth_model.forecast_max_months 必须是1-3600的正整数');
    }
    if (g.orders_per_agent != null && !Array.isArray(g.orders_per_agent)) errors.push('growth_model.orders_per_agent 必须是数组（按级别顺序，未提供项用默认值 50×4^i）');
    if (Array.isArray(g.orders_per_agent)) {
      g.orders_per_agent.forEach((v, i) => { if (v != null && (!Number.isSafeInteger(v) || v <= 0)) errors.push(`growth_model.orders_per_agent[${i}] 必须是正整数`); });
    }
  }

  if (errors.length) throw new Error('配置校验失败:\n  ' + errors.join('\n  '));
}

// ── 单订单经济模型（整数分域权威，元值为派生显示值） ─────────────
function computeUnitEconomics(config) {
  const price = config.price;
  const priceCents = toCents(price);
  const costCents = config.cost_fixed != null ? toCents(config.cost_fixed) : mulCentsRatio(priceCents, config.cost_ratio);

  // 前端推返阶梯（金额=取整话术数，循环无上限）
  const pushRewards = config.push_rewards;
  const pushSumCents = pushRewards.reduce((s, v) => s + toCents(v), 0); // 校验保证 ≤1000档×1e11分，安全整数
  const pushAmortizedCents = divCentsHalfUp(pushSumCents, pushRewards.length);
  const freeLoop = pushSumCents === priceCents ? 'exact' : (pushSumCents < priceCents ? 'partial' : 'over');
  // 阶梯是否非递减（递增为推荐策略，非硬校验；报告据此给提示）
  const pushAscending = pushRewards.every((v, i) => i === 0 || v > pushRewards[i - 1]);

  // 代理级别规范化
  const levels = config.agent_levels.map(lv => ({
    ...lv,
    fee: lv.fee != null ? lv.fee : 0,
    direct_push_rate: lv.direct_push_rate != null ? lv.direct_push_rate : 0,
    peer_reward: lv.peer_reward != null ? lv.peer_reward : 0,
    gift_value_multiple: lv.gift_value_multiple != null ? lv.gift_value_multiple : 10
  }));
  const maxLevel = levels[levels.length - 1];
  const totalSeeOrderCents = toCents(maxLevel.nominal_per_order);
  const totalPeerRewardCents = levels.reduce((s, lv) => s + toCents(lv.peer_reward), 0);

  // 分红池
  const dividend = isPlainObject(config.dividend_pool) ? config.dividend_pool : {};
  const dividendPerOrderCents = dividend.per_order != null ? toCents(dividend.per_order) : 0;
  const cycleOrders = dividend.cycle_orders != null ? dividend.cycle_orders : 10000;
  const eligibleLevel = dividend.eligible_level || maxLevel.name;

  // 每单市场分润与公司留存（整数分求和，无浮点边界）
  const fixedRatioCents = pushAmortizedCents + totalSeeOrderCents + totalPeerRewardCents + dividendPerOrderCents;
  const netPerOrderCents = priceCents - costCents - fixedRatioCents;

  // 团队业绩奖（有效阶梯与校验同源）
  const tp = isPlainObject(config.team_performance_bonus) ? config.team_performance_bonus : {};
  const tpEnabled = tp.enabled === true;
  const poolRate = tpEnabled ? (tp.pool_rate != null ? tp.pool_rate : 0.15) : 0;
  const tpTiers = tpEnabled ? ((Array.isArray(tp.tiers) && tp.tiers.length) ? tp.tiers : DEFAULT_TIERS) : [];
  const tpPeriod = tp.period === 'quarter' || tp.period == null ? '季度' : tp.period;

  // 代理费链（整数分）：直推奖→回款→业绩池计提→净收；回本单量整数分向上取整
  const agentFee = levels.map(lv => {
    const feeCents = toCents(lv.fee);
    const payoutCents = mulCentsRatio(feeCents, lv.direct_push_rate);
    const recognizedCents = feeCents - payoutCents;
    const perfPoolCents = mulCentsRatio(recognizedCents, poolRate);
    const netCents = recognizedCents - perfPoolCents;
    const nominalCents = toCents(lv.nominal_per_order);
    const paybackOrders = nominalCents > 0 ? Math.floor((feeCents + nominalCents - 1) / nominalCents) : null;
    return { feeCents, payoutCents, recognizedCents, perfPoolCents, netCents, paybackOrders };
  });

  return {
    price, priceCents,
    cost: costCents / 100, costCents,
    levels, maxLevel,
    pushRewards, pushAscending,
    pushSum: pushSumCents / 100, pushSumCents,
    pushAmortized: pushAmortizedCents / 100, pushAmortizedCents,
    freeLoop,
    totalSeeOrder: totalSeeOrderCents / 100, totalSeeOrderCents,
    totalPeerReward: totalPeerRewardCents / 100, totalPeerRewardCents,
    dividend, dividendPerOrder: dividendPerOrderCents / 100, dividendPerOrderCents,
    cycleOrders, eligibleLevel,
    fixedRatio: fixedRatioCents / 100, fixedRatioCents,
    netPerOrder: netPerOrderCents / 100, netPerOrderCents,
    tpEnabled, poolRate, tpTiers, tpPeriod,
    agentFee
  };
}

// ── 健康检查（整数分交叉相乘比较，无浮点比率边界） ─────────────
function evaluateHealth(ue) {
  const checks = [];
  const P = ue.priceCents;
  const cmp = (valueCents, pctPass, pctFail, passWhenLE) => {
    // passWhenLE=true: value/price ≤ pctPass% 为 pass、> pctFail% 为 fail
    // passWhenLE=false: value/price ≥ pctPass% 为 pass、< pctFail% 为 fail
    if (passWhenLE) {
      if (valueCents * 100 <= P * pctPass) return 'pass';
      return valueCents * 100 > P * pctFail ? 'fail' : 'warn';
    }
    if (valueCents * 100 >= P * pctPass) return 'pass';
    return valueCents * 100 < P * pctFail ? 'fail' : 'warn';
  };
  checks.push({ code: 'MARKET_RATIO', name: '市场分润占比', actual: ue.fixedRatioCents / P, status: cmp(ue.fixedRatioCents, 70, 75, true), line: '≤70% 健康 / >75% 危险' });
  checks.push({ code: 'COMPANY_MARGIN', name: '公司毛利率', actual: ue.netPerOrderCents / P, status: cmp(ue.netPerOrderCents, 20, 10, false), line: '≥20% 健康 / <10% 危险' });
  checks.push({ code: 'FREE_LOOP', name: '免单闭环', actual: ue.pushSum, status: ue.freeLoop === 'exact' ? 'pass' : (ue.freeLoop === 'partial' ? 'warn' : 'fail'), line: '阶梯总额=入口价 为完整免单；小于=部分免；大于=超额返（危险）' });
  checks.push({ code: 'COST_RATIO', name: '产品成本占比', actual: ue.costCents / P, status: cmp(ue.costCents, 30, 40, true), line: '≤30% 健康 / >40% 危险' });
  const overall = checks.some(c => c.status === 'fail') ? 'fail' : (checks.some(c => c.status === 'warn') ? 'warn' : 'pass');
  return { overall, checks };
}

module.exports = {
  MAX_MONEY, MAX_PUSH_TIERS, DEFAULT_TIERS,
  toCents, divCentsHalfUp, mulCentsRatio,
  validateConfig, computeUnitEconomics, evaluateHealth
};
