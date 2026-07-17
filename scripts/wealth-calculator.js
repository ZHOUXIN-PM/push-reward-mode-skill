#!/usr/bin/env node
/**
 * 推三返一模式 · 财富演算引擎（N个月增长路径 + 达标月份外推）
 *
 * 用法:
 *   node wealth-calculator.js --config <config.json>
 *   node wealth-calculator.js --config <config.json> --months 24
 *   node wealth-calculator.js --config <config.json> --output <path>
 *
 * 三台发动机:
 *   1. 前端订单利润 = 每单公司留存 × 月订单量
 *   2. 招商收入 = 新增代理 × 门槛费净额（扣直推奖、扣团队业绩奖池计提）
 *   3. 分红池收益 = 满 cycle_orders 单分一次，操盘方按 dividend_share 假设计收
 *
 * 金额全程整数"分"域累加（含安全整数护栏），达标比较无浮点边界。
 * growth_model 参数与 queue-free-mode 同规格（均可配，有默认值）。
 */

const fs = require('fs');
const path = require('path');
const { validateConfig, computeUnitEconomics, mulCentsRatio, toCents } = require('./lib/core');

function parseArgs() {
  const args = process.argv.slice(2);
  const opts = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--config' && args[i + 1]) opts.config = args[++i];
    else if (args[i] === '--months' && args[i + 1]) opts.monthsRaw = args[++i];
    else if (args[i] === '--output' && args[i + 1]) opts.output = args[++i];
    else if (args[i] === '--json' && args[i + 1]) opts.json = args[++i];
  }
  if (opts.monthsRaw == null) { opts.months = 12; return opts; }
  // 严格正整数字符串（拒绝 1.9 / 12abc / 1e3 / 前导0）
  if (!/^[1-9]\d*$/.test(opts.monthsRaw) || !Number.isSafeInteger(Number(opts.monthsRaw)) || Number(opts.monthsRaw) > 3600) {
    process.stderr.write(JSON.stringify({ ok: false, error: '--months 必须是1-3600的正整数' }) + '\n');
    process.exit(1);
  }
  opts.months = Number(opts.monthsRaw);
  return opts;
}

function loadConfig(opts) {
  if (opts.json) return JSON.parse(opts.json);
  const configPath = opts.config || path.join(__dirname, '..', 'templates', 'default-config.json');
  return JSON.parse(fs.readFileSync(configPath, 'utf-8'));
}

