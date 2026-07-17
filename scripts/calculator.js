#!/usr/bin/env node
/**
 * 推三返一模式 · 盘子分配与分润测算引擎
 *
 * 用法:
 *   node calculator.js --config <config.json>
 *   node calculator.js --json '<json string>'
 *   node calculator.js --config <config.json> --output <path>
 *
 * 输出: Markdown 格式的完整测算报告（含健康检查）
 */

const fs = require('fs');
const path = require('path');
const { validateConfig, computeUnitEconomics, evaluateHealth, toCents } = require('./lib/core');

function parseArgs() {
  const args = process.argv.slice(2);
  const opts = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--config' && args[i + 1]) opts.config = args[++i];
    else if (args[i] === '--json' && args[i + 1]) opts.json = args[++i];
    else if (args[i] === '--output' && args[i + 1]) opts.output = args[++i];
  }
  return opts;
}

function loadConfig(opts) {
  if (opts.json) return JSON.parse(opts.json);
  const configPath = opts.config || path.join(__dirname, '..', 'templates', 'default-config.json');
  return JSON.parse(fs.readFileSync(configPath, 'utf-8'));
}

function calculate(config) {
  const ue = computeUnitEconomics(config);
  const health = evaluateHealth(ue);

  // 级差明细（差额在整数分域计算，报告不做浮点金额算术）
  const agentResults = ue.levels.map((lv, i) => {
    const actualCents = i === 0 ? toCents(lv.nominal_per_order) : toCents(lv.nominal_per_order) - toCents(ue.levels[i - 1].nominal_per_order);
    const actual = actualCents / 100;
    return {
      ...lv, index: i, actual_per_order: actual,
      calc_desc: i === 0 ? `${lv.nominal_per_order} - 0 = ${actual}元` : `${lv.nominal_per_order} - ${ue.levels[i - 1].nominal_per_order} = ${actual}元`
    };
  });

  // 分红池规模（cents 域，校验保证 per_order≤1e6 且 cycle≤1e7，乘积在安全整数内）
  const dividendPoolTotal = (ue.dividendPerOrderCents * ue.cycleOrders) / 100;
  const marketFront = ue.pushAmortized;
  const marketBack = (ue.totalSeeOrderCents + ue.totalPeerRewardCents + ue.dividendPerOrderCents) / 100;

  return { config, ...ue, health, agentResults, dividendPoolTotal, marketFront, marketBack };
}

