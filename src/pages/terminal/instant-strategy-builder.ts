import { TMarketOption } from './bot-config-xml';

export type TInstantCondition =
    | 'instant'
    | 'last_n_even'
    | 'last_n_odd'
    | 'last_n_gt'
    | 'last_n_gte'
    | 'last_n_lt'
    | 'last_n_lte'
    | 'last_n_eq'
    | 'last_n_neq'
    | 'bar_most'
    | 'bar_second'
    | 'bar_third'
    | 'bar_second_least'
    | 'bar_least'
    | 'pct_even'
    | 'pct_odd'
    | 'pct_gt'
    | 'pct_lt'
    | 'pct_eq'
    | 'dir_rise'
    | 'dir_fall';

export type TInstantRuleClause = {
    id: string;
    enabled?: boolean;
    condition: TInstantCondition;
    lookbackCount: number;
    thresholdDigit: number;
    pctOperator?: 'gte' | 'lte';
    pctValue?: number;
};

export const isLiveOnlyClause = (condition: TInstantCondition): boolean =>
    condition.startsWith('bar_') || condition.startsWith('pct_');

export const evaluateLiveClause = (
    allDigits: number[],
    clause: TInstantRuleClause
): { matched: boolean; digit: number | null; detail: string } => {
    if (clause.enabled === false) return { matched: true, digit: null, detail: 'disabled' };
    const n = Math.max(5, Math.min(1000, Math.floor(clause.lookbackCount || 15)));
    const slice = allDigits.slice(-n);
    if (slice.length === 0) return { matched: false, digit: null, detail: 'collecting ticks' };

    const total = slice.length;
    const counts = Array(10).fill(0);
    slice.forEach(d => {
        if (d >= 0 && d <= 9) counts[d] += 1;
    });
    const pcts = counts.map(c => (c / total) * 100);
    const lastDigit = slice[slice.length - 1];
    const op = clause.pctOperator === 'lte' ? 'lte' : 'gte';
    const targetPct = Number.isFinite(Number(clause.pctValue)) ? Number(clause.pctValue) : 10;
    const opOk = (v: number) => (op === 'lte' ? v <= targetPct : v >= targetPct);
    const opSym = op === 'lte' ? '≤' : '≥';

    if (clause.condition.startsWith('bar_')) {
        const sortedDesc = counts
            .map((cnt, digit) => ({ digit, cnt }))
            .sort((a, b) => (b.cnt !== a.cnt ? b.cnt - a.cnt : a.digit - b.digit));
        const rankIdxMap: Record<string, number> = {
            bar_most: 0,
            bar_second: 1,
            bar_third: 2,
            bar_second_least: 8,
            bar_least: 9,
        };
        const idx = rankIdxMap[clause.condition] ?? 0;
        const picked = sortedDesc[idx] || sortedDesc[0];
        const pickedPct = pcts[picked.digit];
        const pctPass = clause.pctValue !== undefined && clause.pctValue !== null ? opOk(pickedPct) : true;
        const matched = lastDigit === picked.digit && pctPass;
        return {
            matched,
            digit: picked.digit,
            detail: `#${picked.digit} (${pickedPct.toFixed(1)}%${clause.pctValue !== undefined ? ` ${opSym} ${targetPct}%` : ''})`,
        };
    }

    if (clause.condition === 'pct_even' || clause.condition === 'pct_odd') {
        const cnt = slice.filter(d => (clause.condition === 'pct_even' ? d % 2 === 0 : d % 2 !== 0)).length;
        const p = (cnt / total) * 100;
        return {
            matched: opOk(p),
            digit: null,
            detail: `${clause.condition === 'pct_even' ? 'EVEN' : 'ODD'} ${p.toFixed(1)}% ${opSym} ${targetPct}%`,
        };
    }

    if (clause.condition === 'pct_gt' || clause.condition === 'pct_lt' || clause.condition === 'pct_eq') {
        const thr = Math.max(0, Math.min(9, Math.floor(clause.thresholdDigit || 0)));
        const cnt = slice.filter(d =>
            clause.condition === 'pct_gt' ? d > thr : clause.condition === 'pct_lt' ? d < thr : d === thr
        ).length;
        const p = (cnt / total) * 100;
        const sym = clause.condition === 'pct_gt' ? '>' : clause.condition === 'pct_lt' ? '<' : '=';
        return {
            matched: opOk(p),
            digit: thr,
            detail: `${sym}${thr} is ${p.toFixed(1)}% ${opSym} ${targetPct}%`,
        };
    }

    return { matched: true, digit: null, detail: '' };
};