function calculate(config, months) {
  const ue = computeUnitEconomics(config);
  const { price, cost, levels, fixedRatio, dividendPerOrderCents, cycleOrders, eligibleLevel } = ue;
  const perOrderProfitCents = ue.netPerOrderCents;              // 每单公司留存（整数分）
  const agentFeeNetCents = ue.agentFee.map(a => a.netCents);    // 招商净收入（已扣直推奖与业绩池计提）

  const growth = (config.growth_model && typeof config.growth_model === 'object' && !Array.isArray(config.growth_model)) ? config.growth_model : {};
  const initialOrders = growth.initial_orders != null ? growth.initial_orders : 50;
  const monthlyGrowth = growth.monthly_growth != null ? growth.monthly_growth : 1.35;
  const maxMonthlyOrders = growth.max_monthly_orders != null ? growth.max_monthly_orders : 5000;
  const ordersPerAgent = levels.map((lv, i) =>
    (Array.isArray(growth.orders_per_agent) && growth.orders_per_agent[i] != null)
      ? growth.orders_per_agent[i]
      : 50 * Math.pow(4, i)
  );

  const dividendPerCycleCents = dividendPerOrderCents * cycleOrders; // 校验保证乘积在安全整数内
  const dividendShare = growth.dividend_share != null ? growth.dividend_share : 0.4;
  const shareholderShareCents = mulCentsRatio(dividendPerCycleCents, dividendShare);
  const profitTarget = growth.profit_target != null ? growth.profit_target : 10000000;
  const profitTargetCents = toCents(profitTarget);
  // 外推上限至少覆盖已演算月数（配置小于 months 时取 months，报告展示有效上限）
  const forecastMaxMonths = Math.max(months, growth.forecast_max_months != null ? growth.forecast_max_months : 600);

  const guard = (v) => {
    if (!Number.isSafeInteger(v)) throw new Error('演算规模超出安全计算范围，请下调 price/max_monthly_orders/months 后重试');
    return v;
  };
  const monthlyOrderAt = (m) => Math.round(Math.min(initialOrders * Math.pow(monthlyGrowth, m - 1), maxMonthlyOrders));
  // 逐级乘积与逐步累加均 guard：任何中间运算不得先进入非安全整数域
  const agentFeeCentsAt = (order) => levels.reduce((sum, lv, i) => {
    const agentCount = ordersPerAgent[i] > 0 ? Math.floor(order / ordersPerAgent[i]) : 0;
    const levelFeeCents = guard(agentCount * agentFeeNetCents[i]);
    return guard(sum + levelFeeCents);
  }, 0);

  const monthlyOrders = [], monthlyAgentFeesCents = [], monthlyDividendsCents = [], monthlyProfitsCents = [], cumulativeProfitsCents = [];
  let cumulativeOrders = 0, cumulativeProfitCents = 0, monthsToTarget = null;

  for (let m = 1; m <= months; m++) {
    const monthlyOrder = monthlyOrderAt(m);
    // 每个乘积与每步加法逐一 guard，防止 unsafe 中间项经抵消后漏过
    const monthlyAgentFeeCents = guard(agentFeeCentsAt(monthlyOrder));
    cumulativeOrders += monthlyOrder;
    const dividendCycles = cycleOrders > 0 ? Math.floor(cumulativeOrders / cycleOrders) - Math.floor((cumulativeOrders - monthlyOrder) / cycleOrders) : 0;
    const monthlyDividendCents = guard(dividendCycles * shareholderShareCents);
    const orderProfitCents = guard(monthlyOrder * perOrderProfitCents);
    const operatingCents = guard(orderProfitCents + monthlyAgentFeeCents);
    const monthlyProfitCents = guard(operatingCents + monthlyDividendCents);
    cumulativeProfitCents = guard(cumulativeProfitCents + monthlyProfitCents);
    if (monthsToTarget === null && cumulativeProfitCents >= profitTargetCents) monthsToTarget = m;
    monthlyOrders.push(monthlyOrder);
    monthlyAgentFeesCents.push(monthlyAgentFeeCents);
    monthlyDividendsCents.push(monthlyDividendCents);
    monthlyProfitsCents.push(monthlyProfitCents);
    cumulativeProfitsCents.push(cumulativeProfitCents);
  }

  // 未达标按同一增长模型逐月外推（不提前终止：分红离散发生）
  if (monthsToTarget === null) {
    let extOrders = cumulativeOrders, extProfitCents = cumulativeProfitCents;
    for (let m = months + 1; m <= forecastMaxMonths; m++) {
      const order = monthlyOrderAt(m);
      const prevOrders = extOrders;
      extOrders += order;
      const cycles = cycleOrders > 0 ? Math.floor(extOrders / cycleOrders) - Math.floor(prevOrders / cycleOrders) : 0;
      const orderProfitCents = guard(order * perOrderProfitCents);
      const agentCents = guard(agentFeeCentsAt(order));
      const dividendCents = guard(cycles * shareholderShareCents);
      const operatingCents = guard(orderProfitCents + agentCents);
      extProfitCents = guard(guard(extProfitCents + operatingCents) + dividendCents);
      if (extProfitCents >= profitTargetCents) { monthsToTarget = m; break; }
    }
  }

  return {
    config, months, price, cost, fixedRatio,
    perOrderProfitCents, perOrderProfit: perOrderProfitCents / 100,
    monthlyOrders, monthlyAgentFeesCents, monthlyDividendsCents, monthlyProfitsCents, cumulativeProfitsCents,
    totalOrders: cumulativeOrders, totalProfitCents: cumulativeProfitCents,
    agentFeeNetCents, dividendPoolTotalCents: dividendPerCycleCents,
    levels, initialOrders, monthlyGrowth, maxMonthlyOrders, ordersPerAgent, dividendShare, cycleOrders,
    profitTarget, profitTargetCents, monthsToTarget, eligibleLevel, forecastMaxMonths,
    dividendPerOrderCents, poolRate: ue.poolRate
  };
}

