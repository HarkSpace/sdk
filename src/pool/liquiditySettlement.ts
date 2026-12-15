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

type VaultTarget =
  | {
      /** ERC-4626 vault address (the pool's token0 or token1). */
      vault: Address;
      vaults?: never;
    }
  | {
      vault?: never;
      /**
       * Ordered ERC-4626 vault chain from innermost to outermost (`vaults[0]` wraps `asset` or WETH;
       * `vaults[vaults.length - 1]` is the pool's token0 or token1).
       */
      vaults: readonly Address[];
    };

/**
 * How one pool leg (`token0` or `token1`) is funded for liquidity addition:
 * - `direct`: pool token as-is (plain ERC-20 or already-held ERC-4626 vault shares).
 * - `native`: native ETH sent via `msg.value` for a WETH leg (plus optional extra WETH pull).
 * - `erc4626Asset`: ERC-4626 underlying `asset` pulled from caller and wrapped through `vault` or `vaults`.
 * - `nativeErc4626Asset`: native ETH (plus optional WETH pull) wrapped through a WETH-backed `vault` or `vaults`.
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
  | ({
      kind: "erc4626Asset";
      /** Underlying ERC-20 (`vault.asset()` / `vaults[0].asset()`) pulled from caller and wrapped. */
      asset: Address;
      /** Amount of `asset` to pull and wrap into vault shares. */
      amount: bigint;
      /** Optional existing pool-token vault shares to pull from caller and combine with newly wrapped shares. */
      sharesPullAmount?: bigint;
    } & VaultTarget)
  | ({
      kind: "nativeErc4626Asset";
      /** Optional additional WETH pulled from caller alongside `msg.value` before wrapping. */
      wethPullAmount?: bigint;
      /** WETH address; required when `wethPullAmount > 0n`. */
      weth?: Address;
      /** Optional existing pool-token vault shares to pull from caller and combine with newly wrapped shares. */
      sharesPullAmount?: bigint;
    } & VaultTarget);

