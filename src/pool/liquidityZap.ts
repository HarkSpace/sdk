/**
 * MetricOmmPoolLiquidityZap helpers: build zap weights and params, estimate the zap's swap,
 * simulate `zapIn`, and encode direct, native-ETH, `ThisPayer`, and ERC-4626 settlement calldata.
 */

import {
  encodeFunctionData,
  isAddressEqual,
  zeroAddress,
  type Account,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { MetricOmmPoolLiquidityZapAbi } from "../abis/MetricOmmPoolLiquidityZap.js";
import { getAddresses, getAddressesOrThrow } from "../addresses.js";
import { MAX_UINT128, PAYER_BALANCE } from "../constants.js";
import { EMPTY_EXTENSION_DATA } from "../extensions/types.js";
import {
  encodeMulticallCalldata,
  encodePullCalldata,
  encodeRefundETHCalldata,
  encodeSweepTokenCalldata,
  encodeUnwrapERC4626Calldata,
  encodeUnwrapWETH9Calldata,
  encodeWrapERC4626Calldata,
  encodeWrapETHCalldata,
} from "../peripheryPayments/index.js";
import { encodeSequenceCalldata, OnStepFailure, OnStepSuccess } from "../router/sequence.js";
import type { PoolLiquidityDelta } from "../types.js";
import { prepareLiquidityCursorBounds } from "./cursorBounds.js";
import {
  resolveLiquidityCursorBounds,
  UNCONSTRAINED_LIQUIDITY_CURSOR_BOUNDS,
  type LiquidityCursorBounds,
} from "./liquidity.js";
import {
  resolveThisPayerLegOrders,
  resolveVaultChain,
  type LiquidityLegSettlement,
} from "./liquiditySettlement.js";

/** Maximum sum of weights accepted by `MetricOmmPoolLiquidityZap` (`2^76`). */
export const MAX_ZAP_WEIGHT_SUM = 1n << 76n;

const MAX_UINT32 = 0xffff_ffff;
const DIRECT_LEG: LiquidityLegSettlement = { kind: "direct" };

// ============ Types ============

export interface ZapInParams {
  pool: Address;
  owner: Address;
  salt: bigint;
  /** Strictly increasing bin indices with positive weights summing to at most `MAX_ZAP_WEIGHT_SUM`. */
  weights: PoolLiquidityDelta;
  /** Token0 pulled from `msg.sender`, or spent from zap balance in `zapInThisPayer` (`PAYER_BALANCE` = full balance). */
  amount0In: bigint;
  /** Token1 pulled from `msg.sender`, or spent from zap balance in `zapInThisPayer` (`PAYER_BALANCE` = full balance). */
  amount1In: bigint;
  /** Minimum token0 the deposit must take (derive from `simulateZapIn` minus slippage). */
  minAmount0Deposited: bigint;
  /** Minimum token1 the deposit must take (derive from `simulateZapIn` minus slippage). */
  minAmount1Deposited: bigint;
  /** Fee-inclusive token1-per-token0 floor for swaps selling token0 (`0n` = no floor). Defaults to `0n`. */
  minSellPriceX64?: bigint;
  /** Fee-inclusive token1-per-token0 cap for swaps buying token0 (`MAX_UINT128` = no cap; `0n` blocks buying). Defaults to `MAX_UINT128`. */
  maxBuyPriceX64?: bigint;
  /** Maximum deviation in 1e6 units (`1_000_000` = 100%, e.g. `5_000` = 0.5%). */
  maxDeviationE6: number;
  /** Maximum value of the planned refund in native token1 at mid price (`0n` = no limit). Defaults to `0n`. */
  maxRefundValue?: bigint;
  /** Maximum relative scale difference between upper and lower bin groups in 1e6 units (`0` = no limit). Defaults to `0`. */
  maxScaleDiffE6?: number;
  /** When true, bins below `minimalOperationalLiquidity` are skipped and refunded instead of reverting. Defaults to `false`. */
  skipSmallBins?: boolean;
  /** When true, `weights` are proportions of value at the pre-swap mid price; when false, of shares. Defaults to `false`. */
  valueWeights?: boolean;
  /** Allowed slot0 cursor position before the first swap (pass `UNCONSTRAINED_LIQUIDITY_CURSOR_BOUNDS` to opt out). */
  binPositionBounds: LiquidityCursorBounds;
  /** Recipient of refunds (dust, unabsorbable excess, skipped bins). Defaults to `owner`. */
  refundTo?: Address;
  /** Unix timestamp (seconds) after which the call reverts. */
  deadline: bigint;
  /** Forwarded to pool swap extensions. Defaults to `EMPTY_EXTENSION_DATA`. */
  swapExtensionData?: Hex;
  /** Forwarded to pool add-liquidity extensions. Defaults to `EMPTY_EXTENSION_DATA`. */
  liquidityExtensionData?: Hex;
}

export interface ZapInResult {
  swapCount: bigint;
  swapDelta0: bigint;
  swapDelta1: bigint;
  amount0Deposited: bigint;
  amount1Deposited: bigint;
  refund0: bigint;
  refund1: bigint;
  deviationE6: bigint;
  shares: readonly bigint[];
}

export interface EstimateZapSwapResult {
  swapNeeded: boolean;
  zeroForOne: boolean;
  amountIn: bigint;
}

/**
 * Input accepted by `estimateZapSwap` / `encodeEstimateZapSwapCalldata`.
 * Full `ZapInParams` is assignable; fields unused by `estimateZapSwap` are optional.
 */
export type EstimateZapSwapInput = Pick<
  ZapInParams,
  | "pool"
  | "weights"
  | "amount0In"
  | "amount1In"
  | "maxDeviationE6"
  | "minSellPriceX64"
  | "maxBuyPriceX64"
  | "maxRefundValue"
  | "maxScaleDiffE6"
  | "skipSmallBins"
  | "valueWeights"
> &
  Partial<
    Omit<
      ZapInParams,
      | "pool"
      | "weights"
      | "amount0In"
      | "amount1In"
      | "maxDeviationE6"
      | "minSellPriceX64"
      | "maxBuyPriceX64"
      | "maxRefundValue"
      | "maxScaleDiffE6"
      | "skipSmallBins"
      | "valueWeights"
    >
  >;

export interface BuildZapInParamsParams {
  publicClient: PublicClient;
  pool: Address;
  owner: Address;
  bins: readonly number[];
  /** Relative weight per bin; defaults to uniform (`1n` per bin). */
  weights?: readonly number[];
  amount0In: bigint;
  amount1In: bigint;
  /** Largest accepted change in the pool's distance from the oracle before the zap, in percent of price. */
  maxOracleDistanceChangePercent: number;
  /** Maximum deviation in 1e6 units (`1_000_000` = 100%). */
  maxDeviationE6: number;
  deadline: bigint;
  salt?: bigint;
  minAmount0Deposited?: bigint;
  minAmount1Deposited?: bigint;
  minSellPriceX64?: bigint;
  maxBuyPriceX64?: bigint;
  maxRefundValue?: bigint;
  maxScaleDiffE6?: number;
  skipSmallBins?: boolean;
  /** Defaults to `true` (relative weights are interpreted as value weights at pre-swap mid price). */
  valueWeights?: boolean;
  refundTo?: Address;
  swapExtensionData?: Hex;
  liquidityExtensionData?: Hex;
  factoryAddress?: Address;
  dataProviderAddress?: Address;
}

export interface PrepareZapInOptions {
  params: ZapInParams;
  /** LiquidityZap address; required whenever either leg uses `erc4626Asset` or `nativeErc4626Asset`. */
  liquidityZap?: Address;
  /** Settlement mode for `token0` (defaults to `{ kind: "direct" }`). */
  token0?: LiquidityLegSettlement;
  /** Settlement mode for `token1` (defaults to `{ kind: "direct" }`). */
  token1?: LiquidityLegSettlement;
  /** Recipient of swept/unwrapped refunds in `ThisPayer` mode (defaults to `params.refundTo ?? params.owner`). Must not be `liquidityZap`. */
  refundRecipient?: Address;
  /** Optional chain ID used to resolve wrapped native token when validating native + ERC-4626 combinations. */
  chainId?: number;
  /** Optional wrapped native token address used to validate native + ERC-4626 combinations. */
  wrappedNative?: Address;
  /**
   * When true, wraps the zap call in `MetricOmmPoolLiquidityZap.sequence` so a zap revert
   * soft-fails instead of reverting the outer transaction. A `refundETH` step then runs whether
   * the zap succeeded or failed, so unspent `msg.value` is returned to `msg.sender`. Defaults to `false`.
   *
   * **Pass the gas limit explicitly.** `eth_estimateGas` on this calldata can settle on a limit at
   * which the zap runs out of gas and soft-fails, so the transaction succeeds with nothing
   * deposited. Estimate the same options with `allowFailure: false` and the same `value` you will
   * send, add a buffer (for example 25%), and send the `allowFailure: true` calldata with that `gas`.
   */
  allowFailure?: boolean;
}

export interface EstimateZapSwapParams {
  publicClient: PublicClient;
  params: EstimateZapSwapInput;
  liquidityZapAddress?: Address;
}

export interface SimulateZapInParams {
  publicClient: PublicClient;
  params: ZapInParams;
  account: Account | Address;
  /** Native ETH attached to the simulated `zapIn` call (for a WETH leg). */
  value?: bigint;
  liquidityZapAddress?: Address;
}

// ============ Weight & Param Builders ============

/**
 * Convert user-facing `(bins, weights)` into a strictly ascending `PoolLiquidityDelta`
 * accepted by `MetricOmmPoolLiquidityZap` (`shares > 0`, sum `<= MAX_ZAP_WEIGHT_SUM`).
 */
export function buildZapWeights(
  bins: readonly number[],
  weights?: readonly number[],
): PoolLiquidityDelta {
  if (!Array.isArray(bins) || bins.length === 0) {
    throw new Error("bins must be a non-empty array");
  }
  if (weights !== undefined && (!Array.isArray(weights) || weights.length !== bins.length)) {
    throw new Error("weights must be an array with the same length as bins");
  }
  for (let i = 0; i < bins.length; i++) {
    if (!Number.isInteger(bins[i])) {
      throw new Error(`bins[${i}] must be an integer`);
    }
  }
  if (weights !== undefined) {
    for (let i = 0; i < weights.length; i++) {
      if (!Number.isFinite(weights[i]) || weights[i] <= 0) {
        throw new Error("weights must be positive finite numbers");
      }
    }
  }

  const pairs = bins.map((bin, i) => ({ bin, weight: weights ? weights[i] : 1 }));
  pairs.sort((a, b) => a.bin - b.bin);
  for (let i = 1; i < pairs.length; i++) {
    if (pairs[i].bin === pairs[i - 1].bin) {
      throw new Error(`duplicate bin index: ${pairs[i].bin}`);
    }
  }

  const binIdxs = pairs.map((p) => BigInt(p.bin));
  if (weights === undefined) {
    return { binIdxs, shares: pairs.map(() => 1n) };
  }

  const allSafeIntegers = pairs.every((p) => Number.isSafeInteger(p.weight));
  if (allSafeIntegers) {
    const shares = pairs.map((p) => BigInt(p.weight));
    const sum = shares.reduce((acc, w) => acc + w, 0n);
    if (sum <= MAX_ZAP_WEIGHT_SUM) {
      return { binIdxs, shares };
    }
  }

  const smallest = pairs.reduce((min, p) => Math.min(min, p.weight), Infinity);
  const shares = pairs.map((p) => {
    const scaled = Math.ceil((p.weight / smallest) * 1e6);
    if (!Number.isFinite(scaled) || scaled <= 0) {
      throw new Error("relative weight ratio is too large");
    }
    return BigInt(scaled);
  });
  const sum = shares.reduce((acc, w) => acc + w, 0n);
  if (sum > MAX_ZAP_WEIGHT_SUM) {
    throw new Error("scaled zap weights exceed MAX_ZAP_WEIGHT_SUM");
  }
  return { binIdxs, shares };
}

/**
 * Build a complete `ZapInParams` from a bin shape, input amounts, and oracle-distance cursor
 * tolerance. Defaults `valueWeights` to `true` so `weights` express target value proportions.
 */
export async function buildZapInParams(params: BuildZapInParamsParams): Promise<ZapInParams> {
  const weights = buildZapWeights(params.bins, params.weights);
  const binPositionBounds = await prepareLiquidityCursorBounds({
    publicClient: params.publicClient,
    pool: params.pool,
    maxOracleDistanceChangePercent: params.maxOracleDistanceChangePercent,
    factoryAddress: params.factoryAddress,
    dataProviderAddress: params.dataProviderAddress,
  });

  return {
    pool: params.pool,
    owner: params.owner,
    salt: params.salt ?? 0n,
    weights,
    amount0In: params.amount0In,
    amount1In: params.amount1In,
    minAmount0Deposited: params.minAmount0Deposited ?? 0n,
    minAmount1Deposited: params.minAmount1Deposited ?? 0n,
    minSellPriceX64: params.minSellPriceX64 ?? 0n,
    maxBuyPriceX64: params.maxBuyPriceX64 ?? MAX_UINT128,
    maxDeviationE6: params.maxDeviationE6,
    maxRefundValue: params.maxRefundValue ?? 0n,
    maxScaleDiffE6: params.maxScaleDiffE6 ?? 0,
    skipSmallBins: params.skipSmallBins ?? false,
    valueWeights: params.valueWeights ?? true,
    binPositionBounds,
    refundTo: params.refundTo ?? params.owner,
    deadline: params.deadline,
    swapExtensionData: params.swapExtensionData ?? EMPTY_EXTENSION_DATA,
    liquidityExtensionData: params.liquidityExtensionData ?? EMPTY_EXTENSION_DATA,
  };
}

// ============ Validation & Struct Normalization ============

function validateWeights(weights: PoolLiquidityDelta): void {
  const n = weights.binIdxs.length;
  if (n !== weights.shares.length) {
    throw new Error("weights.binIdxs and weights.shares must have the same length");
  }
  if (n === 0) {
    throw new Error("weights must be non-empty");
  }
  let sum = 0n;
  for (let i = 0; i < n; i++) {
    if (i > 0 && weights.binIdxs[i] <= weights.binIdxs[i - 1]) {
      throw new Error("weights.binIdxs must be strictly increasing");
    }
    const w = weights.shares[i];
    if (w <= 0n) {
      throw new Error("weights.shares entries must be positive");
    }
    sum += w;
  }
  if (sum > MAX_ZAP_WEIGHT_SUM) {
    throw new Error("weights.shares sum exceeds MAX_ZAP_WEIGHT_SUM");
  }
}

function validateUint32(value: number, name: string): number {
  if (!Number.isInteger(value) || value < 0 || value > MAX_UINT32) {
    throw new Error(`${name} must be an integer in [0, ${MAX_UINT32}]`);
  }
  return value;
}

function validateUint128(value: bigint, name: string): bigint {
  if (value < 0n || value > MAX_UINT128) {
    throw new Error(`${name} must be in [0, MAX_UINT128]`);
  }
  return value;
}

function validateNonNegative(value: bigint, name: string): bigint {
  if (value < 0n) {
    throw new Error(`${name} must be non-negative`);
  }
  return value;
}

function toSolidityZapInParams(params: ZapInParams) {
  validateWeights(params.weights);
  const amount0In = validateNonNegative(params.amount0In, "amount0In");
  const amount1In = validateNonNegative(params.amount1In, "amount1In");
  const minAmount0Deposited = validateNonNegative(
    params.minAmount0Deposited,
    "minAmount0Deposited",
  );
  const minAmount1Deposited = validateNonNegative(
    params.minAmount1Deposited,
    "minAmount1Deposited",
  );
  const minSellPriceX64 = validateUint128(params.minSellPriceX64 ?? 0n, "minSellPriceX64");
  const maxBuyPriceX64 = validateUint128(params.maxBuyPriceX64 ?? MAX_UINT128, "maxBuyPriceX64");
  const maxDeviationE6 = validateUint32(params.maxDeviationE6, "maxDeviationE6");
  const maxRefundValue = validateNonNegative(params.maxRefundValue ?? 0n, "maxRefundValue");
  const maxScaleDiffE6 = validateUint32(params.maxScaleDiffE6 ?? 0, "maxScaleDiffE6");
  const salt = validateNonNegative(params.salt, "salt");
  const deadline = validateNonNegative(params.deadline, "deadline");

  return {
    pool: params.pool,
    owner: params.owner,
    salt,
    weights: {
      binIdxs: [...params.weights.binIdxs],
      shares: [...params.weights.shares],
    },
    amount0In,
    amount1In,
    minAmount0Deposited,
    minAmount1Deposited,
    minSellPriceX64,
    maxBuyPriceX64,
    maxDeviationE6,
    maxRefundValue,
    maxScaleDiffE6,
    skipSmallBins: params.skipSmallBins ?? false,
    valueWeights: params.valueWeights ?? false,
    binPositionBounds: resolveLiquidityCursorBounds(params.binPositionBounds),
    refundTo: params.refundTo ?? params.owner,
    deadline,
    swapExtensionData: params.swapExtensionData ?? EMPTY_EXTENSION_DATA,
    liquidityExtensionData: params.liquidityExtensionData ?? EMPTY_EXTENSION_DATA,
  };
}

function normalizeEstimateInput(input: EstimateZapSwapInput): ZapInParams {
  return {
    pool: input.pool,
    owner: input.owner ?? zeroAddress,
    salt: input.salt ?? 0n,
    weights: input.weights,
    amount0In: input.amount0In,
    amount1In: input.amount1In,
    minAmount0Deposited: input.minAmount0Deposited ?? 0n,
    minAmount1Deposited: input.minAmount1Deposited ?? 0n,
    minSellPriceX64: input.minSellPriceX64 ?? 0n,
    maxBuyPriceX64: input.maxBuyPriceX64 ?? MAX_UINT128,
    maxDeviationE6: input.maxDeviationE6,
    maxRefundValue: input.maxRefundValue ?? 0n,
    maxScaleDiffE6: input.maxScaleDiffE6 ?? 0,
    skipSmallBins: input.skipSmallBins ?? false,
    valueWeights: input.valueWeights ?? false,
    binPositionBounds: input.binPositionBounds ?? UNCONSTRAINED_LIQUIDITY_CURSOR_BOUNDS,
    refundTo: input.refundTo ?? input.owner ?? zeroAddress,
    deadline: input.deadline ?? 0n,
    swapExtensionData: input.swapExtensionData ?? EMPTY_EXTENSION_DATA,
    liquidityExtensionData: input.liquidityExtensionData ?? EMPTY_EXTENSION_DATA,
  };
}

// ============ Low-Level Calldata Encoders ============

/** Encode `MetricOmmPoolLiquidityZap.zapIn(params)`. */
export function encodeZapInCalldata(params: ZapInParams): Hex {
  return encodeFunctionData({
    abi: MetricOmmPoolLiquidityZapAbi,
    functionName: "zapIn",
    args: [toSolidityZapInParams(params)],
  });
}

/**
 * Encode `MetricOmmPoolLiquidityZap.zapInThisPayer(params)`, spending the zap's own token
 * balances instead of pulling from `msg.sender`. Pass `PAYER_BALANCE` for `amount0In` / `amount1In`
 * to spend the zap's entire balance of that token.
 */
export function encodeZapInThisPayerCalldata(params: ZapInParams): Hex {
  return encodeFunctionData({
    abi: MetricOmmPoolLiquidityZapAbi,
    functionName: "zapInThisPayer",
    args: [toSolidityZapInParams(params)],
  });
}

/** Encode `MetricOmmPoolLiquidityZap.estimateZapSwap(params)`. */
export function encodeEstimateZapSwapCalldata(params: EstimateZapSwapInput): Hex {
  return encodeFunctionData({
    abi: MetricOmmPoolLiquidityZapAbi,
    functionName: "estimateZapSwap",
    args: [toSolidityZapInParams(normalizeEstimateInput(params))],
  });
}

// ============ Native ETH & Composable Settlement Builders ============

/**
 * Zap-in with native ETH for the pool's WETH leg.
 * Set `msg.value` on the transaction; unused ETH is refunded to `msg.sender`.
 */
export function prepareZapInSupportingNativePaymentCalldata(params: ZapInParams): Hex {
  return encodeMulticallCalldata([encodeZapInCalldata(params), encodeRefundETHCalldata()]);
}

function isNativeLeg(leg: LiquidityLegSettlement): boolean {
  return leg.kind === "native" || leg.kind === "nativeErc4626Asset";
}

function isVaultLeg(leg: LiquidityLegSettlement): boolean {
  return leg.kind === "erc4626Asset" || leg.kind === "nativeErc4626Asset";
}

function resolveOptionalWrappedNative(
  chainId: number | undefined,
  wrappedNative: Address | undefined,
  legWeth: Address | undefined,
): Address | undefined {
  if (legWeth) return legWeth;
  if (wrappedNative) return wrappedNative;
  if (chainId !== undefined) return getAddresses(chainId)?.wrappedNative;
  return undefined;
}

function assertNoNativeWethVaultConflict(
  legA: LiquidityLegSettlement,
  legB: LiquidityLegSettlement,
  chainId: number | undefined,
  wrappedNative: Address | undefined,
): void {
  if (
    (legA.kind === "native" || legA.kind === "nativeErc4626Asset") &&
    legB.kind === "erc4626Asset"
  ) {
    const weth = resolveOptionalWrappedNative(chainId, wrappedNative, legA.weth);
    if (!weth) {
      throw new Error(
        "wrappedNative, chainId, or native leg weth is required when combining a native ETH leg with an erc4626Asset leg",
      );
    }
    if (isAddressEqual(weth, legB.asset)) {
      throw new Error(
        "Cannot combine a native ETH leg with a WETH-backed erc4626Asset leg: wrapERC4626 consumes held ETH",
      );
    }
  }
}

function appendThisPayerZapLegPrefix(
  leg: LiquidityLegSettlement,
  legLabel: "token0" | "token1",
  amountIn: bigint,
  liquidityZap: Address,
  vaultPrefix: Hex[],
  nativePrefix: Hex[],
  directPrefix: Hex[],
): void {
  if (leg.kind === "direct") {
    if (amountIn === PAYER_BALANCE) {
      throw new Error(
        `${legLabel} cannot use PAYER_BALANCE with direct settlement; pass an explicit amountIn`,
      );
    }
    if (!leg.token) {
      throw new Error(
        `${legLabel}.token is required for direct leg when the other leg uses ERC-4626 settlement`,
      );
    }
    if (amountIn > 0n) {
      directPrefix.push(encodePullCalldata(leg.token, amountIn));
    }
    return;
  }

  if (
    (leg.kind === "native" || leg.kind === "nativeErc4626Asset") &&
    leg.wethPullAmount !== undefined &&
    leg.wethPullAmount < 0n
  ) {
    throw new Error(`${legLabel}.wethPullAmount must be non-negative`);
  }

  if (leg.kind === "native") {
    nativePrefix.push(encodeWrapETHCalldata());
    if (leg.wethPullAmount !== undefined && leg.wethPullAmount > 0n) {
      if (!leg.weth) {
        throw new Error(`${legLabel}.weth is required when wethPullAmount > 0`);
      }
      nativePrefix.push(encodePullCalldata(leg.weth, leg.wethPullAmount));
    }
    return;
  }

  if (leg.sharesPullAmount !== undefined && leg.sharesPullAmount < 0n) {
    throw new Error(`${legLabel}.sharesPullAmount must be non-negative`);
  }

  const vaults = resolveVaultChain(leg, legLabel);
  if (leg.kind === "erc4626Asset") {
    if (leg.amount < 0n) {
      throw new Error(`${legLabel}.amount must be non-negative for erc4626Asset settlement`);
    }
    if (leg.amount > 0n) {
      vaultPrefix.push(encodePullCalldata(leg.asset, leg.amount));
      for (const vault of vaults) {
        vaultPrefix.push(encodeWrapERC4626Calldata(vault, liquidityZap));
      }
    }
    if (leg.sharesPullAmount !== undefined && leg.sharesPullAmount > 0n) {
      vaultPrefix.push(encodePullCalldata(vaults[vaults.length - 1]!, leg.sharesPullAmount));
    }
    return;
  }

  if (leg.wethPullAmount !== undefined && leg.wethPullAmount > 0n) {
    if (!leg.weth) {
      throw new Error(`${legLabel}.weth is required when wethPullAmount > 0`);
    }
    vaultPrefix.push(encodePullCalldata(leg.weth, leg.wethPullAmount));
  }
  for (const vault of vaults) {
    vaultPrefix.push(encodeWrapERC4626Calldata(vault, liquidityZap));
  }
  if (leg.sharesPullAmount !== undefined && leg.sharesPullAmount > 0n) {
    vaultPrefix.push(encodePullCalldata(vaults[vaults.length - 1]!, leg.sharesPullAmount));
  }
}

function appendThisPayerZapLegCleanup(
  leg: LiquidityLegSettlement,
  legLabel: "token0" | "token1",
  liquidityZap: Address,
  refundRecipient: Address,
  cleanup: Hex[],
): void {
  if (leg.kind === "direct") {
    // Always sweep direct legs: even with amountIn == 0, the zap's internal swap may leave a refund in this token.
    cleanup.push(encodeSweepTokenCalldata(leg.token!, 0n, refundRecipient));
    return;
  }
  if (leg.kind === "native") {
    cleanup.push(encodeUnwrapWETH9Calldata(0n, refundRecipient));
    return;
  }
  const vaults = resolveVaultChain(leg, legLabel);
  if (leg.kind === "erc4626Asset") {
    for (let i = vaults.length - 1; i >= 1; i--) {
      cleanup.push(encodeUnwrapERC4626Calldata(vaults[i]!, liquidityZap));
    }
    cleanup.push(encodeUnwrapERC4626Calldata(vaults[0], refundRecipient));
    return;
  }
  for (let i = vaults.length - 1; i >= 0; i--) {
    cleanup.push(encodeUnwrapERC4626Calldata(vaults[i]!, liquidityZap));
  }
  cleanup.push(encodeUnwrapWETH9Calldata(0n, refundRecipient), encodeRefundETHCalldata());
}

/**
 * Runs the zap as a soft-failing `sequence` step followed by `refundETH`, which runs whether the
 * zap succeeds or fails. Inside `sequence` the zap does not reject unused `msg.value`, so ETH sent
 * with a zap that does not spend it would otherwise stay on the zap for the next caller. With no
 * ETH held the step is a no-op.
 */
function wrapZapAllowFailure(zapCalldata: Hex): Hex {
  return encodeSequenceCalldata([
    { data: zapCalldata, onSuccess: OnStepSuccess.CONTINUE, onFailure: OnStepFailure.CONTINUE },
    {
      data: encodeRefundETHCalldata(),
      onSuccess: OnStepSuccess.STOP,
      onFailure: OnStepFailure.REVERT,
    },
  ]);
}

/**
 * Composable zap-in calldata builder supporting `direct`, `native`, `erc4626Asset`, and
 * `nativeErc4626Asset` independently on `token0` and `token1`.
 *
 * When either leg uses ERC-4626 settlement, the call runs via `multicall` + `zapInThisPayer`
 * with `refundTo = liquidityZap` so leftover tokens/shares stay on the zap contract and are
 * swept or unwrapped to `refundRecipient`.
 *
 * When `allowFailure` is true, the outer calldata is wrapped in `sequence` so a failing zap
 * rolls back cleanly without reverting the transaction and refunds any `msg.value`.
 */
export function prepareZapInCalldata(options: PrepareZapInOptions): Hex {
  const {
    params,
    liquidityZap,
    token0 = DIRECT_LEG,
    token1 = DIRECT_LEG,
    refundRecipient = params.refundTo ?? params.owner,
    chainId,
    wrappedNative,
    allowFailure = false,
  } = options;

  const hasNativeLeg = isNativeLeg(token0) || isNativeLeg(token1);
  if (isNativeLeg(token0) && isNativeLeg(token1)) {
    throw new Error("Cannot use native ETH settlement on both token0 and token1");
  }
  assertNoNativeWethVaultConflict(token0, token1, chainId, wrappedNative);
  assertNoNativeWethVaultConflict(token1, token0, chainId, wrappedNative);

  const needsThisPayer = isVaultLeg(token0) || isVaultLeg(token1);
  if (!needsThisPayer) {
    if (params.amount0In === PAYER_BALANCE || params.amount1In === PAYER_BALANCE) {
      throw new Error(
        "PAYER_BALANCE is only valid in ThisPayer (ERC-4626) mode; pass explicit amount0In/amount1In for direct or native-only zaps",
      );
    }
    if (liquidityZap && isAddressEqual(params.refundTo ?? params.owner, liquidityZap)) {
      throw new Error("params.refundTo (or params.owner) cannot be the liquidityZap contract");
    }
    const zapCalldata = hasNativeLeg
      ? prepareZapInSupportingNativePaymentCalldata(params)
      : encodeZapInCalldata(params);
    return allowFailure ? wrapZapAllowFailure(zapCalldata) : zapCalldata;
  }

  if (!liquidityZap) {
    throw new Error("liquidityZap is required when either leg uses ERC-4626 settlement");
  }
  if (isAddressEqual(refundRecipient, liquidityZap)) {
    throw new Error("refundRecipient cannot be the liquidityZap contract");
  }

  // Wrap vault legs before pulling direct legs so a direct leg sharing the vault's underlying
  // asset is not swallowed by wrapERC4626 (which deposits the zap's entire asset balance).
  // For nested vaults, wrap the leg consuming the other vault's shares first regardless of token order.
  const vaultPrefix: Hex[] = [];
  const nativePrefix: Hex[] = [];
  const directPrefix: Hex[] = [];
  const cleanup: Hex[] = [];
  const legs = [
    { leg: token0, label: "token0" as const, amountIn: params.amount0In },
    { leg: token1, label: "token1" as const, amountIn: params.amount1In },
  ] as const;
  const { wrapOrder, cleanupOrder } = resolveThisPayerLegOrders(token0, token1);
  for (const idx of wrapOrder) {
    const { leg, label, amountIn } = legs[idx];
    appendThisPayerZapLegPrefix(
      leg,
      label,
      amountIn,
      liquidityZap,
      vaultPrefix,
      nativePrefix,
      directPrefix,
    );
  }
  for (const idx of cleanupOrder) {
    const { leg, label } = legs[idx];
    appendThisPayerZapLegCleanup(leg, label, liquidityZap, refundRecipient, cleanup);
  }

  // `multicall` does not reject unused `msg.value` either, so always end by returning any ETH left.
  const refundETH = encodeRefundETHCalldata();
  if (!cleanup.includes(refundETH)) {
    cleanup.push(refundETH);
  }
  const zapCalldata = encodeMulticallCalldata([
    ...vaultPrefix,
    ...nativePrefix,
    ...directPrefix,
    encodeZapInThisPayerCalldata({ ...params, refundTo: liquidityZap }),
    ...cleanup,
  ]);
  return allowFailure ? wrapZapAllowFailure(zapCalldata) : zapCalldata;
}

// ============ On-Chain Address Resolution & Simulation ============

/** Resolve the `MetricOmmPoolLiquidityZap` address from an explicit override or the chain registry. */
export async function resolveLiquidityZapAddress(params: {
  publicClient: PublicClient;
  liquidityZapAddress?: Address;
}): Promise<Address> {
  if (params.liquidityZapAddress) {
    return params.liquidityZapAddress;
  }
  const chainId = params.publicClient.chain?.id ?? (await params.publicClient.getChainId());
  return getAddressesOrThrow(chainId).liquidityZap;
}

/**
 * Simulate `MetricOmmPoolLiquidityZap.estimateZapSwap` via `eth_call` to preview the first swap
 * the zap would execute at the current pool state without moving funds.
 */
export async function estimateZapSwap(
  params: EstimateZapSwapParams,
): Promise<EstimateZapSwapResult> {
  const liquidityZap = await resolveLiquidityZapAddress({
    publicClient: params.publicClient,
    liquidityZapAddress: params.liquidityZapAddress,
  });

  const { result } = await params.publicClient.simulateContract({
    address: liquidityZap,
    abi: MetricOmmPoolLiquidityZapAbi,
    functionName: "estimateZapSwap",
    args: [toSolidityZapInParams(normalizeEstimateInput(params.params))],
  });

  const [swapNeeded, zeroForOne, amountIn] = result;
  return { swapNeeded, zeroForOne, amountIn };
}

/**
 * Simulate `MetricOmmPoolLiquidityZap.zapIn` via `eth_call` to preview exact deposited amounts,
 * swap deltas, refunds, deviation, and minted shares (use `amount0Deposited` / `amount1Deposited`
 * minus slippage to set `minAmount0Deposited` / `minAmount1Deposited`).
 */
export async function simulateZapIn(params: SimulateZapInParams): Promise<ZapInResult> {
  const liquidityZap = await resolveLiquidityZapAddress({
    publicClient: params.publicClient,
    liquidityZapAddress: params.liquidityZapAddress,
  });

  const { result } = await params.publicClient.simulateContract({
    address: liquidityZap,
    abi: MetricOmmPoolLiquidityZapAbi,
    functionName: "zapIn",
    args: [toSolidityZapInParams(params.params)],
    account: params.account,
    value: params.value,
  });

  return {
    swapCount: result.swapCount,
    swapDelta0: result.swapDelta0,
    swapDelta1: result.swapDelta1,
    amount0Deposited: result.amount0Deposited,
    amount1Deposited: result.amount1Deposited,
    refund0: result.refund0,
    refund1: result.refund1,
    deviationE6: result.deviationE6,
    shares: result.shares,
  };
}