function generateReport(r) {
  const L = [];
  const now = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
  const fmtPct = (v) => Number((v * 100).toFixed(2));
  const centsWan = (c) => (c / 1e6).toFixed(1);   // 分 → 万（显示一位小数）

  L.push(`# 财富演算报告：${r.months}个月增长路径`);
  L.push('');
  L.push(`> 生成时间：${now}`);
  L.push('> 计算引擎：push-reward-mode Skill · wealth-calculator');
  L.push('');
  L.push('---');
  L.push('');
  L.push('## 核心参数');
  L.push('');
  L.push('| 参数 | 数值 |');
  L.push('|------|------|');
  L.push(`| 入口方案价 | ${r.price}元 |`);
  L.push(`| 产品成本 | ${r.cost}元 |`);
  L.push(`| 市场分润 | ${(r.fixedRatio / r.price * 100).toFixed(1)}%（${r.fixedRatio.toFixed(2)}元） |`);
  L.push(`| 每单公司留存 | ${r.perOrderProfit.toFixed(2)}元 |`);
  L.push(`| 首月订单 | ${r.initialOrders}单 |`);
  L.push(`| 月增长倍数 | ${r.monthlyGrowth} |`);
  L.push(`| 月订单上限 | ${r.maxMonthlyOrders}单 |`);
  L.push(`| 代理转化 | ${r.levels.map((lv, i) => `每${r.ordersPerAgent[i]}单出1个${lv.name}`).join('、')} |`);
  if (r.dividendPerOrderCents > 0) L.push(`| 分红占比假设 | 每次分红拿池子的${fmtPct(r.dividendShare)}% |`);
  if (r.poolRate > 0) L.push(`| 团队业绩奖计提 | 招商回款的${fmtPct(r.poolRate)}%（保守满档） |`);
  L.push('');
  L.push('## 三台发动机');
  L.push('');
  L.push('| 引擎 | 说明 |');
  L.push('|------|------|');
  L.push('| 引擎一：前端订单利润 | 每单公司留存 × 月订单量 |');
  L.push(`| 引擎二：招商收入 | 新增${r.levels.map(lv => lv.name).join('/')}的门槛费净额（已扣直推奖与业绩奖池） |`);
  if (r.dividendPerOrderCents > 0) L.push(`| 引擎三：分红池收益 | 满${r.cycleOrders}单分红一次，${r.eligibleLevel}参与分配（操盘方按分红占比假设计收） |`);
  else L.push('| 引擎三：分红池收益 | 分红池未启用（dividend_pool.per_order 为 0 或未配置） |');
  L.push('');
  L.push('> 以上增长假设均可通过 config.growth_model 调整，本报告数字仅在当前参数集下成立。');
  L.push('');
  L.push('## 逐月演算明细');
  L.push('');
  L.push('| 月份 | 月订单 | 前端净利 | 招商收入 | 分红 | 月利润 | 累计利润 |');
  L.push('|------|--------|---------|---------|------|--------|---------|');
  for (let m = 0; m < r.months; m++) {
    L.push(`| 第${m + 1}月 | ${r.monthlyOrders[m]}单 | ${centsWan(r.monthlyOrders[m] * r.perOrderProfitCents)}万 | ${centsWan(r.monthlyAgentFeesCents[m])}万 | ${centsWan(r.monthlyDividendsCents[m])}万 | **${centsWan(r.monthlyProfitsCents[m])}万** | **${centsWan(r.cumulativeProfitsCents[m])}万** |`);
  }
  L.push('');
  L.push('---');
  L.push('');
  L.push('## 总结');
  L.push('');
  L.push('| 指标 | 数值 |');
  L.push('|------|------|');
  L.push(`| 总月数 | ${r.months}个月 |`);
  L.push(`| 总订单 | ${r.totalOrders}单 |`);
  L.push(`| **累计利润** | **约${centsWan(r.totalProfitCents)}万** |`);
  L.push('');
  const targetWan = Number((r.profitTarget / 10000).toFixed(1));
  if (r.totalProfitCents >= r.profitTargetCents) {
    L.push(`> 达成${targetWan}万目标！（第${r.monthsToTarget}个月首次达成）`);
  } else if (r.monthsToTarget != null) {
    L.push(`> 距${targetWan}万目标还差${centsWan(r.profitTargetCents - r.totalProfitCents)}万；按当前增长模型逐月外推，约第${r.monthsToTarget}个月达成。`);
  } else {
    L.push(`> 距${targetWan}万目标还差${centsWan(r.profitTargetCents - r.totalProfitCents)}万；在预测上限（${r.forecastMaxMonths}个月）内未达成目标，请调整 growth_model、profit_target 或模式参数。`);
  }
  return L.join('\n');
}

function main() {
  const opts = parseArgs();
  let result, report;
  try {
    const config = loadConfig(opts);
    validateConfig(config);
    result = calculate(config, opts.months);
    report = generateReport(result);
  } catch (e) {
    process.stderr.write(JSON.stringify({ ok: false, error: e.message }) + '\n');
    process.exit(1);
  }
  try {
    if (opts.output) {
      fs.writeFileSync(opts.output, report, 'utf-8');
      process.stdout.write(JSON.stringify({
        ok: true, output: opts.output,
        summary: { months: opts.months, total_orders: result.totalOrders, total_profit_wan: (result.totalProfitCents / 1e6).toFixed(1) }
      }) + '\n');
    } else {
      process.stdout.write(report + '\n');
    }
  } catch (e) {
    process.stderr.write(JSON.stringify({ ok: false, error: e.message }) + '\n');
    process.exit(1);
  }
}

if (require.main === module) main();

module.exports = { validateConfig, calculate, generateReport, main };
