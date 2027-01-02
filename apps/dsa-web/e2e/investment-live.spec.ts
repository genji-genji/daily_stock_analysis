import { expect, test } from '@playwright/test';
import { inspectPreview } from './check-preview.mjs';

// Opt in only against a local preview with an existing quality_value run.
const origin = process.env.DSA_INVESTMENT_PREVIEW;
test.skip(!origin, 'Requires a local investment preview with screening history.');
test.use({
  viewport: { width: 390, height: 844 },
  channel: process.env.DSA_INVESTMENT_BROWSER || undefined,
  video: 'off', screenshot: 'off', trace: 'off',
});

// Keep the workstation's personal values out of test contexts, including failure artifacts.
test.beforeEach(async ({page}) => {
  await page.route('**/portfolio/local-baseline', route => route.fulfill({status:204}));
});

test('preview probe verifies both rendered pages and separates missing or rejected snapshots',async ({page})=>{
  test.setTimeout(60000);
  const url=new URL('/investment',origin);
  expect(url.hostname).toBe('127.0.0.1');
  expect(await inspectPreview(page,'https://example.org')).toBe('failed');
  const calls:string[]=[];
  page.on('request',req=>{
    if(req.method()!=='GET'||req.url().includes('scenario-prices')) calls.push(req.method());
  });
  expect(await inspectPreview(page,url.origin)).toBe('unconfigured');
  let mode='matched';
  await page.route('**/portfolio/local-baseline',route=>{
    if(mode==='unavailable') return route.fulfill({status:503});
    if(mode==='missing' && page.url().endsWith('/portfolio')) return route.fulfill({status:204});
    return route.fulfill({status:200,headers:{'Cache-Control':'private, no-store'},json:{
      positions:[{type:'fund',code:'111111',value:210},{type:'fund',code:'222222',value:115.25},
        {type:'stock',code:'600010',value:75}],cash:50,total_savings:mode==='invalid'?50:450.25,
      additional_investment_loss_tolerance:30,
    }});
  });
  expect(await inspectPreview(page,url.origin)).toBe('passed');
  for(mode of ['missing','unavailable','invalid'])
    expect(await inspectPreview(page,url.origin),mode).toBe('snapshotFailed');
  expect(calls).toEqual([]);
});

test('local baseline populates both pages and deep links without account writes', async ({page}) => {
  const url = new URL('/portfolio',origin);
  expect(url.hostname).toBe('127.0.0.1');
  const writes:string[] = [];
  page.on('request',r => {
    if (r.method() !== 'GET' || /scenario-prices|fund-disclosure/.test(r.url())) writes.push(r.method());
  });
  await page.route('**/portfolio/local-baseline', async route => {
    expect(route.request().headers()['x-desk-view']).toBe('baseline');
    await route.fulfill({json:{
      positions:[
        {code:'111111',name:'示例基金甲',type:'fund',value:256.12,holding_return_pct:-7.28},
        {code:'222222',name:'示例基金乙',type:'fund',value:330.86,holding_return_pct:2.46},
        {code:'600010',name:'示例股票',type:'stock',value:150,holding_profit:35.67},
      ],cash:100,total_savings:836.98,additional_investment_loss_tolerance:80,valuation_date:null,
    }});
  });
  await page.goto(url.href);
  const card=page.getByRole('region',{name:'我的持仓快照'});
  await expect(card).toContainText('示例基金甲');
  await expect(card).toContainText('¥836.98');
  await expect(card).toContainText('¥35.67');
  await page.getByRole('link',{name:'基金披露对照',exact:true}).click();
  const funds=page.locator('#funds');
  await expect(funds.getByText('示例基金乙')).toBeInViewport();
  await expect(funds).toContainText('-7.28%');
  await expect(funds).toContainText('回到原值需涨约 7.85%');
  await expect(funds).toContainText('静态损失约 ¥2.56');
  await expect(funds.getByRole('button',{name:'核对两只基金'})).toBeEnabled();
  await page.reload();
  await expect(funds.getByText('示例基金甲')).toBeInViewport();
  await page.goto(url.origin+'/investment#scenarios');
  const panel=page.locator('#scenarios');
  await expect(panel.getByLabel('基金一市值')).toHaveValue('256.12');
  await expect(panel.getByLabel('沪深股票代码')).toHaveValue('600010');
  await panel.getByLabel('基金一市值').fill('123');
  await expect(card).toContainText('¥256.12');
  await panel.getByText('清空本页快照和模拟输入').click();
  await expect(card).toHaveCount(0);
  await page.reload();
  await expect(panel.getByLabel('基金一市值')).toHaveValue('256.12');
  expect(writes).toEqual([]);
});

test('an empty ledger never reports zero assets for a local snapshot', async ({page}) => {
  const url = new URL('/portfolio', origin);
  expect(url.hostname).toBe('127.0.0.1');
  await page.setViewportSize({width:320,height:844});
  const writes:string[] = [];
  page.on('request', r => {
    if (r.method() !== 'GET' || /scenario-prices|investment-evidence|fund-disclosure/.test(r.url()))
      writes.push(r.method());
  });
  await page.route('**/portfolio/local-baseline', route => route.fulfill({json:{
    positions:[{type:'fund',code:'111111',value:175},{type:'fund',code:'222222',value:225},
      {type:'stock',code:'600010',value:100}], cash:125, additional_investment_loss_tolerance:40,
    stress_horizon_months:2,
  }}));
  await page.route('**/portfolio/accounts?*', route => route.fulfill({json:{accounts:[]}}));
  let funded=false;
  await page.route('**/portfolio/snapshot?*', route => route.fulfill({json:{
    as_of:'2025-01-09', currency:'CNY', account_count:funded ? 1 : 0, data_quality:'ok',
    total_equity:funded ? 51 : 0, total_cash:funded ? 51 : 0, total_market_value:0,
    unrealized_pnl:0, realized_pnl:0, fee_total:0, tax_total:0,
    accounts:funded ? [{account_id:5,account_name:'示例',positions:[]}] : [],
  }}));
  await page.goto(url.href);
  await expect(page.getByText(/上方已显示填报持仓/)).toBeVisible();
  await expect(page.getByText('总权益',{exact:true})).toHaveCount(0);
  await expect(page.getByRole('heading',{name:'新建账户'})).toBeVisible();
  await page.goto(url.origin+'/investment');
  const allocation=page.getByText('持仓概览',{exact:true}).locator('xpath=ancestor::section[1]');
  await expect(allocation).toContainText('填报快照 · 含现金 ¥625');
  await expect(allocation).toContainText('¥400 · 64.00%');
  await expect(allocation).not.toContainText('CNY 0');
  await expect(allocation.getByRole('checkbox')).toHaveCount(0);
  const risk=page.locator('#desk-risk');
  await expect(risk).toContainText('仅两只基金同跌，个股不变 · ≈ 10.00%');
  await expect(risk).toContainText('基金和个股同跌 · ≈ 8.00%');
  await risk.getByRole('button',{name:'复核实际出入金与风险预算'}).click();
  await expect(page.getByLabel('复核估值日')).toBeVisible();
  await page.getByLabel('基金一市值').fill('66');
  await expect(risk).toContainText('基金和个股同跌 · ≈ 8.00%');
  await page.getByText('盘后简报',{exact:true}).click();
  const brief=page.getByRole('region',{name:'站内简报'});
  await expect(brief).toContainText('仅凭填报快照无法核实盘后盈亏与组合回撤');
  await expect(brief).not.toContainText('浮动盈亏（持仓累计）');
  await expect(brief).not.toContainText('0/0');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  funded=true;
  await page.reload();
  await expect(allocation).toContainText('填报快照 · 含现金 ¥625');
  await expect(allocation).toContainText('账户交易账本 · 与填报快照分开统计');
  await expect(allocation).toContainText('CNY 51');
  await expect(allocation.getByRole('checkbox')).toBeVisible();
  expect(writes).toEqual([]);
});

test('snapshot valuation requests one public code and distinguishes stale and missing PB', async ({page}) => {
  const url = new URL('/investment',origin);
  expect(url.hostname).toBe('127.0.0.1');
  await page.setViewportSize({width:320,height:844});
  await page.route('**/portfolio/local-baseline', route => route.fulfill({json:{
    positions:[{type:'fund',code:'111111',value:40},{type:'fund',code:'222222',value:50},
      {type:'stock',code:'600010',value:10}], cash:25, additional_investment_loss_tolerance:12,
  }}));
  let calls = 0;
  await page.route('**/investment-evidence*', async route => {
    const req = route.request();
    expect(req.url()).toEqual(url.origin + '/api/v1/stocks/600010/investment-evidence');
    expect(req.method()).toBe('GET');
    expect(req.postData()).toBeNull();
    calls++;
    if (calls === 4) return route.fulfill({status:503});
    await route.fulfill({json:{
      code:calls === 3 ? '600011' : '600010', source:'fixture', as_of:'2025-01-10',
      reports:[], missing:[], valuation:{date:'2025-01-08', expected_date:'2025-01-09',
        pe:8, observations:245, percentile:0.5, pb:calls === 1 ? 1.38 : null,
        pb_percentile:calls === 1 ? 0 : null, pb_observations:206},
    }});
  });
  await page.goto(url.href);
  const box=page.getByRole('region',{name:'快照个股估值'});
  const button=box.getByRole('button',{name:'查看快照个股财报与估值'});
  await expect(box).toContainText('占快照总资产 8.0%');
  expect(calls).toBe(0);
  await button.click();
  await expect(box).toContainText('PB MRQ · 1.38');
  await expect(box).toContainText('市净率分位 0.0% · 有效样本 206/252');
  await expect(box).toContainText('历史分位 50.0% · 有效样本 245/252');
  await expect(box.getByRole('alert')).toContainText('2025-01-09');
  await box.locator('summary').click();
  await expect(box.getByText(/每股净资产从 10 元/)).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await button.click();
  await expect(box).toContainText('PB MRQ · —');
  await expect(box).not.toContainText('1.38');
  await button.click();
  await expect(box).toContainText('代码或估值日期不符');
  await expect(box).not.toContainText('PE TTM');
  await button.click();
  await expect(box).toContainText('财务数据暂不可用');
  await box.getByRole('button',{name:'收起个股估值'}).click();
  await expect(box.getByRole('alert')).toHaveCount(0);
  expect(calls).toBe(4);
});

