import { api_base } from '@/external/bot-skeleton';

export type TMarketOption = {
    symbol: string;
    display_name: string;
    market: string;
    submarket: string;
};

export type TTradeTypeCatalogItem = {
    category: string;
    tradeType: string;
    label: string;
    contracts: { value: string; label: string }[];
    needsPrediction?: boolean;
    needsBarrier?: boolean;
};

export const TRADE_TYPE_CATALOG: TTradeTypeCatalogItem[] = [
    {
        category: 'digits',
        tradeType: 'evenodd',
        label: 'Digits · Even / Odd',
        contracts: [
            { value: 'DIGITEVEN', label: 'Even (DIGITEVEN)' },
            { value: 'DIGITODD', label: 'Odd (DIGITODD)' },
            { value: 'both', label: 'Both' },
        ],
    },
    {
        category: 'digits',
        tradeType: 'overunder',
        label: 'Digits · Over / Under',
        needsPrediction: true,
        contracts: [
            { value: 'DIGITOVER', label: 'Over (DIGITOVER)' },
            { value: 'DIGITUNDER', label: 'Under (DIGITUNDER)' },
            { value: 'both', label: 'Both' },
        ],
    },
    {
        category: 'digits',
        tradeType: 'matchesdiffers',
        label: 'Digits · Matches / Differs',
        needsPrediction: true,
        contracts: [
            { value: 'DIGITMATCH', label: 'Matches (DIGITMATCH)' },
            { value: 'DIGITDIFF', label: 'Differs (DIGITDIFF)' },
            { value: 'both', label: 'Both' },
        ],
    },
    {
        category: 'callput',
        tradeType: 'callput',
        label: 'Rise / Fall',
        contracts: [
            { value: 'CALL', label: 'Rise (CALL)' },
            { value: 'PUT', label: 'Fall (PUT)' },
            { value: 'both', label: 'Both' },
        ],
    },
    {
        category: 'callputequal',
        tradeType: 'callputequal',
        label: 'Rise / Fall Equals',
        contracts: [
            { value: 'CALLE', label: 'Rise Equals (CALLE)' },
            { value: 'PUTE', label: 'Fall Equals (PUTE)' },
            { value: 'both', label: 'Both' },
        ],
    },
    {
        category: 'callput',
        tradeType: 'highlow',
        label: 'Higher / Lower',
        needsBarrier: true,
        contracts: [
            { value: 'CALL', label: 'Higher (CALL)' },
            { value: 'PUT', label: 'Lower (PUT)' },
            { value: 'both', label: 'Both' },
        ],
    },
    {
        category: 'touchnotouch',
        tradeType: 'touchnotouch',
        label: 'Touch / No Touch',
        needsBarrier: true,
        contracts: [
            { value: 'ONETOUCH', label: 'Touch (ONETOUCH)' },
            { value: 'NOTOUCH', label: 'No Touch (NOTOUCH)' },
            { value: 'both', label: 'Both' },
        ],
    },
];

export type TBotConfigValues = {
    symbol: string;
    tradeTypeCategory: string;
    tradeType: string;
    contractType: string;
    stake: string;
    takeProfit: string;
    stopLoss: string;
    martingale: string;
    duration: string;
    durationUnit: string;
    prediction: string;
    barrier?: string;
};

export type TBotAnalysisSummary = {
    tradeTypeLabel: string;
    purchaseContracts: string[];
    indicators: string[];
    signals: string[];
    moneyManagement: string[];
    entryConditions: number;
    tickAnalysisBlocks: number;
    hasEarlySell: boolean;
    hasCooldownSleep: boolean;
    totalBlocks: number;
    summaryText: string;
};

export type TParsedBotConfig = {
    market: string;
    submarket: string;
    symbol: string;
    tradeTypeCategory: string;
    tradeType: string;
    contractType: string;
    stake: string;
    takeProfit: string;
    stopLoss: string;
    martingale: string;
    duration: string;
    durationUnit: string;
    prediction: string;
    barrier: string;
    secondBarrier: string;
    detected: {
        stake: boolean;
        takeProfit: boolean;
        stopLoss: boolean;
        martingale: boolean;
        duration: boolean;
        prediction: boolean;
        barrier: boolean;
    };
    variables: string[];
    analysis: TBotAnalysisSummary;
};

