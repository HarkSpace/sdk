import { isAddressEqual, type Address, type Hex } from "viem";
import { getAddresses } from "../addresses.js";
import { PAYER_BALANCE } from "../constants.js";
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
import {
  encodeAddLiquidityExactSharesSelfCalldata,
  encodeAddLiquidityExactSharesSelfThisPayerCalldata,
  encodeAddLiquidityExactSharesWithOwnerCalldata,
  encodeAddLiquidityExactSharesWithOwnerThisPayerCalldata,
} from "./liquidityAddExactShares.js";
import {
  encodeAddLiquidityWeightedSelfCalldata,
  encodeAddLiquidityWeightedSelfThisPayerCalldata,
  encodeAddLiquidityWeightedWithOwnerCalldata,
  encodeAddLiquidityWeightedWithOwnerThisPayerCalldata,
} from "./liquidityAddWeighted.js";

type ExactSharesSelfParams = Parameters<typeof encodeAddLiquidityExactSharesSelfCalldata>[0];
type WeightedSelfParams = Parameters<typeof encodeAddLiquidityWeightedSelfCalldata>[0];

/**
 * How one pool leg (`token0` or `token1`) is funded for liquidity addition:
 * - `direct`: pool token as-is (plain ERC-20 or already-held ERC-4626 vault shares).
 * - `native`: native ETH sent via `msg.value` for a WETH leg (plus optional extra WETH pull).
 * - `erc4626Asset`: ERC-4626 underlying `asset` pulled from caller and wrapped into `vault` shares.
 * - `nativeErc4626Asset`: native ETH (plus optional WETH pull) wrapped into a WETH-backed ERC-4626 vault.
 */
export type LiquidityLegSettlement =
  | {
      kind: "direct";
      /** Pool token address; required when the other leg uses ERC-4626 so `ThisPayer` can `pull` & `sweepToken`. */
      token?: Address;
    }
  | {
      kind: "native";
      /** Optional additional WETH pulled from caller alongside `msg.value` in `ThisPayer` mode. */
      wethPullAmount?: bigint;
      /** WETH address; required when `wethPullAmount > 0n` in `ThisPayer` mode. */
      weth?: Address;
    }
  | {
      kind: "erc4626Asset";
      /** ERC-4626 vault address (the pool's token0 or token1). */
      vault: Address;
      /** Underlying ERC-20 (`vault.asset()`) pulled from caller and wrapped into `vault`. */
      asset: Address;
      /** Amount of `asset` to pull and wrap into `vault` shares. */
      amount: bigint;
      /** Optional existing `vault` shares to pull from caller and combine with newly wrapped shares. */
      sharesPullAmount?: bigint;
    }
  | {
      kind: "nativeErc4626Asset";
      /** WETH-backed ERC-4626 vault address (the pool's token0 or token1). */
      vault: Address;
      /** Optional additional WETH pulled from caller alongside `msg.value` before wrapping. */
      wethPullAmount?: bigint;
      /** WETH address; required when `wethPullAmount > 0n`. */
      weth?: Address;
      /** Optional existing `vault` shares to pull from caller and combine with newly wrapped shares. */
      sharesPullAmount?: bigint;
    };

export interface PrepareAddLiquidityExactSharesOptions {
  /** Exact-shares add parameters. Omit `owner` for caller-owned positions, or provide `owner` for explicit ownership. */
  params: ExactSharesSelfParams & { owner?: Address };
  /** LiquidityAdder address; required whenever either leg uses `erc4626Asset` or `nativeErc4626Asset`. */
  liquidityAdder?: Address;
  /** Settlement mode for `token0` (defaults to `{ kind: "direct" }`). */
  token0?: LiquidityLegSettlement;
  /** Settlement mode for `token1` (defaults to `{ kind: "direct" }`). */
  token1?: LiquidityLegSettlement;
  /** Recipient of unused tokens/assets/ETH in `ThisPayer` mode (defaults to `params.owner` when set). */
  refundRecipient?: Address;
  /** Optional chain ID used to resolve wrapped native token when validating native + ERC-4626 combinations. */
  chainId?: number;
  /** Optional wrapped native token address used to validate native + ERC-4626 combinations. */
  wrappedNative?: Address;
}

export interface PrepareAddLiquidityWeightedOptions {
  /** Weighted add parameters. Omit `owner` for caller-owned positions, or provide `owner` for explicit ownership. */
  params: WeightedSelfParams & { owner?: Address };
  /** LiquidityAdder address; required whenever either leg uses `erc4626Asset` or `nativeErc4626Asset`. */
  liquidityAdder?: Address;
  /** Settlement mode for `token0` (defaults to `{ kind: "direct" }`). */
  token0?: LiquidityLegSettlement;
  /** Settlement mode for `token1` (defaults to `{ kind: "direct" }`). */
  token1?: LiquidityLegSettlement;
  /** Recipient of unused tokens/assets/ETH in `ThisPayer` mode (defaults to `params.owner` when set). */
  refundRecipient?: Address;
  /** Optional chain ID used to resolve wrapped native token when validating native + ERC-4626 combinations. */
  chainId?: number;
  /** Optional wrapped native token address used to validate native + ERC-4626 combinations. */
  wrappedNative?: Address;
}