export interface PrepareAddLiquidityExactSharesOptions {
  /** Exact-shares add parameters. Omit `owner` for caller-owned positions, or provide `owner` for explicit ownership. */
  params: ExactSharesSelfParams & { owner?: Address };
  /** LiquidityAdder address; required whenever either leg uses `erc4626Asset` or `nativeErc4626Asset`. */
  liquidityAdder?: Address;
  /** Settlement mode for `token0` (defaults to `{ kind: "direct" }`). */
  token0?: LiquidityLegSettlement;
  /** Settlement mode for `token1` (defaults to `{ kind: "direct" }`). */
  token1?: LiquidityLegSettlement;
  /** Recipient of unused tokens/assets/ETH in `ThisPayer` mode (defaults to `params.owner` when set). Must not be `liquidityAdder`. */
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
  /** Recipient of unused tokens/assets/ETH in `ThisPayer` mode (defaults to `params.owner` when set). Must not be `liquidityAdder`. */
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

type VaultLegSettlement = Extract<
  LiquidityLegSettlement,
  { kind: "erc4626Asset" | "nativeErc4626Asset" }
>;

function isVaultLeg(leg: LiquidityLegSettlement): leg is VaultLegSettlement {
  return leg.kind === "erc4626Asset" || leg.kind === "nativeErc4626Asset";
}

/**
 * Normalizes a vault leg's `vault` or `vaults` into a validated non-empty innermost-to-outermost
 * chain with distinct addresses (and not containing `asset` for `erc4626Asset`).
 * @internal
 */
export function resolveVaultChain(
  leg: VaultLegSettlement,
  legLabel: "token0" | "token1",
): readonly [Address, ...Address[]] {
  const hasVault = leg.vault !== undefined;
  const hasVaults = leg.vaults !== undefined;
  if (hasVault === hasVaults) {
    throw new Error(`${legLabel} must specify exactly one of vault or vaults`);
  }
  const chain: readonly Address[] = hasVaults ? leg.vaults! : [leg.vault!];
  if (chain.length === 0) {
    throw new Error(`${legLabel}.vaults must contain at least one vault`);
  }
  for (let i = 0; i < chain.length; i++) {
    if (leg.kind === "erc4626Asset" && isAddressEqual(chain[i]!, leg.asset)) {
      throw new Error(`${legLabel}.vaults cannot contain its own underlying asset`);
    }
    for (let j = i + 1; j < chain.length; j++) {
      if (isAddressEqual(chain[i]!, chain[j]!)) {
        throw new Error(`${legLabel}.vaults cannot contain duplicate vault addresses`);
      }
    }
  }
  return chain as readonly [Address, ...Address[]];
}

function chainContainsToken(tokens: readonly Address[], target: Address): boolean {
  return tokens.some((token) => isAddressEqual(token, target));
}

function legConsumesToken(
  leg: LiquidityLegSettlement,
  chain: readonly [Address, ...Address[]],
  target: Address,
): boolean {
  if (leg.kind === "erc4626Asset" && isAddressEqual(leg.asset, target)) {
    return true;
  }
  return chainContainsToken(chain.slice(0, -1), target);
}

/**
 * Computes `(wrapOrder, cleanupOrder)` for `ThisPayer` legs so nested or multi-wrapped ERC-4626
 * vaults always wrap outer-before-inner and unwrap inner-before-outer, regardless of pool token
 * order. Rejects duplicate final vaults and mutually nested vault cycles.
 * @internal
 */
export function resolveThisPayerLegOrders(
  token0: LiquidityLegSettlement,
  token1: LiquidityLegSettlement,
): { wrapOrder: readonly [0 | 1, 0 | 1]; cleanupOrder: readonly [0 | 1, 0 | 1] } {
  const chain0 = isVaultLeg(token0) ? resolveVaultChain(token0, "token0") : undefined;
  const chain1 = isVaultLeg(token1) ? resolveVaultChain(token1, "token1") : undefined;
  const final0 = chain0 ? chain0[chain0.length - 1] : undefined;
  const final1 = chain1 ? chain1[chain1.length - 1] : undefined;

  if (final0 && final1 && isAddressEqual(final0, final1)) {
    throw new Error("token0 and token1 cannot use the same ERC-4626 vault");
  }

  const token0ConsumesToken1 =
    chain0 !== undefined && final1 !== undefined && legConsumesToken(token0, chain0, final1);
  const token1ConsumesToken0 =
    chain1 !== undefined && final0 !== undefined && legConsumesToken(token1, chain1, final0);
  if (token0ConsumesToken1 && token1ConsumesToken0) {
    throw new Error("Cannot combine mutually nested ERC-4626 vaults on token0 and token1");
  }

  const wrapOrder: readonly [0 | 1, 0 | 1] = token1ConsumesToken0 ? [1, 0] : [0, 1];

  // For nested vault pairs, clean up inner before outer so multi-vault unwrapping onto the
  // contract cannot mix with the inner leg's leftover shares.
  if (token0ConsumesToken1 || token1ConsumesToken0) {
    return { wrapOrder, cleanupOrder: [wrapOrder[1], wrapOrder[0]] };
  }
  // If a direct leg's token is an intermediate vault in the other leg's multi-vault chain,
  // sweep the direct leg before the multi-vault leg unwraps back through that intermediate vault.
  if (
    token1.kind === "direct" &&
    token1.token &&
    chain0 !== undefined &&
    chainContainsToken(chain0.slice(0, -1), token1.token)
  ) {
    return { wrapOrder, cleanupOrder: [1, 0] };
  }
  return { wrapOrder, cleanupOrder: [0, 1] };
}

function appendThisPayerLegPrefix(
  leg: LiquidityLegSettlement,
  legLabel: "token0" | "token1",
  maxAmount: bigint,
  liquidityAdder: Address,
  vaultPrefix: Hex[],
  nativePrefix: Hex[],
  directPrefix: Hex[],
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
    if (leg.amount <= 0n) {
      throw new Error(`${legLabel}.amount must be positive for erc4626Asset settlement`);
    }
    vaultPrefix.push(encodePullCalldata(leg.asset, leg.amount));
    for (const vault of vaults) {
      vaultPrefix.push(encodeWrapERC4626Calldata(vault, liquidityAdder));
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
    vaultPrefix.push(encodeWrapERC4626Calldata(vault, liquidityAdder));
  }
  if (leg.sharesPullAmount !== undefined && leg.sharesPullAmount > 0n) {
    vaultPrefix.push(encodePullCalldata(vaults[vaults.length - 1]!, leg.sharesPullAmount));
  }
}

function appendThisPayerLegCleanup(
  leg: LiquidityLegSettlement,
  legLabel: "token0" | "token1",
  maxAmount: bigint,
  liquidityAdder: Address,
  refundRecipient: Address,
  cleanup: Hex[],
): void {
  if (leg.kind === "direct") {
    if (maxAmount === 0n) return;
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
      cleanup.push(encodeUnwrapERC4626Calldata(vaults[i]!, liquidityAdder));
    }
    cleanup.push(encodeUnwrapERC4626Calldata(vaults[0], refundRecipient));
    return;
  }
  for (let i = vaults.length - 1; i >= 0; i--) {
    cleanup.push(encodeUnwrapERC4626Calldata(vaults[i]!, liquidityAdder));
  }
  cleanup.push(encodeUnwrapWETH9Calldata(0n, refundRecipient), encodeRefundETHCalldata());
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
  if (isAddressEqual(refundRecipient, liquidityAdder)) {
    throw new Error("refundRecipient cannot be the liquidityAdder contract");
  }

  // Wrap vault legs before pulling direct legs so a direct leg sharing the vault's underlying
  // asset is not swallowed by wrapERC4626 (which deposits the adder's entire asset balance).
  // For nested vaults, wrap the leg consuming the other vault's shares first regardless of token order.
  const vaultPrefix: Hex[] = [];
  const nativePrefix: Hex[] = [];
  const directPrefix: Hex[] = [];
  const cleanup: Hex[] = [];
  const legs = [
    { leg: token0, label: "token0" as const, maxAmount: maxAmountToken0 },
    { leg: token1, label: "token1" as const, maxAmount: maxAmountToken1 },
  ] as const;
  const { wrapOrder, cleanupOrder } = resolveThisPayerLegOrders(token0, token1);
  for (const idx of wrapOrder) {
    const { leg, label, maxAmount } = legs[idx];
    appendThisPayerLegPrefix(
      leg,
      label,
      maxAmount,
      liquidityAdder,
      vaultPrefix,
      nativePrefix,
      directPrefix,
    );
  }
  for (const idx of cleanupOrder) {
    const { leg, label, maxAmount } = legs[idx];
    appendThisPayerLegCleanup(leg, label, maxAmount, liquidityAdder, refundRecipient, cleanup);
  }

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
