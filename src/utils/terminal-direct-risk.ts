import { getDecimalPlaces } from '@/components/shared/utils/currency/currency';

export const TERMINAL_MIN_STAKE = 0.35;

export const validateTerminalStake = (
    value: unknown,
    currency: string,
    balance: unknown
): string | null => {
    const stake = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : NaN;
    if (!Number.isFinite(stake) || stake <= 0) return 'Enter a finite stake greater than zero.';
    if (stake < TERMINAL_MIN_STAKE) return `Stake must be at least ${TERMINAL_MIN_STAKE} ${currency}.`;

    const decimals = Math.max(0, Number(getDecimalPlaces(currency)) || 2);
    if (Math.abs(Number(stake.toFixed(decimals)) - stake) > Number.EPSILON * Math.max(1, stake)) {
        return `Stake supports up to ${decimals} decimal places in ${currency}.`;
    }

    const availableBalance = typeof balance === 'number' ? balance : Number(balance);
    if (!Number.isFinite(availableBalance) || availableBalance < stake) {
        return 'Stake must not exceed the available account balance.';
    }
    return null;
};

export type TDirectTradeRisk = {
    stake: number;
    maxStake: number;
    openContracts: number;
    maxOpenContracts: number;
    settledProfit: number;
    openStake: number;
    balance?: number;
    stopLoss?: number;
};

export const getDirectTradeBlockReason = (risk: TDirectTradeRisk): string | null => {
    if (!Number.isFinite(risk.stake) || risk.stake <= 0) return 'INVALID_STAKE';
    if (risk.stake > risk.maxStake) return 'MAX_STAKE';
    if (risk.openContracts >= risk.maxOpenContracts) return 'MAX_OPEN_CONTRACTS';
    if (Number.isFinite(risk.balance) && risk.stake > Number(risk.balance)) return 'INSUFFICIENT_BALANCE';
    if (
        Number.isFinite(risk.stopLoss) &&
        Number(risk.stopLoss) > 0 &&
        risk.settledProfit - risk.openStake - risk.stake < -Number(risk.stopLoss)
    ) {
        return 'STOP_LOSS_RISK';
    }
    return null;
};

export const getNextMartingaleStake = (
    currentStake: number,
    multiplier: number,
    baseStake: number,
    steps: number,
    maxStake: number,
    maxSteps: number
): { stake: number; steps: number } | { reason: 'MAX_STAKE' | 'MAX_MARTINGALE_STEPS' } => {
    if (steps >= maxSteps) return { reason: 'MAX_MARTINGALE_STEPS' };
    const stake = Number((currentStake * multiplier).toFixed(2));
    if (!Number.isFinite(stake) || stake > maxStake) return { reason: 'MAX_STAKE' };
    return { stake: Math.max(baseStake, stake), steps: steps + 1 };
};
