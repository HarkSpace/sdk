import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { decodeFunctionData, getAddress, zeroAddress, type Hex, type PublicClient } from "viem";
import { MetricOmmPoolLiquidityZapAbi } from "../src/abis/index.js";
import * as sdk from "../src/index.js";

const ZAP = getAddress("0x00000000000000000000000000000000000000cc");
const POOL = getAddress("0x0000000000000000000000000000000000000001");
const OWNER = getAddress("0x00000000000000000000000000000000000000ee");
const REFUND_TO = getAddress("0x00000000000000000000000000000000000000dd");
const WETH = getAddress("0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2");
const USDC = getAddress("0x0000000000000000000000000000000000000010");
const ASSET_A = getAddress("0x0000000000000000000000000000000000000011");
const VAULT_A = getAddress("0x0000000000000000000000000000000000000021");
const ASSET_B = getAddress("0x0000000000000000000000000000000000000012");
const VAULT_B = getAddress("0x0000000000000000000000000000000000000022");
const WETH_VAULT = getAddress("0x0000000000000000000000000000000000000023");

function decodeZapMulticall(data: Hex) {
  const outer = decodeFunctionData({ abi: MetricOmmPoolLiquidityZapAbi, data });
  assert.equal(outer.functionName, "multicall");
  const calls = outer.args[0] as readonly Hex[];
  return calls.map((call) => decodeFunctionData({ abi: MetricOmmPoolLiquidityZapAbi, data: call }));
}

describe("buildZapWeights", () => {
  it("sorts bins ascending and defaults to uniform weights of 1n", () => {
    const result = sdk.buildZapWeights([2, -1, 0]);
    assert.deepEqual(result, {
      binIdxs: [-1n, 0n, 2n],
      shares: [1n, 1n, 1n],
    });
  });

  it("preserves exact positive integer weights while sorting with their bins", () => {
    const result = sdk.buildZapWeights([1, -2, 0], [10, 30, 20]);
    assert.deepEqual(result, {
      binIdxs: [-2n, 0n, 1n],
      shares: [30n, 20n, 10n],
    });
  });

  it("scales fractional weights into positive bigints preserving ratios", () => {
    const result = sdk.buildZapWeights([-1, 0, 1], [0.25, 0.5, 0.25]);
    assert.deepEqual(result, {
      binIdxs: [-1n, 0n, 1n],
      shares: [1_000_000n, 2_000_000n, 1_000_000n],
    });
  });

  it("rejects empty, duplicate, non-integer, mismatched, and non-positive inputs", () => {
    assert.throws(() => sdk.buildZapWeights([]), /non-empty/);
    assert.throws(() => sdk.buildZapWeights([0, 0]), /duplicate bin/);
    assert.throws(() => sdk.buildZapWeights([0.5]), /integer/);
    assert.throws(() => sdk.buildZapWeights([0, 1], [1]), /same length/);
    assert.throws(() => sdk.buildZapWeights([0], [0]), /positive finite/);
    assert.throws(() => sdk.buildZapWeights([0], [-1]), /positive finite/);
    assert.throws(() => sdk.buildZapWeights([0], [Number.NaN]), /positive finite/);
  });
});

