import { isAddressEqual, type Address, type Hex } from "viem";
import { getAddressesOrThrow } from "../addresses.js";
import { PAYER_BALANCE } from "../constants.js";
import {
  encodeMulticallCalldata,
  encodePullCalldata,
  encodeRefundETHCalldata,
  encodeSweepTokenCalldata,
  encodeUnwrapERC4626Calldata,
  encodeUnwrapWETH9Calldata,
  encodeWrapERC4626Calldata,
} from "../peripheryPayments/index.js";
import { encodeExternalSwapCalldata } from "./externalSwap.js";
import { toExternalSwapParams } from "./paramTransforms.js";
import { assertValidMinGas, encodeSequenceCalldata } from "./sequence.js";
import {
  encodeExactInputCalldata,
  encodeExactInputSingleCalldata,
  encodeExactInputSingleThisPayerCalldata,
  encodeExactInputThisPayerCalldata,
  encodeExactOutputCalldata,
  encodeExactOutputSingleCalldata,
  encodeExactOutputSingleThisPayerCalldata,
  encodeExactOutputThisPayerCalldata,
} from "./swap.js";
import {
  OnStepFailure,
  OnStepSuccess,
  type ExactInputParams,
  type ExactInputSingleParams,
  type ExactOutputParams,
  type ExactOutputSingleParams,
  type ExternalSwapFallback,
  type ExternalSwapParams,
} from "./types.js";
import { assertWrappedNativeToken } from "./wrappedNative.js";

/**
 * How the caller supplies the swap input relative to the pool's `tokenIn`:
 * - `direct`: pool's `tokenIn` as-is (plain ERC-20 or already-held ERC-4626 vault shares). With
 *   `direct` input and `direct` output the builder returns the plain swap call, which does not
 *   refund ETH: send it with `value: 0`.
 * - `native`: native ETH sent via `msg.value` (wrapped to WETH by the router; unused ETH refunded).
 * - `erc4626Asset`: ERC-4626 underlying `asset` pulled from caller and wrapped into `tokenIn` vault shares.
 * - `nativeErc4626Asset`: native ETH (plus optional WETH pull) wrapped into a WETH-backed ERC-4626 vault.
 */
export type SwapInputSettlement =
  | { kind: "direct" }
  | { kind: "native" }
  | {
      kind: "erc4626Asset";
      /** Underlying ERC-20 (`vault.asset()`) pulled from the caller and wrapped into vault shares. */
      asset: Address;
      /** Exact-in underlying amount to pull & wrap, or exact-out maximum underlying amount. */
      amount: bigint;
      /** Optional existing vault shares (`poolTokenIn`) pulled from the caller and combined with newly wrapped shares. */
      sharesPullAmount?: bigint;
    }
  | {
      kind: "nativeErc4626Asset";
      /** Optional additional WETH pulled from caller alongside `msg.value` before wrapping into the vault. */
      wethPullAmount?: bigint;
      /** WETH address (optional when `chainId` or `wrappedNative` is provided). */
      asset?: Address;
      /** Optional existing vault shares (`poolTokenIn`) pulled from the caller and combined with newly wrapped shares. */
      sharesPullAmount?: bigint;
    };

/**
 * How the swap output is delivered relative to the pool's `tokenOut`:
 * - `direct`: pool's `tokenOut` as-is (plain ERC-20 or ERC-4626 vault shares).
 * - `native`: unwrap WETH to native ETH and send to `params.recipient`.
 * - `erc4626Asset`: redeem `tokenOut` vault shares into underlying `asset` for `params.recipient`.
 * - `nativeErc4626Asset`: redeem WETH-backed vault shares into WETH and unwrap to native ETH.
 */
export type SwapOutputSettlement =
  | { kind: "direct" }
  | {
      kind: "native";
      /** Minimum WETH/ETH output; defaults to `params.amountOutMinimum` (exact-in) or `params.amountOut` (exact-out). */
      amountOutMinimum?: bigint;
    }
  | {
      kind: "erc4626Asset";
      /** Underlying ERC-20 (`vault.asset()`). Required when `amountOutMinimum > 0n` or for underlying external fallback. */
      asset?: Address;
      /**
       * Minimum underlying asset output enforced via `unwrapERC4626(vault, router)` + `sweepToken`.
       * Pass `0n` explicitly to opt out of an asset-level minimum (only vault share count is checked).
       */
      amountOutMinimum: bigint;
    }
  | {
      kind: "nativeErc4626Asset";
      /** Optional vault underlying asset (`vault.asset()`); validated against wrapped native when `chainId` or `wrappedNative` is available. */
      asset?: Address;
      /**
       * Minimum ETH output enforced via `unwrapERC4626(vault, router)` + `unwrapWETH9`.
       * Pass `0n` explicitly to opt out; a positive value also causes a non-WETH vault to revert on-chain.
       */
      amountOutMinimum: bigint;
    };

