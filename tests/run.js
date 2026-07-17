#!/usr/bin/env node
/**
 * push-reward-mode 行为冻结测试套件（零依赖黑盒 CLI 特征测试）
 * 机制与 queue-free-mode 批次①同规格：hasLine 整行冻结 / accepts / rejects 完整契约。
 * 运行：node tests/run.js
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CALC = path.join(ROOT, 'scripts', 'calculator.js');
const WEALTH = path.join(ROOT, 'scripts', 'wealth-calculator.js');

let passed = 0, failed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) passed++;
  else { failed++; failures.push(`✗ ${name}${detail ? `\n    ${detail}` : ''}`); }
}
function run(script, args) { return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' }); }
const calc = (a) => run(CALC, a);
const wealth = (a) => run(WEALTH, a);
function hasLine(name, res, line) {
  check(name, res.stdout.split(/\r?\n/).includes(line), `期望整行:\n    ${line}`);
}
function hasText(name, res, text) { check(name, res.stdout.includes(text), `期望含: ${text}`); }
function accepts(name, res) {
  check(`${name} · exit 0`, res.status === 0, `exit=${res.status} stderr=${String(res.stderr).slice(0, 200)}`);
  check(`${name} · stderr 为空`, res.stderr === '', String(res.stderr).slice(0, 200));
}
function parseStderr(res) { try { return { parsed: true, obj: JSON.parse(res.stderr) }; } catch (e) { return { parsed: false, obj: null }; } }
const STACK_RE = /(?:^|\n)\s*at\s+\S/;
function rejects(name, res, errSubstr) {
  check(`${name} · exit 1`, res.status === 1, `exit=${res.status}`);
  check(`${name} · stdout 为空`, res.stdout === '', res.stdout.slice(0, 120));
  const { parsed, obj } = parseStderr(res);
  check(`${name} · stderr JSON 对象`, parsed && obj !== null && typeof obj === 'object' && !Array.isArray(obj), res.stderr.slice(0, 200));
  check(`${name} · ok===false`, !!obj && obj.ok === false);
  const errorText = obj && typeof obj.error === 'string' ? obj.error : '';
  check(`${name} · error 含「${errSubstr}」`, errorText.includes(errSubstr), `error=${errorText}`);
  const leaked = STACK_RE.test(errorText) || STACK_RE.test(res.stderr) || /\b(TypeError|ReferenceError|RangeError|SyntaxError)\b/.test(errorText);
  check(`${name} · 无异常泄漏`, !leaked, errorText.slice(0, 300));
}
const J = (o) => JSON.stringify(o);
const LV2 = [{ name: 'A', nominal_per_order: 150 }, { name: 'B', nominal_per_order: 280 }];
const BASE = { price: 998, cost_ratio: 0.1, push_rewards: [200, 300, 498], agent_levels: LV2 };

// ── A 黄金回归（默认 998 标准盘） ──
{
  const r = calc([]);
  accepts('A1 默认calc', r);
  hasLine('A1 推第1人', r, '| 推第 1 人 | 200元 | 20.0% | 200元 |');
  hasLine('A1 推第3人', r, '| 推第 3 人 | 498元 | 49.9% | 998元 |');
  hasText('A1 免单闭环', r, '推满 3 人累计返 998元 = 入口价，**正好免单**');
  hasText('A1 循环无上限', r, '**3单一循环、无上限**');
  hasText('A1 前端摊销', r, '= 998 ÷ 3 = **332.67元/单**（33.3%）');
  hasLine('A1 市场分润合计', r, '| **市场分润合计** | **697.67元** | **69.9%** |');
  hasLine('A1 公司留存', r, '| **公司留存（毛利）** | **200.53元** | **20.1%** |');
  hasLine('A1 级差总额280', r, '| **建单奖总额** | — | **280元/单** | 级差总额=最高级名义值，不叠加 |');
  hasLine('A1 级差·分公司实拿130', r, '| 分公司 | 280元 | **130元** | 280 - 150 = 130元 |');
  hasText('A1 回本·合伙人132单', r, '约 **132单回本**');
  hasText('A1 回本·分公司178单', r, '约 **178单回本**');
  hasLine('A1 业绩奖·3万档', r, '| 3万 ~ 6万 | 5% |');
  hasLine('A1 业绩奖·满档', r, '| 15万以上 | 15%（满档） |');
  hasText('A1 业绩口径', r, '入口方案单**不计业绩**');
  hasLine('A1 分红池来源', r, '| 资金来源 | 每张入口单公司拿 **50元** 入池 |');
  hasLine('A1 对赌500万', r, '| 完成 500万 | 团队利润多分 5% | 降级收回身份 |');
  hasLine('A1 代理费·合伙人净收', r, '| 合伙人 | 19800元 | 5940元 | 13860元 | 2079元 | **~11781元** |');
  hasText('A1 健康全绿', r, '四项健康指标全部达标');

  const w = wealth(['--months', '15']);
  accepts('A2 默认wealth 15月', w);
  hasLine('A2 每单留存', w, '| 每单公司留存 | 200.53元 |');
  hasLine('A2 总订单', w, '| 总订单 | 12737单 |');
  hasLine('A2 累计利润', w, '| **累计利润** | **约725.6万** |');
  hasText('A2 外推17月', w, '约第17个月达成');
  hasLine('A2 代理转化', w, '| 代理转化 | 每50单出1个合伙人、每200单出1个分公司 |');
  hasLine('A2 业绩奖计提', w, '| 团队业绩奖计提 | 招商回款的15%（保守满档） |');
}

// ── B 模式边界 ──
{
  // B1 超额返（阶梯总额>入口价）→ 计算成功但健康🔴
  const b1 = calc(['--json', J({ ...BASE, push_rewards: [200, 300, 600] })]);
  accepts('B1 超额返', b1);
  hasText('B1 超额返警示', b1, '推满 3 人累计返 1100元 > 入口价 998元（超额返，危险）');
  hasText('B1 健康🔴', b1, '🔴 存在危险项');
  // B2 部分免单（阶梯总额<入口价）→ warn
  const b2 = calc(['--json', J({ ...BASE, push_rewards: [200, 300, 400] })]);
  accepts('B2 部分免单', b2);
  hasText('B2 部分免单口径', b2, '推满 3 人累计返 900元 < 入口价 998元（部分免单口径）');
  // B3 推2返1（档数可变）
  const b3 = calc(['--json', J({ ...BASE, push_rewards: [400, 598] })]);
  accepts('B3 推2返1', b3);
  hasText('B3 循环文案', b3, '**2单一循环、无上限**');
  hasText('B3 摊销499', b3, '= 998 ÷ 2 = **499元/单**');
  // B4 单级代理
  const b4 = calc(['--json', J({ ...BASE, agent_levels: [{ name: '合伙人', nominal_per_order: 200 }] })]);
  accepts('B4 单级', b4);
  hasLine('B4 级差总额200', b4, '| **建单奖总额** | — | **200元/单** | 级差总额=最高级名义值，不叠加 |');
  // B5 关闭业绩奖/分红/对赌
  const b5 = calc(['--json', J({ ...BASE, team_performance_bonus: { enabled: false }, dividend_pool: { per_order: 0 }, hidden_level: { enabled: false } })]);
  accepts('B5 精简盘', b5);
  check('B5 无业绩奖章节', !b5.stdout.includes('团队业绩奖（最高级别的奔头）'));
  check('B5 无对赌章节', !b5.stdout.includes('对赌制，不公开'));
  // B6 半分边界：摊销整数分半分向上（[100.01,100.02] ÷ 2 = 100.015 → 100.02）
  const b6 = calc(['--json', J({ price: 998, cost_ratio: 0.1, push_rewards: [100.01, 100.02], agent_levels: LV2 })]);
  accepts('B6 半分向上', b6);
  hasText('B6 摊销100.02', b6, '= 200.03 ÷ 2 = **100.02元/单**');
}

// ── C 校验矩阵 ──
{
  rejects('C1 price缺失', calc(['--json', J({ cost_ratio: 0.1, push_rewards: [200], agent_levels: LV2 })]), 'price 必须大于0');
  rejects('C2 cost双缺失', calc(['--json', J({ price: 998, push_rewards: [200], agent_levels: LV2 })]), '需要 cost_ratio 或 cost_fixed');
  rejects('C3 push_rewards缺失', calc(['--json', J({ price: 998, cost_ratio: 0.1, agent_levels: LV2 })]), 'push_rewards 必须是非空数组');
  rejects('C4 push_rewards负数', calc(['--json', J({ ...BASE, push_rewards: [200, -300] })]), 'push_rewards[1] 必须');
  rejects('C5 push_rewards 3位小数', calc(['--json', J({ ...BASE, push_rewards: [200.005, 300] })]), '金额最多2位小数');
  rejects('C6 级别为空', calc(['--json', J({ ...BASE, agent_levels: [] })]), '至少需要1级代理');
  rejects('C7 明面4级', calc(['--json', J({ ...BASE, agent_levels: [{ name: 'A', nominal_per_order: 1 }, { name: 'B', nominal_per_order: 2 }, { name: 'C', nominal_per_order: 3 }, { name: 'D', nominal_per_order: 4 }] })]), '明面级别最多3级');
  rejects('C8 建单奖不递增', calc(['--json', J({ ...BASE, agent_levels: [{ name: 'A', nominal_per_order: 280 }, { name: 'B', nominal_per_order: 280 }] })]), '必须大于');
  rejects('C9 tiers不递增', calc(['--json', J({ ...BASE, team_performance_bonus: { enabled: true, tiers: [{ min: 30000, rate: 0.05 }, { min: 30000, rate: 0.07 }] } })]), 'min 必须严格递增');
  rejects('C10 顶档超池率', calc(['--json', J({ ...BASE, team_performance_bonus: { enabled: true, pool_rate: 0.1, tiers: [{ min: 30000, rate: 0.15 }] } })]), '不得超过 pool_rate');
  rejects('C11 对赌share超界', calc(['--json', J({ ...BASE, hidden_level: { enabled: true, bets: [{ target: 5000000, extra_profit_share: 1.5 }] } })]), 'extra_profit_share 必须在0-1之间');
  rejects('C12 price超上限', calc(['--json', J({ ...BASE, price: 2000000000000 })]), '必须是0~1000000000之间的有限数');
  rejects('C13 根为null', calc(['--json', 'null']), 'config 必须是 JSON 对象');
  rejects('C14 wealth·dividend_share超界', wealth(['--json', J({ ...BASE, growth_model: { dividend_share: 1.5 } })]), 'dividend_share 必须在0-1之间');
  rejects('C15 wealth·initial>max', wealth(['--json', J({ ...BASE, growth_model: { initial_orders: 100, max_monthly_orders: 50 } })]), '不能大于 max_monthly_orders');
  rejects('C16 --months 0', wealth(['--months', '0']), '--months 必须是1-3600的正整数');
  rejects('C17 direct_push_rate超界', calc(['--json', J({ ...BASE, agent_levels: [{ name: 'A', nominal_per_order: 150, fee: 100, direct_push_rate: 1.5 }, { name: 'B', nominal_per_order: 280 }] })]), 'direct_push_rate 必须在0-1之间');
}

// ── D 跨引擎一致性 ──
{
  const RE_CALC_FIXED = /^\| \*\*市场分润合计\*\* \| \*\*(-?\d+(?:\.\d+)?)元\*\* \| \*\*-?\d+(?:\.\d+)?%\*\* \|$/m;
  const RE_CALC_NET = /^\| \*\*公司留存（毛利）\*\* \| \*\*(-?\d+(?:\.\d+)?)元\*\* \| \*\*-?\d+(?:\.\d+)?%\*\* \|$/m;
  const RE_W_FIXED = /^\| 市场分润 \| -?\d+(?:\.\d+)?%（(-?\d+(?:\.\d+)?)元） \|$/m;
  const RE_W_NET = /^\| 每单公司留存 \| (-?\d+(?:\.\d+)?)元 \|$/m;
  const grab = (t, re) => { const m = t.match(re); return m ? m[1] : null; };
  const cases = [
    ['D1 默认', []],
    ['D2 超额返', ['--json', J({ ...BASE, push_rewards: [200, 300, 600] })]],
    ['D3 推2返1', ['--json', J({ ...BASE, push_rewards: [400, 598] })]]
  ];
  for (const [name, args] of cases) {
    const rc = calc(args); const rw = wealth(args);
    accepts(`${name} · calc`, rc); accepts(`${name} · wealth`, rw);
    const cf = grab(rc.stdout, RE_CALC_FIXED), wf = grab(rw.stdout, RE_W_FIXED);
    check(`${name} · 市场分润一致`, cf !== null && wf !== null && cf === wf, `calc=${cf} wealth=${wf}`);
    const cn = grab(rc.stdout, RE_CALC_NET), wn = grab(rw.stdout, RE_W_NET);
    check(`${name} · 每单留存一致`, cn !== null && wn !== null && cn === wn, `calc=${cn} wealth=${wn}`);
  }
}

// ── E CLI 行为 ──
{
  const tmp = path.join(os.tmpdir(), `prm-test-${process.pid}.md`);
  try {
    const e1 = calc(['--output', tmp]);
    accepts('E1 calc --output', e1);
    let s = null; try { s = JSON.parse(e1.stdout); } catch (e) {}
    check('E1 摘要', s !== null && s.ok === true && s.output === tmp && s.summary.market_ratio === '69.9%' && s.summary.health === 'pass', e1.stdout.slice(0, 200));
    let ft = null; try { ft = fs.readFileSync(tmp, 'utf8'); } catch (e) {}
    check('E1 文件为报告', typeof ft === 'string' && ft.includes('· 分润测算报告'));
  } finally { try { fs.unlinkSync(tmp); } catch (e) {} }
  // 运行时错误（完整契约：exit1 + stdout空 + stderr JSON + ok:false + 无堆栈）
  function rejectsRuntime(name, res) {
    check(`${name} · exit 1`, res.status === 1, `exit=${res.status}`);
    check(`${name} · stdout 为空`, res.stdout === '', res.stdout.slice(0, 120));
    const { parsed, obj } = parseStderr(res);
    check(`${name} · stderr JSON对象`, parsed && obj !== null && typeof obj === 'object' && !Array.isArray(obj), res.stderr.slice(0, 200));
    check(`${name} · ok===false`, !!obj && obj.ok === false);
    const errorText = obj && typeof obj.error === 'string' ? obj.error : '';
    check(`${name} · error 非空`, errorText.length > 0);
    check(`${name} · 无堆栈`, !STACK_RE.test(res.stderr), res.stderr.slice(0, 300));
  }
  rejectsRuntime('E2 calc·malformed json', calc(['--json', '{broken']));
  rejectsRuntime('E3 wealth·config不存在', wealth(['--config', '/nonexistent/prm-none.json']));
  rejectsRuntime('E4 calc·output不可写', calc(['--output', '/nonexistent/prm-dir/x.md']));
  rejectsRuntime('E5 wealth·output不可写', wealth(['--output', '/nonexistent/prm-dir/w.md']));
}

// ── F 精度与边界（GPT 审核反例） ──
{
  // F1 恰好70%边界：0.07+0.14=0.21 / 0.30 = 70% 必须 pass（整数分交叉相乘，无浮点误判）
  const f1 = calc(['--json', J({ price: 0.3, cost_fixed: 0, push_rewards: [0.07], agent_levels: [{ name: 'A', nominal_per_order: 0.14 }] })]);
  accepts('F1 70%边界', f1);
  hasLine('F1 分润恰好70%为✅', f1, '| 市场分润占比 | 70.0% | ≤70% 健康 / >75% 危险 | ✅ |');
  // F2 回本整数边界：0.07/0.01 = 7（不得因浮点变8）
  const f2 = calc(['--json', J({ price: 998, cost_ratio: 0.1, push_rewards: [200, 300, 498], agent_levels: [{ name: 'A', fee: 0.07, nominal_per_order: 0.01 }] })]);
  accepts('F2 回本边界', f2);
  hasText('F2 回本=7单', f2, '约 **7单回本**');
  // F3 报告无浮点长尾：级差 0.3-0.2 必须显示 0.1
  const f3 = calc(['--json', J({ price: 998, cost_ratio: 0.1, push_rewards: [200, 300, 498], agent_levels: [{ name: 'A', nominal_per_order: 0.2 }, { name: 'B', nominal_per_order: 0.3 }] })]);
  accepts('F3 级差长尾', f3);
  hasLine('F3 级差=0.1元整', f3, '| B | 0.3元 | **0.1元** | 0.3 - 0.2 = 0.1元 |');
  // F4 代理费链半分：fee=0.01 dpr=0.5 → payout 0.01（半分向上）→ 净收 0
  const f4 = calc(['--json', J({ price: 998, cost_ratio: 0.1, push_rewards: [200, 300, 498], team_performance_bonus: { enabled: true }, agent_levels: [{ name: 'A', fee: 0.01, nominal_per_order: 150, direct_push_rate: 0.5 }] })]);
  accepts('F4 半分链', f4);
  hasLine('F4 净收0', f4, '| A | 0.01元 | 0.01元 | 0元 | 0元 | **~0元** |');
  // F5 阶梯非递增 → 计算成功 + 推荐提示
  const f5 = calc(['--json', J({ ...BASE, push_rewards: [498, 300, 200] })]);
  accepts('F5 非递增阶梯', f5);
  hasText('F5 递增推荐提示', f5, '⚠ 当前阶梯非严格递增——推荐递增设置');
}

// ── G 校验矩阵二期（禁用态脏值/结构类型/enabled/有效阶梯） ──
{
  rejects('G1 禁用态tp脏pool_rate', calc(['--json', J({ ...BASE, team_performance_bonus: { enabled: false, pool_rate: 2 } })]), 'pool_rate 必须在0-1之间');
  rejects('G2 禁用态hl脏bets', calc(['--json', J({ ...BASE, hidden_level: { enabled: false, bets: 'dirty' } })]), 'bets 必须是数组');
  rejects('G3 enabled非boolean', calc(['--json', J({ ...BASE, team_performance_bonus: { enabled: 'false' } })]), 'enabled 必须是 boolean');
  rejects('G4 tp为数组', calc(['--json', J({ ...BASE, team_performance_bonus: [] })]), 'team_performance_bonus 必须是对象');
  rejects('G5 hl为字符串', calc(['--json', J({ ...BASE, hidden_level: 'dirty' })]), 'hidden_level 必须是对象');
  rejects('G6 growth为字符串', wealth(['--json', J({ ...BASE, growth_model: 'dirty' })]), 'growth_model 必须是对象');
  rejects('G7 dividend为数组', calc(['--json', J({ ...BASE, dividend_pool: [] })]), 'dividend_pool 必须是对象');
  rejects('G8 hl启用缺bets', calc(['--json', J({ ...BASE, hidden_level: { enabled: true } })]), 'bets 必须是非空数组（对赌线）');
  rejects('G9 低pool_rate配默认tiers', calc(['--json', J({ ...BASE, team_performance_bonus: { enabled: true, pool_rate: 0.1 } })]), '有效阶梯最高档 rate 不得超过 pool_rate');
  rejects('G10 tiers.rate非递增', calc(['--json', J({ ...BASE, team_performance_bonus: { enabled: true, tiers: [{ min: 30000, rate: 0.07 }, { min: 60000, rate: 0.05 }] } })]), 'rate 必须严格递增');
  rejects('G11 nominal为0', calc(['--json', J({ ...BASE, agent_levels: [{ name: 'A', nominal_per_order: 0 }] })]), 'nominal_per_order 必须大于0');
  rejects('G12 分红拆分和≠1', calc(['--json', J({ ...BASE, dividend_pool: { per_order: 50, flat_ratio: 0.3, weighted_ratio: 0.6 } })]), '之和必须等于1');
  rejects('G13 flat_ratio超界', calc(['--json', J({ ...BASE, dividend_pool: { per_order: 50, flat_ratio: 2 } })]), 'flat_ratio 必须在0-1之间');
  rejects('G14 bets.target超上限', calc(['--json', J({ ...BASE, hidden_level: { enabled: true, bets: [{ target: 1e308, extra_profit_share: 0.1 }] } })]), 'hidden_level.bets[0].target 必须是0~1000000000之间的有限数');
  rejects('G15 tiers.min超上限', calc(['--json', J({ ...BASE, team_performance_bonus: { enabled: true, tiers: [{ min: 1e308, rate: 0.05 }] } })]), 'tiers[0].min 必须是0~1000000000之间的有限数');
  rejects('G16 growth非安全整数', wealth(['--json', J({ ...BASE, growth_model: { initial_orders: 1e20 } })]), '必须是非负整数（安全整数范围）');
  rejects('G17 --months 1.9', wealth(['--months', '1.9']), '--months 必须是1-3600的正整数');
  rejects('G18 --months 12abc', wealth(['--months', '12abc']), '--months 必须是1-3600的正整数');
  rejects('G19 per_order超1e6', calc(['--json', J({ ...BASE, dividend_pool: { per_order: 2000000 } })]), 'per_order 不得超过1e6');
  rejects('G20 forecast超3600', wealth(['--json', J({ ...BASE, growth_model: { forecast_max_months: 5000 } })]), 'forecast_max_months 必须是1-3600的正整数');
  // 三期：null 语义（字段出现含显式 null 即校验）
  rejects('G21 容器为null', calc(['--json', J({ ...BASE, team_performance_bonus: null })]), 'team_performance_bonus 必须是对象');
  rejects('G22 enabled为null', calc(['--json', J({ ...BASE, hidden_level: { enabled: null } })]), 'hidden_level.enabled 必须是 boolean');
  rejects('G23 禁用态pool_rate为null', calc(['--json', J({ ...BASE, team_performance_bonus: { enabled: false, pool_rate: null } })]), 'pool_rate 必须在0-1之间');
  rejects('G24 禁用态bets为null', calc(['--json', J({ ...BASE, hidden_level: { enabled: false, bets: null } })]), 'bets 必须是数组');
  // 三期：unsafe 中间项经抵消后不得漏过（GPT 反例配置）
  rejects('G25 unsafe中间积拦截', wealth(['--json', J({
    price: 1, cost_fixed: 0, push_rewards: [8999999],
    agent_levels: [{ name: 'A', fee: 9000000, nominal_per_order: 1 }],
    dividend_pool: { per_order: 1000000, cycle_orders: 1 },
    growth_model: { initial_orders: 10000000, max_monthly_orders: 10000000, monthly_growth: 1, orders_per_agent: [1], dividend_share: 1 }
  })]), '安全计算范围');
  // 三期：forecast_max_months < months 时有效上限取 months
  const g26 = wealth(['--months', '12', '--json', J({ ...BASE, growth_model: { forecast_max_months: 6, profit_target: 999999999 } })]);
  check('G26 有效外推上限 · exit 0', g26.status === 0, g26.stderr.slice(0, 200));
  check('G26 报告展示上限为12', g26.stdout.includes('在预测上限（12个月）内未达成目标'), 'expect 12');
}

// ── I 十进制比例半分（本轮阻塞1反例） ──
{
  const core2 = require(path.join(ROOT, 'scripts', 'lib', 'core.js'));
  check('I1 mulCentsRatio(10,0.15)=2', core2.mulCentsRatio(10, 0.15) === 2, String(core2.mulCentsRatio(10, 0.15)));
  check('I2 mulCentsRatio(30,0.35)=11', core2.mulCentsRatio(30, 0.35) === 11, String(core2.mulCentsRatio(30, 0.35)));
  check('I3 mulCentsRatio(201,0.5)=101', core2.mulCentsRatio(201, 0.5) === 101);
  check('I4 mulCentsRatio(100,0.0049996)=0', core2.mulCentsRatio(100, 0.0049996) === 0);
  check('I5 mulCentsRatio(1e11,0.999999999995)=1e11(十进制恰半分向上)', core2.mulCentsRatio(100000000000, 0.999999999995) === 100000000000);
  check('I6 mulCentsRatio 科学计数(1e9分,1e-7)=100', core2.mulCentsRatio(1000000000, 1e-7) === 100, String(core2.mulCentsRatio(1000000000, 1e-7)));
}

// ── H 白盒（公共内核 cents 权威值） ──
{
  const core = require(path.join(ROOT, 'scripts', 'lib', 'core.js'));
  const defCfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'templates', 'default-config.json'), 'utf8'));
  const ue = core.computeUnitEconomics(defCfg);
  check('H1 pushAmortizedCents=33267', ue.pushAmortizedCents === 33267, String(ue.pushAmortizedCents));
  check('H2 fixedRatioCents=69767', ue.fixedRatioCents === 69767, String(ue.fixedRatioCents));
  check('H3 netPerOrderCents=20053', ue.netPerOrderCents === 20053, String(ue.netPerOrderCents));
  check('H4 costCents=9980', ue.costCents === 9980, String(ue.costCents));
  check('H5 合伙人payout=594000分', ue.agentFee[0].payoutCents === 594000, String(ue.agentFee[0].payoutCents));
  check('H6 合伙人perfPool=207900分', ue.agentFee[0].perfPoolCents === 207900, String(ue.agentFee[0].perfPoolCents));
  check('H7 合伙人net=1178100分', ue.agentFee[0].netCents === 1178100, String(ue.agentFee[0].netCents));
  check('H8 回本132/178', ue.agentFee[0].paybackOrders === 132 && ue.agentFee[1].paybackOrders === 178);
  const health = core.evaluateHealth(ue);
  check('H9 默认盘健康pass', health.overall === 'pass', health.overall);
}

const total = passed + failed;
console.log(`\n${'─'.repeat(50)}`);
console.log(`共 ${total} 项断言：✓ ${passed} 通过，✗ ${failed} 失败`);
if (failed) { console.log('\n失败明细：'); for (const f of failures) console.log(f); }
process.exit(failed ? 1 : 0);
