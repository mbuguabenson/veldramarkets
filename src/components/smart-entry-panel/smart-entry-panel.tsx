import React from 'react';
import classNames from 'classnames';
import {
    RANK_LABELS,
    TDigitRank,
    TSmartEntryConfig,
    TSmartEntryEvaluation,
    TSmartEntryMode,
    TTradeContext,
} from '@/utils/smart-entry-engine';
import { localize } from '@deriv-com/translations';
import './smart-entry-panel.scss';

type TSmartEntryPanelProps = {
    value: TSmartEntryConfig;
    onChange: (next: TSmartEntryConfig) => void;
    evaluation?: TSmartEntryEvaluation | null;
    syncedTrade?: TTradeContext;
    onSyncTradePatch?: (patch: { contractType?: string; prediction?: string }) => void;
    title?: string;
    compact?: boolean;
};

const MODE_OPTIONS: { value: TSmartEntryMode; label: string }[] = [
    { value: 'off', label: 'Off (Immediate entry)' },
    { value: 'bar_rank', label: 'Bars Rank + % (Last N digits)' },
    { value: 'differ_auto', label: 'Differs Entry 1 (Auto 2nd least < % & falling)' },
    { value: 'differ_wait_rank', label: 'Differs Entry 2 (Wait for ranked digit → differ)' },
    { value: 'over_under_smart', label: 'Over / Under Smart (Top digit + excl filter)' },
    { value: 'even_odd_smart', label: 'Even / Odd Smart (Last 15 + reversal / E-O)' },
    { value: 'rise_fall_smart', label: 'Rise / Fall Smart (Momentum streak + reversal guard)' },
];

const RANK_KEYS: TDigitRank[] = ['most', 'second', 'third', 'second_least', 'least'];