/** External-swap fallback configuration for settlement-aware swap builders. */
export interface SwapSettlementFallback extends ExternalSwapFallback {
  /**
   * Override `tokenIn` for the external aggregator (defaults to user-facing underlying token when `tradesVaultShares` is false).
   * With `nativeErc4626Asset` input, an explicit WETH `tokenIn` gets unspent input back as ETH only
   * when WETH can be resolved from `chainId`, `wrappedNative` or `input.asset`; otherwise it comes
   * back as WETH. Pass `chainId` or `wrappedNative` to get ETH.
   */
  tokenIn?: Address;
  /** Override `tokenOut` for the external aggregator (defaults to user-facing underlying token when `tradesVaultShares` is false). */
  tokenOut?: Address;
  /** Override `amountInMaximum` for the external aggregator. */
  amountInMaximum?: bigint;
  /** Override `amountOutMinimum` for the external aggregator. */
  amountOutMinimum?: bigint;
  /**
   * Set `true` if the external aggregator trades the ERC-4626 vault shares instead of the underlying asset.
   * Defaults to `false` (external aggregator trades the user's underlying asset directly).
   * Note: with `tradesVaultShares: true`, `externalSwap` spends the literal `amountInMaximum` (not
   * `PAYER_BALANCE`); pass an explicit `fallback.amountInMaximum` bounded by the minted shares when
   * wrapping underlying assets that may round down on deposit/transfer.
   */
  tradesVaultShares?: boolean;
}

export interface PrepareSwapSettlementBase<TParams> {
  params: TParams;
  /** SimpleRouter address; required whenever wrapping/unwrapping or using native/ERC-4626 output. */
  simpleRouter?: Address;
  /** Input settlement mode (defaults to `{ kind: "direct" }`). */
  input?: SwapInputSettlement;
  /** Output settlement mode (defaults to `{ kind: "direct" }`). */
  output?: SwapOutputSettlement;
  /**
   * Recipient of unspent ERC-4626 input after the swap, as the underlying asset or ETH. Defaults to
   * `params.recipient`; set it to the payer whenever the payer and `params.recipient` differ.
   */
  refundRecipient?: Address;
  /** Optional chain ID to validate/resolve wrapped native token (pass `null` to skip validation). */
  chainId?: number | null;
  /** Optional explicit wrapped native token address (pass `null` to skip validation). */
  wrappedNative?: Address | null;
  /** Optional external-swap fallback executed in a `sequence` if the primary swap reverts. */
  fallback?: SwapSettlementFallback;
  /**
   * Optional minimum `gasleft()` floor enforced via `Sequence.requireGas(minGas)`.
   * When `minGas > 0n`, wraps both fallback and primary-only swaps in `sequence`.
   */
  minGas?: bigint;
}

const DIRECT_INPUT: SwapInputSettlement = { kind: "direct" };
const DIRECT_OUTPUT: SwapOutputSettlement = { kind: "direct" };

function isNativeFamily(kind: SwapInputSettlement["kind"] | SwapOutputSettlement["kind"]): boolean {
  return kind === "native" || kind === "nativeErc4626Asset";
}

function isVaultInput(input: SwapInputSettlement): boolean {
  return input.kind === "erc4626Asset" || input.kind === "nativeErc4626Asset";
}

function resolveOptionalWrappedNative(
  chainId: number | null,
  wrappedNative: Address | null,
  explicit?: Address,
): Address | undefined {
  if (explicit) return explicit;
  if (wrappedNative !== null) return wrappedNative;
  if (chainId !== null) return getAddressesOrThrow(chainId).wrappedNative;
  return undefined;
}