describe("zap calldata encoders", () => {
  const baseParams: sdk.ZapInParams = {
    pool: POOL,
    owner: OWNER,
    salt: 7n,
    weights: { binIdxs: [-1n, 0n, 1n], shares: [1n, 2n, 1n] },
    amount0In: 1_000n,
    amount1In: 0n,
    minAmount0Deposited: 400n,
    minAmount1Deposited: 400n,
    maxDeviationE6: 5_000,
    binPositionBounds: sdk.UNCONSTRAINED_LIQUIDITY_CURSOR_BOUNDS,
    deadline: 1_800_000_000n,
  };

  it("encodeZapInCalldata populates safe defaults and round-trips through ABI", () => {
    const data = sdk.encodeZapInCalldata(baseParams);
    const decoded = decodeFunctionData({ abi: MetricOmmPoolLiquidityZapAbi, data });
    assert.equal(decoded.functionName, "zapIn");
    const arg = decoded.args[0];
    assert.equal(arg.pool, POOL);
    assert.equal(arg.owner, OWNER);
    assert.equal(arg.salt, 7n);
    assert.deepEqual(arg.weights, { binIdxs: [-1n, 0n, 1n], shares: [1n, 2n, 1n] });
    assert.equal(arg.amount0In, 1_000n);
    assert.equal(arg.amount1In, 0n);
    assert.equal(arg.minAmount0Deposited, 400n);
    assert.equal(arg.minAmount1Deposited, 400n);
    assert.equal(arg.minSellPriceX64, 0n);
    assert.equal(arg.maxBuyPriceX64, sdk.MAX_UINT128);
    assert.equal(arg.maxDeviationE6, 5_000);
    assert.equal(arg.maxRefundValue, 0n);
    assert.equal(arg.maxScaleDiffE6, 0);
    assert.equal(arg.skipSmallBins, false);
    assert.equal(arg.valueWeights, false);
    assert.deepEqual(arg.binPositionBounds, sdk.UNCONSTRAINED_LIQUIDITY_CURSOR_BOUNDS);
    assert.equal(arg.refundTo, OWNER);
    assert.equal(arg.deadline, 1_800_000_000n);
    assert.equal(arg.swapExtensionData, "0x");
    assert.equal(arg.liquidityExtensionData, "0x");
  });

  it("encodeZapInThisPayerCalldata encodes zapInThisPayer with PAYER_BALANCE", () => {
    const data = sdk.encodeZapInThisPayerCalldata({
      ...baseParams,
      amount0In: sdk.PAYER_BALANCE,
      amount1In: sdk.PAYER_BALANCE,
      refundTo: ZAP,
      valueWeights: true,
      skipSmallBins: true,
    });
    const decoded = decodeFunctionData({ abi: MetricOmmPoolLiquidityZapAbi, data });
    assert.equal(decoded.functionName, "zapInThisPayer");
    assert.equal(decoded.args[0].amount0In, sdk.PAYER_BALANCE);
    assert.equal(decoded.args[0].amount1In, sdk.PAYER_BALANCE);
    assert.equal(decoded.args[0].refundTo, ZAP);
    assert.equal(decoded.args[0].valueWeights, true);
    assert.equal(decoded.args[0].skipSmallBins, true);
  });

  it("encodeEstimateZapSwapCalldata accepts minimal input", () => {
    const data = sdk.encodeEstimateZapSwapCalldata({
      pool: POOL,
      weights: { binIdxs: [0n], shares: [1n] },
      amount0In: 500n,
      amount1In: 0n,
      maxDeviationE6: 5_000,
    });
    const decoded = decodeFunctionData({ abi: MetricOmmPoolLiquidityZapAbi, data });
    assert.equal(decoded.functionName, "estimateZapSwap");
    assert.equal(decoded.args[0].pool, POOL);
    assert.equal(decoded.args[0].owner, zeroAddress);
    assert.equal(decoded.args[0].maxBuyPriceX64, sdk.MAX_UINT128);
  });

  it("rejects invalid weights, bounds, and numeric ranges", () => {
    assert.throws(
      () =>
        sdk.encodeZapInCalldata({
          ...baseParams,
          weights: { binIdxs: [1n, 0n], shares: [1n, 1n] },
        }),
      /strictly increasing/,
    );
    assert.throws(
      () =>
        sdk.encodeZapInCalldata({
          ...baseParams,
          weights: { binIdxs: [0n], shares: [0n] },
        }),
      /positive/,
    );
    assert.throws(
      () =>
        sdk.encodeZapInCalldata({
          ...baseParams,
          weights: { binIdxs: [0n], shares: [sdk.MAX_ZAP_WEIGHT_SUM + 1n] },
        }),
      /MAX_ZAP_WEIGHT_SUM/,
    );
    assert.throws(() => sdk.encodeZapInCalldata({ ...baseParams, amount0In: -1n }), /non-negative/);
    assert.throws(
      () => sdk.encodeZapInCalldata({ ...baseParams, maxDeviationE6: -1 }),
      /maxDeviationE6/,
    );
    assert.throws(
      () => sdk.encodeZapInCalldata({ ...baseParams, maxBuyPriceX64: sdk.MAX_UINT128 + 1n }),
      /maxBuyPriceX64/,
    );
  });
});