export type TInstantStrategyParams = {
    name?: string;
    market: TMarketOption;
    currency?: string;
    tradeTypeCategory: string;
    tradeType: string;
    contractType: string;
    prediction: string;
    stake: string;
    duration: string;
    durationUnit: string;
    martingale: string;
    takeProfit: string;
    stopLoss: string;
    conditions: TInstantRuleClause[];
    logicOp?: 'AND' | 'OR';
    burstRuns?: number; // e.g. 3 consecutive trades per entry signal
    reanalyzePauseSec?: number; // e.g. pause 10s after burst to re-analyze
};

const esc = (s: string) =>
    String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

let uidCounter = 1;
const uid = (prefix = 'b') => `${prefix}_${Date.now().toString(36)}_${(uidCounter++).toString(36)}`;

const digitFromEndBlock = (offsetFromEnd: number) => `
      <block type="lists_getIndex" id="${uid('gi')}">
        <mutation statement="false" at="true"></mutation>
        <field name="MODE">GET</field>
        <field name="WHERE">FROM_END</field>
        <value name="VALUE">
          <block type="lastDigitList" id="${uid('ldl')}"></block>
        </value>
        <value name="AT">
          <block type="math_number" id="${uid('num')}">
            <field name="NUM">${offsetFromEnd}</field>
          </block>
        </value>
      </block>
    `;

const singleDigitConditionXml = (
    offsetFromEnd: number,
    condition: TInstantCondition,
    thresholdDigit: number
): string => {
    const digit = digitFromEndBlock(offsetFromEnd);
    if (condition === 'last_n_even' || condition === 'last_n_odd') {
        const expected = condition === 'last_n_even' ? 0 : 1;
        return `
          <block type="logic_compare" id="${uid('cmp')}">
            <field name="OP">EQ</field>
            <value name="A">
              <block type="math_modulo" id="${uid('mod')}">
                <value name="DIVIDEND">${digit}</value>
                <value name="DIVISOR">
                  <shadow type="math_number" id="${uid('n2')}"><field name="NUM">2</field></shadow>
                </value>
              </block>
            </value>
            <value name="B">
              <block type="math_number" id="${uid('exp')}"><field name="NUM">${expected}</field></block>
            </value>
          </block>
        `;
    }
    const opMap: Record<string, string> = {
        last_n_gt: 'GT',
        last_n_gte: 'GTE',
        last_n_lt: 'LT',
        last_n_lte: 'LTE',
        last_n_eq: 'EQ',
        last_n_neq: 'NEQ',
    };
    const op = opMap[condition] || 'EQ';
    return `
      <block type="logic_compare" id="${uid('cmp')}">
        <field name="OP">${op}</field>
        <value name="A">${digit}</value>
        <value name="B">
          <block type="math_number" id="${uid('thr')}"><field name="NUM">${thresholdDigit}</field></block>
        </value>
      </block>
    `;
};

const chainLogic = (conditions: string[], op: 'AND' | 'OR' = 'AND'): string => {
    if (conditions.length === 0) return '';
    if (conditions.length === 1) return conditions[0];
    return conditions.reduce(
        (acc, next) => `
      <block type="logic_operation" id="${uid(op === 'OR' ? 'or' : 'and')}">
        <field name="OP">${op}</field>
        <value name="A">${acc}</value>
        <value name="B">${next}</value>
      </block>
    `
    );
};

