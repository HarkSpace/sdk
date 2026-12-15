import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { decodeFunctionData, encodeFunctionData, getAddress, type Hex } from "viem";
import { MetricOmmPoolLiquidityAdderAbi, MetricOmmSimpleRouterAbi } from "../src/abis/index.js";
import * as sdk from "../src/index.js";

const ROUTER = getAddress("0x00000000000000000000000000000000000000aa");
const ADDER = getAddress("0x00000000000000000000000000000000000000bb");
const POOL = getAddress("0x0000000000000000000000000000000000000001");
const POOL_2 = getAddress("0x0000000000000000000000000000000000000002");
const WETH = getAddress("0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2");
const USDC = getAddress("0x0000000000000000000000000000000000000010");
const ASSET_A = getAddress("0x0000000000000000000000000000000000000011");
const VAULT_A = getAddress("0x0000000000000000000000000000000000000021");
const ASSET_B = getAddress("0x0000000000000000000000000000000000000012");
const VAULT_B = getAddress("0x0000000000000000000000000000000000000022");
const WETH_VAULT = getAddress("0x0000000000000000000000000000000000000023");
const RECIPIENT = getAddress("0x00000000000000000000000000000000000000cc");
const REFUND_TO = getAddress("0x00000000000000000000000000000000000000dd");
const OWNER = getAddress("0x00000000000000000000000000000000000000ee");
const EXECUTOR = getAddress("0x00000000000000000000000000000000000000f1");
const EXT_ROUTER = getAddress("0x00000000000000000000000000000000000000f2");

function decodeRouterMulticall(data: Hex) {
  const outer = decodeFunctionData({ abi: MetricOmmSimpleRouterAbi, data });
  assert.equal(outer.functionName, "multicall");
  const calls = outer.args[0] as readonly Hex[];
  return calls.map((call) => decodeFunctionData({ abi: MetricOmmSimpleRouterAbi, data: call }));
}

function decodeAdderMulticall(data: Hex) {
  const outer = decodeFunctionData({ abi: MetricOmmPoolLiquidityAdderAbi, data });
  assert.equal(outer.functionName, "multicall");
  const calls = outer.args[0] as readonly Hex[];
  return calls.map((call) =>
    decodeFunctionData({ abi: MetricOmmPoolLiquidityAdderAbi, data: call }),
  );
}

describe("encodeWrapETHCalldata", () => {
  it("matches viem encoding on SimpleRouter and LiquidityAdder", () => {
    const viaSdk = sdk.encodeWrapETHCalldata();
    assert.equal(
      viaSdk,
      encodeFunctionData({ abi: MetricOmmSimpleRouterAbi, functionName: "wrapETH" }),
    );
    assert.equal(
      viaSdk,
      encodeFunctionData({ abi: MetricOmmPoolLiquidityAdderAbi, functionName: "wrapETH" }),
    );
  });
});