describe("composable zap settlement builders", () => {
  const baseParams: sdk.ZapInParams = {
    pool: POOL,
    owner: OWNER,
    salt: 3n,
    weights: { binIdxs: [-1n, 0n, 1n], shares: [1n, 1n, 1n] },
    amount0In: sdk.PAYER_BALANCE,
    amount1In: sdk.PAYER_BALANCE,
    minAmount0Deposited: 0n,
    minAmount1Deposited: 0n,
    maxDeviationE6: 5_000,
    binPositionBounds: sdk.UNCONSTRAINED_LIQUIDITY_CURSOR_BOUNDS,
    deadline: 1_800_000_000n,
  };

  it("direct + direct emits a single zapIn call without multicall", () => {
    const directParams = { ...baseParams, amount0In: 1_000n, amount1In: 0n };
    assert.equal(
      sdk.prepareZapInCalldata({ params: directParams }),
      sdk.encodeZapInCalldata(directParams),
    );
  });

  it("native + direct wraps multicall + refundETH matching native helper", () => {
    const nativeParams = { ...baseParams, amount0In: 1_000n, amount1In: 0n };
    const data = sdk.prepareZapInCalldata({
      params: nativeParams,
      token0: { kind: "native" },
    });
    assert.equal(data, sdk.prepareZapInSupportingNativePaymentCalldata(nativeParams));
    const steps = decodeZapMulticall(data);
    assert.deepEqual(
      steps.map((s) => s.functionName),
      ["zapIn", "refundETH"],
    );
  });

  it("(native, erc4626Asset) emits pull + wrapERC4626 + wrapETH + zapInThisPayer(refundTo=zap) + unwrapWETH9 + unwrapERC4626", () => {
    const data = sdk.prepareZapInCalldata({
      params: baseParams,
      liquidityZap: ZAP,
      wrappedNative: WETH,
      token0: { kind: "native" },
      token1: { kind: "erc4626Asset", vault: VAULT_B, asset: ASSET_B, amount: 5_000n },
    });

    const steps = decodeZapMulticall(data);
    assert.deepEqual(
      steps.map((s) => s.functionName),
      [
        "pull",
        "wrapERC4626",
        "wrapETH",
        "zapInThisPayer",
        "unwrapWETH9",
        "unwrapERC4626",
        "refundETH",
      ],
    );
    assert.deepEqual(steps[0]!.args, [ASSET_B, 5_000n]);
    assert.deepEqual(steps[1]!.args, [VAULT_B, ZAP]);
    assert.equal((steps[3]!.args[0] as { refundTo: string }).refundTo, ZAP);
    assert.deepEqual(steps[4]!.args, [0n, OWNER]);
    assert.deepEqual(steps[5]!.args, [VAULT_B, OWNER]);
  });

  it("(erc4626Asset, direct) still sweeps the direct leg when amount1In is 0", () => {
    const data = sdk.prepareZapInCalldata({
      params: { ...baseParams, amount0In: sdk.PAYER_BALANCE, amount1In: 0n },
      liquidityZap: ZAP,
      refundRecipient: REFUND_TO,
      token0: { kind: "erc4626Asset", vault: VAULT_A, asset: ASSET_A, amount: 1_000n },
      token1: { kind: "direct", token: USDC },
    });

    const steps = decodeZapMulticall(data);
    assert.deepEqual(
      steps.map((s) => s.functionName),
      ["pull", "wrapERC4626", "zapInThisPayer", "unwrapERC4626", "sweepToken", "refundETH"],
    );
    assert.deepEqual(steps[3]!.args, [VAULT_A, REFUND_TO]);
    assert.deepEqual(steps[4]!.args, [USDC, 0n, REFUND_TO]);
  });

  it("(direct(ASSET_A), erc4626Asset(VAULT_A, ASSET_A)) wraps vault before pulling direct leg", () => {
    const data = sdk.prepareZapInCalldata({
      params: { ...baseParams, amount0In: 1_500n, amount1In: sdk.PAYER_BALANCE },
      liquidityZap: ZAP,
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

    const steps = decodeZapMulticall(data);
    assert.deepEqual(
      steps.map((s) => s.functionName),
      [
        "pull",
        "wrapERC4626",
        "pull",
        "pull",
        "zapInThisPayer",
        "sweepToken",
        "unwrapERC4626",
        "refundETH",
      ],
    );
    assert.deepEqual(steps[0]!.args, [ASSET_A, 2_000n]);
    assert.deepEqual(steps[1]!.args, [VAULT_A, ZAP]);
    assert.deepEqual(steps[2]!.args, [VAULT_A, 100n]);
    assert.deepEqual(steps[3]!.args, [ASSET_A, 1_500n]);
  });

  it("(nativeErc4626Asset, direct) wraps WETH vault and unwraps vault -> WETH -> ETH in cleanup", () => {
    const data = sdk.prepareZapInCalldata({
      params: { ...baseParams, amount0In: sdk.PAYER_BALANCE, amount1In: 500n },
      liquidityZap: ZAP,
      token0: { kind: "nativeErc4626Asset", vault: WETH_VAULT, wethPullAmount: 200n, weth: WETH },
      token1: { kind: "direct", token: USDC },
    });

    const steps = decodeZapMulticall(data);
    assert.deepEqual(
      steps.map((s) => s.functionName),
      [
        "pull",
        "wrapERC4626",
        "pull",
        "zapInThisPayer",
        "unwrapERC4626",
        "unwrapWETH9",
        "refundETH",
        "sweepToken",
      ],
    );
    assert.deepEqual(steps[0]!.args, [WETH, 200n]);
    assert.deepEqual(steps[1]!.args, [WETH_VAULT, ZAP]);
    assert.deepEqual(steps[2]!.args, [USDC, 500n]);
    assert.deepEqual(steps[4]!.args, [WETH_VAULT, ZAP]);
    assert.deepEqual(steps[5]!.args, [0n, OWNER]);
    assert.deepEqual(steps[7]!.args, [USDC, 0n, OWNER]);
  });

  it("rejects invalid settlement combinations", () => {
    assert.throws(
      () =>
        sdk.prepareZapInCalldata({
          params: baseParams,
          liquidityZap: ZAP,
          token0: { kind: "native" },
          token1: { kind: "native" },
        }),
      /both token0 and token1/,
    );
    assert.throws(
      () =>
        sdk.prepareZapInCalldata({
          params: baseParams,
          liquidityZap: ZAP,
          token0: { kind: "native", weth: WETH },
          token1: { kind: "erc4626Asset", vault: WETH_VAULT, asset: WETH, amount: 100n },
        }),
      /wrapERC4626 consumes held ETH/,
    );
    assert.throws(
      () =>
        sdk.prepareZapInCalldata({
          params: baseParams,
          liquidityZap: ZAP,
          token0: { kind: "native" },
          token1: { kind: "erc4626Asset", vault: WETH_VAULT, asset: WETH, amount: 100n },
        }),
      /wrappedNative, chainId, or native leg weth is required/,
    );
    assert.throws(
      () =>
        sdk.prepareZapInCalldata({
          params: baseParams,
          liquidityZap: ZAP,
          wrappedNative: WETH,
          token0: { kind: "nativeErc4626Asset", vault: WETH_VAULT },
          token1: { kind: "erc4626Asset", vault: VAULT_B, asset: WETH, amount: 100n },
        }),
      /wrapERC4626 consumes held ETH/,
    );
    assert.throws(
      () =>
        sdk.prepareZapInCalldata({
          params: baseParams,
          token0: { kind: "native" },
          token1: { kind: "direct" },
        }),
      /PAYER_BALANCE is only valid in ThisPayer/,
    );
    assert.throws(
      () =>
        sdk.prepareZapInCalldata({
          params: baseParams,
          token0: { kind: "erc4626Asset", vault: VAULT_A, asset: ASSET_A, amount: 100n },
          token1: { kind: "direct", token: USDC },
        }),
      /liquidityZap is required/,
    );
    assert.throws(
      () =>
        sdk.prepareZapInCalldata({
          params: { ...baseParams, amount1In: 0n },
          liquidityZap: ZAP,
          token0: { kind: "erc4626Asset", vault: VAULT_A, asset: ASSET_A, amount: 100n },
          token1: { kind: "direct" },
        }),
      /token1\.token is required/,
    );
    assert.throws(
      () =>
        sdk.prepareZapInCalldata({
          params: { ...baseParams, amount0In: sdk.PAYER_BALANCE, amount1In: 0n },
          liquidityZap: ZAP,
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
        sdk.prepareZapInCalldata({
          params: { ...baseParams, amount0In: sdk.PAYER_BALANCE, amount1In: sdk.PAYER_BALANCE },
          liquidityZap: ZAP,
          token0: { kind: "erc4626Asset", vault: VAULT_A, asset: VAULT_B, amount: 1_000n },
          token1: { kind: "erc4626Asset", vault: VAULT_B, asset: VAULT_A, amount: 2_000n },
        }),
      /mutually nested/,
    );
    assert.throws(
      () =>
        sdk.prepareZapInCalldata({
          params: { ...baseParams, amount0In: sdk.PAYER_BALANCE, amount1In: sdk.PAYER_BALANCE },
          liquidityZap: ZAP,
          token0: { kind: "erc4626Asset", vault: VAULT_A, asset: ASSET_A, amount: 1_000n },
          token1: { kind: "erc4626Asset", vault: VAULT_A, asset: ASSET_A, amount: 2_000n },
        }),
      /same ERC-4626 vault/,
    );
  });

  it("wraps nested ERC-4626 outer vault before inner vault regardless of token order", () => {
    const inner = {
      kind: "erc4626Asset",
      vault: VAULT_A,
      asset: ASSET_A,
      amount: 1_000n,
      sharesPullAmount: 50n,
    } as const;
    const outer = {
      kind: "erc4626Asset",
      vault: VAULT_B,
      asset: VAULT_A,
      amount: 2_000n,
    } as const;

    for (const [token0, token1] of [
      [inner, outer],
      [outer, inner],
    ] as const) {
      const steps = decodeZapMulticall(
        sdk.prepareZapInCalldata({
          params: { ...baseParams, amount0In: sdk.PAYER_BALANCE, amount1In: sdk.PAYER_BALANCE },
          liquidityZap: ZAP,
          refundRecipient: REFUND_TO,
          token0,
          token1,
        }),
      );
      assert.deepEqual(
        steps.map((s) => s.functionName),
        [
          "pull",
          "wrapERC4626",
          "pull",
          "wrapERC4626",
          "pull",
          "zapInThisPayer",
          "unwrapERC4626",
          "unwrapERC4626",
          "refundETH",
        ],
      );
      assert.deepEqual(steps[0]!.args, [VAULT_A, 2_000n]);
      assert.deepEqual(steps[1]!.args, [VAULT_B, ZAP]);
      assert.deepEqual(steps[2]!.args, [ASSET_A, 1_000n]);
      assert.deepEqual(steps[3]!.args, [VAULT_A, ZAP]);
      assert.deepEqual(steps[4]!.args, [VAULT_A, 50n]);
      assert.deepEqual(steps[6]!.args, [VAULT_A, REFUND_TO]);
      assert.deepEqual(steps[7]!.args, [VAULT_B, REFUND_TO]);
    }

    const nativeNestedSteps = decodeZapMulticall(
      sdk.prepareZapInCalldata({
        params: { ...baseParams, amount0In: sdk.PAYER_BALANCE, amount1In: sdk.PAYER_BALANCE },
        liquidityZap: ZAP,
        refundRecipient: REFUND_TO,
        wrappedNative: WETH,
        token0: { kind: "nativeErc4626Asset", vault: WETH_VAULT },
        token1: { kind: "erc4626Asset", vault: VAULT_B, asset: WETH_VAULT, amount: 500n },
      }),
    );
    assert.deepEqual(
      nativeNestedSteps.slice(0, 3).map((s) => s.functionName),
      ["pull", "wrapERC4626", "wrapERC4626"],
    );
    assert.deepEqual(nativeNestedSteps[0]!.args, [WETH_VAULT, 500n]);
    assert.deepEqual(nativeNestedSteps[1]!.args, [VAULT_B, ZAP]);
    assert.deepEqual(nativeNestedSteps[2]!.args, [WETH_VAULT, ZAP]);
  });

  it("supports N-level multi-wrapped vaults chains in prepareZapInCalldata", () => {
    const VAULT_C = getAddress("0x0000000000000000000000000000000000000024");
    const steps = decodeZapMulticall(
      sdk.prepareZapInCalldata({
        params: { ...baseParams, amount0In: sdk.PAYER_BALANCE, amount1In: 0n },
        liquidityZap: ZAP,
        refundRecipient: REFUND_TO,
        token0: {
          kind: "erc4626Asset",
          vaults: [VAULT_A, VAULT_B, VAULT_C],
          asset: ASSET_A,
          amount: 1_000n,
          sharesPullAmount: 25n,
        },
        token1: { kind: "direct", token: USDC },
      }),
    );
    assert.deepEqual(
      steps.map((s) => s.functionName),
      [
        "pull",
        "wrapERC4626",
        "wrapERC4626",
        "wrapERC4626",
        "pull",
        "zapInThisPayer",
        "unwrapERC4626",
        "unwrapERC4626",
        "unwrapERC4626",
        "sweepToken",
        "refundETH",
      ],
    );
    assert.deepEqual(steps[0]!.args, [ASSET_A, 1_000n]);
    assert.deepEqual(steps[1]!.args, [VAULT_A, ZAP]);
    assert.deepEqual(steps[2]!.args, [VAULT_B, ZAP]);
    assert.deepEqual(steps[3]!.args, [VAULT_C, ZAP]);
    assert.deepEqual(steps[4]!.args, [VAULT_C, 25n]);
    assert.deepEqual(steps[6]!.args, [VAULT_C, ZAP]);
    assert.deepEqual(steps[7]!.args, [VAULT_B, ZAP]);
    assert.deepEqual(steps[8]!.args, [VAULT_A, REFUND_TO]);
    assert.deepEqual(steps[9]!.args, [USDC, 0n, REFUND_TO]);

    // (vaults: [VAULT_A, VAULT_B], direct(VAULT_A)) sweeps direct VAULT_A before unwrapping VAULT_B -> VAULT_A.
    const directIntermediateSteps = decodeZapMulticall(
      sdk.prepareZapInCalldata({
        params: { ...baseParams, amount0In: sdk.PAYER_BALANCE, amount1In: 300n },
        liquidityZap: ZAP,
        refundRecipient: REFUND_TO,
        token0: {
          kind: "erc4626Asset",
          vaults: [VAULT_A, VAULT_B],
          asset: ASSET_A,
          amount: 1_000n,
        },
        token1: { kind: "direct", token: VAULT_A },
      }),
    );
    assert.deepEqual(
      directIntermediateSteps.map((s) => s.functionName),
      [
        "pull",
        "wrapERC4626",
        "wrapERC4626",
        "pull",
        "zapInThisPayer",
        "sweepToken",
        "unwrapERC4626",
        "unwrapERC4626",
        "refundETH",
      ],
    );
    assert.deepEqual(directIntermediateSteps[5]!.args, [VAULT_A, 0n, REFUND_TO]);
    assert.deepEqual(directIntermediateSteps[6]!.args, [VAULT_B, ZAP]);
    assert.deepEqual(directIntermediateSteps[7]!.args, [VAULT_A, REFUND_TO]);
  });

  it("rejects refunds directed to the executing liquidityZap contract", () => {
    const erc4626Options = {
      params: { ...baseParams, amount0In: sdk.PAYER_BALANCE, amount1In: 0n },
      liquidityZap: ZAP,
      token0: { kind: "erc4626Asset", vault: VAULT_A, asset: ASSET_A, amount: 1_000n } as const,
      token1: { kind: "direct", token: USDC } as const,
    };

    // Explicit refundRecipient === liquidityZap in ThisPayer mode
    assert.throws(
      () => sdk.prepareZapInCalldata({ ...erc4626Options, refundRecipient: ZAP }),
      /refundRecipient cannot be the liquidityZap contract/,
    );
    // Defaulted from params.refundTo === liquidityZap in ThisPayer mode
    assert.throws(
      () =>
        sdk.prepareZapInCalldata({
          ...erc4626Options,
          params: { ...erc4626Options.params, refundTo: ZAP },
        }),
      /refundRecipient cannot be the liquidityZap contract/,
    );
    // Defaulted from params.owner === liquidityZap in ThisPayer mode
    assert.throws(
      () =>
        sdk.prepareZapInCalldata({
          ...erc4626Options,
          params: { ...erc4626Options.params, owner: ZAP },
        }),
      /refundRecipient cannot be the liquidityZap contract/,
    );
    // Direct mode when liquidityZap is supplied and params.refundTo === liquidityZap
    assert.throws(
      () =>
        sdk.prepareZapInCalldata({
          params: { ...baseParams, amount0In: 1_000n, amount1In: 0n, refundTo: ZAP },
          liquidityZap: ZAP,
        }),
      /cannot be the liquidityZap contract/,
    );
    // Native mode when liquidityZap is supplied and params.owner === liquidityZap
    assert.throws(
      () =>
        sdk.prepareZapInCalldata({
          params: { ...baseParams, amount0In: 1_000n, amount1In: 0n, owner: ZAP },
          liquidityZap: ZAP,
          token0: { kind: "native" },
        }),
      /cannot be the liquidityZap contract/,
    );
  });

  it("allowFailure wraps direct zap in a 2-step sequence that refunds ETH after success or failure", () => {
    const directParams = { ...baseParams, amount0In: 1_000n, amount1In: 0n };
    const data = sdk.prepareZapInCalldata({ params: directParams, allowFailure: true });
    const outer = decodeFunctionData({ abi: MetricOmmPoolLiquidityZapAbi, data });
    assert.equal(outer.functionName, "sequence");
    const steps = outer.args[0];
    assert.equal(steps.length, 2);
    assert.equal(steps[0]!.data, sdk.encodeZapInCalldata(directParams));
    assert.equal(steps[0]!.onSuccess, sdk.OnStepSuccess.CONTINUE);
    assert.equal(steps[0]!.onFailure, sdk.OnStepFailure.CONTINUE);
    assert.equal(steps[1]!.data, sdk.encodeRefundETHCalldata());
    assert.equal(steps[1]!.onSuccess, sdk.OnStepSuccess.STOP);
    assert.equal(steps[1]!.onFailure, sdk.OnStepFailure.REVERT);
  });

  it("allowFailure wraps native zap in a 2-step sequence that refunds ETH after success or failure", () => {
    const nativeParams = { ...baseParams, amount0In: 1_000n, amount1In: 0n };
    const data = sdk.prepareZapInCalldata({
      params: nativeParams,
      token0: { kind: "native" },
      allowFailure: true,
    });
    const outer = decodeFunctionData({ abi: MetricOmmPoolLiquidityZapAbi, data });
    assert.equal(outer.functionName, "sequence");
    const steps = outer.args[0];
    assert.equal(steps.length, 2);
    assert.equal(steps[0]!.data, sdk.prepareZapInSupportingNativePaymentCalldata(nativeParams));
    assert.equal(steps[0]!.onSuccess, sdk.OnStepSuccess.CONTINUE);
    assert.equal(steps[0]!.onFailure, sdk.OnStepFailure.CONTINUE);
    assert.equal(steps[1]!.data, sdk.encodeRefundETHCalldata());
    assert.equal(steps[1]!.onSuccess, sdk.OnStepSuccess.STOP);
    assert.equal(steps[1]!.onFailure, sdk.OnStepFailure.REVERT);
  });

  it("allowFailure wraps ERC-4626 multicall in a 2-step sequence with or without a native leg", () => {
    const nonNative = sdk.prepareZapInCalldata({
      params: { ...baseParams, amount0In: sdk.PAYER_BALANCE, amount1In: 0n },
      liquidityZap: ZAP,
      token0: { kind: "erc4626Asset", vault: VAULT_A, asset: ASSET_A, amount: 1_000n },
      token1: { kind: "direct", token: USDC },
      allowFailure: true,
    });
    const decodedNonNative = decodeFunctionData({
      abi: MetricOmmPoolLiquidityZapAbi,
      data: nonNative,
    });
    assert.equal(decodedNonNative.functionName, "sequence");
    assert.equal(decodedNonNative.args[0].length, 2);
    assert.equal(decodedNonNative.args[0][0]!.onFailure, sdk.OnStepFailure.CONTINUE);
    assert.equal(decodedNonNative.args[0][1]!.data, sdk.encodeRefundETHCalldata());

    const withNativeVault = sdk.prepareZapInCalldata({
      params: { ...baseParams, amount0In: sdk.PAYER_BALANCE, amount1In: 0n },
      liquidityZap: ZAP,
      token0: { kind: "nativeErc4626Asset", vault: WETH_VAULT },
      token1: { kind: "direct", token: USDC },
      allowFailure: true,
    });
    const decodedNativeVault = decodeFunctionData({
      abi: MetricOmmPoolLiquidityZapAbi,
      data: withNativeVault,
    });
    assert.equal(decodedNativeVault.functionName, "sequence");
    assert.equal(decodedNativeVault.args[0].length, 2);
    assert.equal(decodedNativeVault.args[0][0]!.onFailure, sdk.OnStepFailure.CONTINUE);
    assert.equal(decodedNativeVault.args[0][1]!.data, sdk.encodeRefundETHCalldata());
    assert.equal(decodedNativeVault.args[0][1]!.onFailure, sdk.OnStepFailure.REVERT);
  });
});

describe("resolveLiquidityZapAddress", () => {
  it("returns explicit override, falls back to bundled chain address, and throws on unsupported chains", async () => {
    const ethClient = { chain: { id: sdk.ChainId.ETHEREUM } } as unknown as PublicClient;
    assert.equal(
      await sdk.resolveLiquidityZapAddress({
        publicClient: ethClient,
        liquidityZapAddress: ZAP,
      }),
      ZAP,
    );
    assert.equal(
      await sdk.resolveLiquidityZapAddress({ publicClient: ethClient }),
      sdk.ADDRESSES[sdk.ChainId.ETHEREUM].liquidityZap,
    );
    const unsupportedClient = { chain: { id: 10 } } as unknown as PublicClient;
    await assert.rejects(
      () => sdk.resolveLiquidityZapAddress({ publicClient: unsupportedClient }),
      /Chain 10 has no v1 deployment/,
    );
  });
});