const SmartEntryPanel = ({
    value,
    onChange,
    evaluation,
    syncedTrade,
    onSyncTradePatch,
    title,
    compact,
}: TSmartEntryPanelProps) => {
    const patch = (partial: Partial<TSmartEntryConfig>) => {
        onChange({ ...value, ...partial });
        if (onSyncTradePatch) {
            const tradePatch: { contractType?: string; prediction?: string } = {};
            if (partial.ouDirection === 'OVER') tradePatch.contractType = 'DIGITOVER';
            if (partial.ouDirection === 'UNDER') tradePatch.contractType = 'DIGITUNDER';
            if (partial.eoTarget === 'EVEN') tradePatch.contractType = 'DIGITEVEN';
            if (partial.eoTarget === 'ODD') tradePatch.contractType = 'DIGITODD';
            if (partial.rfDirection === 'CALL') tradePatch.contractType = 'CALL';
            if (partial.rfDirection === 'PUT') tradePatch.contractType = 'PUT';
            if (typeof partial.ouPrediction === 'number') tradePatch.prediction = String(partial.ouPrediction);
            if (tradePatch.contractType || tradePatch.prediction !== undefined) {
                onSyncTradePatch(tradePatch);
            }
        }
    };

    const syncedLabel = React.useMemo(() => {
        if (!syncedTrade) return '';
        const ct = (syncedTrade.contractType || '').toUpperCase();
        const needsPred = ['overunder', 'matchesdiffers'].includes((syncedTrade.tradeType || '').toLowerCase()) ||
            ['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF'].includes(ct);
        const parts: string[] = [];
        if (syncedTrade.symbol) parts.push(syncedTrade.symbol);
        if (ct && ct !== 'BOTH') parts.push(ct);
        else if (syncedTrade.tradeType) parts.push(syncedTrade.tradeType.toUpperCase());
        if (needsPred && syncedTrade.prediction !== undefined && syncedTrade.prediction !== '') {
            parts.push(`#${syncedTrade.prediction}`);
        }
        return parts.join(' · ');
    }, [syncedTrade]);

    return (
        <div className={classNames('se-panel', { 'se-panel--compact': compact, 'se-panel--on': value.enabled && value.mode !== 'off' })}>
            <div className='se-panel__head'>
                <label className='se-panel__toggle'>
                    <input
                        type='checkbox'
                        checked={value.enabled}
                        onChange={e =>
                            patch({
                                enabled: e.target.checked,
                                mode: e.target.checked && value.mode === 'off' ? 'bar_rank' : value.mode,
                            })
                        }
                    />
                    <span className='se-panel__track' />
                    <strong>{title || localize('Smart Entry Trigger (Optional)')}</strong>
                </label>

                <div className='se-panel__head-right'>
                    {syncedLabel && (
                        <span className='se-panel__sync-chip' title={localize('Synced with active trade parameters')}>
                            {localize('Synced')}: {syncedLabel}
                        </span>
                    )}
                    {value.enabled && value.mode !== 'off' && evaluation && (
                        <span className={classNames('se-panel__badge', evaluation.ready ? 'is-ready' : 'is-wait')}>
                            <i />
                            {evaluation.ready ? localize('ENTRY READY') : localize('WATCHING')}
                        </span>
                    )}
                </div>
            </div>

            {value.enabled && (
                <div className='se-panel__body'>
                    <div className='se-panel__row'>
                        <label className='se-panel__field se-panel__field--wide'>
                            <span>{localize('Trigger Mode')}</span>
                            <select
                                value={value.mode}
                                onChange={e => patch({ mode: e.target.value as TSmartEntryMode })}
                            >
                                {MODE_OPTIONS.map(opt => (
                                    <option key={opt.value} value={opt.value}>
                                        {opt.label}
                                    </option>
                                ))}
                            </select>
                        </label>
                        {value.mode !== 'off' && (
                            <label className='se-panel__field'>
                                <span>{localize('Last N Digits')}</span>
                                <select
                                    value={value.sampleWindow}
                                    onChange={e => patch({ sampleWindow: Number(e.target.value) })}
                                >
                                    {[15, 25, 50, 100, 250, 500, 1000].map(n => (
                                        <option key={n} value={n}>
                                            {n}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        )}
                    </div>

                    {/* BARS RANK + PERCENTAGE */}
                    {value.mode === 'bar_rank' && (
                        <div className='se-panel__grid'>
                            <label className='se-panel__field se-panel__field--wide'>
                                <span>{localize('Target Bar Rank')}</span>
                                <select
                                    value={value.targetRank}
                                    onChange={e => patch({ targetRank: e.target.value as TDigitRank })}
                                >
                                    {RANK_KEYS.map(r => (
                                        <option key={r} value={r}>
                                            {RANK_LABELS[r]}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <label className='se-panel__field'>
                                <span>{localize('Condition')}</span>
                                <select
                                    value={value.pctOperator}
                                    onChange={e => patch({ pctOperator: e.target.value as 'gte' | 'lte' })}
                                >
                                    <option value='gte'>≥ (%)</option>
                                    <option value='lte'>≤ (%)</option>
                                </select>
                            </label>
                            <label className='se-panel__field'>
                                <span>{localize('Percentage %')}</span>
                                <input
                                    type='number'
                                    min='0'
                                    max='100'
                                    step='0.5'
                                    value={value.pctThreshold}
                                    onChange={e => patch({ pctThreshold: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })}
                                />
                            </label>
                        </div>
                    )}

                    {/* AUTO-DIFFER ENTRY 1 */}
                    {value.mode === 'differ_auto' && (
                        <div className='se-panel__grid'>
                            <label className='se-panel__field'>
                                <span>{localize('Max % (2nd Least)')}</span>
                                <input
                                    type='number'
                                    min='1'
                                    max='30'
                                    step='0.5'
                                    value={value.differMaxPct}
                                    onChange={e => patch({ differMaxPct: Number(e.target.value) || 10 })}
                                />
                            </label>
                            <label className='se-panel__field'>
                                <span>{localize('Absent Ticks')}</span>
                                <input
                                    type='number'
                                    min='1'
                                    max='10'
                                    step='1'
                                    value={value.differMissTicks}
                                    onChange={e => patch({ differMissTicks: Math.max(1, Number(e.target.value) || 2) })}
                                />
                            </label>
                            <label className='se-panel__check'>
                                <input
                                    type='checkbox'
                                    checked={value.differRequireFalling}
                                    onChange={e => patch({ differRequireFalling: e.target.checked })}
                                />
                                <span>{localize('Power decreasing')}</span>
                            </label>
                        </div>
                    )}

                    {/* DIFFERS ENTRY 2 */}
                    {value.mode === 'differ_wait_rank' && (
                        <div className='se-panel__grid'>
                            <label className='se-panel__field se-panel__field--wide'>
                                <span>{localize('Wait For Digit To Appear → Auto Differ')}</span>
                                <select
                                    value={value.targetRank}
                                    onChange={e => patch({ targetRank: e.target.value as TDigitRank })}
                                >
                                    {RANK_KEYS.map(r => (
                                        <option key={r} value={r}>
                                            {RANK_LABELS[r]}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        </div>
                    )}

                    {/* OVER / UNDER SMART */}
                    {value.mode === 'over_under_smart' && (
                        <div className='se-panel__grid'>
                            <label className='se-panel__field'>
                                <span>{localize('Direction')}</span>
                                <select
                                    value={value.ouDirection}
                                    onChange={e => patch({ ouDirection: e.target.value as 'OVER' | 'UNDER' })}
                                >
                                    <option value='UNDER'>UNDER</option>
                                    <option value='OVER'>OVER</option>
                                </select>
                            </label>
                            <label className='se-panel__field'>
                                <span>{localize('Prediction')}</span>
                                <select
                                    value={value.ouPrediction}
                                    onChange={e => patch({ ouPrediction: Number(e.target.value) })}
                                >
                                    {[1, 2, 3, 4, 5, 6, 7, 8].map(d => (
                                        <option key={d} value={d}>
                                            {d}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <label className='se-panel__field'>
                                <span>{localize('Max Excl / Last 7')}</span>
                                <input
                                    type='number'
                                    min='0'
                                    max='7'
                                    value={value.ouMaxExcludedLast7}
                                    onChange={e => patch({ ouMaxExcludedLast7: Math.max(0, Math.min(7, Number(e.target.value) || 0)) })}
                                />
                            </label>
                            <label className='se-panel__field'>
                                <span>{localize('Max Excl / Last 15')}</span>
                                <input
                                    type='number'
                                    min='0'
                                    max='15'
                                    value={value.ouMaxExcludedLast15}
                                    onChange={e => patch({ ouMaxExcludedLast15: Math.max(0, Math.min(15, Number(e.target.value) || 0)) })}
                                />
                            </label>
                        </div>
                    )}

                    {/* EVEN / ODD SMART */}
                    {value.mode === 'even_odd_smart' && (
                        <div className='se-panel__grid'>
                            <label className='se-panel__field'>
                                <span>{localize('Trade')}</span>
                                <select
                                    value={value.eoTarget}
                                    onChange={e => patch({ eoTarget: e.target.value as 'EVEN' | 'ODD' })}
                                >
                                    <option value='ODD'>ODD</option>
                                    <option value='EVEN'>EVEN</option>
                                </select>
                            </label>
                            <label className='se-panel__field'>
                                <span>{localize('Min Target / 15')}</span>
                                <input
                                    type='number'
                                    min='8'
                                    max='15'
                                    value={value.eoMinTargetLast15}
                                    onChange={e => patch({ eoMinTargetLast15: Math.max(8, Math.min(15, Number(e.target.value) || 10)) })}
                                />
                            </label>
                            <label className='se-panel__field'>
                                <span>{localize('Opp Streak')}</span>
                                <select
                                    value={value.eoOppConsecutive}
                                    onChange={e => patch({ eoOppConsecutive: Number(e.target.value) === 3 ? 3 : 2 })}
                                >
                                    <option value={2}>2× opp → target</option>
                                    <option value={3}>3× opp → target</option>
                                </select>
                            </label>
                            <label className='se-panel__field'>
                                <span>{localize('Max Runs')}</span>
                                <input
                                    type='number'
                                    min='1'
                                    max='20'
                                    value={value.eoMaxBurstRuns}
                                    onChange={e => patch({ eoMaxBurstRuns: Math.max(1, Math.min(20, Number(e.target.value) || 5)) })}
                                />
                            </label>
                            <label className='se-panel__check'>
                                <input
                                    type='checkbox'
                                    checked={value.eoAllowAlternating}
                                    onChange={e => patch({ eoAllowAlternating: e.target.checked })}
                                />
                                <span>{localize('Allow E/O E/O entry')}</span>
                            </label>
                            <label className='se-panel__check'>
                                <input
                                    type='checkbox'
                                    checked={value.eoPauseOnOppAppear}
                                    onChange={e => patch({ eoPauseOnOppAppear: e.target.checked })}
                                />
                                <span>{localize('Pause if opp appears')}</span>
                            </label>
                        </div>
                    )}

                    {/* RISE / FALL SMART */}
                    {value.mode === 'rise_fall_smart' && (
                        <div className='se-panel__grid'>
                            <label className='se-panel__field'>
                                <span>{localize('Direction')}</span>
                                <select
                                    value={value.rfDirection}
                                    onChange={e => patch({ rfDirection: e.target.value as 'CALL' | 'PUT' })}
                                >
                                    <option value='CALL'>RISE (CALL)</option>
                                    <option value='PUT'>FALL (PUT)</option>
                                </select>
                            </label>
                            <label className='se-panel__field'>
                                <span>{localize('Min Streak')}</span>
                                <input
                                    type='number'
                                    min='1'
                                    max='6'
                                    value={value.rfMinConsecutive}
                                    onChange={e =>
                                        patch({ rfMinConsecutive: Math.max(1, Math.min(6, Number(e.target.value) || 2)) })
                                    }
                                />
                            </label>
                            <label className='se-panel__field'>
                                <span>{localize('Max Opp / Last 5')}</span>
                                <input
                                    type='number'
                                    min='0'
                                    max='4'
                                    value={value.rfMaxOppLast5}
                                    onChange={e =>
                                        patch({ rfMaxOppLast5: Math.max(0, Math.min(4, Number(e.target.value) || 0)) })
                                    }
                                />
                            </label>
                        </div>
                    )}

                    {/* Live Trigger Status Readout */}
                    {value.mode !== 'off' && evaluation && (
                        <div className={classNames('se-panel__status', evaluation.ready ? 'is-ready' : 'is-wait')}>
                            <strong>{evaluation.reason}</strong>
                            <small>{evaluation.statsLabel}</small>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default SmartEntryPanel;