function requireSimpleRouter(simpleRouter: Address | undefined, reason: string): Address {
  if (!simpleRouter) {
    throw new Error(`simpleRouter is required for ${reason}`);
  }
  return simpleRouter;
}

function buildInputPrefixCalls(
  input: SwapInputSettlement,
  poolTokenIn: Address,
  simpleRouter: Address | undefined,
  chainId: number | null,
  wrappedNative: Address | null,
): Hex[] {
  if (input.kind === "direct") return [];
  if (input.kind === "native") {
    assertWrappedNativeToken(poolTokenIn, chainId, wrappedNative, "tokenIn");
    return [];
  }
  if (input.kind === "erc4626Asset") {
    if (input.amount <= 0n) {
      throw new Error("erc4626Asset input amount must be positive");
    }
    if (input.sharesPullAmount !== undefined && input.sharesPullAmount < 0n) {
      throw new Error("erc4626Asset sharesPullAmount must be non-negative");
    }
    const router = requireSimpleRouter(simpleRouter, "erc4626Asset input settlement");
    const calls: Hex[] = [
      encodePullCalldata(input.asset, input.amount),
      encodeWrapERC4626Calldata(poolTokenIn, router),
    ];
    if (input.sharesPullAmount !== undefined && input.sharesPullAmount > 0n) {
      calls.push(encodePullCalldata(poolTokenIn, input.sharesPullAmount));
    }
    return calls;
  }
  if (input.sharesPullAmount !== undefined && input.sharesPullAmount < 0n) {
    throw new Error("nativeErc4626Asset sharesPullAmount must be non-negative");
  }
  if (input.wethPullAmount !== undefined && input.wethPullAmount < 0n) {
    throw new Error("nativeErc4626Asset wethPullAmount must be non-negative");
  }
  const router = requireSimpleRouter(simpleRouter, "nativeErc4626Asset input settlement");
  if (input.asset) {
    const knownWeth = resolveOptionalWrappedNative(chainId, wrappedNative);
    if (knownWeth && !isAddressEqual(input.asset, knownWeth)) {
      throw new Error(
        `nativeErc4626Asset input.asset (${input.asset}) does not match wrapped native token (${knownWeth})`,
      );
    }
  }
  const calls: Hex[] = [];
  if (input.wethPullAmount !== undefined && input.wethPullAmount > 0n) {
    const weth = resolveOptionalWrappedNative(chainId, wrappedNative, input.asset);
    if (!weth) {
      throw new Error(
        "nativeErc4626Asset input with wethPullAmount requires asset, wrappedNative, or chainId",
      );
    }
    calls.push(encodePullCalldata(weth, input.wethPullAmount));
  }
  calls.push(encodeWrapERC4626Calldata(poolTokenIn, router));
  if (input.sharesPullAmount !== undefined && input.sharesPullAmount > 0n) {
    calls.push(encodePullCalldata(poolTokenIn, input.sharesPullAmount));
  }
  return calls;
}

function buildOutputSuffixCalls(
  output: SwapOutputSettlement,
  poolTokenOut: Address,
  recipient: Address,
  defaultMinOut: bigint,
  simpleRouter: Address | undefined,
  chainId: number | null,
  wrappedNative: Address | null,
): Hex[] {
  if (output.kind === "direct") return [];
  if (output.kind === "native") {
    assertWrappedNativeToken(poolTokenOut, chainId, wrappedNative, "tokenOut");
    requireSimpleRouter(simpleRouter, "native output settlement");
    return [encodeUnwrapWETH9Calldata(output.amountOutMinimum ?? defaultMinOut, recipient)];
  }
  if (output.kind === "erc4626Asset") {
    const router = requireSimpleRouter(simpleRouter, "erc4626Asset output settlement");
    if (output.amountOutMinimum < 0n) {
      throw new Error("erc4626Asset output amountOutMinimum must be non-negative");
    }
    if (output.amountOutMinimum > 0n) {
      if (!output.asset) {
        throw new Error(
          "erc4626Asset output with amountOutMinimum > 0 requires asset for sweepToken",
        );
      }
      return [
        encodeUnwrapERC4626Calldata(poolTokenOut, router),
        encodeSweepTokenCalldata(output.asset, output.amountOutMinimum, recipient),
      ];
    }
    return [encodeUnwrapERC4626Calldata(poolTokenOut, recipient)];
  }
  const router = requireSimpleRouter(simpleRouter, "nativeErc4626Asset output settlement");
  if (output.amountOutMinimum < 0n) {
    throw new Error("nativeErc4626Asset output amountOutMinimum must be non-negative");
  }
  if (output.asset) {
    const weth = resolveOptionalWrappedNative(chainId, wrappedNative);
    if (weth && !isAddressEqual(output.asset, weth)) {
      throw new Error(
        `nativeErc4626Asset output.asset (${output.asset}) does not match wrapped native token (${weth})`,
      );
    }
  }
  return [
    encodeUnwrapERC4626Calldata(poolTokenOut, router),
    encodeUnwrapWETH9Calldata(output.amountOutMinimum, recipient),
  ];
}