export const DEFAULT_VOLATILITY_MARKETS: TMarketOption[] = [
    { symbol: '1HZ10V', display_name: 'Volatility 10 (1s)', market: 'synthetic_index', submarket: 'random_index' },
    { symbol: '1HZ15V', display_name: 'Volatility 15 (1s)', market: 'synthetic_index', submarket: 'random_index' },
    { symbol: '1HZ25V', display_name: 'Volatility 25 (1s)', market: 'synthetic_index', submarket: 'random_index' },
    { symbol: '1HZ30V', display_name: 'Volatility 30 (1s)', market: 'synthetic_index', submarket: 'random_index' },
    { symbol: '1HZ50V', display_name: 'Volatility 50 (1s)', market: 'synthetic_index', submarket: 'random_index' },
    { symbol: '1HZ75V', display_name: 'Volatility 75 (1s)', market: 'synthetic_index', submarket: 'random_index' },
    { symbol: '1HZ90V', display_name: 'Volatility 90 (1s)', market: 'synthetic_index', submarket: 'random_index' },
    { symbol: '1HZ100V', display_name: 'Volatility 100 (1s)', market: 'synthetic_index', submarket: 'random_index' },
    { symbol: 'R_10', display_name: 'Volatility 10', market: 'synthetic_index', submarket: 'random_index' },
    { symbol: 'R_25', display_name: 'Volatility 25', market: 'synthetic_index', submarket: 'random_index' },
    { symbol: 'R_50', display_name: 'Volatility 50', market: 'synthetic_index', submarket: 'random_index' },
    { symbol: 'R_75', display_name: 'Volatility 75', market: 'synthetic_index', submarket: 'random_index' },
    { symbol: 'R_100', display_name: 'Volatility 100', market: 'synthetic_index', submarket: 'random_index' },
];

export const getAvailableMarkets = (): TMarketOption[] => {
    const raw = (api_base as { active_symbols?: Record<string, unknown>[] })?.active_symbols;
    if (!Array.isArray(raw) || raw.length === 0) return DEFAULT_VOLATILITY_MARKETS;

    const seen = new Set<string>();
    const options: TMarketOption[] = [];

    raw.forEach(item => {
        const symbol = String(item.underlying_symbol || item.symbol || '').trim();
        if (!symbol || seen.has(symbol)) return;
        const is_open = item.exchange_is_open === undefined ? true : Boolean(item.exchange_is_open);
        const is_suspended = Boolean(item.is_trading_suspended);
        if (!is_open || is_suspended) return;

        seen.add(symbol);
        options.push({
            symbol,
            display_name: String(item.display_name || symbol),
            market: String(item.market || 'synthetic_index'),
            submarket: String(item.submarket || 'random_index'),
        });
    });

    if (options.length === 0) return DEFAULT_VOLATILITY_MARKETS;

    return options.sort((a, b) => {
        const aVol = a.market === 'synthetic_index' && a.submarket === 'random_index' ? 0 : 1;
        const bVol = b.market === 'synthetic_index' && b.submarket === 'random_index' ? 0 : 1;
        if (aVol !== bVol) return aVol - bVol;
        return a.display_name.localeCompare(b.display_name);
    });
};

export const getVolatilityMarkets = (allMarkets: TMarketOption[]): TMarketOption[] => {
    const vols = allMarkets.filter(
        m =>
            m.submarket === 'random_index' &&
            (m.symbol.startsWith('R_') || m.symbol.startsWith('1HZ') || /volatility/i.test(m.display_name))
    );
    return vols.length > 0 ? vols : DEFAULT_VOLATILITY_MARKETS;
};

const getDirectChildField = (el: Element | null | undefined, name: string): Element | null => {
    if (!el) return null;
    return Array.from(el.children).find(c => c.tagName === 'field' && c.getAttribute('name') === name) || null;
};

const getDirectChildValue = (el: Element | null | undefined, name: string): Element | null => {
    if (!el) return null;
    return Array.from(el.children).find(c => c.tagName === 'value' && c.getAttribute('name') === name) || null;
};

const readNumericFromValue = (valueEl: Element | null): string => {
    if (!valueEl) return '';
    // Prefer an explicit <block type="math_number*">, otherwise fall back to <shadow>.
    const child =
        Array.from(valueEl.children).find(c => c.tagName === 'block') ||
        Array.from(valueEl.children).find(c => c.tagName === 'shadow');
    if (!child) return '';
    const type = child.getAttribute('type') || '';
    if (type === 'math_number' || type === 'math_number_positive') {
        return getDirectChildField(child, 'NUM')?.textContent?.trim() || '';
    }
    return '';
};