test('portfolio shortcuts open the requested research panel without querying a fund', async ({page}) => {
  const url = new URL('/portfolio', origin);
  expect(url.hostname).toBe('127.0.0.1');
  const requests: string[] = [];
  page.on('request', req => {
    if (/fund-disclosure|scenario-prices/.test(req.url())) requests.push(req.url());
  });
  for (const [name,id] of [['基金披露对照','funds'],['持仓压力测试','scenarios']]) {
    await page.goto(url.href);
    const link=page.getByRole('link',{name,exact:true});
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(url.origin + '/investment#' + id);
    const panel=page.locator('details#'+id);
    await expect(panel).toHaveJSProperty('open',true);
    await expect(panel.locator('summary').first()).toBeInViewport();
    await page.reload();
    await expect(panel).toHaveJSProperty('open',true);
    await expect(panel.locator('input').first()).toBeInViewport();
  }
  expect(requests).toEqual([]);
});

test('portfolio scenarios use code-only requests, invalidate edits and fit mobile', async ({ page }) => {
  const url = new URL('/investment', origin);
  expect(url.hostname).toBe('127.0.0.1');
  const seen: string[] = [];
  const dates = Array.from({length:600}, (_, i) => new Date(Date.UTC(2023, 0, i + 1)).toISOString().slice(0, 10));
  await page.route('**/scenario-prices?*', async route => {
    const request = new URL(route.request().url());
    const code = request.pathname.split('/').at(-2);
    const kind = request.searchParams.get('kind');
    seen.push(code + request.search);
    expect(route.request().method()).toBe('GET');
    expect(route.request().postData()).toBeNull();
    const prices = Array(600).fill(10);
    if (code === '000011') prices[599] = 5;
    await route.fulfill({json:{code, kind, source:'fixture', name:'示例', dates, prices}});
  });
  await page.goto(url.href);
  const panel = page.locator('#scenarios');
  await panel.locator('summary').click();
  const snapshot = {positions:[
    {type:'fund', code:'000011', value:400}, {type:'fund', code:'000012', value:300},
    {type:'stock', code:'600001', value:500},
  ], cash:120, additional_investment_loss_tolerance:100};
  await panel.locator('input[type=file]').setInputFiles({
    name:'example.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify(snapshot)),
  });
  await expect(panel.getByLabel('基金一代码')).toHaveValue('000011');
  await panel.getByRole('button', {name:'比较四种方案'}).click();
  await expect(panel.getByText(/最低比例约.*50.00%/)).toBeVisible();
  await expect(panel.getByText(/没有可比的早期窗口/)).toBeVisible();
  await expect(panel.getByText(/区间内未见同跌/)).toBeVisible();
  await expect(panel.getByText('指数下跌 · 无样本')).toBeVisible();
  await expect(panel.getByText('指数持平 · 0/60')).toBeVisible();
  await expect(panel.getByText('逐段对比四种方案')).toHaveCount(0);
  expect(seen.sort()).toEqual(['000011?kind=fund','000012?kind=fund','000300?kind=index','600001?kind=stock']);
  await page.setViewportSize({width:320,height:844});
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await panel.getByText('填入测试金额，再比较').click();
  await expect(panel.getByLabel('基金一试减金额')).toHaveValue('200.00');
  await expect(panel.getByText(/最低比例约/)).toHaveCount(0);
  await page.reload();
  await expect(panel.getByLabel('基金一代码')).toHaveValue('');
});