/**
 * Returns unspent input to the caller. Vault inputs are always cleaned up: exact-output swaps
 * leave the unused shares, and a single-hop exact-input swap can stop early at `priceLimitX64`
 * or when the pool runs out of liquidity, leaving the rest of the wrapped shares on the router.
 * Both unwraps are no-ops when the router holds no shares.
 */
function buildInputCleanupCalls(
  input: SwapInputSettlement,
  poolTokenIn: Address,
  refundRecipient: Address,
  simpleRouter: Address | undefined,
): Hex[] {
  if (input.kind === "native") {
    return [encodeRefundETHCalldata()];
  }
  if (input.kind === "nativeErc4626Asset") {
    const router = requireSimpleRouter(simpleRouter, "nativeErc4626Asset input refund");
    return [
      encodeUnwrapERC4626Calldata(poolTokenIn, router),
      encodeUnwrapWETH9Calldata(0n, refundRecipient),
      encodeRefundETHCalldata(),
    ];
  }
  if (input.kind === "erc4626Asset") {
    return [encodeUnwrapERC4626Calldata(poolTokenIn, refundRecipient)];
  }
  return [];
}

/**
 * Appends `refundETH` unless the calls already include it. Inside `multicall` and `sequence` the
 * router does not reject unused `msg.value`, so ETH attached to a call that does not spend it
 * would otherwise stay on the router for the next caller. No settlement step after the swap
 * spends ETH, so one `refundETH` anywhere after it is enough. A no-op when the router holds no ETH.
 */
function withTrailingEthRefund(calls: Hex[]): Hex[] {
  const refund = encodeRefundETHCalldata();
  return calls.includes(refund) ? calls : [...calls, refund];
}

/**
 * Settlement calls run on the router's whole balance of a token, so the input refund must not
 * also catch the output. Reject a route that ends in its own input vault share token when either
 * side settles through the router.
 */
function assertDistinctSettlementTokens(
  input: SwapInputSettlement,
  output: SwapOutputSettlement,
  poolTokenIn: Address,
  poolTokenOut: Address,
): void {
  if (
    isVaultInput(input) &&
    output.kind !== "direct" &&
    isAddressEqual(poolTokenIn, poolTokenOut)
  ) {
    throw new Error(
      "ERC-4626 input settlement cannot be combined with output settlement when the route starts and ends in the same token",
    );
  }
}

/**
 * The output settlement after an external swap consumes a specific token on the router: WETH for
 * a native unwrap, or the pool's output vault for a redemption. A `fallback.tokenOut` override
 * that delivers anything else would leave the whole output on the router, so reject it.
 */
function assertFallbackTokenOutSettles(expected: Address, tokenOut: Address, what: string): void {
  if (!isAddressEqual(tokenOut, expected)) {
    throw new Error(
      `fallback.tokenOut (${tokenOut}) must be ${expected} because the fallback output is settled as ${what}`,
    );
  }
}

/**
 * `refundAsNative` returns unused external-swap input as ETH, which only makes sense when that
 * input is wrapped native. An overridden non-WETH `fallback.tokenIn` must not request it.
 */
function resolveFallbackRefundAsNative(
  input: SwapInputSettlement,
  fallback: SwapSettlementFallback,
  tokenIn: Address,
  poolTokenIn: Address,
  chainId: number | null,
  wrappedNative: Address | null,
): boolean {
  if (!isNativeFamily(input.kind)) return false;
  if (!fallback.tokenIn) return true;
  // `native` input means the pool's input token is wrapped native; a vault input needs it resolved.
  const weth =
    input.kind === "native"
      ? poolTokenIn
      : resolveOptionalWrappedNative(
          chainId,
          wrappedNative,
          input.kind === "nativeErc4626Asset" ? input.asset : undefined,
        );
  return weth !== undefined && isAddressEqual(tokenIn, weth);
}