describe("composable swap settlement builders", () => {
  const baseExactInSingle: sdk.ExactInputSingleParams = {
    pool: POOL,
    tokenIn: VAULT_A,
    tokenOut: VAULT_B,
    zeroForOne: true,
    amountIn: 1_000n,
    amountOutMinimum: 900n,
    recipient: RECIPIENT,
    deadline: 999n,
    priceLimitX64: 0n,
  };

  const baseExactOutSingle: sdk.ExactOutputSingleParams = {
    pool: POOL,
    tokenIn: VAULT_A,
    tokenOut: VAULT_B,
    zeroForOne: true,
    amountOut: 500n,
    amountInMaximum: 600n,
    recipient: RECIPIENT,
    deadline: 999n,
    priceLimitX64: 0n,
  };

  it("direct -> direct emits a single direct swap call without multicall", () => {
    const data = sdk.prepareExactInputSingleSwapCalldata({ params: baseExactInSingle });
    assert.equal(data, sdk.encodeExactInputSingleCalldata(baseExactInSingle));
  });

  it("native -> direct and direct -> native match nativeSwap helpers", () => {
    const nativeInParams = { ...baseExactInSingle, tokenIn: WETH, tokenOut: USDC };
    assert.equal(
      sdk.prepareExactInputSingleSwapCalldata({
        params: nativeInParams,
        input: { kind: "native" },
        wrappedNative: WETH,
      }),
      sdk.prepareExactInputSingleSupportingNativePaymentCalldata(nativeInParams, null, WETH),
    );

    // The settlement builder also returns stray ETH, which the legacy unwrap helper does not.
    const nativeOutParams = { ...baseExactInSingle, tokenIn: USDC, tokenOut: WETH };
    const legacySteps = decodeRouterMulticall(
      sdk.prepareExactInputSingleAndUnwrapCalldata(nativeOutParams, ROUTER, null, WETH),
    );
    const settlementSteps = decodeRouterMulticall(
      sdk.prepareExactInputSingleSwapCalldata({
        params: nativeOutParams,
        simpleRouter: ROUTER,
        output: { kind: "native" },
        wrappedNative: WETH,
      }),
    );
    assert.deepEqual(settlementSteps.slice(0, -1), legacySteps);
    assert.equal(settlementSteps.at(-1)!.functionName, "refundETH");
  });

  it("erc4626Asset -> erc4626Asset (exact-in) pulls, wraps, swaps PAYER_BALANCE, unwraps, sweeps, and returns unspent input", () => {
    const data = sdk.prepareExactInputSingleSwapCalldata({
      params: baseExactInSingle,
      simpleRouter: ROUTER,
      input: { kind: "erc4626Asset", asset: ASSET_A, amount: 1_234n },
      output: { kind: "erc4626Asset", asset: ASSET_B, amountOutMinimum: 850n },
    });

    const steps = decodeRouterMulticall(data);
    assert.deepEqual(
      steps.map((s) => s.functionName),
      [
        "pull",
        "wrapERC4626",
        "exactInputSingleThisPayer",
        "unwrapERC4626",
        "unwrapERC4626",
        "sweepToken",
        "refundETH",
      ],
    );
    assert.deepEqual(steps[0]!.args, [ASSET_A, 1_234n]);
    assert.deepEqual(steps[1]!.args, [VAULT_A, ROUTER]);
    const swapArgs = steps[2]!.args[0] as { amountIn: bigint; recipient: string };
    assert.equal(swapArgs.amountIn, sdk.PAYER_BALANCE);
    assert.equal(swapArgs.recipient.toLowerCase(), ROUTER.toLowerCase());
    // A partial fill leaves wrapped input on the router; return it before redeeming the output.
    assert.deepEqual(steps[3]!.args, [VAULT_A, RECIPIENT]);
    assert.deepEqual(steps[4]!.args, [VAULT_B, ROUTER]);
    assert.deepEqual(steps[5]!.args, [ASSET_B, 850n, RECIPIENT]);
  });

  it("erc4626Asset -> erc4626Asset (exact-out) keeps literal amountInMaximum and unwraps leftover input", () => {
    const data = sdk.prepareExactOutputSingleSwapCalldata({
      params: baseExactOutSingle,
      simpleRouter: ROUTER,
      input: { kind: "erc4626Asset", asset: ASSET_A, amount: 700n },
      output: { kind: "erc4626Asset", amountOutMinimum: 0n },
      refundRecipient: REFUND_TO,
    });

    const steps = decodeRouterMulticall(data);
    assert.deepEqual(
      steps.map((s) => s.functionName),
      [
        "pull",
        "wrapERC4626",
        "exactOutputSingleThisPayer",
        "unwrapERC4626",
        "unwrapERC4626",
        "refundETH",
      ],
    );
    const swapArgs = steps[2]!.args[0] as { amountInMaximum: bigint; recipient: string };
    assert.equal(swapArgs.amountInMaximum, 600n);
    assert.equal(swapArgs.recipient.toLowerCase(), ROUTER.toLowerCase());
    assert.deepEqual(steps[3]!.args, [VAULT_A, REFUND_TO]);
    assert.deepEqual(steps[4]!.args, [VAULT_B, RECIPIENT]);
  });

  it("native -> erc4626Asset uses standard swap, unwraps output, and refunds ETH", () => {
    const params = { ...baseExactInSingle, tokenIn: WETH, tokenOut: VAULT_B };
    const data = sdk.prepareExactInputSingleSwapCalldata({
      params,
      simpleRouter: ROUTER,
      input: { kind: "native" },
      output: { kind: "erc4626Asset", amountOutMinimum: 0n },
      wrappedNative: WETH,
    });

    const steps = decodeRouterMulticall(data);
    assert.deepEqual(
      steps.map((s) => s.functionName),
      ["exactInputSingle", "refundETH", "unwrapERC4626"],
    );
    assert.deepEqual(steps[2]!.args, [VAULT_B, RECIPIENT]);
  });

  it("erc4626Asset -> native wraps input, swaps ThisPayer, and unwraps WETH9", () => {
    const params = { ...baseExactInSingle, tokenIn: VAULT_A, tokenOut: WETH };
    const data = sdk.prepareExactInputSingleSwapCalldata({
      params,
      simpleRouter: ROUTER,
      input: { kind: "erc4626Asset", asset: ASSET_A, amount: 500n },
      output: { kind: "native" },
      wrappedNative: WETH,
    });

    const steps = decodeRouterMulticall(data);
    assert.deepEqual(
      steps.map((s) => s.functionName),
      [
        "pull",
        "wrapERC4626",
        "exactInputSingleThisPayer",
        "unwrapERC4626",
        "unwrapWETH9",
        "refundETH",
      ],
    );
    assert.deepEqual(steps[3]!.args, [VAULT_A, RECIPIENT]);
    assert.deepEqual(steps[4]!.args, [900n, RECIPIENT]);
  });

  it("nativeErc4626Asset input (with optional WETH pull) and multihop exact-in / exact-out work", () => {
    const multiIn: sdk.ExactInputParams = {
      tokens: [WETH_VAULT, USDC, VAULT_B],
      pools: [POOL, POOL_2],
      extensionDatas: ["0x", "0x"],
      zeroForOneBitMap: sdk.encodeZeroForOneBitMap([true, false]),
      amountIn: 1_000n,
      amountOutMinimum: 800n,
      recipient: RECIPIENT,
      deadline: 999n,
    };
    const inData = sdk.prepareExactInputSwapCalldata({
      params: multiIn,
      simpleRouter: ROUTER,
      input: { kind: "nativeErc4626Asset", wethPullAmount: 250n },
      output: { kind: "erc4626Asset", amountOutMinimum: 0n },
      wrappedNative: WETH,
    });
    const inSteps = decodeRouterMulticall(inData);
    assert.deepEqual(
      inSteps.map((s) => s.functionName),
      [
        "pull",
        "wrapERC4626",
        "exactInputThisPayer",
        "unwrapERC4626",
        "unwrapWETH9",
        "refundETH",
        "unwrapERC4626",
      ],
    );
    assert.deepEqual(inSteps[0]!.args, [WETH, 250n]);
    assert.deepEqual(inSteps[1]!.args, [WETH_VAULT, ROUTER]);
    assert.deepEqual(inSteps[3]!.args, [WETH_VAULT, ROUTER]);
    assert.deepEqual(inSteps[4]!.args, [0n, RECIPIENT]);
    assert.deepEqual(inSteps[6]!.args, [VAULT_B, RECIPIENT]);

    const multiOut: sdk.ExactOutputParams = {
      tokens: [WETH_VAULT, USDC, VAULT_B],
      pools: [POOL, POOL_2],
      extensionDatas: ["0x", "0x"],
      zeroForOneBitMap: sdk.encodeZeroForOneBitMap([true, false]),
      amountOut: 500n,
      amountInMaximum: 900n,
      recipient: RECIPIENT,
      deadline: 999n,
    };
    const outData = sdk.prepareExactOutputSwapCalldata({
      params: multiOut,
      simpleRouter: ROUTER,
      input: { kind: "nativeErc4626Asset" },
      output: { kind: "direct" },
      refundRecipient: REFUND_TO,
    });
    const outSteps = decodeRouterMulticall(outData);
    assert.deepEqual(
      outSteps.map((s) => s.functionName),
      ["wrapERC4626", "exactOutputThisPayer", "unwrapERC4626", "unwrapWETH9", "refundETH"],
    );
    assert.deepEqual(outSteps[2]!.args, [WETH_VAULT, ROUTER]);
    assert.deepEqual(outSteps[3]!.args, [0n, REFUND_TO]);
  });

  it("fallback wraps primary + underlying externalSwap in a sequence by default", () => {
    const data = sdk.prepareExactInputSingleSwapCalldata({
      params: baseExactInSingle,
      simpleRouter: ROUTER,
      input: { kind: "erc4626Asset", asset: ASSET_A, amount: 1_234n },
      output: { kind: "erc4626Asset", asset: ASSET_B, amountOutMinimum: 850n },
      fallback: {
        executor: EXECUTOR,
        externalRouter: EXT_ROUTER,
        externalRouterCalldata: "0x1234",
      },
    });

    const seq = decodeFunctionData({ abi: MetricOmmSimpleRouterAbi, data });
    assert.equal(seq.functionName, "sequence");
    const seqCalls = seq.args[0] as readonly { data: Hex }[];
    assert.equal(seqCalls.length, 2);

    const primarySteps = decodeRouterMulticall(seqCalls[0]!.data);
    assert.deepEqual(
      primarySteps.map((s) => s.functionName),
      [
        "pull",
        "wrapERC4626",
        "exactInputSingleThisPayer",
        "unwrapERC4626",
        "unwrapERC4626",
        "sweepToken",
        "refundETH",
      ],
    );

    const fallbackSteps = decodeRouterMulticall(seqCalls[1]!.data);
    assert.deepEqual(
      fallbackSteps.map((s) => s.functionName),
      ["externalSwap", "refundETH"],
    );
    const [executor, payerIsRouter, refundAsNative, extParams] = fallbackSteps[0]!.args as [
      string,
      boolean,
      boolean,
      {
        tokenIn: string;
        tokenOut: string;
        amountInMaximum: bigint;
        amountOutMinimum: bigint;
        recipient: string;
      },
    ];
    assert.equal(executor.toLowerCase(), EXECUTOR.toLowerCase());
    assert.equal(payerIsRouter, false);
    assert.equal(refundAsNative, false);
    assert.equal(extParams.tokenIn.toLowerCase(), ASSET_A.toLowerCase());
    assert.equal(extParams.tokenOut.toLowerCase(), ASSET_B.toLowerCase());
    assert.equal(extParams.amountInMaximum, 1_234n);
    assert.equal(extParams.amountOutMinimum, 850n);
    assert.equal(extParams.recipient.toLowerCase(), RECIPIENT.toLowerCase());
  });

  it("fallback with tradesVaultShares wraps/unwraps around externalSwap(payerIsRouter=true)", () => {
    const data = sdk.prepareExactInputSingleSwapCalldata({
      params: baseExactInSingle,
      simpleRouter: ROUTER,
      input: { kind: "erc4626Asset", asset: ASSET_A, amount: 1_234n },
      output: { kind: "erc4626Asset", asset: ASSET_B, amountOutMinimum: 850n },
      refundRecipient: REFUND_TO,
      fallback: {
        executor: EXECUTOR,
        externalRouter: EXT_ROUTER,
        externalRouterCalldata: "0x1234",
        tradesVaultShares: true,
        amountInMaximum: 1_200n,
      },
    });

    const seq = decodeFunctionData({ abi: MetricOmmSimpleRouterAbi, data });
    const seqCalls = seq.args[0] as readonly { data: Hex }[];
    const fallbackSteps = decodeRouterMulticall(seqCalls[1]!.data);
    assert.deepEqual(
      fallbackSteps.map((s) => s.functionName),
      [
        "pull",
        "wrapERC4626",
        "externalSwap",
        "unwrapERC4626",
        "unwrapERC4626",
        "sweepToken",
        "refundETH",
      ],
    );
    assert.equal(fallbackSteps[2]!.args[1], true); // payerIsRouter
    assert.deepEqual(fallbackSteps[3]!.args, [VAULT_A, REFUND_TO]);
    assert.deepEqual(fallbackSteps[4]!.args, [VAULT_B, ROUTER]);
  });

  it("rejects invalid swap settlement configurations", () => {
    assert.throws(
      () =>
        sdk.prepareExactInputSingleSwapCalldata({
          params: { ...baseExactInSingle, tokenIn: WETH, tokenOut: WETH },
          simpleRouter: ROUTER,
          input: { kind: "native" },
          output: { kind: "native" },
        }),
      /both swap input and output/,
    );
    assert.throws(
      () =>
        sdk.prepareExactInputSingleSwapCalldata({
          params: baseExactInSingle,
          simpleRouter: ROUTER,
          output: { kind: "erc4626Asset", amountOutMinimum: 100n },
        }),
      /requires asset for sweepToken/,
    );
    assert.throws(
      () =>
        sdk.prepareExactInputSingleSwapCalldata({
          params: baseExactInSingle,
          input: { kind: "erc4626Asset", asset: ASSET_A, amount: 100n },
        }),
      /simpleRouter is required/,
    );
    assert.throws(
      () =>
        sdk.prepareExactInputSingleSwapCalldata({
          params: baseExactInSingle,
          simpleRouter: ROUTER,
          input: { kind: "erc4626Asset", asset: ASSET_A, amount: 1_000n },
          fallback: {
            executor: EXECUTOR,
            externalRouter: EXT_ROUTER,
            externalRouterCalldata: "0x1234",
            tradesVaultShares: true,
          },
        }),
      /fallback\.amountInMaximum is required when tradesVaultShares is true/,
    );
    assert.throws(
      () =>
        sdk.prepareExactInputSingleSwapCalldata({
          params: { ...baseExactInSingle, tokenIn: VAULT_A },
          simpleRouter: ROUTER,
          input: { kind: "nativeErc4626Asset", asset: ASSET_A },
          wrappedNative: WETH,
        }),
      /does not match wrapped native token/,
    );
    assert.throws(
      () =>
        sdk.prepareExactInputSingleSwapCalldata({
          params: { ...baseExactInSingle, tokenOut: VAULT_B },
          simpleRouter: ROUTER,
          output: { kind: "nativeErc4626Asset", asset: ASSET_B, amountOutMinimum: 100n },
          wrappedNative: WETH,
        }),
      /does not match wrapped native token/,
    );
    assert.throws(
      () =>
        sdk.prepareExactInputSingleSwapCalldata({
          params: { ...baseExactInSingle, tokenOut: WETH_VAULT },
          simpleRouter: ROUTER,
          output: { kind: "nativeErc4626Asset", amountOutMinimum: -1n },
          wrappedNative: WETH,
        }),
      /amountOutMinimum must be non-negative/,
    );
  });

  it("erc4626Asset and nativeErc4626Asset inputs support combining sharesPullAmount", () => {
    const data = sdk.prepareExactInputSingleSwapCalldata({
      params: baseExactInSingle,
      simpleRouter: ROUTER,
      input: { kind: "erc4626Asset", asset: ASSET_A, amount: 1_000n, sharesPullAmount: 250n },
    });
    const steps = decodeRouterMulticall(data);
    assert.deepEqual(
      steps.map((s) => s.functionName),
      ["pull", "wrapERC4626", "pull", "exactInputSingleThisPayer", "unwrapERC4626", "refundETH"],
    );
    assert.deepEqual(steps[0]!.args, [ASSET_A, 1_000n]);
    assert.deepEqual(steps[1]!.args, [VAULT_A, ROUTER]);
    assert.deepEqual(steps[2]!.args, [VAULT_A, 250n]);

    const nativeData = sdk.prepareExactInputSingleSwapCalldata({
      params: { ...baseExactInSingle, tokenIn: WETH_VAULT },
      simpleRouter: ROUTER,
      input: { kind: "nativeErc4626Asset", sharesPullAmount: 300n },
    });
    const nativeSteps = decodeRouterMulticall(nativeData);
    assert.deepEqual(
      nativeSteps.map((s) => s.functionName),
      [
        "wrapERC4626",
        "pull",
        "exactInputSingleThisPayer",
        "unwrapERC4626",
        "unwrapWETH9",
        "refundETH",
      ],
    );
    assert.deepEqual(nativeSteps[1]!.args, [WETH_VAULT, 300n]);
  });

  it("fallback rejects missing explicit amounts when fallback tokens differ from pool vault shares", () => {
    const baseFallback = {
      executor: EXECUTOR,
      externalRouter: EXT_ROUTER,
      externalRouterCalldata: "0x1234" as const,
    };

    // nativeErc4626Asset input switches tokenIn to WETH -> requires fallback.amountInMaximum
    assert.throws(
      () =>
        sdk.prepareExactInputSingleSwapCalldata({
          params: { ...baseExactInSingle, tokenIn: WETH_VAULT, tokenOut: USDC },
          simpleRouter: ROUTER,
          input: { kind: "nativeErc4626Asset" },
          wrappedNative: WETH,
          fallback: baseFallback,
        }),
      /fallback\.amountInMaximum is required/,
    );

    // erc4626Asset output with amountOutMinimum = 0n (opt-out) must NOT silently pass 0n to the external fallback
    assert.throws(
      () =>
        sdk.prepareExactInputSingleSwapCalldata({
          params: { ...baseExactInSingle, tokenIn: USDC, tokenOut: VAULT_B },
          simpleRouter: ROUTER,
          output: { kind: "erc4626Asset", asset: ASSET_B, amountOutMinimum: 0n },
          fallback: baseFallback,
        }),
      /fallback\.amountOutMinimum/,
    );

    // erc4626Asset input with sharesPullAmount -> input.amount alone under-counts total input
    assert.throws(
      () =>
        sdk.prepareExactInputSingleSwapCalldata({
          params: { ...baseExactInSingle, tokenIn: VAULT_A, tokenOut: USDC },
          simpleRouter: ROUTER,
          input: { kind: "erc4626Asset", asset: ASSET_A, amount: 1_000n, sharesPullAmount: 250n },
          fallback: baseFallback,
        }),
      /fallback\.amountInMaximum is required/,
    );

    // Providing explicit underlying fallback amounts succeeds
    const ok = sdk.prepareExactInputSingleSwapCalldata({
      params: { ...baseExactInSingle, tokenIn: WETH_VAULT, tokenOut: VAULT_B },
      simpleRouter: ROUTER,
      input: { kind: "nativeErc4626Asset" },
      output: { kind: "erc4626Asset", asset: ASSET_B, amountOutMinimum: 750n },
      wrappedNative: WETH,
      fallback: {
        ...baseFallback,
        amountInMaximum: 1_500n,
        amountOutMinimum: 750n,
      },
    });
    const seq = decodeFunctionData({ abi: MetricOmmSimpleRouterAbi, data: ok });
    const seqCalls = seq.args[0] as readonly { data: Hex }[];
    const fallbackSteps = decodeRouterMulticall(seqCalls[1]!.data);
    const extParams = fallbackSteps[0]!.args[3] as {
      tokenIn: string;
      tokenOut: string;
      amountInMaximum: bigint;
      amountOutMinimum: bigint;
    };
    assert.equal(extParams.tokenIn, WETH);
    assert.equal(extParams.tokenOut, ASSET_B);
    assert.equal(extParams.amountInMaximum, 1_500n);
    assert.equal(extParams.amountOutMinimum, 750n);
  });

  it("supports minGas on both fallback and primary-only swap sequences", () => {
    const withFallback = sdk.prepareExactInputSingleSwapCalldata({
      params: baseExactInSingle,
      simpleRouter: ROUTER,
      input: { kind: "erc4626Asset", asset: ASSET_A, amount: 1_234n },
      output: { kind: "erc4626Asset", asset: ASSET_B, amountOutMinimum: 850n },
      fallback: {
        executor: EXECUTOR,
        externalRouter: EXT_ROUTER,
        externalRouterCalldata: "0x1234",
      },
      minGas: 750_000n,
    });
    const seqFallback = decodeFunctionData({ abi: MetricOmmSimpleRouterAbi, data: withFallback });
    assert.equal(seqFallback.functionName, "sequence");
    const fallbackCalls = seqFallback.args[0] as readonly {
      data: Hex;
      onSuccess: number;
      onFailure: number;
    }[];
    assert.equal(fallbackCalls.length, 3);
    assert.equal(fallbackCalls[0]!.data, sdk.encodeRequireGasCalldata(750_000n));
    assert.equal(fallbackCalls[0]!.onSuccess, sdk.OnStepSuccess.CONTINUE);
    assert.equal(fallbackCalls[0]!.onFailure, sdk.OnStepFailure.REVERT);

    const primaryOnly = sdk.prepareExactInputSingleSwapCalldata({
      params: baseExactInSingle,
      minGas: 500_000n,
    });
    const seqPrimary = decodeFunctionData({ abi: MetricOmmSimpleRouterAbi, data: primaryOnly });
    assert.equal(seqPrimary.functionName, "sequence");
    const primaryCalls = seqPrimary.args[0] as readonly {
      data: Hex;
      onSuccess: number;
      onFailure: number;
    }[];
    assert.equal(primaryCalls.length, 2);
    assert.equal(primaryCalls[0]!.data, sdk.encodeRequireGasCalldata(500_000n));
    assert.equal(primaryCalls[0]!.onSuccess, sdk.OnStepSuccess.CONTINUE);
    assert.equal(primaryCalls[0]!.onFailure, sdk.OnStepFailure.REVERT);
    assert.equal(
      primaryCalls[1]!.data,
      sdk.encodeMulticallCalldata([
        sdk.encodeExactInputSingleCalldata(baseExactInSingle),
        sdk.encodeRefundETHCalldata(),
      ]),
    );
    assert.equal(primaryCalls[1]!.onSuccess, sdk.OnStepSuccess.STOP);
    assert.equal(primaryCalls[1]!.onFailure, sdk.OnStepFailure.REVERT);

    assert.equal(
      sdk.prepareExactInputSingleSwapCalldata({ params: baseExactInSingle, minGas: 0n }),
      sdk.encodeExactInputSingleCalldata(baseExactInSingle),
    );
    assert.throws(
      () => sdk.prepareExactInputSingleSwapCalldata({ params: baseExactInSingle, minGas: -1n }),
      /non-negative/,
    );
  });
});