test('cent presets pass a full replay or are withheld when nearby amounts cannot work', async ({page}) => {
  const url = new URL('/investment#scenarios',origin);
  expect(url.hostname).toBe('127.0.0.1');
  await page.setViewportSize({width:320,height:844});
  let tight = false;
  const dates = Array.from({length:600},(_,i) => new Date(Date.UTC(2023,0,i+1)).toISOString().slice(0,10));
  await page.route('**/scenario-prices?*',route => {
    const address = new URL(route.request().url());
    const code = address.pathname.split('/').at(-2);
    const kind = address.searchParams.get('kind');
    const prices = Array(600).fill(tight && kind==='stock' ? 1000 : 100);
    if (tight) {
      if (code==='111111') prices.splice(-2,2,80,120);
      if (kind==='stock') prices.splice(-2,2,899.99,700.01);
    } else {
      if (code==='111111') prices[599] = 130;
      if (code==='222222') prices[599] = 80;
      if (kind==='stock') prices[599] = 97;
    }
    return route.fulfill({json:{code,kind,prices,dates,name:'测试',source:'fixture'}});
  });
  await page.goto(url.href);
  const panel = page.locator('#scenarios');
  for (const [label,value] of [
    ['基金一代码','111111'],['基金二代码','222222'],['沪深股票代码','600001'],
    ['基金一市值','100'],['基金二市值','200'],['沪深股票市值','500.01'],
    ['现金（元）','10'],['亏损参考线（元）','20'],
  ]) await panel.getByLabel(label,{exact:true}).fill(value);
  const run = panel.getByRole('button',{name:'比较四种方案'});
  const preset = panel.getByRole('button',{name:'填入测试金额，再比较'});
  await run.click();
  await expect(panel.getByText(/逐日复核通过.*50.00 \/ 100.01/)).toBeVisible();
  await expect(panel.getByText(/盈利 \/ 亏损 \/ 持平窗口/)).toContainText('0 / 1 / 539');
  await preset.click();
  await expect(panel.getByLabel('基金一试减金额')).toHaveValue('50.00');
  await expect(panel.getByLabel('基金二试减金额')).toHaveValue('100.01');
  await run.click();
  await expect(panel.getByRole('heading',{level:4,name:'次日减仓',exact:true}).locator('..')).toContainText('超限窗口 0/540');
  await expect(panel.getByText(/输入总额 ¥810\.01/)).toBeVisible();
  const hold=panel.getByRole('heading',{level:4,name:'继续持有',exact:true}).locator('..');
  await panel.getByLabel('亏损参考线（元）').fill('25');
  await run.click();
  // Unrounded loss is 25.0003. It breaches 25.00 even though it displays as 25.00.
  await expect(hold).toContainText('最近窗口最大亏损 > ¥25.00');
  await expect(hold).toContainText('超限窗口 1/540');
  await panel.getByLabel('亏损参考线（元）').fill('25.01');
  await run.click();
  await expect(hold).toContainText('最近窗口最大亏损 ¥25.00');
  await expect(hold).toContainText('超限窗口 0/540');
  await expect(panel.getByText(/超限指期间任一收盘亏损超过 ¥25\.01/)).toBeVisible();
  await panel.getByLabel('亏损参考线（元）').fill('20');
  tight = true;
  await panel.getByLabel('沪深股票市值').fill('100');
  await run.click();
  await expect(panel.getByText(/所有组合都曾超限/)).toBeVisible();
  await expect(preset).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('fund declines use aligned days, separate contrary examples and reset with the simulation',async ({page})=>{
  const url=new URL('/investment',origin);
  expect(url.hostname).toBe('127.0.0.1');
  await page.setViewportSize({width:320,height:844});
  const dates=Array.from({length:600},(_,i)=>new Date(Date.UTC(2023,0,i+1)).toISOString().slice(0,10));
  const tail:Record<string,number[]>={
    '000011':[90,90,81,81], '000012':[80,84,79.8,79.8],
    '000300':[90,81,82,82], '600001':[50,30,15,1],
  };
  const calls:string[]=[];
  await page.route('**/scenario-prices?*',async route=>{
    const req=route.request();
    const path=new URL(req.url());
    const code=path.pathname.split('/').at(-2)!;
    const kind=path.searchParams.get('kind');
    expect(req.method()).toBe('GET');
    expect(req.postData()).toBeNull();
    calls.push(code+path.search);
    const prices=[...Array(596).fill(100),...tail[code]];
    await route.fulfill({json:{code,kind,name:'样本'+code,source:'fixture',prices,dates}});
  });
  await page.goto(url.href);
  const panel=page.locator('#scenarios');
  await panel.locator('summary').first().click();
  const snapshot={positions:[
    {type:'fund',code:'000011',value:400},{type:'fund',code:'000012',value:300},
    {type:'stock',code:'600001',value:500},
  ], cash:120,additional_investment_loss_tolerance:100};
  await panel.locator('input[type=file]').setInputFiles({
    name:'sample.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(snapshot)),
  });
  const risk=page.locator('#risk-review');
  const before=await risk.innerText();
  await panel.getByRole('button',{name:'比较四种方案'}).click();
  const box=panel.getByRole('region',{name:'两只基金同跌的日子'});
  await expect(box.getByText('两只基金同跌的日子 · 2/60')).toBeVisible();
  for(const text of ['指数下跌 · 1/2','指数上涨 · 1/1','指数持平 · 0/57'])
    await expect(box.getByText(text)).toBeVisible();
  await expect(box).toContainText('模拟合计亏损最大 ¥100.00 · '+dates[596]);
  await box.getByText('逐日核对净值与模拟损益').click();
  const day=box.getByLabel('选择交易日');
  await expect(day.locator('option')).toHaveCount(60);
  await expect(day).toHaveValue(dates[596]);
  await expect(box).toContainText('两只基金单日模拟损益 ¥-100.00');
  await box.getByRole('button',{name:/指数涨，两只同跌/}).click();
  await expect(day).toHaveValue(dates[598]);
  await expect(box).toContainText('两只基金单日模拟损益 ¥-55.00');
  await box.getByRole('button',{name:/指数跌，至少一只未跌/}).click();
  await expect(day).toHaveValue(dates[597]);
  await expect(box).toContainText('两只基金单日模拟损益 ¥15.00');
  await day.selectOption(dates[540]);
  await expect(box).toContainText(dates[539]+' → '+dates[540]);
  await expect(box).toContainText('两只基金单日模拟损益 ¥0.00');
  const stress=panel.locator('details').filter({has:page.locator('summary',{hasText:'持有亏损最重时'})});
  await stress.locator('summary').click();
  await expect(stress).toContainText('同一起点 '+dates[539]+' → 持有低点 '+dates[599]);
  await expect(stress).toContainText('¥500.00 × -99.00% ≈ ¥-495.00');
  await expect(stress.getByText(/同日损益/)).toHaveCount(4);
  await expect(stress.getByText(/同日损益/).first()).toContainText('¥-631.60');
  await expect(stress.getByText(/同日损益/).nth(1)).toContainText('¥-597.45');
  const brief=page.getByRole('region',{name:'站内简报'});
  for(const name of ['盘前简报','盘后简报']){
    await brief.getByText(name,{exact:true}).click();
    const summary=brief.getByRole('region',{name:'两只基金同跌的日子'});
    await expect(summary).toContainText(dates[598]+' · 指数涨，两只同跌');
    await expect(summary).toContainText(dates[597]+' · 指数跌，至少一只未跌');
    await expect(summary).toContainText(name==='盘前简报'?'盘前对照最新披露':'当日单列的净值未计入同跌统计');
    await expect(summary.getByLabel('选择交易日')).toHaveCount(0);
  }
  expect(await risk.innerText()).toBe(before);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(calls.sort()).toEqual(['000011?kind=fund','000012?kind=fund','000300?kind=index','600001?kind=stock']);
  await panel.getByLabel('基金一代码').fill('000013');
  await expect(page.getByRole('region',{name:'两只基金同跌的日子'})).toHaveCount(0);
  await expect(stress).toHaveCount(0);
});

test('matching market conditions separate the lookback and compare four paths on identical dates',async ({page})=>{
  const url = new URL('/investment',origin);
  expect(url.hostname).toBe('127.0.0.1');
  await page.setViewportSize({width:320,height:844});
  const dates=Array.from({length:600},(_,i)=>new Date(Date.UTC(2023,0,i+1)).toISOString().slice(0,10));
  let calls=0;
  let future=false;
  await page.route('**/scenario-prices?*',async route=>{
    calls++;
    const request=new URL(route.request().url());
    const code=request.pathname.split('/').at(-2);
    const kind=request.searchParams.get('kind');
    const prices=Array(600).fill(100);
    if(kind==='stock') { prices[60]=50; prices[119]=110; prices[540]=50; }
    await route.fulfill({json:{code,kind,name:'示例'+code,source:'fixture',prices,
      dates:future?[...dates.slice(0,599),'2099-01-01']:dates}});
  });
  await page.goto(url.href);
  const panel=page.locator('#scenarios');
  await panel.locator('summary').first().click();
  const snapshot={positions:[
    {type:'fund',code:'000011',value:400},{type:'fund',code:'000012',value:300},
    {type:'stock',code:'600001',value:500},
  ],cash:120,additional_investment_loss_tolerance:100};
  await panel.locator('input[type=file]').setInputFiles({
    name:'fixture.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(snapshot)),
  });
  const run=panel.getByRole('button',{name:'比较四种方案'});
  await run.click();
  const box=panel.getByRole('region',{name:'相同均线排列下的持仓模拟'});
  await expect(box.getByText('早期可比起点 421/421')).toBeVisible();
  await expect(box.getByText('后续收益期不重叠 8')).toBeVisible();
  await expect(box.getByText('期末盈利 1/8')).toBeVisible();
  await expect(box.getByText('期间曾超限 1/8')).toBeVisible();
  await expect(box.getByText(/相对起点亏损超过 ¥100.00/)).toBeVisible();
  await expect(box.getByText(/另有 60 .*持有超限 60\/60/)).toBeVisible();
  await box.getByText('逐段对比四种方案').click();
  const datesSelect=box.getByLabel('查看其中一段');
  await expect(datesSelect.locator('option')).toHaveCount(8);
  await datesSelect.selectOption(dates[59]);
  await expect(box.getByText('所选段最大亏损 ¥250.00')).toHaveCount(4);
  await expect(box.getByText('所选段期末损益 ¥50.00')).toHaveCount(4);
  await box.getByRole('checkbox').check();
  await expect(datesSelect.locator('option')).toHaveCount(421);
  await expect(datesSelect).toHaveValue(dates[479]);
  await expect(box.getByText('样本超限 1/421')).toHaveCount(4);
  const brief=page.getByRole('region',{name:'站内简报'});
  await brief.getByText('盘前简报',{exact:true}).click();
  await expect(brief.getByText(/盘前核对模拟市值/)).toBeVisible();
  await brief.getByText('盘后简报',{exact:true}).click();
  await expect(brief.getByText(/盘后单列净值不参与本次模拟/)).toBeVisible();
  expect(calls).toBe(4);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await panel.getByLabel('基金一试减金额').fill('10');
  await expect(page.getByRole('region',{name:'相同均线排列下的持仓模拟'})).toHaveCount(0);
  future=true;
  await run.click();
  await expect(panel.getByText(/无法核实 600 个共同交易日/)).toBeVisible();
  await expect(box).toHaveCount(0);
});

test('local risk review excludes external flows and keeps simulations separate', async ({page}) => {
  const url = new URL('/investment', origin);
  expect(url.hostname).toBe('127.0.0.1');
  await page.goto(url.href);
  const panel = page.locator('#scenarios');
  const risk = page.locator('#risk-review');
  const brief = page.getByRole('region', {name:'站内简报'});
  const queries: string[] = [];
  page.on('request', request => {
    if (request.url().includes('scenario-prices') || request.method() !== 'GET') queries.push(request.method());
  });
  await panel.locator('summary').first().click();
  const file = panel.locator('input[type=file]');
  const data = {positions:[
    {type:'fund', code:'000011', value:375}, {type:'fund', code:'000012', value:175},
    {type:'stock', code:'600001', value:100},
  ], cash:150, total_savings:800, monthly_essential_expenses:50, illustrative_reserve_months:4,
  additional_investment_loss_tolerance:60, stress_horizon_months:1, illustrative_warning_levels:[25]};
  const upload = (total: number) => file.setInputFiles({
    name:'example.json', mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify({...data, total_savings:total})),
  });
  await upload(800);
  await expect(risk.getByText(/现金可覆盖 3.0.*储备缺口 ¥50/)).toBeVisible();
  await risk.locator('summary').click();
  await expect(risk.getByText(/起始估值日未知/)).toBeVisible();
  await risk.getByLabel('原始快照估值日').fill('2024-01-31');
  await risk.getByLabel('复核估值日').fill('2024-02-29');
  await risk.getByLabel(/复核总资产/).fill('840');
  await risk.getByLabel(/实际流入/).fill('100');
  await expect(risk.getByText(/剩余风险预算待核实/)).toBeVisible();
  await risk.getByLabel(/实际流出/).fill('15');
  await expect(risk.getByText(/已触及提醒档位 ¥25/)).toBeVisible();
  await panel.getByLabel('基金一市值').fill('600');
  await panel.getByLabel('亏损参考线（元）').fill('400');
  await expect(risk.getByText(/剩余风险预算 ¥15/)).toBeVisible();
  await expect(risk.getByText(/原周期已结束/)).toBeVisible();
  await page.setViewportSize({width:320,height:844});
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await panel.locator('summary').first().click();
  for (const label of ['盘前简报','盘后简报']) {
    await brief.getByText(label, {exact:true}).click();
    await expect(brief.getByText(/剩余风险预算 ¥15/)).toBeVisible();
  }
  await brief.getByText('检查本机快照与出入金').click();
  await expect(risk).toBeInViewport();
  await risk.getByLabel(/实际流出/).fill('0');
  await expect(brief.getByText(/已触及参考线/)).toBeVisible();
  await upload(700);
  await expect(panel.getByRole('alert')).toBeVisible();
  await expect(risk).toHaveCount(0);
  await expect(brief.getByText(/剩余风险预算/)).toHaveCount(0);
  await upload(800);
  await panel.getByText('清空本页快照和模拟输入').click();
  await expect(panel.getByLabel('基金一代码')).toHaveValue('');
  await expect(risk).toHaveCount(0);
  expect(queries).toEqual([]);
});

test('dated risk readings retain prior hits after recovery without writing to the ledger or storage', async ({page})=>{
  const url=new URL('/investment',origin);
  expect(url.hostname).toBe('127.0.0.1');
  await page.setViewportSize({width:320,height:844});
  await page.goto(url.href);
  const panel=page.locator('#scenarios');
  const risk=page.locator('#risk-review');
  const brief=page.getByRole('region',{name:'站内简报'});
  await panel.locator('summary').first().click();
  const changes:string[]=[];
  page.on('request',req=>{
    if(req.method()!=='GET' || req.url().includes('scenario-prices')) changes.push(req.method());
  });
  const storage=()=>page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]));
  const before=await storage();
  const fixture={positions:[
    {type:'fund',code:'000011',value:300},{type:'fund',code:'000012',value:150},
    {type:'stock',code:'600001',value:100},
  ],cash:150,additional_investment_loss_tolerance:70,stress_horizon_months:1};
  const upload=()=>panel.locator('input[type=file]').setInputFiles({
    name:'sample.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(fixture)),
  });
  await upload();
  await risk.locator('summary').click();
  const start=risk.getByLabel('原始快照估值日');
  const date=risk.getByLabel('复核估值日');
  const total=risk.getByLabel(/复核总资产/);
  const inflow=risk.getByLabel(/累计实际流入/);
  const outflow=risk.getByLabel(/累计实际流出/);
  const keep=risk.getByRole('button',{name:'暂存本次，继续复核'});
  const reopen=risk.getByRole('button',{name:'重新编辑上次复核'});
  await expect(keep).toBeDisabled();
  await start.fill('2024-01-31');
  await date.fill('2024-02-08');
  await total.fill('640');
  await inflow.fill('30');
  await outflow.fill('10');
  await keep.click();
  await expect(start).toHaveJSProperty('readOnly',true);
  for(const field of [date,total,inflow,outflow]) await expect(field).toHaveValue('');
  await expect(keep).toBeDisabled();
  await expect(risk.getByText(/首次记录到触线 2024-02-08.*¥80/)).toBeVisible();
  await date.fill('2024-02-08');
  await expect(risk.getByText(/复核日须晚于/)).toBeVisible();
  await date.fill('2024-02-29');
  await total.fill('730');
  await inflow.fill('20');
  await outflow.fill('20');
  await expect(risk.getByText(/累计流出都不能比上次少/)).toBeVisible();
  await expect(reopen).toBeDisabled();
  await expect(risk.getByText(/剩余风险预算待核实/)).toBeVisible();
  await inflow.fill('60');
  await expect(risk.getByText(/新增投资损益 ¥-10.*剩余风险预算 ¥60/)).toBeVisible();
  await expect(risk.getByText(/有效复核次数 2.*最大新增亏损 ¥80/)).toBeVisible();
  await keep.click();
  await panel.getByLabel('亏损参考线（元）').fill('900');
  for(const name of ['盘前简报','盘后简报']) {
    await brief.getByText(name,{exact:true}).click();
    await expect(brief.getByText(/本次已回到线内/)).toBeVisible();
    await expect(brief.getByText(/2024-02-29.*剩余风险预算 ¥60/)).toBeVisible();
  }
  await reopen.click();
  await expect(date).toHaveValue('2024-02-29');
  await total.fill('620');
  await expect(brief.getByText(/最大新增亏损 ¥120.*2024-02-29/)).toBeVisible();
  await expect(brief.getByText(/本次已回到线内/)).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(await storage()).toEqual(before);
  expect(changes).toEqual([]);
  await upload();
  await expect(risk.getByText(/首次记录到触线/)).toHaveCount(0);
  await expect(start).toHaveValue('');
  await expect(start).toHaveJSProperty('readOnly',false);
  await expect(brief.getByText(/有效复核次数/)).toHaveCount(0);
});