function buildFallbackMulticall(
  baseExternalParams: ExternalSwapParams,
  fallback: SwapSettlementFallback,
  input: SwapInputSettlement,
  output: SwapOutputSettlement,
  poolTokenIn: Address,
  poolTokenOut: Address,
  recipient: Address,
  refundRecipient: Address,
  simpleRouter: Address | undefined,
  chainId: number | null,
  wrappedNative: Address | null,
): Hex {
  if (fallback.tradesVaultShares) {
    const useThisPayer = isVaultInput(input);
    if (useThisPayer && fallback.amountInMaximum === undefined) {
      throw new Error(
        "fallback.amountInMaximum is required when tradesVaultShares is true with an ERC-4626 input",
      );
    }
    const swapRecipient =
      output.kind === "direct"
        ? recipient
        : requireSimpleRouter(simpleRouter, "fallback output settlement");
    const extParams: ExternalSwapParams = {
      ...baseExternalParams,
      tokenIn: fallback.tokenIn ?? baseExternalParams.tokenIn,
      tokenOut: fallback.tokenOut ?? baseExternalParams.tokenOut,
      amountInMaximum: fallback.amountInMaximum ?? baseExternalParams.amountInMaximum,
      amountOutMinimum: fallback.amountOutMinimum ?? baseExternalParams.amountOutMinimum,
      recipient: swapRecipient,
    };
    if (useThisPayer && !isAddressEqual(extParams.tokenIn, poolTokenIn)) {
      throw new Error(
        `fallback.tokenIn (${extParams.tokenIn}) must be the pool input vault ${poolTokenIn} when tradesVaultShares spends the wrapped ERC-4626 input`,
      );
    }
    if (output.kind !== "direct") {
      assertFallbackTokenOutSettles(
        poolTokenOut,
        extParams.tokenOut,
        `${output.kind} from the pool output token`,
      );
    }
    const prefix = buildInputPrefixCalls(input, poolTokenIn, simpleRouter, chainId, wrappedNative);
    const swapCall = encodeExternalSwapCalldata(
      fallback.executor,
      extParams,
      useThisPayer,
      input.kind === "native" &&
        resolveFallbackRefundAsNative(
          input,
          fallback,
          extParams.tokenIn,
          poolTokenIn,
          chainId,
          wrappedNative,
        ),
    );
    // The external swap delivers WETH here, so `fallback.amountOutMinimum` (same units) takes
    // precedence over `output.amountOutMinimum` for the unwrap, as in the underlying-asset branch.
    const fallbackOutput: SwapOutputSettlement =
      output.kind === "native" && fallback.amountOutMinimum !== undefined
        ? { kind: "native", amountOutMinimum: fallback.amountOutMinimum }
        : output;
    const outputSuffix = buildOutputSuffixCalls(
      fallbackOutput,
      poolTokenOut,
      recipient,
      extParams.amountOutMinimum,
      simpleRouter,
      chainId,
      wrappedNative,
    );
    const cleanup = buildInputCleanupCalls(input, poolTokenIn, refundRecipient, simpleRouter);
    // Refund unspent input before redeeming the output; see prepareSwapWithSettlement.
    return encodeMulticallCalldata(
      withTrailingEthRefund([...prefix, swapCall, ...cleanup, ...outputSuffix]),
    );
  }

  // Default: external aggregator trades the user's underlying assets directly.
  let tokenIn = fallback.tokenIn ?? baseExternalParams.tokenIn;
  if (!fallback.tokenIn) {
    if (input.kind === "erc4626Asset") {
      tokenIn = input.asset;
    } else if (input.kind === "nativeErc4626Asset") {
      const weth = resolveOptionalWrappedNative(chainId, wrappedNative, input.asset);
      if (!weth) {
        throw new Error(
          "fallback with nativeErc4626Asset input requires fallback.tokenIn, input.asset, wrappedNative, or chainId",
        );
      }
      tokenIn = weth;
    }
  }

  let tokenOut = fallback.tokenOut ?? baseExternalParams.tokenOut;
  if (!fallback.tokenOut) {
    if (output.kind === "erc4626Asset") {
      if (!output.asset) {
        throw new Error(
          "fallback with erc4626Asset output requires output.asset or fallback.tokenOut",
        );
      }
      tokenOut = output.asset;
    } else if (output.kind === "nativeErc4626Asset") {
      const weth = resolveOptionalWrappedNative(chainId, wrappedNative, output.asset);
      if (!weth) {
        throw new Error(
          "fallback with nativeErc4626Asset output requires fallback.tokenOut, output.asset, wrappedNative, or chainId",
        );
      }
      tokenOut = weth;
    }
  }

  // Never silently reuse pool-side vault-share amounts when the fallback token is in different units.
  let amountInMaximum: bigint;
  if (fallback.amountInMaximum !== undefined) {
    amountInMaximum = fallback.amountInMaximum;
  } else if (
    input.kind === "erc4626Asset" &&
    (input.sharesPullAmount === undefined || input.sharesPullAmount === 0n)
  ) {
    amountInMaximum = input.amount;
  } else if (!isAddressEqual(tokenIn, poolTokenIn)) {
    throw new Error(
      "fallback.amountInMaximum is required when the fallback input token differs from the pool token (or combines sharesPullAmount)",
    );
  } else {
    amountInMaximum = baseExternalParams.amountInMaximum;
  }

  let amountOutMinimum: bigint;
  if (fallback.amountOutMinimum !== undefined) {
    amountOutMinimum = fallback.amountOutMinimum;
  } else if (
    (output.kind === "erc4626Asset" ||
      output.kind === "nativeErc4626Asset" ||
      output.kind === "native") &&
    output.amountOutMinimum !== undefined &&
    output.amountOutMinimum > 0n
  ) {
    amountOutMinimum = output.amountOutMinimum;
  } else if (!isAddressEqual(tokenOut, poolTokenOut)) {
    throw new Error(
      "fallback.amountOutMinimum (or a positive output.amountOutMinimum) is required when the fallback output token differs from the pool token",
    );
  } else {
    amountOutMinimum = baseExternalParams.amountOutMinimum;
  }

  const nativeOut = isNativeFamily(output.kind);
  if (fallback.tokenOut && nativeOut) {
    // `native` output means the pool's output token is wrapped native; a vault output needs it resolved.
    const weth =
      output.kind === "nativeErc4626Asset"
        ? resolveOptionalWrappedNative(chainId, wrappedNative, output.asset)
        : poolTokenOut;
    if (!weth) {
      throw new Error(
        "fallback.tokenOut with nativeErc4626Asset output requires output.asset, wrappedNative, or chainId to validate it",
      );
    }
    assertFallbackTokenOutSettles(weth, tokenOut, "native ETH");
  }
  const swapRecipient = nativeOut
    ? requireSimpleRouter(simpleRouter, "fallback native output unwrap")
    : recipient;

  const extParams: ExternalSwapParams = {
    ...baseExternalParams,
    tokenIn,
    tokenOut,
    amountInMaximum,
    amountOutMinimum,
    recipient: swapRecipient,
  };

  const calls: Hex[] = [
    encodeExternalSwapCalldata(
      fallback.executor,
      extParams,
      false,
      resolveFallbackRefundAsNative(input, fallback, tokenIn, poolTokenIn, chainId, wrappedNative),
    ),
  ];
  if (nativeOut) {
    calls.push(encodeUnwrapWETH9Calldata(amountOutMinimum, recipient));
  }
  return encodeMulticallCalldata(withTrailingEthRefund(calls));
}

