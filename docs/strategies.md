# 策略层：统一抽象与扩展方式

本项目的策略分两族，共享同一套接口、注册表、执行器、报告与聚合逻辑：

| 执行器 | 位置 | 可复现 | 可回测 | 特点 |
|--------|------|--------|--------|------|
| `deterministic` | `src/strategies/builtin/*.py` | 是 | 是 | 固定规则，同输入必得同输出 |
| `llm` | `strategies/*.yaml` | 否 | 否 | prompt + 模型，判断更丰富但每次可能不同 |

关键点：**prompt 也是策略，只是执行器不同**。DSA 原有的 20 个 YAML 策略不会被排除，而是被包装成 `PromptStrategy` 注册进同一张表。为什么两族要被区分，见 [为什么不混在一起](#为什么不把两种信号混在一起)。

## 为什么要有这一层

DSA 原生的 `strategies/*.yaml` 是给 LLM 读的自然语言指令。它灵活，但同一份数据跑两次可能得到不同结论，因此无法回测，也无法与历史表现比较。

确定性策略补上这块：同样的输入永远得到同样的 `Signal`，可以拿去回测、可以跨日比较、可以定位"哪一天开始判断错了"。

两者并存而不是互相替代——LLM 负责捕捉规则写不出来的上下文，确定性策略负责提供可审计的基线。

## 波段与中长线离线复盘

在仓库根目录执行。CSV 为 UTF-8，列为 code,date,open,close,volume，每个代码每天一行，日期 YYYY-MM-DD，代码保留前导零。使用同一复权口径的正价格和正成交量，剔除停牌占位行。基准指数也放在同一文件中。每次更换数据版本或策略版本请用新文件名，避免混入旧日志。

```powershell
.venv/Scripts/python scripts/run_strategies.py --csv bars.csv --codes 600519,000001 --as-of 2025-12-31 --markdown
.venv/Scripts/python scripts/reflect.py --csv bars.csv --backfill --codes 600519,000001 --days 500
.venv/Scripts/python scripts/reflect.py --csv bars.csv --report --cost-bps 15 --benchmark sh000300
```

- 离线模式不请求市场资金或模型。回填默认追加到同名 .signals.jsonl，报告对同一代码、交易日、策略、执行器保留首次记录。回填前预留至少 160 根日线。默认统计 5、10、20、60、120、250 根交易日线，可重复传入 --horizon 指定窗口。
- 单股读取 signals 和 aggregate，多股按 by_code 分开，顶层不提供跨股平均分。市场资金仅在联网模式独立进入 market。波动率只展示风险，不参与方向分。历史取数截止评估日，信号日缺失时不回退到前一天计算收益。
- 方向命中按收盘到收盘统计，样本可重叠。可选的看涨事件从次日开盘持有至第 N 日收盘，N 至少为 2。同一代码和策略持有期间忽略重复入场。示例 15 基点仅为演示，退出时按卖出金额扣除双边总成本。盈亏比为平均盈利除以平均亏损绝对值。对照指数同期不扣费，有基准时按基准交易日计时。次日缺行情不入场，持有中缺日线保留事件，到期缺行情顺延至下一条日线，尚未退出不计入已完成样本。
- 单笔回撤使用入场价及其后每日收盘价。未模拟涨跌停成交限制、组合资金占用、退市、滑点或公告时点。没有基准时按个股有效行计数。请勿将事件统计解释为组合回测或年化收益。
- 原版筛选器 quality_value 和 momentum_quality 可分别作为价值与趋势候选来源。可对技术信号添加已公告年报过滤，未重建历史股票池。

## 快速使用

```bash
# 列出全部策略（默认只加载确定性策略）
python scripts/run_strategies.py --list

# 加载 YAML 策略（会调用模型，产生额度消耗）
STRATEGY_LLM_STRATEGIES=true python scripts/run_strategies.py --list

# 跑确定性策略
python scripts/run_strategies.py --codes 600519 --as-of 2026-11-28

# 只要确定性那一族
python scripts/run_strategies.py --codes 600519 --executor deterministic

# 指定策略
python scripts/run_strategies.py --codes 600519 --strategies ma_golden_cross,volatility_regime

# Markdown 输出（可直接贴进日报）
python scripts/run_strategies.py --codes 600519 --markdown
```

## 新增一个确定性策略

在 `src/strategies/builtin/` 下新建一个模块，定义一个 `Strategy` 子类即可，无需改注册表——启动时自动扫描该目录。

```python
# src/strategies/builtin/my_signal.py
from typing import Optional
import pandas as pd
from src.strategies.base import BULLISH, NEUTRAL, DataNeed, Signal, Strategy, StrategyContext


class MySignalStrategy(Strategy):
    strategy_id = "my_signal"          # 唯一标识，切勿与已有策略重名
    display_name = "我的信号"
    category = "technical"             # technical / capital / risk
    description = "一句话说明这个策略在测什么"
    default_params = {"threshold": 0.02}
    data_needs = [DataNeed(kind="daily", days=120)]

    def evaluate(self, ctx: StrategyContext) -> Optional[Signal]:
        df = ctx.daily(self.params.get("code") or ctx.params["codes"][0])
        if df is None or len(df) < 20:
            return None                # 数据不足：返回 None，runner 记为 skipped

        close = pd.to_numeric(df["close"], errors="coerce")
        ret = float(close.iloc[-1] / close.iloc[-21] - 1)

        if ret > self.params["threshold"]:
            return self._signal(BULLISH, min(1.0, ret / self.params["threshold"]),
                                detail={"return_20d": round(ret, 4)},
                                as_of=ctx.as_of)
        return self._signal(NEUTRAL, 0.2, detail={"return_20d": round(ret, 4)},
                            as_of=ctx.as_of)
```

必须遵守的四条约定：

1. **不许看未来**。只用 `ctx.daily(code)` 返回的数据，它已按 `as_of` 截断。直接读原始文件或重新取数会破坏这一点。
2. **不许有副作用**。`evaluate` 里不写文件、不发网络请求、不读时钟。
3. **数据不足要返回 `None`**。不要返回一个中性的假信号——`None` 会被记录为 skipped，假信号会污染聚合。
4. **`strength` 表达条件满足程度**，不是你的信心。用"满足了几条 ÷ 总共几条"这类可解释的口径。

## 新增一个 LLM 策略

两种方式。

**方式一：写 YAML。** 在 `strategies/` 下加文件，字段参考现有文件（`name` / `display_name` / `description` / `category` / `instructions`）。设置 `STRATEGY_LLM_STRATEGIES=true` 后自动注册为 `llm_<name>`。

**方式二：直接构造。** 适合需要动态 prompt 的场景：

```python
from src.strategies import PromptStrategy, StrategyContext

strategy = PromptStrategy(
    {"code": "600519"},
    instructions="收盘价连续 3 日高于 MA20 且成交量逐日放大，判为偏多。",
    strategy_id="llm_custom_trend",
)
signal = strategy.evaluate(ctx)
```

`llm_caller` 可注入，便于测试：

```python
strategy = PromptStrategy(
    {"code": "600519"},
    llm_caller=lambda system, user: '{"direction":1,"strength":0.8,"detail":{}}',
    instructions="...",
    strategy_id="llm_test",
)
```

不在测试里注入时，`PromptStrategy` 会从宿主配置解析模型（见 `src/strategies/llm_bridge.py`）。解析不到就返回 `None` —— 缺模型必须表现为"缺失"，绝不能凭空给一个判定。

## 为什么不把两种信号混在一起

`Signal` 带 `executor` 和 `reproducible` 两个字段。聚合时分别计算：

- `score` — 全部信号（含 LLM）的加权得分
- `reproducible_score` — 只含确定性策略的得分

仓位参考 `position_hint` **以 `reproducible_score` 为准**（当存在确定性信号时），因为只有这一口径能被历史回测检验。

报告里两者并列展示，读者自己决定采信哪一列：

```
| 口径        | 得分   | 方向 | 说明              |
|-------------|--------|------|-------------------|
| 全部信号    | +0.868 | 偏多 | 含 1 个 LLM 策略  |
| 仅可复现    | +0.935 | 偏多 | 1 个确定性策略    |
```

另外，聚合**不做全票通过**。全票通过会让系统永远迟到——最该入场的时候恰恰是各信号还没统一的时刻。加权得分让部分确认对应部分仓位。

## 目录结构

```
src/strategies/
├── base.py        Strategy / Signal / StrategyContext / DataNeed
├── registry.py    注册表（类 + 工厂两种注册方式）
├── runner.py      执行引擎：取数、跑策略、聚合
├── report.py      Markdown 渲染
├── prompt.py      PromptStrategy / YamlStrategySet
├── llm_bridge.py  桥接宿主 LLM 配置（可注入，失败即跳过）
└── builtin/       确定性策略，放文件即注册
```

## 验证

```bash
# 纯逻辑自测，不需要网络
python scripts/test_strategies.py
```

覆盖：自动发现、金叉识别、确定性、未来函数防护、缺数据跳过、LLM 标记、无 caller 不伪造、聚合分族统计。

## 与 DSA 大盘复盘的关系

两者独立，互不覆盖：

- `python main.py --market-review` — LLM 生成的大盘复盘（定性、全局）
- `python scripts/run_strategies.py --codes <代码>` — 可复现的策略信号（定量、个股）

需要把策略块嵌进复盘报告时，调用 `render_markdown(result)` 拿 Markdown 段落即可，不修改 `src/core/market_review.py`。

## BaoStock 年报与后复权日线

使用独立的新目录保存每次下载。示例依赖 baostock、pandas 和 numpy。样例选择两只已上市多年的股票，下载器要求起始年前两年至结束年前一年各有年报记录，缺报会报错。沪深300自动加入，股票采用后复权，指数采用原始点位。

```powershell
.venv/Scripts/python scripts/history_panel.py --codes sh.600519,sz.000333 --start 2019-01-01 --end 2025-12-31 --out data/sample
.venv/Scripts/python scripts/reflect.py --csv data/sample/bars.csv --annual data/sample/annual.csv --backfill --codes sh600519,sz000333 --days 1500
.venv/Scripts/python scripts/reflect.py --csv data/sample/bars.csv --annual data/sample/annual.csv --report --benchmark sh000300 --cost-bps 15
```

年报表必需列为 code、report_date、announce_date、roeAvg、netProfit。仅接受自然年末报告。公告当日仍用上一份可用年报。同报告期的更正从更正公告之后生效，较早年度的更正不会覆盖新年度。数据商只提供最终修订值时无法恢复版本历史。日线缺口可能来自停牌或数据缺失，需另行核对。

年报模式默认使用 .annual.signals.jsonl。报告可加 --min-roe 0.15 测试已记录的年报 ROE 门槛，缺报排除。报告读取回填时保存的快照，更新财报文件后需另建日志重新回填。日期过滤 --since 仅限制信号起始日。技术信号样本不代表历史全市场。后复权股票和价格指数分红口径不同，超额包含口径差异。

## 固定资金份额组合回放

先按上节生成含年报的信号日志，再执行以下命令。输出文件需使用新名称。

```powershell
.venv/Scripts/python scripts/portfolio_replay.py --csv data/sample/bars.csv --store data/sample/bars.annual.signals.jsonl --codes sh600519,sz000333 --start 2023-01-01 --end 2025-12-31 --min-roe 0.25 --strategy ma_golden_cross --horizon 20 --cost-bps 15 --out data/sample/nav.csv
.venv/Scripts/python scripts/test_portfolio_replay.py
```

每天输出相同初始资金下的技术策略 technical、增加年报 ROE 过滤后的 filtered 及指数 benchmark。每段从现金开始，各股等分初始资金，独立复投，不跨股调仓。未达门槛的资金保留现金，现金无利息。日志按代码和日期取第一条确定性信号，使用匹配的行情和日志版本。

看涨方向包括均线策略的弱看涨状态。收盘后判断，次日开盘未成交则取消，持仓中不加仓。以买入日为第一个指数交易日，到期收盘卖出，缺失行情按上次收盘估值，卖出顺延。成本按买卖各半计入成交额。期末未卖出按收盘估值，无预扣卖出费。回撤相对初始和历史最高净值计算。基准从首日开盘持有至末日收盘。该模型允许零碎份额，未模拟涨跌停、最低佣金和流动性约束。缺失行情无法据此区分停牌与退市，需核对数据覆盖。

### 提前退出对照

在组合命令中添加 `--compare-exits`，日线需包含同口径的 high、low。每个变体沿用相同的固定到期日，额外的两种退出只作用于未加 ROE 门槛的技术组合。指标可以用起始日之前的历史预热，窗口不足时不触发。

- ma20 在收盘低于最近 20 个有效收盘价的均值后发出退出信号。
- atr3 使用最近 14 根日线真实波幅的简单平均值。持仓内每日取前一止损线和当日收盘价减去 3 倍 ATR 的较大值。收盘触线或跌破后退出。
- 提前退出按下一可交易日开盘成交，跳空会影响成交价。退出后当天收盘可重新产生次日入场信号。early_exits 统计实际执行次数。
- buy_hold 在区间首日开盘等分资金买入同一批股票，扣除买入成本，持有至末日收盘估值。首日缺行情会终止比较。

复盘样例使用 sh600519,sz000333,sh600036,sh600900,sh601088,sz000651,sh600887,sh601318。行情覆盖 2019 至 2025 年，回填最近 1500 根日线，分别从 2020 和 2023 年初开始计算三年。示例固定持有 20 日，双边 15 基点，年报 ROE 门槛 0.25。股票为事后挑选，样本含存续偏差，两段均用于探索，无法替代独立样本外验证。

### 非金融股现金流和估值对照

使用上节的年报和日线，示例去掉银行和保险，所有变体共用剩余六只股票。下载现金流仅需一次。年报与现金流按股票代码、报告期、公告日一一匹配，公告次日开始可用。若数据商没有提供原始版本，仍可能存在修订偏差。

```powershell
.venv/Scripts/python scripts/annual_cash.py data/cd_eight/annual.csv data/cd_eight/cash.csv
.venv/Scripts/python scripts/portfolio_replay.py --csv data/cd_eight/bars.csv --store data/cd_eight/bars.annual.signals.jsonl --quality data/cd_eight/annual.csv data/cd_eight/cash.csv --codes sh600519,sz000333,sh600900,sh601088,sz000651,sh600887 --start 2023-01-01 --end 2025-12-31 --min-roe 0.25 --out data/cd_eight/quality_demo.csv
```

- cash 要求最新已公告年报净利润为正且 CFOToNP 至少为 1。未按行业调整，请自行限定非金融样本。
- value 用信号日正数 PE TTM 与此前 252 根个股日线比较，至少需要 200 个有效正值，相等计半，分位不超过 50% 才允许开仓。该值只表示自身历史相对位置。
- both 同时满足上述两项。三组沿用技术入场和固定持有规则，不叠加 filtered 的 ROE 门槛。缺失值不通过。观察结果时同时检查有效样本数、平均仓位与回撤。
- difference_without_stock 是剔除该股票后其余股票等权组合的现金流组累计收益减去技术组累计收益。各股票资金独立复投，因此可以从单股收益直接求均值。该检查仅用于识别结果集中性。

### 连续持仓的年度和压力期对照

先用 portfolio_replay.py 运行包含上年末的连续区间，传入 --compare-exits 或 --quality 生成 buy_hold。建议从第一个评价年度前一年开始，保证持仓和指标预热。请用完整的指数日历，输入缺少年底最后几日时只代表截至输入末日的结果。

```powershell
.venv/Scripts/python scripts/annual_review.py data/cd_2026/nav.csv --first-year 2025 --out data/cd_2026/annual_review.csv
.venv/Scripts/python scripts/test_annual_review.py
```

year 从上年最后一条收盘净值算起，不重置仓位。stress 按基准在该年度内的最大收盘回撤确定共同峰谷日期，包含上年末基点，单调不跌时省略。这是事后诊断窗口，不能用于产生交易信号。total_return 为区间收益，drawdown 为策略自身区间最大回撤，excess 是相对指数收益差，exposure 为平均收盘仓位。core60 在模拟起点以 60% 买入持有和 40% 纯技术分配初始资金，两部分独立复投，比例随净值漂移。

### 市场环境与仓位对照

以下命令生成独立样本和离线报告，必须使用新的输出目录。此实验只需日线，不依赖信号日志或现金流文件。

```powershell
.venv/Scripts/python -X utf8 scripts/history_panel.py --codes sh.600519,sz.000333,sh.600036,sh.600900,sh.601088,sz.000651,sh.600887,sh.601318,sz.002371,sz.002475,sz.002594,sz.300014,sh.600276,sz.000538,sh.600760,sz.002179 --start 2019-01-01 --end 2026-12-19 --out data/regime_panel --prices-only
.venv/Scripts/python scripts/regime_review.py data/regime_panel/bars.csv --start 2020-01-01 --out data/regime_result
.venv/Scripts/python scripts/test_regime.py
```

输出 report.html、daily.csv 和 annual.csv。--codes 可传逗号分隔的股票子集（不含沪深300，格式 sh600519），同时改变持股范围和宽度计算范围。--fee-bps 为单边成本，默认 7.5。输入必须有沪深300日线和至少120个预热交易日。样本股票采用后复权，指数采用价格指数。投资组合与原有均线波段模块独立，目的是单独检验仓位控制的作用。

- 收盘时检查沪深300是否严格高于120日均线、有效样本中收盘价高于60日均线的占比是否至少50%。每项加30个百分点，基础仓位30%。个股均线按指数日历，缺交易日用上次收盘估值，当天无行情的股票不计入宽度。有效覆盖不足80%不更新目标。
- 初始资金按股票平分，每只股票独立持有现金和份额。建仓日及每周首个指数交易日按前一交易日收盘目标在开盘调仓，不可交易的股票该次跳过。固定60%组同频调仓，买入持有组仅首日建仓。费用按成交金额双向分别扣除。未计现金利息、整手限制、滑点之外的冲击成本、涨跌停和退市。
- close_target 是收盘模型值，open_target 是上一个交易日的值，仅调仓日执行。traded 和 fees 列以初始总资产为单位。收益按收盘净值计算，年初不清仓。年度回撤从上年末开始，首段从初始资金 1 开始。每年末日期见 end 列。
- 这是一组固定、事后选择的存续样本。宽度不代表全市场。参数用于验证假设，不能将观察到的年度差异作为未经观察的样本外结果。