test('NAV review distinguishes cost from peaks, handles partial data and resets on edits', async ({page}) => {
  const url = new URL('/investment#funds',origin);
  expect(url.hostname).toBe('127.0.0.1');
  const requested:string[] = [];
  let missing = false;
  await page.route('**/scenario-prices?*', async route => {
    const request = route.request();
    const address = new URL(request.url());
    const code = address.pathname.split('/').at(-2);
    expect(request.method()).toBe('GET');
    expect(request.postData()).toBeNull();
    expect(address.search).toBe('?kind=fund');
    requested.push(address.pathname);
    if (missing && code === '222222') return route.fulfill({status:503});
    const dates = Array.from({length:600},(_,i) => new Date(Date.UTC(2023,0,i+1)).toISOString().slice(0,10));
    const prices = dates.map((_,i) => i < 567 ? 100 : i < 599 ? 60 : 80);
    await route.fulfill({json:{kind:'fund',name:'虚构基金'+code,code,dates,prices,source:'fixture'}});
  });
  await page.setViewportSize({width:320,height:844});
  await page.goto(url.href);
  const box = page.getByRole('region',{name:'基金披露对照'});
  const button = box.getByRole('button',{name:'查看净值回撤'});
  await box.getByLabel('第一只公开基金').fill('111111');
  await box.getByLabel('第二只公开基金').fill('222222');
  expect(requested).toHaveLength(0);
  await button.click();
  await expect(box.getByText(/区间最大回撤.*40.00%/)).toHaveCount(2);
  await expect(box.getByText(/重返区间高点需涨.*25.00%/)).toHaveCount(2);
  await expect(box.getByText(/尚未回到该次前高/)).toHaveCount(2);
  expect(requested.sort()).toEqual(['111111','222222'].map(code => '/api/v1/stocks/'+code+'/scenario-prices'));
  await page.getByText('盘前简报',{exact:true}).click();
  await expect(box.getByText(/近期反弹仍未收复前高/)).toHaveCount(2);
  await expect(box.getByText(/旧高点移出窗口/)).toBeVisible();
  await page.getByText('盘后简报',{exact:true}).click();
  await expect(box.getByText(/盘后等正式净值/)).toBeVisible();
  missing = true;
  await button.click();
  await expect(box.getByRole('alert')).toContainText('222222');
  await expect(box.getByText(/区间最大回撤/)).toHaveCount(1);
  await expect(box.getByText(/同日数据不全/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await box.getByLabel('第二只公开基金').fill('333333');
  await expect(box.getByText(/区间最大回撤|同日数据不全|盘后等正式净值/)).toHaveCount(0);
});

test('published and delayed NAVs stay separate from prior drawdowns and never turn into account gains',async ({page})=>{
  const url = new URL('/investment#funds',origin);
  expect(url.hostname).toBe('127.0.0.1');
  await page.clock.setFixedTime(new Date('2025-03-07T10:10:00Z'));
  await page.setViewportSize({width:320,height:844});
  let refreshed = false;
  await page.route('**/scenario-prices?*',route=>{
    const address = new URL(route.request().url());
    const code = address.pathname.split('/').at(-2);
    expect(address.search).toBe('?kind=fund');
    expect(route.request().postData()).toBeNull();
    const dates = Array.from({length:600},(_,i)=>new Date(Date.UTC(2025,2,6-599+i)).toISOString().slice(0,10));
    const check = {date:'2025-03-07',checked:'2025-03-07T18:00:00+08:00'};
    const point = code==='111111' ? {status:'observed',value:1.05} :
      refreshed ? {status:'distribution'} : {status:'missing'};
    return route.fulfill({json:{code,name:'虚构基金'+code,source:'fixture',kind:'fund',
      dates,prices:dates.map(()=>1),nav_check:{...check,...point}}});
  });
  await page.goto(url.href);
  const box = page.getByRole('region',{name:'基金披露对照'});
  await box.getByLabel('第一只公开基金').fill('111111');
  await box.getByLabel('第二只公开基金').fill('222222');
  const lookup = box.getByRole('button',{name:'查看净值回撤'});
  await lookup.click();
  await expect(box.getByText('盘后单位净值 · 2025-03-07')).toBeVisible();
  await expect(box.getByText(/单位净值 1.0500.*2025-03-06 5.00%/)).toBeVisible();
  await expect(box.getByText(/期末单位净值 1.0000/)).toHaveCount(2);
  await expect(box.getByText(/还没有当日记录/)).toBeVisible();
  await expect(box.getByText(/暂不比较当日涨跌/)).toBeVisible();
  await page.getByText('盘后简报',{exact:true}).click();
  await expect(box.getByText(/与基金公司披露核对/)).toBeVisible();
  refreshed = true;
  await lookup.click();
  await expect(box.getByText(/有分红等标记/)).toBeVisible();
  await expect(box.getByText(/还没有当日记录/)).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await box.getByLabel('第二只公开基金').fill('333333');
  await expect(box.getByText(/盘后单位净值|有分红等标记|与基金公司披露核对/)).toHaveCount(0);
});

test('Shanghai midnight keeps local risk inputs but requires fresh NAVs and a new scenario request',async ({page})=>{
  const url = new URL('/investment#scenarios',origin);
  expect(url.hostname).toBe('127.0.0.1');
  await page.setViewportSize({width:320,height:844});
  await page.clock.install({time:new Date('2025-03-06T15:58:00Z')});
  const snapshot = {positions:[
    {type:'fund',code:'111111',value:400},{type:'fund',code:'222222',value:300},
    {type:'stock',code:'600001',value:500},
  ],cash:120,additional_investment_loss_tolerance:100};
  await page.route('**/portfolio/local-baseline',route=>route.fulfill({json:snapshot}));
  let calls=0;
  let day=5;
  const gate:{pending?:Promise<void>}={};
  await page.route('**/scenario-prices?*',async route=>{
    const address = new URL(route.request().url());
    const kind=address.searchParams.get('kind');
    const code=address.pathname.split('/').at(-2);
    calls++;
    if (gate.pending) await gate.pending;
    const dates=Array.from({length:600},(_,i)=>new Date(Date.UTC(2025,2,day-599+i)).toISOString().slice(0,10));
    const point={date:'2025-03-06',checked:'2025-03-06T23:50:00+08:00',status:'observed',value:1.05};
    return route.fulfill({json:{kind,code,name:'示例'+code,source:'fixture',dates,prices:dates.map(()=>1),
      nav_check:kind==='fund'&&day===5 ? point : null}});
  });
  await page.goto(url.href);
  const panel=page.locator('#scenarios');
  const brief=page.getByRole('region',{name:'站内简报'});
  const funds=brief.locator('#funds');
  const run=panel.getByRole('button',{name:'比较四种方案'});
  const nav=funds.getByRole('button',{name:'查看净值回撤'});
  const simulation=page.getByRole('region',{name:'相同均线排列下的持仓模拟'});
  await panel.getByLabel('基金一试减金额').fill('36');
  await run.click();
  await brief.getByText('盘后简报',{exact:true}).click();
  await funds.locator('summary').first().click();
  await nav.click();
  await expect(simulation).toHaveCount(2);
  await expect(brief.getByText(/净值复核 · 各自近 60/)).toBeVisible();
  await expect(brief.getByText(/盘后单位净值 · 2025-03-06/)).toBeVisible();
  await page.clock.fastForward('03:00');
  await expect(brief.getByText(/2025-03-07 · 上海时间/)).toBeVisible();
  await expect(simulation).toHaveCount(0);
  await expect(page.getByRole('region',{name:'两只基金同跌的日子'})).toHaveCount(0);
  await expect(brief.getByText(/净值复核 · 各自近 60|盘后单位净值/)).toHaveCount(0);
  await expect(page.getByText(/压力测试查询于 2025-03-06/)).toBeVisible();
  await expect(brief.getByText(/净值查询于 2025-03-06/)).toBeVisible();
  await expect(panel.getByLabel('基金一试减金额')).toHaveValue('36');
  await expect(panel.getByLabel('基金一市值')).toHaveValue('400');
  await expect(panel.locator('#risk-review')).toBeVisible();
  expect(calls).toBe(6);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  day=6;
  await nav.click();
  await expect(funds.getByText('fixture · 2025-01-05 — 2025-03-06',{exact:true})).toHaveCount(2);
  await expect(brief.getByText(/净值查询于/)).toHaveCount(0);
  await expect(brief.getByText(/净值复核 · 各自近 60/)).toBeVisible();
  await expect(simulation).toHaveCount(0);
  await brief.getByText('盘前简报',{exact:true}).click();
  await run.click();
  await expect(simulation).toHaveCount(2);
  await expect(brief.getByText(/相同均线排列下的持仓模拟 · 2025-03-06/)).toBeVisible();
  await expect(page.getByText(/压力测试查询于/)).toHaveCount(0);
  expect(calls).toBe(12);

  // Cross midnight within the request timeout while both responses are pending.
  await page.clock.pauseAt(new Date('2025-03-07T15:59:55Z'));
  let release!:()=>void;
  gate.pending=new Promise<void>(resolve=>{release=resolve;});
  await run.click();
  await nav.click();
  try {
    await expect.poll(()=>calls).toBe(18);
    await page.clock.fastForward(10000);
    await expect(brief.getByText(/2025-03-08 · 上海时间/)).toBeVisible();
  } finally { release(); }
  await expect(page.getByText(/压力测试查询于 2025-03-07/)).toBeVisible();
  await expect(brief.getByText(/净值查询于 2025-03-07/)).toBeVisible();
  await expect(brief.getByText(/净值复核 · 各自近 60/)).toHaveCount(0);
  await expect(simulation).toHaveCount(0);
  expect(calls).toBe(18);
});

test('fund disclosures compare only matching quarters and keep asset values local', async ({page}) => {
  const url = new URL('/investment', origin);
  expect(url.hostname).toBe('127.0.0.1');
  const seen:string[] = [];
  let mode = 'matched';
  await page.route('**/fund-disclosure', async route => {
    const req = route.request();
    const path = new URL(req.url());
    const code = path.pathname.split('/').at(-2);
    const second = code === '222222';
    expect(req.postData()).toBeNull();
    expect(req.method()).toBe('GET');
    expect(path.search).toBe('');
    seen.push(path.pathname);
    if (second && mode === 'error') return route.fulfill({status:503,json:{}});
    await route.fulfill({json:{
      code, name:second ? '示例乙' : '示例甲', period:second && mode === 'different' ? '2024-06-30' : '2024-09-30',
      checked:'2024-11-15T11:30:00+08:00', total:10,
      stocks:Array.from({length:10},(_,i)=>second && mode==='combined' && i===0
        ? {code:'600011',name:'新例',weight:1}
        : {code:String((second?600020:600010)+i), name:'例'+i, weight:1}),
      profile:{benchmark:'样本比较指数', dividends:'示例分红'}, teams:null,
      industries:[{code:'X',name:'甲类',weight:second?40:65}],
    }});
  });
  await page.setViewportSize({width:320,height:844});
  await page.goto(url.href);
  const box = page.getByRole('region',{name:'基金披露对照'});
  const compare = box.getByRole('button',{name:'核对两只基金'});
  const exposure = box.getByRole('region',{name:'单只股票集中度估算'});
  await box.locator('summary').first().click();
  await box.getByLabel('第一只公开基金').fill('111111');
  await box.getByLabel('第二只公开基金').fill('222222');
  expect(seen).toHaveLength(0);
  await compare.click();
  await expect(box.getByText(/前十共同股票 0/)).toBeVisible();
  await expect(box.getByText(/按快照市值估算/)).toHaveCount(0);
  await expect(exposure).toHaveCount(0);
  expect(seen.sort()).toEqual(['111111','222222'].map(c => '/api/v1/stocks/' + c + '/fund-disclosure'));
  mode = 'different';
  await compare.click();
  await expect(box.getByText(/持仓日期不同/)).toBeVisible();
  await expect(box.getByText(/前十共同股票/)).toHaveCount(0);
  mode = 'error';
  await compare.click();
  await expect(box.getByRole('alert')).toBeVisible();
  await expect(box.getByText(/示例甲/)).toBeVisible();
  await box.getByLabel('第二只公开基金').fill('333333');
  await expect(box.getByText(/示例甲/)).toHaveCount(0);
  mode = 'matched';
  const panel = page.locator('#scenarios');
  await panel.locator('summary').first().click();
  await panel.locator('input[type=file]').setInputFiles({
    name:'example.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify({
      positions:[{type:'fund',code:'111111',value:120},{type:'fund',code:'222222',value:180},
        {type:'stock',code:'600011',value:40}], cash:60, additional_investment_loss_tolerance:50,
    })),
  });
  await expect(page.locator('#risk-review')).toBeVisible();
  expect(seen).toHaveLength(6);
  await box.locator('summary').first().click();
  mode='combined';
  await compare.click();
  await expect(box.getByText(/按快照市值估算.*37.50%/)).toBeVisible();
  await expect(box.getByText(/快照个股.*示例甲/)).toBeVisible();
  await expect(exposure).toContainText('17.50% · 其中占比最高 600011 例1 / 新例 · 10.75%');
  await exposure.locator('summary').click();
  await expect(exposure.getByRole('checkbox')).toHaveCount(19);
  const direct = exposure.getByRole('checkbox',{name:/600011/});
  await expect(exposure.getByRole('listitem').first()).toContainText('111111 ¥1.20 · 222222 ¥1.80 · 直接持股 ¥40.00');
  await direct.check();
  await exposure.getByRole('checkbox',{name:/600021/}).check();
  await expect(exposure).toContainText('已选股票 2/19 · ¥44.80 · 占总资产 11.20%');
  await expect(exposure).toContainText('静态损失约 ¥0.45');
  expect(seen).toHaveLength(8);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.route('**/scenario-prices?*', async route => {
    const path = new URL(route.request().url());
    const code = path.pathname.split('/').at(-2);
    const dates = Array.from({length:600},(_,i)=>new Date(Date.UTC(2023,0,i+1)).toISOString().slice(0,10));
    const prices = dates.map((_,i)=>10 + i%3);
    await route.fulfill({json:{code,kind:path.searchParams.get('kind'),dates,prices,name:'示例',source:'fixture'}});
  });
  await panel.getByRole('button',{name:'比较四种方案'}).click();
  await expect(box.getByText(/日收益相关系数.*1.000/)).toBeVisible();
  await panel.getByLabel('基金一代码').fill('333333');
  await expect(box.getByText(/日收益相关系数.*1.000/)).toHaveCount(0);
  await expect(exposure).toContainText('已选股票 2/19 · ¥44.80');
  await exposure.getByText('清空勾选').click();
  await expect(exposure.getByRole('checkbox',{checked:true})).toHaveCount(0);
  await direct.check();
  await compare.click();
  await exposure.locator('summary').click();
  await expect(exposure.getByRole('checkbox',{checked:true})).toHaveCount(0);
  await exposure.locator('summary').click();
  await box.getByText('查看前十大股票').first().click();
  await expect(box.getByText('600011 · 例1')).toBeVisible();
  await box.locator('summary').first().click();
  await page.getByText('盘前简报',{exact:true}).click();
  await expect(box.getByText(/开盘前检查/)).toBeVisible();
  await page.getByText('盘后简报',{exact:true}).click();
  await expect(box.getByText(/收盘后把近期/)).toBeVisible();
  const brief = page.getByRole('region',{name:'站内简报'});
  await page.route('**/investment-notices',async route=>{
    const req = route.request();
    expect(req.url()).toBe(url.origin + '/api/v1/stocks/600011/investment-notices');
    expect(req.postData()).toBeNull();
    await route.fulfill({json:{code:'600011',as_of:'2025-01-08',partial:false,more:false,
      items:[{date:'2025-01-07',title:'示例增发',keywords:['增发'],url:'https://example.org/notice'}]}});
  });
  await brief.getByRole('button',{name:'复核近期公告'}).click();
  await expect(brief.getByRole('link',{name:/示例增发/})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await panel.getByText('清空本页快照和模拟输入').click();
  await expect(box.getByText(/按快照市值估算/)).toHaveCount(0);
  await expect(exposure).toHaveCount(0);
  await expect(brief.getByRole('link',{name:/示例增发/})).toHaveCount(0);
  expect(seen).toHaveLength(10);
});

