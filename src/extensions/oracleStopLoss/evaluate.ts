/**
 * Evaluate OracleValueStopLoss breaches from provided bin state + watermarks + prices.
 */

import {
  STOP_LOSS_E6,
  computeOracleStopLossMetrics,
  decayedHighWatermark,
  isStopLossMetricBreached,
  secondsUntilStopLossClears,
  stopLossThreshold,
} from "./math.js";

export interface OracleStopLossBinInput {
  binIdx: number;
  token0BalanceScaled: bigint;
  token1BalanceScaled: bigint;
  totalShares: bigint;
  /**
   * Stored token0 high watermark from `highWatermarks(pool, binIdx)` (or a freshly written
   * watermark when `lastDecayTs` and `blockTimestamp` are omitted). Passing an already-decayed
   * value from `currentHighWatermarks` without `lastDecayTs` keeps the current watermark and
   * threshold accurate, but compounds future decay onto the smaller base and overestimates
   * clearance time after idle periods when `decayPerSecondE18 > 0` (passing it with
   * `lastDecayTs` applies elapsed decay twice).
   */
  highWatermark0: bigint;
  /** Stored token1 high watermark (same semantics as `highWatermark0`). */
  highWatermark1: bigint;
  /**
   * Timestamp (seconds) of the last watermark write (`lastDecayTs` from `highWatermarks`).
   * Must be paired with `EvaluateOracleStopLossParams.blockTimestamp`.
   */
  lastDecayTs?: bigint | number;
}

export interface OracleStopLossBinStatus {
  binIdx: number;
  metricToken0: bigint;
  metricToken1: bigint;
  /** Current (decayed) token0 high watermark at the evaluated timestamp. */
  highWatermark0: bigint;
  /** Current (decayed) token1 high watermark at the evaluated timestamp. */
  highWatermark1: bigint;
  threshold0: bigint;
  threshold1: bigint;
  /** Token0-metric breach — blocks `zeroForOne` swaps that touch this bin. */
  breachedToken0: boolean;
  /** Token1-metric breach — blocks `oneForZero` swaps that touch this bin. */
  breachedToken1: boolean;
  blocksZeroForOne: boolean;
  blocksOneForZero: boolean;
  /**
   * Extra seconds of decay until token0 breach clears.
   * `null` if decay cannot clear it.
   */
  secondsUntilZeroForOneResumes: bigint | null;
  /**
   * Extra seconds of decay until token1 breach clears.
   * `null` if decay cannot clear it.
   */
  secondsUntilOneForZeroResumes: bigint | null;
}

export interface EvaluateOracleStopLossParams {
  bins: readonly OracleStopLossBinInput[];
  bidPriceX64: bigint;
  askPriceX64: bigint;
  drawdownE6: number;
  decayPerSecondE18: bigint;
  minimalOperationalLiquidity: bigint;
  /**
   * Block timestamp (seconds) at which `bins` were read.
   * Must be paired with `lastDecayTs` on each evaluated bin; when omitted alongside `lastDecayTs`,
   * elapsed decay since the last watermark write is treated as `0`.
   */
  blockTimestamp?: bigint | number;
  /**
   * When true (default), only bins with `totalShares > 0` are evaluated.
   * Empty bins are skipped (matches on-chain `afterSwap` skip).
   */
  skipEmptyBins?: boolean;
}

export interface OracleStopLossEvaluation {
  /** Drawdown is configured (`drawdownE6 > 0`). */
  enabled: boolean;
  bins: OracleStopLossBinStatus[];
  /** Bins that currently block at least one swap direction. */
  breachedBins: OracleStopLossBinStatus[];
  /** True if any evaluated bin currently blocks at least one swap direction. */
  isAnyBinStopLossBreached: boolean;
  /** Max time until all token0 breaches clear; `null` if any never clears via decay. */
  secondsUntilZeroForOneResumes: bigint | null;
  /** Max time until all token1 breaches clear; `null` if any never clears via decay. */
  secondsUntilOneForZeroResumes: bigint | null;
}

function maxResumeSeconds(values: Array<bigint | null>): bigint | null {
  let max: bigint | null = 0n;
  for (const value of values) {
    if (value === null) return null;
    if (max === null || value > max) max = value;
  }
  return max;
}

function resolveElapsedSeconds(
  binIdx: number,
  lastDecayTs: bigint | number | undefined,
  blockTimestamp: bigint | undefined,
): bigint {
  if (lastDecayTs === undefined && blockTimestamp === undefined) return 0n;
  if (blockTimestamp === undefined) {
    throw new Error(`blockTimestamp is required when bin ${binIdx} provides lastDecayTs`);
  }
  if (lastDecayTs === undefined) {
    throw new Error(`bin ${binIdx} lastDecayTs is required when blockTimestamp is provided`);
  }
  const lastTs = BigInt(lastDecayTs);
  if (lastTs < 0n) throw new Error(`bin ${binIdx} lastDecayTs must be >= 0`);
  if (blockTimestamp < lastTs) {
    throw new Error(
      `blockTimestamp (${blockTimestamp}) must be >= bin ${binIdx} lastDecayTs (${lastTs})`,
    );
  }
  return blockTimestamp - lastTs;
}