function prepareSwapWithSettlement(args: {
  poolTokenIn: Address;
  poolTokenOut: Address;
  recipient: Address;
  defaultMinOut: bigint;
  simpleRouter: Address | undefined;
  input: SwapInputSettlement;
  output: SwapOutputSettlement;
  refundRecipient: Address;
  chainId: number | null;
  wrappedNative: Address | null;
  encodePrimarySwap: (useThisPayer: boolean, swapRecipient: Address) => Hex;
  fallback?: SwapSettlementFallback;
  minGas?: bigint;
  baseExternalParams?: ExternalSwapParams;
}): Hex {
  const {
    poolTokenIn,
    poolTokenOut,
    recipient,
    defaultMinOut,
    simpleRouter,
    input,
    output,
    refundRecipient,
    chainId,
    wrappedNative,
    encodePrimarySwap,
    fallback,
    minGas,
    baseExternalParams,
  } = args;

  if (minGas !== undefined) {
    assertValidMinGas(minGas);
  }
  if (isNativeFamily(input.kind) && isNativeFamily(output.kind)) {
    throw new Error("Cannot use native ETH settlement for both swap input and output");
  }

  assertDistinctSettlementTokens(input, output, poolTokenIn, poolTokenOut);

  const useThisPayer = isVaultInput(input);
  const swapRecipient =
    output.kind === "direct"
      ? recipient
      : requireSimpleRouter(simpleRouter, `${output.kind} output settlement`);

  const prefix = buildInputPrefixCalls(input, poolTokenIn, simpleRouter, chainId, wrappedNative);
  const coreCall = encodePrimarySwap(useThisPayer, swapRecipient);
  const outputSuffix = buildOutputSuffixCalls(
    output,
    poolTokenOut,
    recipient,
    defaultMinOut,
    simpleRouter,
    chainId,
    wrappedNative,
  );
  const cleanup = buildInputCleanupCalls(input, poolTokenIn, refundRecipient, simpleRouter);

  // Refund unspent input before redeeming the output. Redemption and `sweepToken` act on the
  // router's whole balance, so when the output vault's underlying is the input vault share token
  // the unspent input would otherwise be swept to the output recipient and counted toward its minimum.
  const calls = [...prefix, coreCall, ...cleanup, ...outputSuffix];
  const enforceMinGas = minGas !== undefined && minGas > 0n;
  if (!fallback && calls.length === 1 && !enforceMinGas) {
    return calls[0]!;
  }
  const primaryMulticall = encodeMulticallCalldata(withTrailingEthRefund(calls));
  if (!fallback) {
    return enforceMinGas
      ? encodeSequenceCalldata(
          [
            {
              data: primaryMulticall,
              onSuccess: OnStepSuccess.STOP,
              onFailure: OnStepFailure.REVERT,
            },
          ],
          { minGas },
        )
      : primaryMulticall;
  }
  const fallbackMulticall = buildFallbackMulticall(
    baseExternalParams!,
    fallback,
    input,
    output,
    poolTokenIn,
    poolTokenOut,
    recipient,
    refundRecipient,
    simpleRouter,
    chainId,
    wrappedNative,
  );

  return encodeSequenceCalldata(
    [
      { data: primaryMulticall, onSuccess: OnStepSuccess.STOP, onFailure: OnStepFailure.CONTINUE },
      { data: fallbackMulticall, onSuccess: OnStepSuccess.STOP, onFailure: OnStepFailure.REVERT },
    ],
    { minGas },
  );
}