const buildClauseXml = (clause: TInstantRuleClause): string => {
    if (clause.enabled === false || clause.condition === 'instant' || isLiveOnlyClause(clause.condition)) return '';
    if (clause.condition === 'dir_rise' || clause.condition === 'dir_fall') {
        const dir = clause.condition === 'dir_rise' ? 'rise' : 'fall';
        return `
          <block type="check_direction" id="${uid('dir')}">
            <field name="CHECK_DIRECTION">${dir}</field>
          </block>
        `;
    }
    const count = Math.max(1, Math.min(8, Math.floor(clause.lookbackCount || 1)));
    const list: string[] = [];
    for (let i = 1; i <= count; i++) {
        list.push(singleDigitConditionXml(i, clause.condition, clause.thresholdDigit));
    }
    return chainLogic(list, 'AND');
};

const describeClause = (clause: TInstantRuleClause): string => {
    const n = Math.max(1, Math.min(8, Math.floor(clause.lookbackCount || 1)));
    const d = clause.thresholdDigit;
    switch (clause.condition) {
        case 'last_n_even':
            return `last ${n} digit${n === 1 ? ' is' : 's are'} EVEN`;
        case 'last_n_odd':
            return `last ${n} digit${n === 1 ? ' is' : 's are'} ODD`;
        case 'last_n_gt':
            return `last ${n} digit${n === 1 ? ' is' : 's are'} > ${d}`;
        case 'last_n_gte':
            return `last ${n} digit${n === 1 ? ' is' : 's are'} ≥ ${d}`;
        case 'last_n_lt':
            return `last ${n} digit${n === 1 ? ' is' : 's are'} < ${d}`;
        case 'last_n_lte':
            return `last ${n} digit${n === 1 ? ' is' : 's are'} ≤ ${d}`;
        case 'last_n_eq':
            return `last ${n} digit${n === 1 ? ' equals' : 's equal'} ${d}`;
        case 'last_n_neq':
            return `last ${n} digit${n === 1 ? ' ≠' : 's are ≠'} ${d}`;
        case 'dir_rise':
            return 'market is RISING';
        case 'dir_fall':
            return 'market is FALLING';
        case 'bar_most':
            return `Most Appearing (Green) bar in last ${n} ticks${clause.pctValue !== undefined ? ` (${clause.pctOperator === 'lte' ? '≤' : '≥'} ${clause.pctValue}%)` : ''}`;
        case 'bar_second':
            return `2nd Highest (Blue) bar in last ${n} ticks${clause.pctValue !== undefined ? ` (${clause.pctOperator === 'lte' ? '≤' : '≥'} ${clause.pctValue}%)` : ''}`;
        case 'bar_third':
            return `3rd Most (Yellow) bar in last ${n} ticks${clause.pctValue !== undefined ? ` (${clause.pctOperator === 'lte' ? '≤' : '≥'} ${clause.pctValue}%)` : ''}`;
        case 'bar_second_least':
            return `2nd Least bar in last ${n} ticks${clause.pctValue !== undefined ? ` (${clause.pctOperator === 'lte' ? '≤' : '≥'} ${clause.pctValue}%)` : ''}`;
        case 'bar_least':
            return `Least (Red) bar in last ${n} ticks${clause.pctValue !== undefined ? ` (${clause.pctOperator === 'lte' ? '≤' : '≥'} ${clause.pctValue}%)` : ''}`;
        case 'pct_even':
            return `EVEN % in last ${n} ticks ${clause.pctOperator === 'lte' ? '≤' : '≥'} ${clause.pctValue ?? 60}%`;
        case 'pct_odd':
            return `ODD % in last ${n} ticks ${clause.pctOperator === 'lte' ? '≤' : '≥'} ${clause.pctValue ?? 60}%`;
        case 'pct_gt':
            return `Digits > ${d} in last ${n} ticks ${clause.pctOperator === 'lte' ? '≤' : '≥'} ${clause.pctValue ?? 60}%`;
        case 'pct_lt':
            return `Digits < ${d} in last ${n} ticks ${clause.pctOperator === 'lte' ? '≤' : '≥'} ${clause.pctValue ?? 60}%`;
        case 'pct_eq':
            return `Digit ${d} % in last ${n} ticks ${clause.pctOperator === 'lte' ? '≤' : '≥'} ${clause.pctValue ?? 10}%`;
        default:
            return 'every tick';
    }
};

