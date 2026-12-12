import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { encodeFunctionData } from "viem";
import { MetricOmmSimpleRouterAbi } from "../src/abis/index.js";
import * as sdk from "../src/index.js";

describe("SimpleRouter calldata builders (v1)", () => {
  it("encodes exactInputSingle calldata", () => {
    const params: sdk.ExactInputSingleParams = {
      pool: "0x0000000000000000000000000000000000000001",
      tokenIn: "0x0000000000000000000000000000000000000002",
      tokenOut: "0x0000000000000000000000000000000000000003",
      zeroForOne: true,
      amountIn: 2_000_000_000_000_000_000n,
      amountOutMinimum: 1_900_000n,
      recipient: "0x0000000000000000000000000000000000000004",
      deadline: 123n,
      priceLimitX64: sdk.priceToQ64(0.99),
    };

    const calldata = sdk.prepareExactInputSingleCalldata(params);
    assert.ok(calldata.startsWith("0x"));
  });

  it("encodes exactOutputSingle calldata", () => {
    const params: sdk.ExactOutputSingleParams = {
      pool: "0x0000000000000000000000000000000000000001",
      tokenIn: "0x0000000000000000000000000000000000000002",
      tokenOut: "0x0000000000000000000000000000000000000003",
      zeroForOne: false,
      amountOut: 1_000_000n,
      amountInMaximum: 2_100_000_000_000_000_000n,
      recipient: "0x0000000000000000000000000000000000000004",
      deadline: 123n,
      priceLimitX64: sdk.priceToQ64(1.01),
    };

    const calldata = sdk.prepareExactOutputSingleCalldata(params);
    assert.ok(calldata.startsWith("0x"));
  });

  it("encodes exactInput calldata", () => {
    const params: sdk.ExactInputParams = {
      tokens: [
        "0x0000000000000000000000000000000000000002",
        "0x0000000000000000000000000000000000000003",
        "0x0000000000000000000000000000000000000004",
      ],
      pools: [
        "0x0000000000000000000000000000000000000001",
        "0x0000000000000000000000000000000000000005",
      ],
      extensionDatas: ["0x", "0x"],
      zeroForOneBitMap: sdk.encodeZeroForOneBitMap([true, false]),
      amountIn: 2_000_000_000_000_000_000n,
      amountOutMinimum: 1_900_000n,
      recipient: "0xcccccccccccccccccccccccccccccccccccccccc",
      deadline: 123n,
    };

    const calldata = sdk.prepareExactInputCalldata(params);
    assert.ok(calldata.startsWith("0x"));
  });

  it("encodes exactOutput calldata", () => {
    const params: sdk.ExactOutputParams = {
      tokens: [
        "0x0000000000000000000000000000000000000002",
        "0x0000000000000000000000000000000000000003",
        "0x0000000000000000000000000000000000000004",
      ],
      pools: [
        "0x0000000000000000000000000000000000000001",
        "0x0000000000000000000000000000000000000005",
      ],
      extensionDatas: ["0x", "0x"],
      zeroForOneBitMap: sdk.encodeZeroForOneBitMap([true, false]),
      amountOut: 1_000_000n,
      amountInMaximum: 2_100_000_000_000_000_000n,
      recipient: "0xcccccccccccccccccccccccccccccccccccccccc",
      deadline: 123n,
    };

    const calldata = sdk.prepareExactOutputCalldata(params);
    assert.ok(calldata.startsWith("0x"));
  });

  it("encodes native exact-input single supporting native payment", () => {
    const weth = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
    const params: sdk.ExactInputSingleParams = {
      pool: "0x0000000000000000000000000000000000000001",
      tokenIn: weth,
      tokenOut: "0x0000000000000000000000000000000000000003",
      zeroForOne: true,
      amountIn: 1_000_000_000_000_000_000n,
      amountOutMinimum: 1_900_000n,
      recipient: "0x0000000000000000000000000000000000000004",
      deadline: 123n,
      priceLimitX64: sdk.priceToQ64(0.99),
    };

    const data = sdk.prepareExactInputSingleSupportingNativePaymentCalldata(params, null, weth);
    assert.ok(data.startsWith("0x"));
    assert.notEqual(data, sdk.encodeExactInputSingleCalldata(params));
  });

  it("encodes token-to-native exact-input single and unwrap", () => {
    const weth = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
    const router = "0x00000000000000000000000000000000000000aa";
    const params: sdk.ExactInputSingleParams = {
      pool: "0x0000000000000000000000000000000000000001",
      tokenIn: "0x0000000000000000000000000000000000000003",
      tokenOut: weth,
      zeroForOne: false,
      amountIn: 3_000n,
      amountOutMinimum: 0n,
      recipient: "0x0000000000000000000000000000000000000004",
      deadline: 123n,
      priceLimitX64: sdk.MAX_UINT128,
    };

    const data = sdk.prepareExactInputSingleAndUnwrapCalldata(params, router, null, weth);
    assert.ok(data.startsWith("0x"));
  });

  it("encodes multihop token-to-native exact-input and unwrap", () => {
    const weth = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
    const router = "0x00000000000000000000000000000000000000aa";
    const params: sdk.ExactInputParams = {
      tokens: [
        "0x0000000000000000000000000000000000000004",
        "0x0000000000000000000000000000000000000003",
        weth,
      ],
      pools: [
        "0x0000000000000000000000000000000000000005",
        "0x0000000000000000000000000000000000000001",
      ],
      extensionDatas: ["0x", "0x"],
      zeroForOneBitMap: sdk.encodeZeroForOneBitMap([false, true]),
      amountIn: 4_000n,
      amountOutMinimum: 0n,
      recipient: "0xcccccccccccccccccccccccccccccccccccccccc",
      deadline: 123n,
    };

    const data = sdk.prepareExactInputAndUnwrapCalldata(params, router, null, weth);
    assert.ok(data.startsWith("0x"));
  });

  it("encodes exactInputSingleThisPayer calldata matching viem", () => {
    const params: sdk.ExactInputSingleParams = {
      pool: "0x0000000000000000000000000000000000000001",
      tokenIn: "0x0000000000000000000000000000000000000002",
      tokenOut: "0x0000000000000000000000000000000000000003",
      zeroForOne: true,
      amountIn: sdk.PAYER_BALANCE,
      amountOutMinimum: 1_900_000n,
      recipient: "0x0000000000000000000000000000000000000004",
      deadline: 123n,
      priceLimitX64: sdk.priceToQ64(0.99),
    };

    assert.equal(sdk.PAYER_BALANCE, (1n << 128n) - 1n);
    const viaSdk = sdk.encodeExactInputSingleThisPayerCalldata(params);
    const direct = encodeFunctionData({
      abi: MetricOmmSimpleRouterAbi,
      functionName: "exactInputSingleThisPayer",
      args: [{ ...params, extensionData: "0x" }],
    });
    assert.equal(viaSdk, direct);
  });

  it("encodes exactOutputSingleThisPayer calldata matching viem", () => {
    const params: sdk.ExactOutputSingleParams = {
      pool: "0x0000000000000000000000000000000000000001",
      tokenIn: "0x0000000000000000000000000000000000000002",
      tokenOut: "0x0000000000000000000000000000000000000003",
      zeroForOne: false,
      amountOut: 1_000_000n,
      amountInMaximum: 2_100_000_000_000_000_000n,
      recipient: "0x0000000000000000000000000000000000000004",
      deadline: 123n,
      priceLimitX64: sdk.priceToQ64(1.01),
    };

    const viaSdk = sdk.encodeExactOutputSingleThisPayerCalldata(params);
    const direct = encodeFunctionData({
      abi: MetricOmmSimpleRouterAbi,
      functionName: "exactOutputSingleThisPayer",
      args: [{ ...params, extensionData: "0x" }],
    });
    assert.equal(viaSdk, direct);
  });

  it("encodes exactInputThisPayer and exactOutputThisPayer calldata matching viem", () => {
    const tokens = [
      "0x0000000000000000000000000000000000000002",
      "0x0000000000000000000000000000000000000003",
      "0x0000000000000000000000000000000000000004",
    ] as const;
    const pools = [
      "0x0000000000000000000000000000000000000001",
      "0x0000000000000000000000000000000000000005",
    ] as const;
    const extensionDatas = ["0x", "0x"] as const;
    const zeroForOneBitMap = sdk.encodeZeroForOneBitMap([true, false]);
    const recipient = "0xcccccccccccccccccccccccccccccccccccccccc" as const;

    const exactInParams: sdk.ExactInputParams = {
      tokens: [...tokens],
      pools: [...pools],
      extensionDatas: [...extensionDatas],
      zeroForOneBitMap,
      amountIn: sdk.PAYER_BALANCE,
      amountOutMinimum: 1_900_000n,
      recipient,
      deadline: 123n,
    };
    assert.equal(
      sdk.encodeExactInputThisPayerCalldata(exactInParams),
      encodeFunctionData({
        abi: MetricOmmSimpleRouterAbi,
        functionName: "exactInputThisPayer",
        args: [exactInParams],
      }),
    );

    const exactOutParams: sdk.ExactOutputParams = {
      tokens: [...tokens],
      pools: [...pools],
      extensionDatas: [...extensionDatas],
      zeroForOneBitMap,
      amountOut: 1_000_000n,
      amountInMaximum: 2_100_000_000_000_000_000n,
      recipient,
      deadline: 123n,
    };
    assert.equal(
      sdk.encodeExactOutputThisPayerCalldata(exactOutParams),
      encodeFunctionData({
        abi: MetricOmmSimpleRouterAbi,
        functionName: "exactOutputThisPayer",
        args: [exactOutParams],
      }),
    );
  });

  it("encodes pull, wrapERC4626, and unwrapERC4626 calldata matching viem", () => {
    const token = "0x0000000000000000000000000000000000000010" as const;
    const vault = "0x0000000000000000000000000000000000000020" as const;
    const recipient = "0x0000000000000000000000000000000000000030" as const;

    assert.equal(
      sdk.encodePullCalldata(token, 500n),
      encodeFunctionData({
        abi: MetricOmmSimpleRouterAbi,
        functionName: "pull",
        args: [token, 500n],
      }),
    );
    assert.equal(
      sdk.encodeWrapERC4626Calldata(vault, recipient),
      encodeFunctionData({
        abi: MetricOmmSimpleRouterAbi,
        functionName: "wrapERC4626",
        args: [vault, recipient],
      }),
    );
    assert.equal(
      sdk.encodeUnwrapERC4626Calldata(vault, recipient),
      encodeFunctionData({
        abi: MetricOmmSimpleRouterAbi,
        functionName: "unwrapERC4626",
        args: [vault, recipient],
      }),
    );
  });
});