/**
 * Composable single-hop exact-input swap calldata builder supporting `direct`, `native`,
 * `erc4626Asset`, and `nativeErc4626Asset` on either side, plus optional external-swap `fallback`.
 */
export function prepareExactInputSingleSwapCalldata(
  options: PrepareSwapSettlementBase<ExactInputSingleParams>,
): Hex {
  const {
    params,
    simpleRouter,
    input = DIRECT_INPUT,
    output = DIRECT_OUTPUT,
    refundRecipient = params.recipient,
    chainId = null,
    wrappedNative = null,
    fallback,
    minGas,
  } = options;

  return prepareSwapWithSettlement({
    poolTokenIn: params.tokenIn,
    poolTokenOut: params.tokenOut,
    recipient: params.recipient,
    defaultMinOut: params.amountOutMinimum,
    simpleRouter,
    input,
    output,
    refundRecipient,
    chainId,
    wrappedNative,
    fallback,
    minGas,
    baseExternalParams: fallback ? toExternalSwapParams(params, fallback) : undefined,
    encodePrimarySwap: (useThisPayer, swapRecipient) =>
      useThisPayer
        ? encodeExactInputSingleThisPayerCalldata({
            ...params,
            amountIn: PAYER_BALANCE,
            recipient: swapRecipient,
          })
        : encodeExactInputSingleCalldata({ ...params, recipient: swapRecipient }),
  });
}

/**
 * Composable multihop exact-input swap calldata builder supporting `direct`, `native`,
 * `erc4626Asset`, and `nativeErc4626Asset` on either side, plus optional external-swap `fallback`.
 */