test('pre-market separates screen time from cached and undated prices', async ({ page }) => {
  const url = new URL('/investment',origin);
  expect(url.hostname).toBe('127.0.0.1');
  await page.clock.setFixedTime(new Date('2025-03-07T00:30:00Z'));
  await page.setViewportSize({width:320,height:800});
  const summary = {run_id:'example',market:'cn',strategy:'quality_value',
    created_at:'2025-03-05T17:45:00.123456',snapshot_source:'last_good_cache'};
  const result = {candidate_count:1,candidates:[{code:'000001',name:'示例候选'}],snapshot_count:42};
  await page.route('**/screening/history?*',route => route.fulfill({json:{runs:[summary]}}));
  await page.route('**/screening/history/example',route => route.fulfill({json:{...summary,result}}));
  let requests = 0;
  await page.route('**/screening/screen/rules',route => route.fulfill({json:{
    ...result, ranking_mode:'factor', snapshot_source:++requests === 1 ? 'last_good_cache' : 'sina',
  }}));
  await page.goto(url.href);
  const panel = page.locator('#desk-screen');
  const brief = page.getByRole('region',{name:'站内简报'});
  await brief.getByText('盘前简报',{exact:true}).click();
  for (const section of [brief,panel]) {
    await expect(section).toContainText('历史筛选保存于 2025-03-06 01:45:00 上海时间 · 1 个自然日前');
    await expect(section).toContainText('缓存快照');
    await expect(section).toContainText('排序方式未知');
  }
  expect(requests).toBe(0);
  await expect(panel.getByText(/示例候选/)).toBeVisible();
  await expect(brief.getByText(/示例候选/)).toHaveCount(0);
  await panel.getByText('运行筛选').click();
  await expect(brief).toContainText('本次筛选返回于 2025-03-07 08:30:00 上海时间');
  await expect(brief).toContainText('缓存快照');
  await expect(brief.getByText(/示例候选/)).toHaveCount(0);
  await page.clock.setFixedTime(new Date('2025-03-07T00:30:01Z'));
  await panel.getByText('运行筛选').click();
  await expect(brief).toContainText('Sina');
  await expect(brief).toContainText('因子排序');
  await expect(brief.getByText(/示例候选/)).toBeVisible();
  await page.clock.setFixedTime(new Date('2025-03-07T16:00:00Z'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(brief).toContainText('1 个自然日前');
  await expect(brief.getByText(/示例候选/)).toHaveCount(0);
  await expect(panel.getByText(/示例候选/)).toBeVisible();
  expect(requests).toBe(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('mobile candidate to disclosures, local note and due review', async ({ page }) => {
  test.setTimeout(120000);
  const url = new URL('/investment', origin);
  expect(url.hostname).toBe('127.0.0.1');
  await page.goto(url.href);
  const candidate = page.getByRole('button', { name: /· (?:sh|sz)?[036][0-9]{5}/i }).first();
  await expect(candidate).toBeVisible({timeout: 15000});
  const quote = page.waitForResponse(r => r.url().includes('/stocks/') && r.url().includes('/history?'), {timeout:35000});
  await candidate.click();
  const {data,expected_close_date:expected,next_close_date:next} = await (await quote).json();
  expect(expected).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(next).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  const last = data.map((bar:{date:string}) => bar.date).filter((date:string) => date <= expected).sort().at(-1);
  expect(last).toBeTruthy();
  const chart = page.getByRole('img', {name:'收盘价走势'});
  await expect(chart).toBeVisible({timeout: 35000});
  await expect(chart).toBeInViewport();
  await page.getByRole('button', {name:'查询财报与估值'}).click();
  await expect(page.getByText(/年报公告/).first()).toBeVisible({timeout: 50000});
  await expect(page.getByText(/历史分位/)).toBeVisible();
  await page.getByLabel('关注理由').fill('本地自动测试记录');
  await page.getByLabel('失效条件').fill('测试条件');
  await page.getByLabel('复核日期').fill('2020-01-01');
  await page.getByRole('button', {name:'保存记录'}).click();
  await expect(page.getByText('已保存', {exact:true})).toBeVisible();
  const expired = Date.now() >= Date.parse(next + 'T15:00:00+08:00');
  const eligible = last === expected && !expired;
  if (eligible) {
    await page.getByText('用已保存的记录留档').click();
    await page.getByText('留档 · 跑赢沪深300').click();
    await expect(page.getByText('研究判断留档 · 1')).toBeVisible();
  } else {
    const editor = page.locator('#thesis-editor');
    await expect(editor).toContainText('日线截至 ' + last);
    await expect(editor).toContainText(expired ? '查询后已再次收盘' : '日线尚未更新至 ' + expected);
    await expect(editor.getByText('重新查询个股日线')).toBeVisible();
    await expect(page.getByText('用已保存的记录留档')).toHaveCount(0);
    await expect(page.getByRole('button',{name:/留档 · 跑/})).toHaveCount(0);
    await expect(page.getByText('研究判断留档 · 0')).toBeVisible();
  }
  for (const width of [390, 320, 768]) {
    await page.setViewportSize({width, height: 844});
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({width:390, height:844});
  await page.reload();
  await expect(page.getByText(/到期复核/)).toBeVisible();
  await page.getByText('本地自动测试记录', {exact:true}).click();
  await expect(page.getByLabel('失效条件')).toHaveValue('测试条件');
  await expect(page.getByLabel('关注理由')).toBeInViewport();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', {name:'删除记录'}).click();
  await expect(page.getByText('已删除')).toBeVisible();
  if (eligible) {
    await page.locator('#journal summary').click();
    await expect(page.getByText('原失效条件 · 测试条件')).toBeVisible();
    page.once('dialog', dialog => dialog.accept());
    await page.getByText('删除留档').click();
  }
  await expect(page.getByText('研究判断留档 · 0')).toBeVisible();
});

test('a new close pauses recording until a fresh daily series arrives and the note is confirmed', async ({page}) => {
  const url = new URL('/investment',origin);
  expect(url.hostname).toBe('127.0.0.1');
  await page.clock.install({time:new Date('2025-03-07T06:58:00Z')});
  let reads = 0;
  await page.route('**/stocks/000002/history?*',route => {
    reads++;
    const before = reads === 1;
    const updated = reads >= 3;
    const data = Array.from({length:65},(_,i)=>({
      date:new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10),
      open:9,high:11,low:8,close:10,volume:100,
    }));
    if (before || updated) data.push({date:'2025-03-07',open:9,high:11,low:8,close:updated?11:8,volume:100});
    return route.fulfill({json:{stock_code:'000002',period:'daily',data,
      expected_close_date:before?'2025-03-06':'2025-03-07',next_close_date:before?'2025-03-07':'2025-03-10'}});
  });
  await page.goto(url.href);
  await page.getByPlaceholder('六位 A 股代码').fill('000002');
  await page.getByRole('button',{name:'查看趋势'}).click();
  await page.getByLabel('关注理由').fill('示例观察');
  await page.getByLabel('失效条件').fill('示例条件');
  await page.getByLabel('复核日期').fill('2025-03-10');
  await page.getByRole('button',{name:'保存记录'}).click();
  const editor = page.locator('#thesis-editor');
  await expect(page.getByText('留档 · 跑赢沪深300')).toBeVisible();
  await page.clock.fastForward('03:00');
  await expect(editor).toContainText('查询后已再次收盘');
  await expect(page.getByRole('button',{name:/留档 · 跑/})).toHaveCount(0);
  expect(reads).toBe(1);
  await editor.getByText('重新查询个股日线').click();
  await expect(editor).toContainText('日线尚未更新至 2025-03-07');
  await expect(page.getByText('用已保存的记录留档')).toHaveCount(0);
  await editor.getByText('重新查询个股日线').click();
  await editor.getByText('用已保存的记录留档').click();
  await expect(page.getByText('研究判断留档 · 0')).toBeVisible();
  await expect(page.locator('#journal')).toContainText('2025-03-07 · 11');
  await page.getByText('留档 · 跑赢沪深300').click();
  await expect(page.getByText('研究判断留档 · 1')).toBeVisible();
  await page.reload();
  await page.locator('#journal summary').click();
  await expect(page.getByText('原失效条件 · 示例条件')).toBeVisible();
  await expect(page.locator('#journal')).toContainText('日线 · 2025-03-07 · 11');
  page.once('dialog',dialog=>dialog.accept());
  await page.getByText('删除留档').click();
  await expect(page.getByText('研究判断留档 · 0')).toBeVisible();
});

test('controlled holdings keep account alerts separate and label fallback prices', async ({ page }) => {
  const url = new URL('/investment', origin);
  expect(url.hostname).toBe('127.0.0.1');
  const seen = new Set<string>();
  await page.route('**/api/v1/portfolio/**', async route => {
    const request = new URL(route.request().url());
    if (request.pathname.endsWith('/local-baseline')) return route.fallback();
    const live = request.searchParams.get('include_realtime');
    const endpoint = request.pathname.split('/').pop();
    seen.add(endpoint + ':' + live);
    const symbol = '000001';
    const body = endpoint === 'snapshot' ? {
      accounts: ['甲','乙','丙'].map((account_name, account_id) => ({
        account_name, account_id, positions: [{
          symbol, last_price: account_id === 2 ? 0 : 9, price_available: account_id !== 2,
          price_source: live === 'true' && account_id === 0 ? 'realtime_quote' : 'history_close',
          currency: 'CNY', price_date: '2026-01-05',
        }],
      })),
    } : {
      stop_loss: {near_count:1, triggered_count:1, near_alert:true,
        items:[{symbol, account_id:1, is_triggered:true, last_price:9, loss_pct:10}]},
      concentration: {top_positions:[{symbol, weight_pct:45, is_alert:true}], alert:true},
      sector_concentration: {top_sectors:[{sector:'样本行业', weight_pct:60, is_alert:true}], errors:[]},
    };
    await route.fulfill({json:{as_of:'2026-01-05', ...body}});
  });
  await page.goto(url.href);
  await expect(page.getByText(/乙 · 000001.*触及止损线.*10%/)).toBeVisible();
  await expect(page.getByText(/甲 · 000001.*触及/)).toHaveCount(0);
  await expect(page.getByText(/丙 · 000001.*缺少报价/)).toBeVisible();
  await expect(page.getByText(/样本行业.*60%/)).toBeVisible();
  await expect(page.getByText('接近止损线')).toHaveCount(0);
  await page.getByText('盘前简报').click();
  const brief = page.getByRole('region', {name:'站内简报'});
  await expect(brief.getByText(/000001 · 乙 · 触及止损线/)).toBeVisible();
  await page.getByText('盘后简报').click();
  await expect(brief.getByText(/部分报价缺失/)).toBeVisible();
  await brief.getByText('查看完整风险与数据缺口').click();
  await expect(page.locator('#desk-risk')).toBeInViewport();
  await page.getByRole('checkbox', {name:/尝试盘中/}).check();
  await expect(page.getByText('盘中 CNY 9')).toBeVisible();
  await expect(page.getByText('收盘 CNY 9')).toBeVisible();
  await expect(page.getByText(/乙 · 000001.*触及止损线/)).toBeVisible();
  expect(seen).toEqual(new Set(['risk:false','snapshot:false','risk:true','snapshot:true']));
  await page.getByText(/乙 · 000001.*触及止损线/).click();
  await expect(page.getByRole('img', {name:'收盘价走势'})).toBeVisible({timeout:30000});
});

test('manual lookup and independent watchlist review survive a reload', async ({page}) => {
  test.setTimeout(100000);
  const url = new URL('/investment', origin);
  expect(url.hostname).toBe('127.0.0.1');
  await page.goto(url.href);
  await page.getByPlaceholder('六位 A 股代码').fill('000001');
  await page.getByRole('button', {name:'查看趋势'}).click();
  await expect(page.getByRole('img', {name:'收盘价走势'})).toBeVisible({timeout:35000});
  await page.getByRole('button', {name:'加入自选'}).click();
  await page.reload();
  await page.getByRole('button', {name:'检查自选日线'}).click();
  const review = page.getByRole('button', {name:/000001.*收盘.*距60日高点/});
  await expect(review).toBeVisible({timeout:35000});
  await page.setViewportSize({width:320, height:844});
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await review.click();
  await page.getByRole('button', {name:'移出自选'}).click();
  await expect(page.getByRole('button', {name:'检查自选日线'})).toHaveCount(0);
});

test('market context reads both canonical index histories with provider metadata', async ({page}) => {
  const url = new URL('/investment', origin);
  expect(url.hostname).toBe('127.0.0.1');
  await page.goto(url.href);
  const market = page.getByRole('region', {name:'市场环境'});
  await market.getByText('检查市场环境').click();
  await expect(market.getByText(/MA20.*MA60/)).toHaveCount(2, {timeout:25000});
  await expect(market.getByText(/来源未披露/)).toHaveCount(0);
  await expect(market.getByText(/沪深300 · sh000300/)).toBeVisible();
  await expect(market.getByText(/创业板指 · sz399006/)).toBeVisible();
  await page.setViewportSize({width:320,height:844});
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('decision review uses Shanghai recording day and reprices costs locally', async ({page}) => {
  const url = new URL('/investment', origin);
  expect(url.hostname).toBe('127.0.0.1');
  await page.addInitScript(() => localStorage.setItem('dsa.investment.decisions.v1',JSON.stringify([{
    code:'000001',recordedAt:'2025-01-01T17:00:00Z',date:'2024-12-30',close:1,reason:'样本',
    invalidation:'样本',due:'2025-02-01',benchmark:'sh000300',view:'above',adjustment:'unknown',source:'test',
  }])));
  let calls = 0;
  let gap = 0;
  let missingIndex = false;
  const days = [2,3,6,7,8,9,10,13];
  const jan = (n:number) => '2025-01-'+String(n).padStart(2,'0');
  const earlier = Array.from({length:592},(_,i)=>new Date(Date.UTC(2025,0,i-590)).toISOString().slice(0,10));
  await page.route('**/stocks/*/history?*',route => {
    calls++;
    expect(route.request().url()).toContain('/stocks/000001/history?');
    return route.fulfill({json:{stock_code:'000001',stock_name:'样本',
      period:'daily',data:days.filter(n=>n!==gap).map(n => ({
        date:jan(n),close:n===10 ? 110 : 100,
      }))}});
  });
  await page.route('**/stocks/000300/scenario-prices?*',route => {
    calls++;
    expect(new URL(route.request().url()).search).toBe('?kind=index');
    expect(route.request().postData()).toBeNull();
    const dates = [...earlier,...days.filter(n=>!missingIndex || n!==8).map(jan)];
    return route.fulfill({json:{kind:'index',code:'000300',name:'沪深300',source:'fixture',
      dates,prices:dates.map(()=>100)}});
  });
  await page.goto(url.href);
  await page.locator('#journal summary').click();
  await page.getByText('复盘相对表现').click();
  await expect(page.getByText(/起点 2025-01-03/)).toBeVisible();
  await page.getByLabel('个股往返成本（基点）').fill('20');
  await expect(page.getByText(/净收益 9.80%/)).toBeVisible();
  expect(calls).toBe(2);
  await page.getByText('汇总留档表现').click();
  await expect(page.getByText('方向相符 1/1 (100.0%)')).toBeVisible();
  await page.getByLabel('汇总往返成本（基点）').fill('20');
  await expect(page.getByText('平均超额 9.80 个百分点')).toBeVisible();
  expect(calls).toBe(4);
  await expect(page.getByText(/交易所日历核对 600 个收盘.*fixture/)).toBeVisible();
  gap=3;
  await page.getByText('复盘相对表现').click();
  await expect(page.getByText(/起点 2025-01-06/)).toBeVisible();
  await expect(page.getByText(/留档后的前 1 个交易日缺少个股收盘价/)).toBeVisible();
  await page.getByText('汇总留档表现').click();
  await expect(page.getByText(/尚未确定起点的记录（已去重） 1/)).toBeVisible();
  gap=8;
  await page.getByText('复盘相对表现').click();
  await expect(page.getByText(/首次缺价 2025-01-08.*不计分/)).toBeVisible();
  await expect(page.getByText(/原定终点 2025-01-10/)).toBeVisible();
  await page.getByText('汇总留档表现').click();
  await expect(page.getByText(/持平 0.*待观察 0.*缺价 1/)).toBeVisible();
  await page.setViewportSize({width:320,height:844});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  missingIndex=true;
  await page.getByText('复盘相对表现').click();
  await expect(page.getByText(/已暂停计分/)).toBeVisible();
  await expect(page.getByText(/原定终点/)).toHaveCount(0);
  await page.getByText('汇总留档表现').click();
  await expect(page.getByText(/已暂停汇总/)).toBeVisible();
  await expect(page.getByText(/平均超额/)).toHaveCount(0);
  expect(calls).toBe(15);
});

test('candle lesson and watchlist on mobile exclude the unconfirmed bar', async ({page}) => {
  const url = new URL('/investment', origin);
  expect(url.hostname).toBe('127.0.0.1');
  await page.clock.setFixedTime(new Date('2025-03-07T05:30:00Z'));
  await page.route('**/stocks/*/history?*',route => route.fulfill({json:{
    stock_code:'000001',period:'daily',expected_close_date:'2025-03-06',ohlc_synthesized:false,
    data:Array.from({length:66},(_,i)=>({date:new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10),
      open:8,high:10,low:7,close:i===64?9:10,volume:i===64?200:100})),
  }}));
  await page.setViewportSize({width:320,height:844});
  await page.goto(url.href);
  await page.getByPlaceholder('六位 A 股代码').fill('000001');
  await page.getByRole('button',{name:'查看趋势'}).click();
  await expect(page.getByText('已排除当日未确认的日线')).toBeVisible();
  await expect(page.getByRole('button',{name:'2025-03-07'})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'2025-03-06'})).toHaveAttribute('aria-pressed','true');
  await page.getByRole('button',{name:'加入自选'}).click();
  await page.getByRole('button',{name:'检查自选日线'}).click();
  await expect(page.getByRole('button',{name:/000001.*已排除.*2025-03-06.*收盘 9\.00/})).toBeVisible();
  await page.getByText('看答案与算法').click();
  await expect(page.getByText(/更低.*-10.00%/)).toBeVisible();
  await expect(page.getByText(/200 ÷ 100 ≈ 2.00×/)).toBeVisible();
  await page.getByRole('button',{name:'下降',exact:true}).click();
  await expect(page.getByText(/答对了.*MA20 下降/)).toBeVisible();
  await page.getByRole('button',{name:'前一根'}).click();
  await expect(page.getByText(/答对了/)).toHaveCount(0);
  await page.getByRole('button',{name:'不变',exact:true}).click();
  await expect(page.getByText(/答对了.*MA20 不变/)).toBeVisible();
  await expect(page.getByText('看答案与算法')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('answer unlocks a position sizing replay without exposing later prices on retry', async ({page}) => {
  const url = new URL('/investment',origin);
  expect(url.hostname).toBe('127.0.0.1');
  let calls=0;
  await page.route('**/stocks/*/history?*',route=>{
    calls++;
    return route.fulfill({json:{stock_code:'600010',period:'daily',
      data:Array.from({length:120},(_,i)=>({
        date:new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10),
        open:100,high:120,low:1,close:i===60?120:i===61?90:i===79?105:i===80?1:100,volume:100,
      }))}});
  });
  await page.setViewportSize({width:320,height:844});
  await page.goto(url.href);
  await page.getByRole('button',{name:'历史行情练习'}).click();
  const code=page.getByLabel('练习代码');
  await code.fill('600010');
  await page.getByText('开始练习').click();
  await expect(page.getByText(/观察截至 2025-03-01/)).toBeVisible();
  const slider=page.getByRole('slider',{name:'模拟起始仓位'});
  const panel=page.getByRole('region',{name:/持仓经历了什么/});
  await expect(slider).toHaveCount(0);
  await expect(panel).toHaveCount(0);
  await expect(page.getByText(/2025-03-03/)).toHaveCount(0);
  await page.getByRole('button',{name:'更高',exact:true}).click();
  await expect(panel).toContainText('相对起点最大亏损 10.00%');
  await expect(panel).toContainText('最低收盘日 · 2025-03-03');
  await expect(panel).toContainText('组合最大回撤 25.00%');
  await expect(panel).toContainText('2025-03-02 → 2025-03-03');
  await expect(panel).toContainText('期末虽上涨');
  await slider.press('Home');
  await expect(panel).toContainText('组合最大回撤 0.00%');
  for(let i=0;i<5;i++) await slider.press('PageUp');
  await expect(slider).toHaveValue('50');
  await expect(panel).toContainText('模拟组合期末变化 2.50%');
  await expect(panel).toContainText('相对起点最大亏损 5.00%');
  await expect(panel).toContainText('组合最大回撤 13.64%');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByText('保存本题').click();
  await code.fill('600011');
  await expect(panel).toHaveCount(0);
  await page.getByText('对照原答案').click();
  await expect(page.getByText(/个股相对起点最大亏损 10.00%.*最大回撤 25.00%/)).toBeVisible();
  await page.getByText('重练本题').click();
  await expect(code).toHaveValue('600010');
  await expect(page.getByText(/2025-03-03/)).toHaveCount(0);
  await expect(slider).toHaveCount(0);
  await page.getByRole('button',{name:'更低',exact:true}).click();
  await expect(slider).toHaveValue('100');
  await expect(page.getByText('练习本 · 1 · 错题 0')).toBeVisible();
  expect(calls).toBe(1);
});

test('practice compares moving averages only after answering and retains the original counterexample', async ({page}) => {
  const url = new URL('/investment',origin);
  expect(url.hostname).toBe('127.0.0.1');
  let calls = 0;
  const data = Array.from({length:120},(_,i)=>{
    const close = i<60 ? 10+i/10 : i<65 ? 16 : i<80 ? 14.1 : 17;
    return {date:new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10),
      open:close,high:close,low:close,close,volume:100};
  });
  await page.route('**/stocks/*/history?*',route=>{
    calls++;
    return route.fulfill({json:{stock_code:'600010',period:'daily',data}});
  });
  await page.setViewportSize({width:320,height:844});
  await page.goto(url.href);
  await page.getByRole('button',{name:'历史行情练习'}).click();
  const code = page.getByLabel('练习代码');
  await code.fill('600010');
  await page.getByText('开始练习').click();
  await expect(page.getByText(/观察截至 2025-03-01/)).toBeVisible();
  const result = page.getByRole('region',{name:'均线排列能延续吗？'});
  await expect(page.getByText(/均线排列能延续吗|2025-03-07|反例/)).toHaveCount(0);
  await page.getByRole('button',{name:'更高',exact:true}).click();
  await expect(result).toContainText('2025-03-01 · 多头 · 收盘 > MA20 > MA60');
  await expect(result).toContainText('第 5 根 · 符合假设 / 第 20 根 · 反例');
  await expect(result).toContainText('首次变化 · 2025-03-07 · 多头 → 分化');
  await expect(page.getByText(/2025-03-21.*判断不符/)).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByText('保存本题').click();
  await code.fill('600011');
  await page.getByText('只看错题').click();
  await page.getByText('对照原答案').click();
  await expect(result).toContainText('首次变化 · 2025-03-07 · 多头 → 分化');
  await page.getByText('重练本题').click();
  await expect(page.getByText(/均线排列能延续吗|2025-03-07|反例/)).toHaveCount(0);
  await page.getByRole('button',{name:'更低',exact:true}).click();
  await expect(result).toContainText('第 5 根 · 符合假设 / 第 20 根 · 反例');
  await expect(page.getByText('练习本 · 1 · 错题 1')).toBeVisible();
  expect(calls).toBe(1);
});

test('historical exercise hides later dates and advances without fetching again', async ({page}) => {
  const url = new URL('/investment',origin);
  expect(url.hostname).toBe('127.0.0.1');
  let calls = 0;
  await page.route('**/stocks/*/history?*',route => {
    calls++;
    return route.fulfill({json:{stock_code:'000001',period:'daily',
      data:Array.from({length:180},(_,i)=>({date:new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10),
        open:8,high:10,low:7,close:i===79?9:10,volume:100}))}});
  });
  await page.setViewportSize({width:320,height:844});
  await page.goto(url.href);
  await page.getByRole('button',{name:'历史行情练习'}).click();
  await page.getByLabel('练习代码').fill('000001');
  await page.getByText('开始练习').click();
  await expect(page.getByText(/观察截至 2025-03-01/)).toBeVisible();
  await expect(page.getByText(/2025-03-21/)).toHaveCount(0);
  await page.getByRole('button',{name:'更低',exact:true}).click();
  await expect(page.getByText(/2025-03-21.*判断相符/)).toBeVisible();
  await page.getByText('保存本题').click();
  const summary = page.getByRole('table',{name:/第 20 根收盘方向/});
  await expect(summary.getByRole('row',{name:'分化 1/1 0/1'})).toBeVisible();
  await expect(summary.getByRole('button',{name:'空头'})).toBeDisabled();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByText('前进 60 根再练').click();
  await expect(page.getByText(/观察截至 2025-04-30/)).toBeVisible();
  await expect(page.getByText(/判断相符/)).toHaveCount(0);
  await expect(summary).toHaveCount(0);
  expect(calls).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByText('返回研究页').click();
  await expect(page.getByText('持仓概览')).toBeVisible();
  await page.reload();
  await page.getByRole('button',{name:'历史行情练习'}).click();
  await summary.getByRole('button',{name:'分化'}).click();
  await expect(summary.getByRole('button',{name:'分化'})).toHaveAttribute('aria-pressed','true');
  await page.getByText('重练本题').click();
  await expect(page.getByText(/观察截至 2025-03-01/)).toBeVisible();
  await expect(page.getByText(/2025-03-21/)).toHaveCount(0);
  await expect(summary).toHaveCount(0);
  await page.getByRole('button',{name:'更高',exact:true}).click();
  await expect(page.getByText('本题已收录')).toBeDisabled();
  await expect(page.getByText('练习本 · 1 · 错题 0')).toBeVisible();
  await expect(summary.getByRole('row',{name:'分化 1/1 0/1'})).toBeVisible();
  expect(calls).toBe(1);
});

test('public notice review opens verified source links from a selected stock', async ({page}) => {
  const url = new URL('/investment',origin);
  expect(url.hostname).toBe('127.0.0.1');
  await page.goto(url.href);
  await page.getByPlaceholder('六位 A 股代码').fill('000001');
  await page.getByRole('button',{name:'查看趋势'}).click();
  await page.getByText('复核近期公告').click();
  const link = page.locator('a[href^="https://data.eastmoney.com/notices/detail/000001/"]').first();
  await expect(link).toBeVisible({timeout:20000});
  await expect(link).toHaveAttribute('rel','noopener noreferrer');
  await page.getByPlaceholder('六位 A 股代码').fill('600519');
  await page.getByRole('button',{name:'查看趋势'}).click();
  await expect(link).toHaveCount(0);
});

test('review evidence separates excluded reports, duplicates and audit interruptions',async ({page})=>{
  const url = new URL('/investment',origin);
  expect(url.hostname).toBe('127.0.0.1');
  await page.setViewportSize({width:320,height:844});
  let interrupted = false;
  const day = '2025-06-06';
  await page.route('**/reviews/quality/recent', async route => {
    const versions = [23,22].map(id => ({id, verified:true, readable:id !== 22,
      generated_at:day + 'T17:00:00+08:00', backfilled:false}));
    await route.fulfill({json:{
      checked_at:new Date().toISOString(), start:day, status:'failed', services:{desk:true},
      intervals:interrupted ? {records:1,gaps:0,incomplete:true} : {records:5,gaps:1,incomplete:false,
        longest:{start:'2025-06-06T09:30:00+08:00',end:'2025-06-07T10:15:01+08:00',seconds:89101}},
      preview:interrupted ? {build:'different',browser:'snapshotFailed'} : {build:'current',browser:'passed'},
      tests:{web:true}, interrupted, invalid_ids:interrupted ? [] : [24],
      rows:interrupted ? [] : [{date:day, id:23, count:2, verified:true, readable:false, backfilled:false, versions}],
      exclusions:interrupted ? [] : [{id:24, date:'2025-06-07', reason:'outside', match:day}],
      trend:interrupted ? null : {scored:2, hits:1, baseline:1, mixed:2, flat:0, missing:0},
    }});
  });
  await page.route('**/history/*/markdown', async route => {
    const id = route.request().url().split('/').at(-2);
    await route.fulfill({json:{content:'## 示例正文 ' + id}});
  });
  await page.goto(url.href);
  const toggle = page.getByRole('button',{name:/近两周复盘/});
  await toggle.click();
  await expect(page.getByText(/交易日覆盖 1\/1/)).toBeVisible();
  await expect(page.getByText(/近两周评测记录 5 · 间隔超过 3 小时 1/)).toBeVisible();
  await expect(page.getByText(/最长间隔 24 小时 45 分钟.*2025-06-06 09:30:00 → 2025-06-07 10:15:01/)).toBeVisible();
  await expect(page.getByText(/部署版本与本机前端源码一致.*均已显示填报快照/)).toBeVisible();
  await expect(page.getByText(/四个指数点位.*2025-06-06/)).toBeVisible();
  await page.getByRole('button',{name:/#24.*已排除/}).click();
  await expect(page.getByText(/已排除，未计入/)).toBeVisible();
  await expect(page.getByText('示例正文 24')).toBeVisible();
  await page.getByRole('button',{name:/#22.*正文待查/}).click();
  await expect(page.getByText('示例正文 22')).toBeVisible();
  await expect(page.getByText(/已排除，未计入/)).toHaveCount(0);
  await toggle.click();
  interrupted = true;
  await toggle.click();
  await expect(page.getByText(/复盘核对中断/)).toBeVisible();
  await expect(page.getByText(/记录不足，无法计算间隔/)).toBeVisible();
  await expect(page.getByText(/部分记录无法核实/)).toBeVisible();
  await expect(page.getByText(/最长间隔/)).toHaveCount(0);
  await expect(page.getByText(/前端源码不一致.*快照读取或展示校验失败/)).toBeVisible();
  await expect(page.getByText(/均已显示填报快照/)).toHaveCount(0);
  await expect(page.getByText(/交易日覆盖|示例正文|五日方向相符/)).toHaveCount(0);
  await expect(page.getByText(/本机服务.*desk/)).toBeVisible();
});

test('report timing counts mixed versions once and identifies the selected publication',async ({page})=>{
  const url = new URL('/investment',origin);
  expect(url.hostname).toBe('127.0.0.1');
  await page.setViewportSize({width:320,height:844});
  const version = (id:number, date:string, backfilled=false) => ({
    id, generated_at:date + 'T17:05:22+08:00', backfilled, verified:true, readable:true,
  });
  const row = (date:string, versions:ReturnType<typeof version>[]) => ({
    date, count:versions.length, ...versions[0], versions,
  });
  await page.route('**/reviews/quality/recent', route=>route.fulfill({json:{
    checked_at:new Date().toISOString(), start:'2025-06-03', status:'failed', services:{desk:true},
    tests:{web:true}, invalid_ids:[], rows:[
      row('2025-06-06',[version(1,'2025-06-06'),version(5,'2025-06-07'),version(6,'2025-06-08',true)]),
      row('2025-06-05',[version(3,'2025-06-06')]),
      row('2025-06-04',[version(4,'2025-06-07',true)]),
      {date:'2025-06-03',id:null,count:0,versions:[],verified:false,readable:false,backfilled:false},
    ],
    trend:{scored:2,hits:1,baseline:1,mixed:2,flat:0,missing:0},
  }}));
  await page.route('**/history/*/markdown', route=>route.fulfill({json:{content:'## 示例正文'}}));
  await page.goto(url.href);
  await page.getByRole('button',{name:/近两周复盘/}).click();
  await expect(page.getByText(/交易日覆盖 3\/4/)).toBeVisible();
  await expect(page.getByText('有当日原报告 1 · 原报告均跨日 1 · 仅有补录 1')).toBeVisible();
  await page.getByRole('button',{name:/2025-06-06.*原报告 ×3/}).click();
  await expect(page.getByText(/当日原报告 · 交易日 2025-06-06.*上海.*2025-06-06/)).toBeVisible();
  await page.getByRole('button',{name:/#5 .*跨日原报告/}).click();
  await expect(page.getByText(/跨日原报告 · 交易日 2025-06-06.*上海.*2025-06-07/)).toBeVisible();
  await page.getByRole('button',{name:/#6 .*事后补录/}).click();
  await expect(page.getByText(/事后补录 · 交易日 2025-06-06.*上海.*2025-06-08/)).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('longer index replay separates years, missing history and inconsistent closes',async ({page})=>{
  const url = new URL('/investment',origin);
  expect(url.hostname).toBe('127.0.0.1');
  await page.setViewportSize({width:320,height:844});
  const counts = {hits:4, scored:6, baseline:5, bullish:3, bull_hits:3, bearish:3, bear_hits:1, mixed:1, flat:1};
  const day = '2025-06-06';
  let status = 'available';
  await page.route('**/reviews/quality/recent', async route => {
    const replay = status === 'available' ? {
      status, first:'2024-09-03', last:'2025-05-30', through:day, source:'fixture', checked:9,
      total:counts, years:[{...counts, year:'2025'}], phases:[{...counts,start:'2024-09-03'}],
    } : {status, dates:[day]};
    await route.fulfill({json:{
      checked_at:new Date().toISOString(), start:day, status:status === 'mismatch' ? 'failed' : 'review',
      tests:{web:true}, services:{desk:true}, invalid_ids:[], rows:[], index_replay:replay,
      trend:{scored:2,hits:1,baseline:1,mixed:2,flat:0,missing:0},
    }});
  });
  await page.goto(url.href);
  const toggle = page.getByRole('button',{name:/近两周复盘/});
  await toggle.click();
  const section = page.locator('details').filter({hasText:'分年检验均线规则'});
  await section.locator('summary').click();
  await expect(section.getByText(/方向相符 4\/6.*始终看涨 5\/6.*始终看跌 1\/6/)).toHaveCount(3);
  await expect(section.getByText('看涨后上涨 3/3 · 看跌后下跌 1/3')).toBeVisible();
  await expect(section.getByText('实际上涨中看涨 3/5 · 实际下跌中看跌 1/1')).toHaveCount(2);
  await expect(section.getByText('平衡准确率 80.0%',{exact:true})).toHaveCount(3);
  await expect(page.getByText(/五日方向相符 1\/2.*同样本始终看涨 1\/2.*同样本始终看跌 1\/2/)).toBeVisible();
  await expect(section.getByText(/每组内收益区间不重叠/)).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  for (const next of ['unavailable','mismatch']) {
    status = next;
    await toggle.click();
    await toggle.click();
    await expect(page.getByText(next === 'unavailable' ? /长区间行情未核实/ : /收盘价与近期评测不一致.*2025-06-06/)).toBeVisible();
    await expect(section).toHaveCount(0);
    await expect(page.getByText(/五日方向相符/)).toBeVisible();
  }
});

test('recent quality report loads each audited review',async ({page})=>{
  const url = new URL('/investment',origin);
  expect(url.hostname).toBe('127.0.0.1');
  await page.setViewportSize({width:320,height:844});
  await page.goto(url.href);
  await page.getByRole('button',{name:/近两周复盘/}).click();
  await expect(page.getByText(/交易日覆盖/)).toBeVisible();
  const buttons = page.getByRole('button',{name:/^20[0-9]{2}-.*(事后补录|原报告)/});
  const count = await buttons.count();
  expect(count).toBeGreaterThan(0);
  for (let i=0;i<count;i++){
    const button = buttons.nth(i);
    const day = (await button.innerText()).slice(0,10);
    await button.click();
    await expect(page.locator('.home-markdown-prose').first()).toContainText(day);
  }
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