export const describeInstantRule = (params: TInstantStrategyParams): string => {
    const needsPred = ['overunder', 'matchesdiffers'].includes(params.tradeType);
    const action = `${params.contractType}${needsPred && params.prediction !== '' ? ` ${params.prediction}` : ''}`;
    const clauses = (params.conditions || []).filter(c => c.enabled !== false && c.condition !== 'instant');
    const joiner = params.logicOp === 'OR' ? ' OR ' : ' AND ';
    const burst = Math.max(1, Math.floor(params.burstRuns || 1));
    const pause = Math.max(0, Math.floor(params.reanalyzePauseSec || 0));
    const burstSuffix =
        burst > 1
            ? ` · run ${burst}× consecutively${pause > 0 ? `, then pause ${pause}s to re-analyze` : ''}`
            : pause > 0 && clauses.length > 0
              ? ` · pause ${pause}s to re-analyze`
              : '';

    if (clauses.length === 0) {
        return `Trade ${action} every tick${burstSuffix}`;
    }
    return `If ${clauses.map(describeClause).join(joiner)} → Buy ${action}${burstSuffix}`;
};

export const generateInstantStrategyXml = (params: TInstantStrategyParams): string => {
    const stake = Number(params.stake) > 0 ? Number(params.stake) : 1;
    const duration = Math.max(1, Math.floor(Number(params.duration) || 1));
    const durationUnit = params.durationUnit || 't';
    const martingale = Number(params.martingale) > 1 ? Number(params.martingale) : 1;
    const takeProfit = Number(params.takeProfit) > 0 ? Number(params.takeProfit) : 1000000;
    const stopLoss = Number(params.stopLoss) > 0 ? Number(params.stopLoss) : 1000000;
    const needsPrediction = ['overunder', 'matchesdiffers'].includes(params.tradeType);
    const predictionVal = needsPrediction ? Math.max(0, Math.min(9, Math.floor(Number(params.prediction) || 0))) : 0;
    const burstRuns = Math.max(1, Math.min(20, Math.floor(params.burstRuns || 1)));
    const reanalyzePauseSec = Math.max(0, Math.min(300, Math.floor(params.reanalyzePauseSec || 0)));
    const currency = params.currency?.trim() || 'USD';
    const useBurst = burstRuns > 1;

    const varStake = uid('v_st');
    const varBase = uid('v_bs');
    const varMg = uid('v_mg');
    const varTp = uid('v_tp');
    const varSl = uid('v_sl');
    const varBurstRem = uid('v_br');
    const varBurstSize = uid('v_bz');

    const logicOp = params.logicOp === 'OR' ? 'OR' : 'AND';
    const clauseXmls = (params.conditions || []).map(buildClauseXml).filter(Boolean);
    const combinedCondXml = chainLogic(clauseXmls, logicOp);

    const makePurchase = () => `
      <block type="purchase" id="${uid('pur')}">
        <field name="PURCHASE_LIST">${esc(params.contractType)}</field>
      </block>
    `;

    let beforePurchaseStack = makePurchase();
    if (combinedCondXml && useBurst) {
        // When entry found: fire `burstRuns` consecutive trades, then require a fresh condition after pause.
        beforePurchaseStack = `
      <block type="controls_if" id="${uid('burst_if')}">
        <mutation elseif="1"></mutation>
        <value name="IF0">
          <block type="logic_compare" id="${uid('br_cmp')}">
            <field name="OP">GT</field>
            <value name="A"><block type="variables_get" id="${uid('br_g1')}"><field name="VAR" id="${varBurstRem}">Burst Remaining</field></block></value>
            <value name="B"><block type="math_number" id="${uid('br_z')}"><field name="NUM">0</field></block></value>
          </block>
        </value>
        <statement name="DO0">
          ${makePurchase()}
        </statement>
        <value name="IF1">${combinedCondXml}</value>
        <statement name="DO1">
          <block type="variables_set" id="${uid('br_set')}">
            <field name="VAR" id="${varBurstRem}">Burst Remaining</field>
            <value name="VALUE">
              <block type="variables_get" id="${uid('br_szg')}"><field name="VAR" id="${varBurstSize}">Burst Size</field></block>
            </value>
            <next>
              ${makePurchase()}
            </next>
          </block>
        </statement>
      </block>
    `;
    } else if (combinedCondXml) {
        beforePurchaseStack = `
      <block type="controls_if" id="${uid('if')}">
        <value name="IF0">${combinedCondXml}</value>
        <statement name="DO0">${makePurchase()}</statement>
      </block>
    `;
    }

    const burstInitXml = useBurst
        ? `
          <next>
            <block type="variables_set" id="${uid('s_bz')}">
              <field name="VAR" id="${varBurstSize}">Burst Size</field>
              <value name="VALUE"><block type="math_number" id="${uid('n_bz')}"><field name="NUM">${burstRuns}</field></block></value>
              <next>
                <block type="variables_set" id="${uid('s_br')}">
                  <field name="VAR" id="${varBurstRem}">Burst Remaining</field>
                  <value name="VALUE"><block type="math_number" id="${uid('n_br')}"><field name="NUM">0</field></block></value>
                </block>
              </next>
            </block>
          </next>`
        : '';

    const burstDecrementXml = useBurst
        ? `
          <block type="controls_if" id="${uid('dec_if')}">
            <value name="IF0">
              <block type="logic_compare" id="${uid('dec_cmp')}">
                <field name="OP">GT</field>
                <value name="A"><block type="variables_get" id="${uid('dec_g1')}"><field name="VAR" id="${varBurstRem}">Burst Remaining</field></block></value>
                <value name="B"><block type="math_number" id="${uid('dec_z')}"><field name="NUM">0</field></block></value>
              </block>
            </value>
            <statement name="DO0">
              <block type="variables_set" id="${uid('dec_set')}">
                <field name="VAR" id="${varBurstRem}">Burst Remaining</field>
                <value name="VALUE">
                  <block type="math_arithmetic" id="${uid('dec_sub')}">
                    <field name="OP">MINUS</field>
                    <value name="A"><block type="variables_get" id="${uid('dec_g2')}"><field name="VAR" id="${varBurstRem}">Burst Remaining</field></block></value>
                    <value name="B"><block type="math_number" id="${uid('dec_1')}"><field name="NUM">1</field></block></value>
                  </block>
                </value>
              </block>
            </statement>
            <next>`
        : '';

    const burstDecrementClose = useBurst ? `</next></block>` : '';

    const tradeAgainAction =
        useBurst && reanalyzePauseSec > 0
            ? `
              <block type="controls_if" id="${uid('pa_if')}">
                <mutation else="1"></mutation>
                <value name="IF0">
                  <block type="logic_compare" id="${uid('pa_cmp')}">
                    <field name="OP">EQ</field>
                    <value name="A"><block type="variables_get" id="${uid('pa_g')}"><field name="VAR" id="${varBurstRem}">Burst Remaining</field></block></value>
                    <value name="B"><block type="math_number" id="${uid('pa_z')}"><field name="NUM">0</field></block></value>
                  </block>
                </value>
                <statement name="DO0">
                  <block type="timeout" id="${uid('pa_to')}">
                    <value name="SECONDS"><block type="math_number" id="${uid('pa_s')}"><field name="NUM">${reanalyzePauseSec}</field></block></value>
                    <statement name="TIMEOUTSTACK">
                      <block type="trade_again" id="${uid('ta1')}"></block>
                    </statement>
                  </block>
                </statement>
                <statement name="ELSE">
                  <block type="trade_again" id="${uid('ta2')}"></block>
                </statement>
              </block>`
            : reanalyzePauseSec > 0
              ? `
              <block type="timeout" id="${uid('pa_single_to')}">
                <value name="SECONDS"><block type="math_number" id="${uid('pa_single_s')}"><field name="NUM">${reanalyzePauseSec}</field></block></value>
                <statement name="TIMEOUTSTACK">
                  <block type="trade_again" id="${uid('ta_single')}"></block>
                </statement>
              </block>`
              : `<block type="trade_again" id="${uid('ta')}"></block>`;

    const predictionXml = needsPrediction
        ? `
        <value name="PREDICTION">
          <shadow type="math_number_positive" id="${uid('prd')}">
            <field name="NUM">${predictionVal}</field>
          </shadow>
        </value>`
        : '';

    const burstVarsXml = useBurst
        ? `
    <variable type="" id="${varBurstRem}">Burst Remaining</variable>
    <variable type="" id="${varBurstSize}">Burst Size</variable>`
        : '';

    return `<xml xmlns="http://www.w3.org/1999/xhtml" collection="false" is_dbot="true">
  <variables>
    <variable type="" id="${varStake}">Stake</variable>
    <variable type="" id="${varBase}">Initial Stake</variable>
    <variable type="" id="${varMg}">Martingale</variable>
    <variable type="" id="${varTp}">Take Profit</variable>
    <variable type="" id="${varSl}">Stop Loss</variable>${burstVarsXml}
  </variables>
  <block type="trade_definition" id="${uid('td')}" x="0" y="0">
    <statement name="TRADE_OPTIONS">
      <block type="trade_definition_market" id="${uid('mkt')}" deletable="false" movable="false">
        <field name="MARKET_LIST">${esc(params.market.market)}</field>
        <field name="SUBMARKET_LIST">${esc(params.market.submarket)}</field>
        <field name="SYMBOL_LIST">${esc(params.market.symbol)}</field>
        <next>
          <block type="trade_definition_tradetype" id="${uid('tt')}" deletable="false" movable="false">
            <field name="TRADETYPECAT_LIST">${esc(params.tradeTypeCategory)}</field>
            <field name="TRADETYPE_LIST">${esc(params.tradeType)}</field>
            <next>
              <block type="trade_definition_contracttype" id="${uid('ct')}" deletable="false" movable="false">
                <field name="TYPE_LIST">${esc(params.contractType)}</field>
                <next>
                  <block type="trade_definition_candleinterval" id="${uid('ci')}" deletable="false" movable="false">
                    <field name="CANDLEINTERVAL_LIST">60</field>
                    <next>
                      <block type="trade_definition_restartbuysell" id="${uid('rbs')}" deletable="false" movable="false">
                        <field name="TIME_MACHINE_ENABLED">FALSE</field>
                        <next>
                          <block type="trade_definition_restartonerror" id="${uid('roe')}" deletable="false" movable="false">
                            <field name="RESTARTONERROR">TRUE</field>
                          </block>
                        </next>
                      </block>
                    </next>
                  </block>
                </next>
              </block>
            </next>
          </block>
        </next>
      </block>
    </statement>
    <statement name="INITIALIZATION">
      <block type="variables_set" id="${uid('s_bs')}">
        <field name="VAR" id="${varBase}">Initial Stake</field>
        <value name="VALUE" strategy_value="stake">
          <block type="math_number" id="${uid('n_bs')}"><field name="NUM">${stake}</field></block>
        </value>
        <next>
          <block type="variables_set" id="${uid('s_st')}">
            <field name="VAR" id="${varStake}">Stake</field>
            <value name="VALUE">
              <block type="variables_get" id="${uid('g_bs')}"><field name="VAR" id="${varBase}">Initial Stake</field></block>
            </value>
            <next>
              <block type="variables_set" id="${uid('s_mg')}">
                <field name="VAR" id="${varMg}">Martingale</field>
                <value name="VALUE" strategy_value="martingale">
                  <block type="math_number" id="${uid('n_mg')}"><field name="NUM">${martingale}</field></block>
                </value>
                <next>
                  <block type="variables_set" id="${uid('s_tp')}">
                    <field name="VAR" id="${varTp}">Take Profit</field>
                    <value name="VALUE" strategy_value="profit">
                      <block type="math_number" id="${uid('n_tp')}"><field name="NUM">${takeProfit}</field></block>
                    </value>
                    <next>
                      <block type="variables_set" id="${uid('s_sl')}">
                        <field name="VAR" id="${varSl}">Stop Loss</field>
                        <value name="VALUE" strategy_value="loss">
                          <block type="math_number" id="${uid('n_sl')}"><field name="NUM">${stopLoss}</field></block>
                        </value>${burstInitXml}
                      </block>
                    </next>
                  </block>
                </next>
              </block>
            </next>
          </block>
        </next>
      </block>
    </statement>
    <statement name="SUBMARKET">
      <block type="trade_definition_tradeoptions" id="${uid('to')}">
        <mutation has_first_barrier="false" has_second_barrier="false" has_prediction="${needsPrediction ? 'true' : 'false'}"></mutation>
        <field name="DURATIONTYPE_LIST">${esc(durationUnit)}</field>
        <field name="CURRENCY_LIST">${esc(currency)}</field>
        <value name="DURATION" strategy_value="duration">
          <shadow type="math_number_positive" id="${uid('dur')}">
            <field name="NUM">${duration}</field>
          </shadow>
        </value>
        <value name="AMOUNT">
          <shadow type="math_number_positive" id="${uid('amt_s')}"><field name="NUM">${stake}</field></shadow>
          <block type="variables_get" id="${uid('amt_g')}"><field name="VAR" id="${varStake}">Stake</field></block>
        </value>${predictionXml}
      </block>
    </statement>
  </block>
  <block type="before_purchase" id="${uid('bp')}" x="0" y="600">
    <statement name="BEFOREPURCHASE_STACK">
      ${beforePurchaseStack}
    </statement>
  </block>
  <block type="during_purchase" id="${uid('dp')}" x="680" y="0">
    <statement name="DURING_PURCHASE_STACK"></statement>
  </block>
  <block type="after_purchase" id="${uid('ap')}" x="680" y="200">
    <statement name="AFTERPURCHASE_STACK">
      <block type="controls_if" id="${uid('win_if')}">
        <mutation else="1"></mutation>
        <value name="IF0">
          <block type="contract_check_result" id="${uid('cr')}">
            <field name="CHECK_RESULT">win</field>
          </block>
        </value>
        <statement name="DO0">
          <block type="variables_set" id="${uid('rst')}">
            <field name="VAR" id="${varStake}">Stake</field>
            <value name="VALUE">
              <block type="variables_get" id="${uid('rst_g')}"><field name="VAR" id="${varBase}">Initial Stake</field></block>
            </value>
          </block>
        </statement>
        <statement name="ELSE">
          <block type="variables_set" id="${uid('mul')}">
            <field name="VAR" id="${varStake}">Stake</field>
            <value name="VALUE">
              <block type="math_arithmetic" id="${uid('ma')}">
                <field name="OP">MULTIPLY</field>
                <value name="A">
                  <block type="variables_get" id="${uid('mul_s')}"><field name="VAR" id="${varStake}">Stake</field></block>
                </value>
                <value name="B">
                  <block type="variables_get" id="${uid('mul_m')}"><field name="VAR" id="${varMg}">Martingale</field></block>
                </value>
              </block>
            </value>
          </block>
        </statement>
        <next>
          ${burstDecrementXml}
          <block type="controls_if" id="${uid('guard')}">
            <value name="IF0">
              <block type="logic_operation" id="${uid('or')}">
                <field name="OP">AND</field>
                <value name="A">
                  <block type="logic_compare" id="${uid('c_tp')}">
                    <field name="OP">LT</field>
                    <value name="A"><block type="total_profit" id="${uid('tp1')}"></block></value>
                    <value name="B"><block type="variables_get" id="${uid('tp2')}"><field name="VAR" id="${varTp}">Take Profit</field></block></value>
                  </block>
                </value>
                <value name="B">
                  <block type="logic_compare" id="${uid('c_sl')}">
                    <field name="OP">GT</field>
                    <value name="A"><block type="total_profit" id="${uid('sl1')}"></block></value>
                    <value name="B">
                      <block type="math_single" id="${uid('neg')}">
                        <field name="OP">NEG</field>
                        <value name="NUM"><block type="variables_get" id="${uid('sl2')}"><field name="VAR" id="${varSl}">Stop Loss</field></block></value>
                      </block>
                    </value>
                  </block>
                </value>
              </block>
            </value>
            <statement name="DO0">
              ${tradeAgainAction}
            </statement>
          </block>
          ${burstDecrementClose}
        </next>
      </block>
    </statement>
  </block>
</xml>`;
};