function generateReport(r) {
  const cfg = r.config;
  const L = [];
  const now = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
  const fmtPct = (v) => Number((v * 100).toFixed(2));
  const pctOfPrice = (v) => (v / r.price * 100).toFixed(1);
  const statusIcon = (s) => s === 'pass' ? '✅' : (s === 'warn' ? '⚠️' : '🔴');

  L.push(`# ${cfg.mode_name || '推三返一模式'} · 分润测算报告`);
  L.push('');
  L.push(`> 生成时间：${now}`);
  L.push('> 计算引擎：push-reward-mode Skill');
  L.push('');
  L.push('---');
  L.push('');

  L.push('## 一、模式总览');
  L.push('');
  L.push('| 维度 | 内容 |');
  L.push('|------|------|');
  L.push(`| **模式名称** | ${cfg.mode_name || '推三返一+代理级差'} |`);
  L.push(`| **入口方案价** | **${r.price}元**（礼包形式，按品相设多套餐） |`);
  L.push(`| **产品成本** | ${r.cost}元（${pctOfPrice(r.cost)}%） |`);
  L.push(`| **推返阶梯** | 推${r.pushRewards.length}返1，循环无上限 |`);
  L.push(`| **代理级别** | 明面${r.levels.length}级${cfg.hidden_level?.enabled ? ` + 隐藏级别（${cfg.hidden_level.name || '股东'}·对赌）` : ''} |`);
  L.push('');
  L.push('---');
  L.push('');

  L.push('## 二、前端：推返阶梯（裂变引擎）');
  L.push('');
  L.push('| 推荐人数 | 返佣金额 | 占入口价 | 累计已返 |');
  L.push('|---------|---------|---------|---------|');
  let cumCents = 0;
  r.pushRewards.forEach((v, i) => {
    cumCents += toCents(v);
    L.push(`| 推第 ${i + 1} 人 | ${v}元 | ${pctOfPrice(v)}% | ${cumCents / 100}元 |`);
  });
  const loopText = r.freeLoop === 'exact'
    ? `推满 ${r.pushRewards.length} 人累计返 ${r.pushSum}元 = 入口价，**正好免单**`
    : (r.freeLoop === 'partial'
      ? `推满 ${r.pushRewards.length} 人累计返 ${r.pushSum}元 < 入口价 ${r.price}元（部分免单口径）`
      : `⚠ 推满 ${r.pushRewards.length} 人累计返 ${r.pushSum}元 > 入口价 ${r.price}元（超额返，危险）`);
  L.push('');
  L.push(`> ${loopText}；**${r.pushRewards.length}单一循环、无上限**（下一轮重新从第1档开始）。`);
  if (!r.pushAscending) L.push('> ⚠ 当前阶梯非严格递增——推荐递增设置（越往后越难找、末档诱惑最大，符合人性）。');
  L.push(`> 每单前端摊销（保守按每单均有推荐人计）= ${r.pushSum} ÷ ${r.pushRewards.length} = **${r.pushAmortized}元/单**（${pctOfPrice(r.pushAmortized)}%）。`);
  L.push('');
  L.push('---');
  L.push('');

  L.push('## 三、盘子分配（每张入口单）');
  L.push('');
  L.push('| 去向 | 金额 | 占比 |');
  L.push('|------|------|------|');
  L.push(`| 产品成本 | ${r.cost}元 | ${pctOfPrice(r.cost)}% |`);
  L.push(`| 市场分润·前端推返摊销 | ${r.pushAmortized}元 | ${pctOfPrice(r.pushAmortized)}% |`);
  L.push(`| 市场分润·后端代理（建单${r.totalSeeOrder}+平级${r.totalPeerReward}+分红池${r.dividendPerOrder}） | ${r.marketBack}元 | ${pctOfPrice(r.marketBack)}% |`);
  L.push(`| **市场分润合计** | **${r.fixedRatio.toFixed(2)}元** | **${pctOfPrice(r.fixedRatio)}%** |`);
  L.push(`| **公司留存（毛利）** | **${r.netPerOrder.toFixed(2)}元** | **${pctOfPrice(r.netPerOrder)}%** |`);
  L.push('');
  L.push('---');
  L.push('');

  L.push(`## 四、后端：明面${r.levels.length}级代理（级差制）`);
  L.push('');
  r.agentResults.forEach((lv, i) => {
    L.push(`### 级别${i + 1}：${lv.name}`);
    L.push('');
    L.push('| 维度 | 内容 |');
    L.push('|------|------|');
    L.push(`| **升级双通道** | ① 交钱 **${lv.fee}元**（前期可限时限名额半门槛招种子） / ② 做市场：${lv.upgrade_market || '市场考核达标'} |`);
    L.push(`| A. 团队建单奖 | 名义${lv.nominal_per_order}元/单（级差制，实拿**${lv.actual_per_order}元**） |`);
    L.push(`| B. 直推${lv.name}奖 | ${lv.fee}×${fmtPct(lv.direct_push_rate)}% = **${(r.agentFee[i].payoutCents / 100)}元**（一次性，给推荐人） |`);
    if (lv.peer_reward > 0) L.push(`| C. 建单平级奖 | **${lv.peer_reward}元/单**（防上级压制下级升级） |`);
    L.push(`| D. 产品礼包 | 虚实结合价值放大 ~${lv.gift_value_multiple}倍（${lv.fee}元 → ${lv.fee * lv.gift_value_multiple}元价值感） |`);
    L.push(`| E. 代理回本 | 团队每单拿${lv.nominal_per_order}元口径，约 **${r.agentFee[i].paybackOrders}单回本** |`);
    L.push('');
  });
  L.push('### 级差明细');
  L.push('');
  L.push('| 级别 | 名义建单奖 | 实际拿（级差） | 计算过程 |');
  L.push('|------|-----------|--------------|---------|');
  r.agentResults.forEach(lv => L.push(`| ${lv.name} | ${lv.nominal_per_order}元 | **${lv.actual_per_order}元** | ${lv.calc_desc} |`));
  L.push(`| **建单奖总额** | — | **${r.totalSeeOrder}元/单** | 级差总额=最高级名义值，不叠加 |`);
  L.push('');
  L.push('---');
  L.push('');

  const tp = cfg.team_performance_bonus;
  if (r.tpEnabled) {
    // 有效阶梯与池率来自公共内核（与校验同源）
    const tiers = r.tpTiers;
    const poolRate = r.poolRate;
    L.push('## 五、团队业绩奖（最高级别的奔头）');
    L.push('');
    L.push(`> 口径（拍板规则）：入口方案单**不计业绩**；计入 = 各级门槛费 + 后端**单品复购**，均按**公司回款**（面值扣直推奖后实收）；奖池上限 = 回款的 **${fmtPct(poolRate)}%**；按**${r.tpPeriod}**考核，阶梯递增赚档位差。`);
    L.push('');
    L.push('| 团队季度回款业绩 | 提成点位 |');
    L.push('|----------------|---------|');
    tiers.forEach((t, i) => {
      const next = tiers[i + 1];
      L.push(`| ${(t.min / 10000)}万${next ? ` ~ ${(next.min / 10000)}万` : ''} | ${fmtPct(t.rate)}% |`);
    });
    L.push(`| ${(tiers[tiers.length - 1].min / 10000)}万以上 | ${fmtPct(poolRate)}%（满档） |`);
    L.push('');
    L.push('---');
    L.push('');
  }

  if (r.dividendPerOrder > 0) {
    L.push(`## ${tp && tp.enabled ? '六' : '五'}、分红池`);
    L.push('');
    L.push('| 项目 | 内容 |');
    L.push('|------|------|');
    L.push(`| 资金来源 | 每张入口单公司拿 **${r.dividendPerOrder}元** 入池 |`);
    L.push(`| 开池条件 | 满 **${r.cycleOrders}单** 开一次，池子 **${r.dividendPoolTotal}元/次** |`);
    L.push(`| 参与资格 | 仅 ${r.eligibleLevel} |`);
    L.push(`| 分法 | 平均分 ${fmtPct(r.dividend.flat_ratio != null ? r.dividend.flat_ratio : 0.3)}% + 业绩加权分 ${fmtPct(r.dividend.weighted_ratio != null ? r.dividend.weighted_ratio : 0.7)}% |`);
    L.push('');
    L.push('---');
    L.push('');
  }

  const hl = cfg.hidden_level;
  if (hl && hl.enabled) {
    L.push(`## 隐藏级别：${hl.name || '股东'}（对赌制，不公开）`);
    L.push('');
    L.push('| 对赌业绩线 | 达成奖励 | 未达成 |');
    L.push('|-----------|---------|--------|');
    (hl.bets || []).forEach(b => {
      L.push(`| 完成 ${(b.target / 10000)}万 | 团队利润多分 ${fmtPct(b.extra_profit_share)}% | ${hl.fail_action || '降级收回身份'} |`);
    });
    L.push('');
    L.push(`> 明面只挂 ${r.levels.length} 级（业务默认建议两级）；隐藏级别不公开，专接谈条件的大团队长，对赌达成才兑现。`);
    L.push('');
    L.push('---');
    L.push('');
  }

  L.push('## 代理费收入（招商即利润）');
  L.push('');
  L.push('| 级别 | 门槛费 | 直推奖支出 | 公司回款 | 业绩奖计提 | 公司净收 |');
  L.push('|------|--------|-----------|---------|-----------|---------|');
  r.levels.forEach((lv, i) => {
    const a = r.agentFee[i];
    L.push(`| ${lv.name} | ${lv.fee}元 | ${a.payoutCents / 100}元 | ${a.recognizedCents / 100}元 | ${a.perfPoolCents / 100}元 | **~${a.netCents / 100}元** |`);
  });
  L.push('');
  L.push('---');
  L.push('');

  L.push('## 健康检查');
  L.push('');
  L.push('| 指标 | 实际 | 标准 | 结论 |');
  L.push('|------|------|------|------|');
  r.health.checks.forEach(c => {
    const actual = c.code === 'FREE_LOOP' ? `${c.actual}元/轮` : `${(c.actual * 100).toFixed(1)}%`;
    L.push(`| ${c.name} | ${actual} | ${c.line} | ${statusIcon(c.status)} |`);
  });
  L.push('');
  L.push(r.health.overall === 'pass'
    ? '> 📌 四项健康指标全部达标，模式可持续。'
    : (r.health.overall === 'warn' ? '> ⚠ 存在警戒项，建议调参后再出方案。' : '> 🔴 存在危险项，禁止按当前参数出方案，先调参。'));
  L.push('');
  L.push('---');
  L.push('');
  L.push(`> 📌 **一句话总结**：${r.price}元入口，推${r.pushRewards.length}返1循环裂变（摊销${pctOfPrice(r.pushAmortized)}%），级差建单总额${r.totalSeeOrder}元/单，市场分润合计${pctOfPrice(r.fixedRatio)}%，公司每单稳留 **${r.netPerOrder.toFixed(2)}元（毛利率${pctOfPrice(r.netPerOrder)}%）**。`);

  return L.join('\n');
}

function main() {
  const opts = parseArgs();
  let result, report;
  try {
    const config = loadConfig(opts);
    validateConfig(config);
    result = calculate(config);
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
        summary: {
          price: result.price,
          market_ratio: (result.fixedRatio / result.price * 100).toFixed(1) + '%',
          net_per_order: result.netPerOrder.toFixed(2),
          health: result.health.overall
        }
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