describe("swap settlement fallback precedence and validation", () => {
  const baseFallback = {
    executor: EXECUTOR,
    externalRouter: EXT_ROUTER,
    externalRouterCalldata: "0x1234" as const,
  };
  const exactIn: sdk.ExactInputSingleParams = {
    pool: POOL,
    tokenIn: VAULT_A,
    tokenOut: WETH,
    zeroForOne: true,
    amountIn: 1_000n,
    amountOutMinimum: 900n,
    recipient: RECIPIENT,
    deadline: 999n,
    priceLimitX64: 0n,
  };

  function fallbackSteps(data: Hex) {
    const seq = decodeFunctionData({ abi: MetricOmmSimpleRouterAbi, data });
    assert.equal(seq.functionName, "sequence");
    const seqCalls = seq.args[0] as readonly { data: Hex }[];
    return decodeRouterMulticall(seqCalls[1]!.data);
  }

  it("fallback.amountOutMinimum sets the native unwrap minimum in both fallback modes", () => {
    for (const tradesVaultShares of [false, true]) {
      const steps = fallbackSteps(
        sdk.prepareExactInputSingleSwapCalldata({
          params: exactIn,
          simpleRouter: ROUTER,
          input: { kind: "erc4626Asset", asset: ASSET_A, amount: 1_000n },
          output: { kind: "native", amountOutMinimum: 500n },
          wrappedNative: WETH,
          fallback: {
            ...baseFallback,
            tradesVaultShares,
            amountInMaximum: 1_000n,
            amountOutMinimum: 700n,
          },
        }),
      );
      const unwrap = steps.find((step) => step.functionName === "unwrapWETH9");
      assert.deepEqual(unwrap!.args, [700n, RECIPIENT], `tradesVaultShares=${tradesVaultShares}`);
      const swap = steps.find((step) => step.functionName === "externalSwap");
      assert.equal((swap!.args[3] as { amountOutMinimum: bigint }).amountOutMinimum, 700n);
    }
  });

  it("output.amountOutMinimum still applies to the native unwrap when the fallback sets none", () => {
    const steps = fallbackSteps(
      sdk.prepareExactInputSingleSwapCalldata({
        params: exactIn,
        simpleRouter: ROUTER,
        input: { kind: "erc4626Asset", asset: ASSET_A, amount: 1_000n },
        output: { kind: "native", amountOutMinimum: 500n },
        wrappedNative: WETH,
        fallback: { ...baseFallback, tradesVaultShares: true, amountInMaximum: 1_000n },
      }),
    );
    const unwrap = steps.find((step) => step.functionName === "unwrapWETH9");
    assert.deepEqual(unwrap!.args, [500n, RECIPIENT]);
  });

  it("nativeErc4626Asset output uses output.asset as the fallback token without chainId or wrappedNative", () => {
    const steps = fallbackSteps(
      sdk.prepareExactInputSingleSwapCalldata({
        params: { ...exactIn, tokenIn: USDC, tokenOut: WETH_VAULT },
        simpleRouter: ROUTER,
        output: { kind: "nativeErc4626Asset", asset: WETH, amountOutMinimum: 400n },
        fallback: { ...baseFallback, amountInMaximum: 1_000n },
      }),
    );
    const swap = steps.find((step) => step.functionName === "externalSwap");
    assert.equal((swap!.args[3] as { tokenOut: string }).tokenOut, WETH);
  });

  it("requests a native refund only when the fallback input is wrapped native", () => {
    const nativeIn = { ...exactIn, tokenIn: WETH, tokenOut: USDC };
    const refundAsNative = (fallback: sdk.SwapSettlementFallback) => {
      const steps = fallbackSteps(
        sdk.prepareExactInputSingleSwapCalldata({
          params: nativeIn,
          simpleRouter: ROUTER,
          input: { kind: "native" },
          wrappedNative: WETH,
          fallback,
        }),
      );
      return steps.find((step) => step.functionName === "externalSwap")!.args[2];
    };

    assert.equal(refundAsNative(baseFallback), true);
    assert.equal(refundAsNative({ ...baseFallback, tokenIn: WETH }), true);
    assert.equal(
      refundAsNative({ ...baseFallback, tokenIn: USDC, amountInMaximum: 1_000n }),
      false,
    );
    assert.equal(
      refundAsNative({
        ...baseFallback,
        tokenIn: USDC,
        amountInMaximum: 1_000n,
        tradesVaultShares: true,
      }),
      false,
    );

    // Without chainId or wrappedNative, a native input's pool token is the wrapped native token.
    const noWethHint = fallbackSteps(
      sdk.prepareExactInputSingleSwapCalldata({
        params: nativeIn,
        simpleRouter: ROUTER,
        input: { kind: "native" },
        fallback: { ...baseFallback, tokenIn: WETH },
      }),
    );
    assert.equal(noWethHint.find((step) => step.functionName === "externalSwap")!.args[2], true);
  });

  it("rejects a fallback.tokenOut the output settlement cannot consume", () => {
    const vaultIn = { kind: "erc4626Asset", asset: ASSET_A, amount: 1_000n } as const;
    const build = (
      params: sdk.ExactInputSingleParams,
      output: sdk.SwapOutputSettlement,
      fallback: sdk.SwapSettlementFallback,
      chain: { wrappedNative?: typeof WETH } = { wrappedNative: WETH },
    ) =>
      sdk.prepareExactInputSingleSwapCalldata({
        params,
        simpleRouter: ROUTER,
        input: vaultIn,
        output,
        ...chain,
        fallback: { ...baseFallback, amountInMaximum: 1_000n, amountOutMinimum: 1n, ...fallback },
      });
    const toWeth = { ...exactIn, tokenOut: WETH };
    const toVault = { ...exactIn, tokenOut: VAULT_B };
    const toWethVault = { ...exactIn, tokenOut: WETH_VAULT };
    const native = { kind: "native" } as const;
    const vaultOut = { kind: "erc4626Asset", asset: ASSET_B, amountOutMinimum: 1n } as const;
    const nativeVaultOut = { kind: "nativeErc4626Asset", amountOutMinimum: 1n } as const;

    for (const tradesVaultShares of [false, true]) {
      // Native unwrap needs WETH on the router.
      assert.throws(
        () => build(toWeth, native, { tradesVaultShares, tokenOut: USDC }),
        /fallback\.tokenOut .* must be/,
      );
      build(toWeth, native, { tradesVaultShares, tokenOut: WETH });
    }
    // Trading vault shares, a vault redemption needs the pool's output vault on the router.
    assert.throws(
      () => build(toVault, vaultOut, { tradesVaultShares: true, tokenOut: ASSET_B }),
      /fallback\.tokenOut .* must be/,
    );
    assert.throws(
      () => build(toWethVault, nativeVaultOut, { tradesVaultShares: true, tokenOut: WETH }),
      /fallback\.tokenOut .* must be/,
    );
    // Trading the underlying, a native-vault output is unwrapped from WETH.
    assert.throws(
      () => build(toWethVault, nativeVaultOut, { tokenOut: USDC }),
      /fallback\.tokenOut .* must be/,
    );
    assert.throws(
      () => build(toWethVault, nativeVaultOut, { tokenOut: WETH }, {}),
      /requires output\.asset, wrappedNative, or chainId/,
    );
    // Delivered straight to the recipient, any output token is the caller's choice.
    build(toVault, vaultOut, { tokenOut: USDC });
    build(
      { ...exactIn, tokenOut: USDC },
      { kind: "direct" },
      { tradesVaultShares: true, tokenOut: ASSET_B },
    );
  });

  it("rejects a vault-share fallback that does not spend the wrapped input", () => {
    assert.throws(
      () =>
        sdk.prepareExactInputSingleSwapCalldata({
          params: { ...exactIn, tokenOut: USDC },
          simpleRouter: ROUTER,
          input: { kind: "erc4626Asset", asset: ASSET_A, amount: 1_000n },
          fallback: {
            ...baseFallback,
            tradesVaultShares: true,
            tokenIn: ASSET_A,
            amountInMaximum: 1_000n,
          },
        }),
      /fallback\.tokenIn .* must be the pool input vault/,
    );
  });

  it("rejects vault input settlement on a route that ends in its own input token", () => {
    assert.throws(
      () =>
        sdk.prepareExactInputSwapCalldata({
          params: {
            tokens: [VAULT_A, USDC, VAULT_A],
            pools: [POOL, POOL_2],
            extensionDatas: ["0x", "0x"],
            zeroForOneBitMap: sdk.encodeZeroForOneBitMap([true, false]),
            amountIn: 1_000n,
            amountOutMinimum: 1n,
            recipient: RECIPIENT,
            deadline: 999n,
          },
          simpleRouter: ROUTER,
          input: { kind: "erc4626Asset", asset: ASSET_A, amount: 1_000n },
          output: { kind: "erc4626Asset", asset: ASSET_A, amountOutMinimum: 1n },
        }),
      /same token/,
    );
  });

  it("rejects a negative wethPullAmount", () => {
    assert.throws(
      () =>
        sdk.prepareExactInputSingleSwapCalldata({
          params: { ...exactIn, tokenIn: WETH_VAULT, tokenOut: USDC },
          simpleRouter: ROUTER,
          input: { kind: "nativeErc4626Asset", wethPullAmount: -1n },
          wrappedNative: WETH,
        }),
      /wethPullAmount must be non-negative/,
    );
  });
});

