---
name: push-reward-mode
description: |
  微视角集团·周昕老师出品的私域裂变模式设计引擎（二号模式）——"推三返一"递增返佣裂变，
  为私域品牌方定制"顾客推人拿钱、推满即免单、循环无上限"的C端裂变+后端代理级差招商模式；
  从玩法设计、盘子分润推演到老板版方案，一站式陪跑。所有数值可替换、无固定内容。
  当用户提到推三返一、推返模式、推返活动、递增返佣、推二返一、推四返一、象修模式，
  或在推返裂变语境下要求测算/拆解/出方案时，使用此 skill。
  注意与排队免单（queue-free-mode）区分：排队免单=按购买顺序排队出局整返（其"推N返1"仅指
  加速出局）；本模式=推荐返佣递增循环（20%/30%/50%取整话术金额，推满一轮=免单），无排队无出局。
  核心能力：①盘子测算——推返阶梯/免单闭环校验/前端摊销/级差建单奖/平级奖/团队业绩奖(季度
  阶梯)/分红池/隐藏级别对赌(可配)/代理回本单量/四项健康检查(分润≤70%·毛利≥20%·免单闭环·
  成本)；②财富演算——三台发动机、N个月路径、达标月份外推；③金额整数分域精确计算，非法配置
  直接报错。业务规格权威=references/business-logic.md（含2026-07-17阿昕拍板决议）。
version: "1.0"
author: "微视角集团 · 周昕老师"
created: "2026-07-17"
updated: "2026-07-17"
---

# push-reward-mode · 推三返一裂变模式设计引擎

> **写给品牌操盘手的话**（微视角集团 · 周昕老师）
>
> 每个人的人脉都有限，代理找客户，资源用完就断粮。破局的钥匙叫**客生客**：让顾客主动去裂变顾客。
> 推三返一就是那把钥匙——推第 1 人返 20%、第 2 人返 30%、第 3 人返 50%，推满三人整单白拿；
> 三单一循环、永不封顶。递增的每一档都踩在人性上：越往后越难找，但第三单省一半，谁舍得停？
> 顾客不需要会卖货，会分享就行。当顾客开始替你找顾客，代理就会主动来找你。
>
> **所有数值可替换、无固定内容**：入口价、推返阶梯、级别、奖金、业绩阶梯、对赌线，全部 config 定制。

## 业务铁律（阿昕 2026-07-17 拍板，出方案不得偏离）

1. 推返金额按**取整话术数**配置（如 200/300/498），比例自控，推荐 ≈20%/30%/50% 取整；
2. **推N返1 循环无上限**（每满一轮阶梯重新开始）；
3. 团队业绩奖阶梯：3万5% / 6万7% / 9万9% / 12万11% / 15万13% / 15万以上15%满档，按季度、赚档位差；
4. 业绩口径：入口单（礼包）**永不计业绩**；计入 = 门槛费 + 后端**单品复购**，按**公司回款**（面值扣直推奖）；
5. 隐藏级别对赌为**可配参数**（业绩线+利润多分比例），明面永远只挂两级；
6. 与排队免单为**平行独立模式**。

## 模块一览

| 模块 | 文件 | 功能 |
|------|------|------|
| 盘子测算 | `scripts/calculator.js` | 推返阶梯+免单闭环+盘子分配+级差建单+业绩奖阶梯+分红池+对赌+回本单量+健康检查 |
| 财富演算 | `scripts/wealth-calculator.js` | N个月三引擎路径 + 达标月份外推 |
| 默认模板 | `templates/default-config.json` | 998 标准盘（象修模型默认参数） |
| 业务逻辑 | `references/business-logic.md` | 完整规格（含拍板决议、谈单心法） |

## 使用方法

```bash
SKILL_DIR="$HOME/.agents/skills/push-reward-mode"
node "$SKILL_DIR/scripts/calculator.js" --config "$SKILL_DIR/templates/default-config.json"
node "$SKILL_DIR/scripts/wealth-calculator.js" --config "$SKILL_DIR/templates/default-config.json" --months 15
# 自定义：--json '<config>'；落盘：--output report.md
```

### 一句话定制工作流（与 queue-free-mode 同规格）

用户报最少信息（产品、入口价、推几返几、目标金额）时：
1. 映射参数：入口价→price；"推N返1"→push_rewards 档数（金额按 ≈20/30/50% 等递增取整，档数≠3 时按等差递增到"推满≈免单"分配取整）；目标→growth_model.profit_target；
2. 未给参数按 998 标准盘等比折算（代理门槛≈20×/50×入口价取吉利数，建单奖≈15%/28%×入口价取整，平级≈1.5%/2%，分红池≈5%，全部标注"可调"）；
3. 跑双引擎实算 + **健康检查**（分润≤70%、毛利≥20%、免单闭环、成本≤30%），超线先给调参建议不带病出方案；
4. 回显假设清单供拍板；
5. 老板版方案/招商 PDF 按 queue-free-mode 的 `boss-proposal-guide.md` 风格规范与"钱的动线"十段架构产出（人话、案例、图示、每段一个钱数），故事场景换成推返裂变（顾客推人拿钱/推满免单/循环无上限）。

## 配置参数说明

| 参数 | 类型 | 说明 |
|------|------|------|
| `price` | number | 入口方案价（礼包，非单品；按品相设多套餐） |
| `cost_ratio` / `cost_fixed` | number | 成本占比（推荐0.1）或固定成本，二选一 |
| `push_rewards` | array | 推返阶梯金额（取整话术数，档数任意，循环无上限），如 [200,300,498] |
| `agent_levels[]` | array | 明面代理级别（1-3级）：name/fee/nominal_per_order（级差制，严格递增）/direct_push_rate/peer_reward/upgrade_market/gift_value_multiple |
| `team_performance_bonus` | object | enabled/pool_rate(默认0.15)/period(quarter)/tiers[{min,rate}严格递增，顶档≤pool_rate] |
| `dividend_pool` | object | per_order/cycle_orders/flat_ratio/weighted_ratio/eligible_level |
| `hidden_level` | object | enabled/name/bets[{target,extra_profit_share}]/fail_action（对赌可配） |
| `growth_model` | object | 与 queue-free-mode 同规格：initial_orders/monthly_growth/max_monthly_orders/orders_per_agent/dividend_share/profit_target/forecast_max_months |

## 默认盘关键数据（998 标准）

| 指标 | 数值 |
|------|------|
| 推返阶梯 | 200/300/498（推满=998 正好免单） |
| 前端摊销 | 332.67元/单（33.3%） |
| 建单奖 | 合伙人150 / 分公司280（级差总额280） |
| 市场分润合计 | 697.67元（69.9%，≤70%线） |
| 公司每单留存 | 200.53元（毛利率20.1%） |
| 代理回本 | 合伙人132单 / 分公司178单 |
| 分红池 | 50元/单，满1万单开50万 |