const DIRECT_LEG: LiquidityLegSettlement = { kind: "direct" };

function isNativeLeg(leg: LiquidityLegSettlement): boolean {
  return leg.kind === "native" || leg.kind === "nativeErc4626Asset";
}

function isVaultLeg(leg: LiquidityLegSettlement): boolean {
  return leg.kind === "erc4626Asset" || leg.kind === "nativeErc4626Asset";
}

function appendThisPayerLegCalls(
  leg: LiquidityLegSettlement,
  legLabel: "token0" | "token1",
  maxAmount: bigint,
  liquidityAdder: Address,
  refundRecipient: Address,
  vaultPrefix: Hex[],
  nativePrefix: Hex[],
  directPrefix: Hex[],
  cleanup: Hex[],
): void {
  if (leg.kind === "direct") {
    if (maxAmount === PAYER_BALANCE) {
      throw new Error(
        `${legLabel} cannot use PAYER_BALANCE with direct settlement; pass an explicit maxAmount`,
      );
    }
    if (maxAmount === 0n) return;
    if (!leg.token) {
      throw new Error(
        `${legLabel}.token is required for direct leg when the other leg uses ERC-4626 settlement`,
      );
    }
    directPrefix.push(encodePullCalldata(leg.token, maxAmount));
    cleanup.push(encodeSweepTokenCalldata(leg.token, 0n, refundRecipient));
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
    cleanup.push(encodeUnwrapWETH9Calldata(0n, refundRecipient));
    return;
  }

  if (leg.sharesPullAmount !== undefined && leg.sharesPullAmount < 0n) {
    throw new Error(`${legLabel}.sharesPullAmount must be non-negative`);
  }

  if (leg.kind === "erc4626Asset") {
    if (leg.amount <= 0n) {
      throw new Error(`${legLabel}.amount must be positive for erc4626Asset settlement`);
    }
    vaultPrefix.push(
      encodePullCalldata(leg.asset, leg.amount),
      encodeWrapERC4626Calldata(leg.vault, liquidityAdder),
    );
    if (leg.sharesPullAmount !== undefined && leg.sharesPullAmount > 0n) {
      vaultPrefix.push(encodePullCalldata(leg.vault, leg.sharesPullAmount));
    }
    cleanup.push(encodeUnwrapERC4626Calldata(leg.vault, refundRecipient));
    return;
  }

  if (leg.wethPullAmount !== undefined && leg.wethPullAmount > 0n) {
    if (!leg.weth) {
      throw new Error(`${legLabel}.weth is required when wethPullAmount > 0`);
    }
    vaultPrefix.push(encodePullCalldata(leg.weth, leg.wethPullAmount));
  }
  vaultPrefix.push(encodeWrapERC4626Calldata(leg.vault, liquidityAdder));
  if (leg.sharesPullAmount !== undefined && leg.sharesPullAmount > 0n) {
    vaultPrefix.push(encodePullCalldata(leg.vault, leg.sharesPullAmount));
  }
  cleanup.push(
    encodeUnwrapERC4626Calldata(leg.vault, liquidityAdder),
    encodeUnwrapWETH9Calldata(0n, refundRecipient),
    encodeRefundETHCalldata(),
  );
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

function assembleAddLiquidityCalldata(args: {
  token0: LiquidityLegSettlement;
  token1: LiquidityLegSettlement;
  maxAmountToken0: bigint;
  maxAmountToken1: bigint;
  liquidityAdder: Address | undefined;
  refundRecipient: Address | undefined;
  chainId: number | undefined;
  wrappedNative: Address | undefined;
  encodeDirectAdd: () => Hex;
  encodeThisPayerAdd: () => Hex;
}): Hex {
  const {
    token0,
    token1,
    maxAmountToken0,
    maxAmountToken1,
    liquidityAdder,
    refundRecipient,
    chainId,
    wrappedNative,
    encodeDirectAdd,
    encodeThisPayerAdd,
  } = args;

  if (isNativeLeg(token0) && isNativeLeg(token1)) {
    throw new Error("Cannot use native ETH settlement on both token0 and token1");
  }
  assertNoNativeWethVaultConflict(token0, token1, chainId, wrappedNative);
  assertNoNativeWethVaultConflict(token1, token0, chainId, wrappedNative);

  const needsThisPayer = isVaultLeg(token0) || isVaultLeg(token1);
  if (!needsThisPayer) {
    if (maxAmountToken0 === PAYER_BALANCE || maxAmountToken1 === PAYER_BALANCE) {
      throw new Error(
        "PAYER_BALANCE is only valid in ThisPayer (ERC-4626) mode; pass explicit maxAmountToken0/maxAmountToken1 for direct or native-only adds",
      );
    }
    const addCall = encodeDirectAdd();
    if (token0.kind === "native" || token1.kind === "native") {
      return encodeMulticallCalldata([addCall, encodeRefundETHCalldata()]);
    }
    return addCall;
  }

  if (!liquidityAdder) {
    throw new Error("liquidityAdder is required when either leg uses ERC-4626 settlement");
  }
  if (!refundRecipient) {
    throw new Error(
      "refundRecipient (or params.owner) is required when either leg uses ERC-4626 settlement",
    );
  }

  // Wrap vault legs before pulling direct legs so a direct leg sharing the vault's underlying
  // asset is not swallowed by wrapERC4626 (which deposits the adder's entire asset balance).
  const vaultPrefix: Hex[] = [];
  const nativePrefix: Hex[] = [];
  const directPrefix: Hex[] = [];
  const cleanup: Hex[] = [];
  appendThisPayerLegCalls(
    token0,
    "token0",
    maxAmountToken0,
    liquidityAdder,
    refundRecipient,
    vaultPrefix,
    nativePrefix,
    directPrefix,
    cleanup,
  );
  appendThisPayerLegCalls(
    token1,
    "token1",
    maxAmountToken1,
    liquidityAdder,
    refundRecipient,
    vaultPrefix,
    nativePrefix,
    directPrefix,
    cleanup,
  );

  // `multicall` does not reject unused `msg.value`, so always end by returning any ETH left.
  const refundETH = encodeRefundETHCalldata();
  if (!cleanup.includes(refundETH)) {
    cleanup.push(refundETH);
  }
  return encodeMulticallCalldata([
    ...vaultPrefix,
    ...nativePrefix,
    ...directPrefix,
    encodeThisPayerAdd(),
    ...cleanup,
  ]);
}

/**
 * Composable exact-shares liquidity addition calldata builder supporting `direct`, `native`,
 * `erc4626Asset`, and `nativeErc4626Asset` independently on `token0` and `token1`
 * (including `(native, erc4626Asset)` via `wrapETH`), for either caller-owned (`owner` omitted)
 * or explicit-owner positions.
 */
export function prepareAddLiquidityExactSharesCalldata(
  options: PrepareAddLiquidityExactSharesOptions,
): Hex {
  const {
    params,
    liquidityAdder,
    token0 = DIRECT_LEG,
    token1 = DIRECT_LEG,
    refundRecipient = params.owner,
    chainId,
    wrappedNative,
  } = options;

  return assembleAddLiquidityCalldata({
    token0,
    token1,
    maxAmountToken0: params.maxAmountToken0,
    maxAmountToken1: params.maxAmountToken1,
    liquidityAdder,
    refundRecipient,
    chainId,
    wrappedNative,
    encodeDirectAdd: () =>
      params.owner
        ? encodeAddLiquidityExactSharesWithOwnerCalldata({ ...params, owner: params.owner })
        : encodeAddLiquidityExactSharesSelfCalldata(params),
    encodeThisPayerAdd: () =>
      params.owner
        ? encodeAddLiquidityExactSharesWithOwnerThisPayerCalldata({
            ...params,
            owner: params.owner,
          })
        : encodeAddLiquidityExactSharesSelfThisPayerCalldata(params),
  });
}

/**
 * Composable weighted liquidity addition calldata builder supporting `direct`, `native`,
 * `erc4626Asset`, and `nativeErc4626Asset` independently on `token0` and `token1`
 * (including `(native, erc4626Asset)` via `wrapETH`), for either caller-owned (`owner` omitted)
 * or explicit-owner positions.
 */
export function prepareAddLiquidityWeightedCalldata(
  options: PrepareAddLiquidityWeightedOptions,
): Hex {
  const {
    params,
    liquidityAdder,
    token0 = DIRECT_LEG,
    token1 = DIRECT_LEG,
    refundRecipient = params.owner,
    chainId,
    wrappedNative,
  } = options;

  return assembleAddLiquidityCalldata({
    token0,
    token1,
    maxAmountToken0: params.maxAmountToken0,
    maxAmountToken1: params.maxAmountToken1,
    liquidityAdder,
    refundRecipient,
    chainId,
    wrappedNative,
    encodeDirectAdd: () =>
      params.owner
        ? encodeAddLiquidityWeightedWithOwnerCalldata({ ...params, owner: params.owner })
        : encodeAddLiquidityWeightedSelfCalldata(params),
    encodeThisPayerAdd: () =>
      params.owner
        ? encodeAddLiquidityWeightedWithOwnerThisPayerCalldata({ ...params, owner: params.owner })
        : encodeAddLiquidityWeightedSelfThisPayerCalldata(params),
  });
}