describe("composable liquidity-add settlement builders", () => {
  const deltas = { binIdxs: [0n, 1n] as const, shares: [100n, 200n] as const };
  const exactParams = {
    pool: POOL,
    salt: 7n,
    deltas,
    maxAmountToken0: 1_000n,
    maxAmountToken1: 2_000n,
  };
  const weightedParams = {
    pool: POOL,
    salt: 7n,
    weightDeltas: deltas,
    maxAmountToken0: sdk.PAYER_BALANCE,
    maxAmountToken1: sdk.PAYER_BALANCE,
    ...sdk.UNCONSTRAINED_LIQUIDITY_CURSOR_BOUNDS,
  };

  it("direct + direct emits single direct call for self and with-owner", () => {
    assert.equal(
      sdk.prepareAddLiquidityExactSharesCalldata({ params: exactParams }),
      sdk.encodeAddLiquidityExactSharesSelfCalldata(exactParams),
    );
    assert.equal(
      sdk.prepareAddLiquidityExactSharesCalldata({ params: { ...exactParams, owner: OWNER } }),
      sdk.encodeAddLiquidityExactSharesWithOwnerCalldata({ ...exactParams, owner: OWNER }),
    );
  });

  it("native + direct wraps multicall + refundETH matching nativeLiquidity helpers", () => {
    assert.equal(
      sdk.prepareAddLiquidityExactSharesCalldata({
        params: exactParams,
        token0: { kind: "native" },
      }),
      sdk.prepareAddLiquidityExactSharesSelfSupportingNativePaymentCalldata(exactParams),
    );
  });

  it("(native, erc4626Asset) emits pull + wrapERC4626 + wrapETH + ThisPayer + unwrapWETH9 + unwrapERC4626", () => {
    const data = sdk.prepareAddLiquidityWeightedCalldata({
      params: { ...weightedParams, owner: OWNER },
      liquidityAdder: ADDER,
      wrappedNative: WETH,
      token0: { kind: "native" },
      token1: { kind: "erc4626Asset", vault: VAULT_B, asset: ASSET_B, amount: 5_000n },
    });

    const steps = decodeAdderMulticall(data);
    assert.deepEqual(
      steps.map((s) => s.functionName),
      [
        "pull",
        "wrapERC4626",
        "wrapETH",
        "addLiquidityWeightedThisPayer",
        "unwrapWETH9",
        "unwrapERC4626",
        "refundETH",
      ],
    );
    assert.deepEqual(steps[0]!.args, [ASSET_B, 5_000n]);
    assert.deepEqual(steps[1]!.args, [VAULT_B, ADDER]);
    assert.equal(steps[3]!.args[1], OWNER);
    assert.deepEqual(steps[4]!.args, [0n, OWNER]);
    assert.deepEqual(steps[5]!.args, [VAULT_B, OWNER]);
  });

  it("(direct(ASSET_A), erc4626Asset(VAULT_A, ASSET_A)) wraps vault before pulling direct leg so underlying is not swallowed", () => {
    const data = sdk.prepareAddLiquidityExactSharesCalldata({
      params: { ...exactParams, maxAmountToken0: 1_500n, maxAmountToken1: sdk.PAYER_BALANCE },
      liquidityAdder: ADDER,
      refundRecipient: REFUND_TO,
      token0: { kind: "direct", token: ASSET_A },
      token1: {
        kind: "erc4626Asset",
        vault: VAULT_A,
        asset: ASSET_A,
        amount: 2_000n,
        sharesPullAmount: 100n,
      },
    });
    const steps = decodeAdderMulticall(data);
    assert.deepEqual(
      steps.map((s) => s.functionName),
      [
        "pull",
        "wrapERC4626",
        "pull",
        "pull",
        "addLiquidityExactSharesThisPayer",
        "sweepToken",
        "unwrapERC4626",
        "refundETH",
      ],
    );
    assert.deepEqual(steps[0]!.args, [ASSET_A, 2_000n]);
    assert.deepEqual(steps[1]!.args, [VAULT_A, ADDER]);
    assert.deepEqual(steps[2]!.args, [VAULT_A, 100n]);
    assert.deepEqual(steps[3]!.args, [ASSET_A, 1_500n]);
  });

  it("(erc4626Asset, direct) pulls & sweeps the direct leg, and skips it when maxAmount is 0", () => {
    const twoSided = sdk.prepareAddLiquidityExactSharesCalldata({
      params: { ...exactParams, maxAmountToken0: sdk.PAYER_BALANCE },
      liquidityAdder: ADDER,
      refundRecipient: REFUND_TO,
      token0: { kind: "erc4626Asset", vault: VAULT_A, asset: ASSET_A, amount: 1_000n },
      token1: { kind: "direct", token: USDC },
    });
    const steps = decodeAdderMulticall(twoSided);
    assert.deepEqual(
      steps.map((s) => s.functionName),
      [
        "pull",
        "wrapERC4626",
        "pull",
        "addLiquidityExactSharesThisPayer",
        "unwrapERC4626",
        "sweepToken",
        "refundETH",
      ],
    );
    assert.deepEqual(steps[2]!.args, [USDC, 2_000n]);
    assert.deepEqual(steps[4]!.args, [VAULT_A, REFUND_TO]);
    assert.deepEqual(steps[5]!.args, [USDC, 0n, REFUND_TO]);

    const oneSided = sdk.prepareAddLiquidityExactSharesCalldata({
      params: { ...exactParams, maxAmountToken0: sdk.PAYER_BALANCE, maxAmountToken1: 0n },
      liquidityAdder: ADDER,
      refundRecipient: REFUND_TO,
      token0: { kind: "erc4626Asset", vault: VAULT_A, asset: ASSET_A, amount: 1_000n },
    });
    const oneSidedSteps = decodeAdderMulticall(oneSided);
    assert.deepEqual(
      oneSidedSteps.map((s) => s.functionName),
      ["pull", "wrapERC4626", "addLiquidityExactSharesThisPayer", "unwrapERC4626", "refundETH"],
    );
  });

  it("(erc4626Asset, erc4626Asset) wraps both vaults and unwraps both leftovers", () => {
    const data = sdk.prepareAddLiquidityWeightedCalldata({
      params: weightedParams,
      liquidityAdder: ADDER,
      refundRecipient: REFUND_TO,
      token0: { kind: "erc4626Asset", vault: VAULT_A, asset: ASSET_A, amount: 1_000n },
      token1: { kind: "erc4626Asset", vault: VAULT_B, asset: ASSET_B, amount: 2_000n },
    });
    const steps = decodeAdderMulticall(data);
    assert.deepEqual(
      steps.map((s) => s.functionName),
      [
        "pull",
        "wrapERC4626",
        "pull",
        "wrapERC4626",
        "addLiquidityWeightedThisPayer",
        "unwrapERC4626",
        "unwrapERC4626",
        "refundETH",
      ],
    );
  });

  it("(nativeErc4626Asset, direct) wraps ETH into WETH vault and unwraps leftover back to ETH", () => {
    const data = sdk.prepareAddLiquidityExactSharesCalldata({
      params: { ...exactParams, maxAmountToken0: sdk.PAYER_BALANCE },
      liquidityAdder: ADDER,
      refundRecipient: REFUND_TO,
      token0: { kind: "nativeErc4626Asset", vault: WETH_VAULT },
      token1: { kind: "direct", token: USDC },
    });
    const steps = decodeAdderMulticall(data);
    assert.deepEqual(
      steps.map((s) => s.functionName),
      [
        "wrapERC4626",
        "pull",
        "addLiquidityExactSharesThisPayer",
        "unwrapERC4626",
        "unwrapWETH9",
        "refundETH",
        "sweepToken",
      ],
    );
    assert.deepEqual(steps[3]!.args, [WETH_VAULT, ADDER]);
    assert.deepEqual(steps[4]!.args, [0n, REFUND_TO]);
  });

  it("rejects invalid liquidity settlement configurations", () => {
    assert.throws(
      () =>
        sdk.prepareAddLiquidityExactSharesCalldata({
          params: exactParams,
          liquidityAdder: ADDER,
          refundRecipient: REFUND_TO,
          token0: {
            kind: "nativeErc4626Asset",
            vault: WETH_VAULT,
            weth: WETH,
            wethPullAmount: -1n,
          },
          token1: { kind: "direct", token: USDC },
        }),
      /token0\.wethPullAmount must be non-negative/,
    );
    assert.throws(
      () =>
        sdk.prepareAddLiquidityExactSharesCalldata({
          params: exactParams,
          token0: { kind: "native" },
          token1: { kind: "native" },
        }),
      /both token0 and token1/,
    );
    assert.throws(
      () =>
        sdk.prepareAddLiquidityExactSharesCalldata({
          params: exactParams,
          liquidityAdder: ADDER,
          token0: { kind: "erc4626Asset", vault: VAULT_A, asset: ASSET_A, amount: 1_000n },
          token1: { kind: "direct", token: USDC },
        }),
      /refundRecipient/,
    );
    assert.throws(
      () =>
        sdk.prepareAddLiquidityExactSharesCalldata({
          params: exactParams,
          liquidityAdder: ADDER,
          refundRecipient: REFUND_TO,
          token0: { kind: "erc4626Asset", vault: VAULT_A, asset: ASSET_A, amount: 1_000n },
        }),
      /token1\.token is required/,
    );
    assert.throws(
      () =>
        sdk.prepareAddLiquidityWeightedCalldata({
          params: weightedParams,
          liquidityAdder: ADDER,
          refundRecipient: REFUND_TO,
          token0: { kind: "erc4626Asset", vault: VAULT_A, asset: ASSET_A, amount: 1_000n },
          token1: { kind: "direct", token: USDC },
        }),
      /token1 cannot use PAYER_BALANCE with direct settlement/,
    );
    assert.throws(
      () =>
        sdk.prepareAddLiquidityWeightedCalldata({
          params: weightedParams,
          liquidityAdder: ADDER,
          refundRecipient: REFUND_TO,
          token0: { kind: "native", weth: WETH },
          token1: { kind: "erc4626Asset", vault: WETH_VAULT, asset: WETH, amount: 1_000n },
        }),
      /wrapERC4626 consumes held ETH/,
    );
    assert.throws(
      () =>
        sdk.prepareAddLiquidityWeightedCalldata({
          params: weightedParams,
          liquidityAdder: ADDER,
          refundRecipient: REFUND_TO,
          token0: { kind: "native" },
          token1: { kind: "erc4626Asset", vault: WETH_VAULT, asset: WETH, amount: 1_000n },
        }),
      /wrappedNative, chainId, or native leg weth is required/,
    );
    assert.throws(
      () =>
        sdk.prepareAddLiquidityWeightedCalldata({
          params: weightedParams,
          liquidityAdder: ADDER,
          refundRecipient: REFUND_TO,
          wrappedNative: WETH,
          token0: { kind: "nativeErc4626Asset", vault: WETH_VAULT },
          token1: { kind: "erc4626Asset", vault: VAULT_B, asset: WETH, amount: 1_000n },
        }),
      /wrapERC4626 consumes held ETH/,
    );
    assert.throws(
      () =>
        sdk.prepareAddLiquidityWeightedCalldata({
          params: weightedParams,
          token0: { kind: "native" },
          token1: { kind: "direct" },
        }),
      /PAYER_BALANCE is only valid in ThisPayer/,
    );
  });
});