const setNumericInValue = (doc: Document, valueEl: Element, numStr: string) => {
    const cleaned = String(numStr).trim();
    if (!cleaned || !Number.isFinite(Number(cleaned))) return;

    const existingBlock = Array.from(valueEl.children).find(c => c.tagName === 'block');
    if (existingBlock) {
        const bType = existingBlock.getAttribute('type') || '';
        if (bType === 'math_number' || bType === 'math_number_positive') {
            let numField = getDirectChildField(existingBlock, 'NUM');
            if (!numField) {
                numField = doc.createElement('field');
                numField.setAttribute('name', 'NUM');
                existingBlock.appendChild(numField);
            }
            numField.textContent = cleaned;
            return;
        }
        // Replace prompt blocks with a literal math_number so the bot runs unattended without blocking popups.
        if (bType === 'text_prompt_ext') {
            valueEl.removeChild(existingBlock);
            const mathBlock = doc.createElement('block');
            mathBlock.setAttribute('type', 'math_number');
            const numField = doc.createElement('field');
            numField.setAttribute('name', 'NUM');
            numField.textContent = cleaned;
            mathBlock.appendChild(numField);
            valueEl.appendChild(mathBlock);
            return;
        }
        return;
    }

    const existingShadow = Array.from(valueEl.children).find(c => c.tagName === 'shadow');
    if (existingShadow) {
        const sType = existingShadow.getAttribute('type') || '';
        if (sType === 'math_number' || sType === 'math_number_positive') {
            let numField = getDirectChildField(existingShadow, 'NUM');
            if (!numField) {
                numField = doc.createElement('field');
                numField.setAttribute('name', 'NUM');
                existingShadow.appendChild(numField);
            }
            numField.textContent = cleaned;
            return;
        }
    }

    const mathBlock = doc.createElement('block');
    mathBlock.setAttribute('type', 'math_number');
    const numField = doc.createElement('field');
    numField.setAttribute('name', 'NUM');
    numField.textContent = cleaned;
    mathBlock.appendChild(numField);
    valueEl.appendChild(mathBlock);
};

const MATCHERS = {
    stake: /(initial\s*stake|base\s*stake|first\s*stake|^stake$|amount|initialstake|trade\s*amount)/i,
    takeProfit: /(take\s*profit|target\s*profit|expected\s*profit|profit\s*threshold|^tp$)/i,
    stopLoss: /(stop\s*loss|max\s*loss|loss\s*threshold|^sl$)/i,
    martingale: /(martingale|multiplier|martingale.*factor|martingale.*multiplier|martingale:multiplier|martingale:size)/i,
};

const findVarSetterValues = (doc: Document, regex: RegExp, strategyTag?: string): Element[] => {
    const matched: Element[] = [];
    const seen = new Set<Element>();

    if (strategyTag) {
        Array.from(doc.getElementsByTagName('value')).forEach(val => {
            if (val.getAttribute('strategy_value') === strategyTag && !seen.has(val)) {
                seen.add(val);
                matched.push(val);
            }
        });
    }

    Array.from(doc.getElementsByTagName('block')).forEach(block => {
        if (block.getAttribute('type') !== 'variables_set') return;
        const varField = getDirectChildField(block, 'VAR');
        const varName = varField?.textContent?.trim() || '';
        if (!varName || !regex.test(varName)) return;
        const val = getDirectChildValue(block, 'VALUE');
        if (val && !seen.has(val)) {
            seen.add(val);
            matched.push(val);
        }
    });

    return matched;
};

const TRADE_TYPE_LABELS: Record<string, string> = {
    callput: 'Rise / Fall',
    risefall: 'Rise / Fall',
    highlow: 'Higher / Lower',
    touchnotouch: 'Touch / No Touch',
    endsinout: 'Ends In / Out',
    staysinout: 'Stays In / Goes Out',
    asian: 'Asians',
    highlowticks: 'High / Low Ticks',
    evenodd: 'Digits · Even / Odd',
    overunder: 'Digits · Over / Under',
    matchesdiffers: 'Digits · Matches / Differs',
    digits: 'Digits',
    multiplier: 'Multipliers',
    accumulator: 'Accumulators',
    reset: 'Reset Call / Put',
    runhighlow: 'Only Ups / Only Downs',
    tickhighlow: 'High / Low Ticks',
};