export function prepareExactInputSwapCalldata(
  options: PrepareSwapSettlementBase<ExactInputParams>,
): Hex {
  const {
    params,
    simpleRouter,
    input = DIRECT_INPUT,
    output = DIRECT_OUTPUT,
    refundRecipient = params.recipient,
    chainId = null,
    wrappedNative = null,
    fallback,
    minGas,
  } = options;

  const poolTokenIn = params.tokens[0];
  const poolTokenOut = params.tokens[params.tokens.length - 1];
  if (!poolTokenIn || !poolTokenOut) {
    throw new Error("ExactInputParams.tokens must contain at least 2 tokens");
  }

  return prepareSwapWithSettlement({
    poolTokenIn,
    poolTokenOut,
    recipient: params.recipient,
    defaultMinOut: params.amountOutMinimum,
    simpleRouter,
    input,
    output,
    refundRecipient,
    chainId,
    wrappedNative,
    fallback,
    minGas,
    baseExternalParams: fallback ? toExternalSwapParams(params, fallback) : undefined,
    encodePrimarySwap: (useThisPayer, swapRecipient) =>
      useThisPayer
        ? encodeExactInputThisPayerCalldata({
            ...params,
            amountIn: PAYER_BALANCE,
            recipient: swapRecipient,
          })
        : encodeExactInputCalldata({ ...params, recipient: swapRecipient }),
  });
}

/**
 * Composable single-hop exact-output swap calldata builder supporting `direct`, `native`,
 * `erc4626Asset`, and `nativeErc4626Asset` on either side, plus optional external-swap `fallback`.
 */
export function prepareExactOutputSingleSwapCalldata(
  options: PrepareSwapSettlementBase<ExactOutputSingleParams>,
): Hex {
  const {
    params,
    simpleRouter,
    input = DIRECT_INPUT,
    output = DIRECT_OUTPUT,
    refundRecipient = params.recipient,
    chainId = null,
    wrappedNative = null,
    fallback,
    minGas,
  } = options;

  return prepareSwapWithSettlement({
    poolTokenIn: params.tokenIn,
    poolTokenOut: params.tokenOut,
    recipient: params.recipient,
    defaultMinOut: params.amountOut,
    simpleRouter,
    input,
    output,
    refundRecipient,
    chainId,
    wrappedNative,
    fallback,
    minGas,
    baseExternalParams: fallback ? toExternalSwapParams(params, fallback) : undefined,
    encodePrimarySwap: (useThisPayer, swapRecipient) =>
      useThisPayer
        ? encodeExactOutputSingleThisPayerCalldata({ ...params, recipient: swapRecipient })
        : encodeExactOutputSingleCalldata({ ...params, recipient: swapRecipient }),
  });
}

/**
 * Composable multihop exact-output swap calldata builder supporting `direct`, `native`,
 * `erc4626Asset`, and `nativeErc4626Asset` on either side, plus optional external-swap `fallback`.
 */
export function prepareExactOutputSwapCalldata(
  options: PrepareSwapSettlementBase<ExactOutputParams>,
): Hex {
  const {
    params,
    simpleRouter,
    input = DIRECT_INPUT,
    output = DIRECT_OUTPUT,
    refundRecipient = params.recipient,
    chainId = null,
    wrappedNative = null,
    fallback,
    minGas,
  } = options;

  const poolTokenIn = params.tokens[0];
  const poolTokenOut = params.tokens[params.tokens.length - 1];
  if (!poolTokenIn || !poolTokenOut) {
    throw new Error("ExactOutputParams.tokens must contain at least 2 tokens");
  }

  return prepareSwapWithSettlement({
    poolTokenIn,
    poolTokenOut,
    recipient: params.recipient,
    defaultMinOut: params.amountOut,
    simpleRouter,
    input,
    output,
    refundRecipient,
    chainId,
    wrappedNative,
    fallback,
    minGas,
    baseExternalParams: fallback ? toExternalSwapParams(params, fallback) : undefined,
    encodePrimarySwap: (useThisPayer, swapRecipient) =>
      useThisPayer
        ? encodeExactOutputThisPayerCalldata({ ...params, recipient: swapRecipient })
        : encodeExactOutputCalldata({ ...params, recipient: swapRecipient }),
  });
}