/**
 * Compute per-bin stop-loss status from balances, watermarks, and current bid/ask.
 * Does not touch the chain — pass data you already have (or from the read helper).
 */
export function evaluateOracleStopLoss(
  params: EvaluateOracleStopLossParams,
): OracleStopLossEvaluation {
  const {
    bins,
    bidPriceX64,
    askPriceX64,
    drawdownE6,
    decayPerSecondE18,
    minimalOperationalLiquidity,
    blockTimestamp,
    skipEmptyBins = true,
  } = params;

  const drawdown = BigInt(drawdownE6);
  if (drawdown < 0n || drawdown > STOP_LOSS_E6) {
    throw new Error(`drawdownE6 must be between 0 and ${STOP_LOSS_E6}`);
  }
  if (decayPerSecondE18 < 0n) {
    throw new Error("decayPerSecondE18 must be >= 0");
  }

  const blockTs = blockTimestamp !== undefined ? BigInt(blockTimestamp) : undefined;
  if (blockTs !== undefined && blockTs < 0n) {
    throw new Error("blockTimestamp must be >= 0");
  }

  const enabled = drawdown > 0n;
  const evaluated: OracleStopLossBinStatus[] = [];

  for (const bin of bins) {
    if (skipEmptyBins && bin.totalShares === 0n) continue;

    const elapsedSeconds = resolveElapsedSeconds(bin.binIdx, bin.lastDecayTs, blockTs);
    // On-chain `currentHighWatermarks` applies decay even when `drawdownE6 == 0`.
    const currentHwm0 = decayedHighWatermark(bin.highWatermark0, decayPerSecondE18, elapsedSeconds);
    const currentHwm1 = decayedHighWatermark(bin.highWatermark1, decayPerSecondE18, elapsedSeconds);

    if (!enabled) {
      evaluated.push({
        binIdx: bin.binIdx,
        metricToken0: 0n,
        metricToken1: 0n,
        highWatermark0: currentHwm0,
        highWatermark1: currentHwm1,
        threshold0: 0n,
        threshold1: 0n,
        breachedToken0: false,
        breachedToken1: false,
        blocksZeroForOne: false,
        blocksOneForZero: false,
        secondsUntilZeroForOneResumes: 0n,
        secondsUntilOneForZeroResumes: 0n,
      });
      continue;
    }

    const { metricToken0, metricToken1 } = computeOracleStopLossMetrics({
      token0BalanceScaled: bin.token0BalanceScaled,
      token1BalanceScaled: bin.token1BalanceScaled,
      totalShares: bin.totalShares,
      minimalOperationalLiquidity,
      bidPriceX64,
      askPriceX64,
    });

    const breachedToken0 = isStopLossMetricBreached(metricToken0, currentHwm0, drawdownE6);
    const breachedToken1 = isStopLossMetricBreached(metricToken1, currentHwm1, drawdownE6);

    evaluated.push({
      binIdx: bin.binIdx,
      metricToken0,
      metricToken1,
      highWatermark0: currentHwm0,
      highWatermark1: currentHwm1,
      threshold0: stopLossThreshold(currentHwm0, drawdownE6),
      threshold1: stopLossThreshold(currentHwm1, drawdownE6),
      breachedToken0,
      breachedToken1,
      blocksZeroForOne: breachedToken0,
      blocksOneForZero: breachedToken1,
      secondsUntilZeroForOneResumes: secondsUntilStopLossClears({
        metric: metricToken0,
        hwm: bin.highWatermark0,
        drawdownE6,
        decayPerSecondE18,
        elapsedSeconds,
      }),
      secondsUntilOneForZeroResumes: secondsUntilStopLossClears({
        metric: metricToken1,
        hwm: bin.highWatermark1,
        drawdownE6,
        decayPerSecondE18,
        elapsedSeconds,
      }),
    });
  }

  const breachedBins = evaluated.filter((b) => b.breachedToken0 || b.breachedToken1);

  return {
    enabled,
    bins: evaluated,
    breachedBins,
    isAnyBinStopLossBreached: breachedBins.length > 0,
    secondsUntilZeroForOneResumes: maxResumeSeconds(
      breachedBins.filter((b) => b.breachedToken0).map((b) => b.secondsUntilZeroForOneResumes),
    ),
    secondsUntilOneForZeroResumes: maxResumeSeconds(
      breachedBins.filter((b) => b.breachedToken1).map((b) => b.secondsUntilOneForZeroResumes),
    ),
  };
}