const INDICATOR_BLOCK_MAP: Record<string, string> = {
    sma_statement: 'SMA',
    smaa_statement: 'SMA Array',
    ema_statement: 'EMA',
    emaa_statement: 'EMA Array',
    rsi_statement: 'RSI',
    rsia_statement: 'RSI Array',
    macda_statement: 'MACD',
    bb_statement: 'Bollinger Bands',
    bba_statement: 'Bollinger Bands Array',
};

const SIGNAL_BLOCK_MAP: Record<string, string> = {
    last_digit: 'Last Digit',
    lastDigitList: 'Last Digits List',
    check_direction: 'Tick Direction',
    ticks: 'Ticks List',
    tick: 'Current Tick',
    ohlc: 'Candles (OHLC)',
    ohlc_values: 'Candle Values',
    get_ohlc: 'Get Candles',
    readOhlc: 'Read Candle',
    stat: 'Accumulator Stat',
    stat_list: 'Accumulator Stat List',
};

const formatTradeTypeLabel = (category: string, tradeType: string, contractType: string): string => {
    const base = TRADE_TYPE_LABELS[tradeType] || TRADE_TYPE_LABELS[category] || tradeType || category || 'Custom';
    if (contractType && contractType.toLowerCase() !== 'both') {
        return `${base} (${contractType.toUpperCase()})`;
    }
    return base;
};

const countDescendantBlocksByType = (root: Element | null, typeName: string): number => {
    if (!root) return 0;
    return Array.from(root.getElementsByTagName('block')).filter(b => b.getAttribute('type') === typeName).length;
};

const buildBotAnalysis = (
    doc: Document,
    allBlocks: Element[],
    variables: string[],
    tradeTypeCategory: string,
    tradeType: string,
    contractType: string,
    prediction: string,
    detected: TParsedBotConfig['detected']
): TBotAnalysisSummary => {
    const typeSet = new Set(allBlocks.map(b => b.getAttribute('type') || ''));

    const indicators = Object.entries(INDICATOR_BLOCK_MAP)
        .filter(([k]) => typeSet.has(k))
        .map(([, label]) => label);

    const signals = Object.entries(SIGNAL_BLOCK_MAP)
        .filter(([k]) => typeSet.has(k))
        .map(([, label]) => label);

    const purchaseContracts = Array.from(
        new Set(
            allBlocks
                .filter(b => b.getAttribute('type') === 'purchase')
                .map(b => getDirectChildField(b, 'PURCHASE_LIST')?.textContent?.trim() || '')
                .filter(Boolean)
        )
    );

    const beforePurchaseBlock = allBlocks.find(b => b.getAttribute('type') === 'before_purchase') || null;
    const duringPurchaseBlock = allBlocks.find(b => b.getAttribute('type') === 'during_purchase') || null;
    const tickAnalysisBlocks = allBlocks.filter(b => b.getAttribute('type') === 'tick_analysis').length;
    const entryConditions = countDescendantBlocksByType(beforePurchaseBlock, 'controls_if');
    const hasEarlySell =
        countDescendantBlocksByType(duringPurchaseBlock, 'sell_at_market') > 0 || typeSet.has('sell_at_market');
    const hasCooldownSleep = typeSet.has('timeout');

    const varText = variables.join(' ');
    const moneyManagement: string[] = [];
    if (detected.martingale || /martingale/i.test(varText)) moneyManagement.push('Martingale');
    if (/dalembert|d'alembert/i.test(varText)) moneyManagement.push("D'Alembert");
    if (/oscar/i.test(varText)) moneyManagement.push("Oscar's Grind");
    if (/reverse.*martingale/i.test(varText)) moneyManagement.push('Reverse Martingale');
    if (detected.takeProfit) moneyManagement.push('Take Profit');
    if (detected.stopLoss) moneyManagement.push('Stop Loss');
    if (hasCooldownSleep) moneyManagement.push('Built-in Timeout');

    const tradeTypeLabel = formatTradeTypeLabel(tradeTypeCategory, tradeType, contractType);
    const parts: string[] = [`Trades ${tradeTypeLabel}`];
    if (purchaseContracts.length > 0) parts.push(`buying ${purchaseContracts.join(' / ')}`);
    if (prediction !== '') parts.push(`with prediction ${prediction}`);
    if (indicators.length > 0) parts.push(`using ${indicators.join(', ')}`);
    if (signals.length > 0) parts.push(`watching ${signals.slice(0, 3).join(', ')}`);
    if (entryConditions > 0) parts.push(`(${entryConditions} entry rule${entryConditions === 1 ? '' : 's'})`);
    if (moneyManagement.length > 0) parts.push(`· Risk: ${moneyManagement.join(', ')}`);

    return {
        tradeTypeLabel,
        purchaseContracts,
        indicators,
        signals,
        moneyManagement,
        entryConditions,
        tickAnalysisBlocks,
        hasEarlySell,
        hasCooldownSleep,
        totalBlocks: allBlocks.length,
        summaryText: parts.join(' '),
    };
};

const TRADE_TYPE_ALIASES: Record<string, string> = {
    evenodd: 'evenodd',
    even_odd: 'evenodd',
    digits_evenodd: 'evenodd',
    overunder: 'overunder',
    over_under: 'overunder',
    digits_overunder: 'overunder',
    matchesdiffers: 'matchesdiffers',
    matchdiff: 'matchesdiffers',
    match_diff: 'matchesdiffers',
    matches_differs: 'matchesdiffers',
    callput: 'callput',
    risefall: 'callput',
    rise_fall: 'callput',
    callputequal: 'callputequal',
    risefallequal: 'callputequal',
    highlow: 'highlow',
    higherlower: 'highlow',
    higher_lower: 'highlow',
    touchnotouch: 'touchnotouch',
    touch_notouch: 'touchnotouch',
};

const inferTradeTypeFromXml = (
    rawCategory: string,
    rawTradeType: string,
    rawContractType: string,
    purchaseContracts: string[],
    hasPredictionBlock: boolean,
    hasBarrierBlock: boolean
): { tradeTypeCategory: string; tradeType: string; contractType: string } => {
    const normTT = rawTradeType.toLowerCase().replace(/[^a-z0-9_]/g, '');
    const normCat = rawCategory.toLowerCase().replace(/[^a-z0-9_]/g, '');
    const contractsUpper = [rawContractType, ...purchaseContracts].map(c => c.toUpperCase()).filter(Boolean);

    let inferred = TRADE_TYPE_ALIASES[normTT] || '';

    // Inspect contract / purchase types if TRADETYPE_LIST is generic/missing/unknown
    if (!inferred) {
        if (contractsUpper.some(c => c === 'DIGITOVER' || c === 'DIGITUNDER')) {
            inferred = 'overunder';
        } else if (contractsUpper.some(c => c === 'DIGITMATCH' || c === 'DIGITDIFF')) {
            inferred = 'matchesdiffers';
        } else if (contractsUpper.some(c => c === 'DIGITEVEN' || c === 'DIGITODD')) {
            inferred = 'evenodd';
        } else if (contractsUpper.some(c => c === 'CALLE' || c === 'PUTE')) {
            inferred = 'callputequal';
        } else if (contractsUpper.some(c => c === 'ONETOUCH' || c === 'NOTOUCH')) {
            inferred = 'touchnotouch';
        } else if (contractsUpper.some(c => c === 'CALL' || c === 'PUT')) {
            inferred = hasBarrierBlock ? 'highlow' : 'callput';
        } else if (normCat === 'digits' && hasPredictionBlock) {
            inferred = 'overunder';
        } else if (normCat === 'digits') {
            inferred = 'evenodd';
        } else if (normCat === 'callput') {
            inferred = hasBarrierBlock ? 'highlow' : 'callput';
        } else if (normCat === 'touchnotouch') {
            inferred = 'touchnotouch';
        } else if (normCat === 'callputequal') {
            inferred = 'callputequal';
        }
    }

    const catalogItem = TRADE_TYPE_CATALOG.find(item => item.tradeType === inferred);
    const resolvedTradeType = catalogItem?.tradeType || rawTradeType || 'evenodd';
    const resolvedCategory = catalogItem?.category || rawCategory || 'digits';

    // Resolve contractType cleanly against catalog options
    const normContract = rawContractType.trim();
    const upperContract = normContract.toUpperCase();
    let resolvedContract = normContract;
    if (catalogItem) {
        const match = catalogItem.contracts.find(
            c => c.value.toUpperCase() === upperContract || c.value.toLowerCase() === normContract.toLowerCase()
        );
        if (match) {
            resolvedContract = match.value;
        } else {
            const fromPurchase = purchaseContracts.find(p =>
                catalogItem.contracts.some(c => c.value.toUpperCase() === p.toUpperCase())
            );
            resolvedContract = fromPurchase ? fromPurchase.toUpperCase() : catalogItem.contracts[0].value;
        }
    }

    return {
        tradeTypeCategory: resolvedCategory,
        tradeType: resolvedTradeType,
        contractType: resolvedContract || 'both',
    };
};

export const parseBotConfig = (xmlString: string): TParsedBotConfig => {
    const fallback: TParsedBotConfig = {
        market: 'synthetic_index',
        submarket: 'random_index',
        symbol: 'R_100',
        tradeTypeCategory: '',
        tradeType: '',
        contractType: '',
        stake: '',
        takeProfit: '',
        stopLoss: '',
        martingale: '',
        duration: '',
        durationUnit: 't',
        prediction: '',
        barrier: '',
        secondBarrier: '',
        detected: {
            stake: false,
            takeProfit: false,
            stopLoss: false,
            martingale: false,
            duration: false,
            prediction: false,
            barrier: false,
        },
        variables: [],
        analysis: {
            tradeTypeLabel: 'Custom',
            purchaseContracts: [],
            indicators: [],
            signals: [],
            moneyManagement: [],
            entryConditions: 0,
            tickAnalysisBlocks: 0,
            hasEarlySell: false,
            hasCooldownSleep: false,
            totalBlocks: 0,
            summaryText: 'No analysis details found.',
        },
    };

    try {
        const doc = new DOMParser().parseFromString(xmlString, 'text/xml');
        if (doc.getElementsByTagName('parsererror').length > 0) return fallback;

        const allBlocks = Array.from(doc.getElementsByTagName('block'));
        const marketBlock = allBlocks.find(b => b.getAttribute('type') === 'trade_definition_market');
        const tradeTypeBlock = allBlocks.find(b => b.getAttribute('type') === 'trade_definition_tradetype');
        const contractTypeBlock = allBlocks.find(b => b.getAttribute('type') === 'trade_definition_contracttype');
        const optionsBlock = allBlocks.find(b =>
            ['trade_definition_tradeoptions', 'trade_definition_multiplier', 'trade_definition_accumulator'].includes(
                b.getAttribute('type') || ''
            )
        );

        const market = getDirectChildField(marketBlock, 'MARKET_LIST')?.textContent?.trim() || 'synthetic_index';
        const submarket = getDirectChildField(marketBlock, 'SUBMARKET_LIST')?.textContent?.trim() || 'random_index';
        const symbol = getDirectChildField(marketBlock, 'SYMBOL_LIST')?.textContent?.trim() || 'R_100';
        const rawTradeTypeCategory = getDirectChildField(tradeTypeBlock, 'TRADETYPECAT_LIST')?.textContent?.trim() || '';
        const rawTradeType = getDirectChildField(tradeTypeBlock, 'TRADETYPE_LIST')?.textContent?.trim() || '';
        const rawContractType = getDirectChildField(contractTypeBlock, 'TYPE_LIST')?.textContent?.trim() || '';

        const durationVal = getDirectChildValue(optionsBlock, 'DURATION');
        const duration = readNumericFromValue(durationVal);
        const durationUnit = getDirectChildField(optionsBlock, 'DURATIONTYPE_LIST')?.textContent?.trim() || 't';

        const predictionVal = getDirectChildValue(optionsBlock, 'PREDICTION');
        const prediction = readNumericFromValue(predictionVal);
        const barrierVal = getDirectChildValue(optionsBlock, 'BARRIEROFFSET');
        const barrier = readNumericFromValue(barrierVal);
        const secondBarrierVal = getDirectChildValue(optionsBlock, 'SECONDBARRIEROFFSET');
        const secondBarrier = readNumericFromValue(secondBarrierVal);

        const purchaseContracts = Array.from(
            new Set(
                allBlocks
                    .filter(b => b.getAttribute('type') === 'purchase')
                    .map(b => getDirectChildField(b, 'PURCHASE_LIST')?.textContent?.trim() || '')
                    .filter(Boolean)
            )
        );

        const inferred = inferTradeTypeFromXml(
            rawTradeTypeCategory,
            rawTradeType,
            rawContractType,
            purchaseContracts,
            Boolean(predictionVal),
            Boolean(barrierVal)
        );
        const { tradeTypeCategory, tradeType, contractType } = inferred;

        const amountVal = getDirectChildValue(optionsBlock, 'AMOUNT');
        const stakeSetters = findVarSetterValues(doc, MATCHERS.stake, 'stake');
        const tpSetters = findVarSetterValues(doc, MATCHERS.takeProfit, 'profit');
        const slSetters = findVarSetterValues(doc, MATCHERS.stopLoss, 'loss');
        const mgSetters = findVarSetterValues(doc, MATCHERS.martingale, 'martingale');

        const readFirst = (els: Element[]) => {
            for (const el of els) {
                const v = readNumericFromValue(el);
                if (v) return v;
            }
            return '';
        };

        const stake = readFirst(stakeSetters) || readNumericFromValue(amountVal);
        const takeProfit = readFirst(tpSetters);
        const stopLoss = readFirst(slSetters);
        const martingale = readFirst(mgSetters);

        const variables = Array.from(doc.getElementsByTagName('variable'))
            .map(v => v.textContent?.trim() || '')
            .filter(Boolean);

        const detected: TParsedBotConfig['detected'] = {
            stake: Boolean(stakeSetters.length > 0 || readNumericFromValue(amountVal)),
            takeProfit: tpSetters.length > 0,
            stopLoss: slSetters.length > 0,
            martingale: mgSetters.length > 0,
            duration: Boolean(durationVal),
            prediction: Boolean(predictionVal),
            barrier: Boolean(barrierVal),
        };

        const analysis = buildBotAnalysis(
            doc,
            allBlocks,
            variables,
            tradeTypeCategory,
            tradeType,
            contractType,
            prediction,
            detected
        );

        return {
            market,
            submarket,
            symbol,
            tradeTypeCategory,
            tradeType,
            contractType,
            stake,
            takeProfit,
            stopLoss,
            martingale,
            duration,
            durationUnit,
            prediction,
            barrier,
            secondBarrier,
            detected,
            variables,
            analysis,
        };
    } catch {
        return fallback;
    }
};

export const isPositiveStake = (value: unknown): boolean => {
    if (typeof value === 'number') return Number.isFinite(value) && value > 0;
    if (typeof value !== 'string') return false;
    const stake = value.trim();
    return stake !== '' && Number.isFinite(Number(stake)) && Number(stake) > 0;
};

export const applyBotConfigToXml = (
    xmlString: string,
    values: Partial<TBotConfigValues>,
    marketOption?: TMarketOption
): string => {
    try {
        const doc = new DOMParser().parseFromString(xmlString, 'text/xml');
        if (doc.getElementsByTagName('parsererror').length > 0) return xmlString;

        const allBlocks = Array.from(doc.getElementsByTagName('block'));

        if (marketOption) {
            const marketBlock = allBlocks.find(b => b.getAttribute('type') === 'trade_definition_market');
            if (marketBlock) {
                const setField = (name: string, val: string) => {
                    let f = getDirectChildField(marketBlock, name);
                    if (!f) {
                        f = doc.createElement('field');
                        f.setAttribute('name', name);
                        marketBlock.insertBefore(f, marketBlock.firstChild);
                    }
                    f.textContent = val;
                };
                setField('MARKET_LIST', marketOption.market);
                setField('SUBMARKET_LIST', marketOption.submarket);
                setField('SYMBOL_LIST', marketOption.symbol);
            }
        }

        const optionsBlock = allBlocks.find(b =>
            ['trade_definition_tradeoptions', 'trade_definition_multiplier', 'trade_definition_accumulator'].includes(
                b.getAttribute('type') || ''
            )
        );

        if (optionsBlock) {
            if (values.duration && Number.isFinite(Number(values.duration))) {
                const durVal = getDirectChildValue(optionsBlock, 'DURATION');
                if (durVal) setNumericInValue(doc, durVal, values.duration);
            }
            if (values.durationUnit) {
                const unitField = getDirectChildField(optionsBlock, 'DURATIONTYPE_LIST');
                if (unitField) unitField.textContent = values.durationUnit;
            }
            if (isPositiveStake(values.stake)) {
                const amtVal = getDirectChildValue(optionsBlock, 'AMOUNT');
                if (amtVal) {
                    const existing = Array.from(amtVal.children).find(c => c.tagName === 'block');
                    const isDirectNumber =
                        !existing || ['math_number', 'math_number_positive'].includes(existing.getAttribute('type') || '');
                    if (isDirectNumber) {
                        setNumericInValue(doc, amtVal, values.stake);
                    }
                }
            }
            const ttCatalog = TRADE_TYPE_CATALOG.find(t => t.tradeType === values.tradeType);
            const allowPrediction = Boolean(ttCatalog?.needsPrediction);
            if (
                allowPrediction &&
                values.prediction !== undefined &&
                values.prediction !== '' &&
                Number.isFinite(Number(values.prediction))
            ) {
                const predVal = getDirectChildValue(optionsBlock, 'PREDICTION');
                if (predVal) {
                    setNumericInValue(doc, predVal, values.prediction);
                } else {
                    const mutation = Array.from(optionsBlock.children).find(c => c.tagName === 'mutation');
                    if (mutation) mutation.setAttribute('has_prediction', 'true');
                    const newVal = doc.createElement('value');
                    newVal.setAttribute('name', 'PREDICTION');
                    const shadow = doc.createElement('shadow');
                    shadow.setAttribute('type', 'math_number_positive');
                    const num = doc.createElement('field');
                    num.setAttribute('name', 'NUM');
                    num.textContent = String(values.prediction).trim();
                    shadow.appendChild(num);
                    newVal.appendChild(shadow);
                    optionsBlock.appendChild(newVal);
                }
            }
            if (ttCatalog?.needsBarrier && values.barrier !== undefined && values.barrier !== '' && Number.isFinite(Number(values.barrier))) {
                const bVal = getDirectChildValue(optionsBlock, 'BARRIEROFFSET');
                if (bVal) setNumericInValue(doc, bVal, values.barrier);
            }
        }

        if (values.tradeTypeCategory || values.tradeType) {
            const ttBlock = allBlocks.find(b => b.getAttribute('type') === 'trade_definition_tradetype');
            if (ttBlock) {
                if (values.tradeTypeCategory) {
                    let catField = getDirectChildField(ttBlock, 'TRADETYPECAT_LIST');
                    if (!catField) {
                        catField = doc.createElement('field');
                        catField.setAttribute('name', 'TRADETYPECAT_LIST');
                        ttBlock.appendChild(catField);
                    }
                    catField.textContent = values.tradeTypeCategory;
                }
                if (values.tradeType) {
                    let ttField = getDirectChildField(ttBlock, 'TRADETYPE_LIST');
                    if (!ttField) {
                        ttField = doc.createElement('field');
                        ttField.setAttribute('name', 'TRADETYPE_LIST');
                        ttBlock.appendChild(ttField);
                    }
                    ttField.textContent = values.tradeType;
                }
            }
        }

        if (values.contractType) {
            const ctBlock = allBlocks.find(b => b.getAttribute('type') === 'trade_definition_contracttype');
            if (ctBlock) {
                let typeField = getDirectChildField(ctBlock, 'TYPE_LIST');
                if (!typeField) {
                    typeField = doc.createElement('field');
                    typeField.setAttribute('name', 'TYPE_LIST');
                    ctBlock.appendChild(typeField);
                }
                typeField.textContent = values.contractType;
            }
            if (values.contractType !== 'both') {
                const purchaseBlocks = allBlocks.filter(b => b.getAttribute('type') === 'purchase');
                purchaseBlocks.forEach(pb => {
                    let pField = getDirectChildField(pb, 'PURCHASE_LIST');
                    if (!pField) {
                        pField = doc.createElement('field');
                        pField.setAttribute('name', 'PURCHASE_LIST');
                        pb.appendChild(pField);
                    }
                    pField.textContent = values.contractType;
                });
            }
        }

        if (isPositiveStake(values.stake)) {
            findVarSetterValues(doc, MATCHERS.stake, 'stake').forEach(el => setNumericInValue(doc, el, values.stake!));
        }
        if (values.takeProfit && Number.isFinite(Number(values.takeProfit))) {
            findVarSetterValues(doc, MATCHERS.takeProfit, 'profit').forEach(el =>
                setNumericInValue(doc, el, values.takeProfit!)
            );
        }
        if (values.stopLoss && Number.isFinite(Number(values.stopLoss))) {
            findVarSetterValues(doc, MATCHERS.stopLoss, 'loss').forEach(el =>
                setNumericInValue(doc, el, values.stopLoss!)
            );
        }
        if (values.martingale && Number.isFinite(Number(values.martingale))) {
            findVarSetterValues(doc, MATCHERS.martingale, 'martingale').forEach(el =>
                setNumericInValue(doc, el, values.martingale!)
            );
        }

        return new XMLSerializer().serializeToString(doc);
    } catch {
        return xmlString;
    }
};

export const downloadXmlFile = (xmlString: string, baseName: string) => {
    const safeName = (baseName || 'strategy').replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/\.xml$/i, '');
    const blob = new Blob([xmlString], { type: 'application/xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${safeName}.xml`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
};
