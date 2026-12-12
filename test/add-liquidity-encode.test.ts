import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { encodeFunctionData } from "viem";
import { MetricOmmPoolLiquidityAdderAbi } from "../src/abis/index.js";
import * as sdk from "../src/index.js";

const pool = "0x0000000000000000000000000000000000000001" as const;
const owner = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as const;
const salt = 7n;
const deltas = {
  binIdxs: [0n, 1n] as const,
  shares: [100n, 200n] as const,
};
const bounds = sdk.UNCONSTRAINED_LIQUIDITY_CURSOR_BOUNDS;

describe("LiquidityAdder calldata encoders (v1)", () => {
  it("encodeAddLiquidityExactSharesSelfCalldata matches viem", () => {
    const max0 = 1_000n;
    const max1 = 2_000n;
    const viaSdk = sdk.encodeAddLiquidityExactSharesSelfCalldata({
      pool,
      salt,
      deltas,
      maxAmountToken0: max0,
      maxAmountToken1: max1,
    });
    const direct = encodeFunctionData({
      abi: MetricOmmPoolLiquidityAdderAbi,
      functionName: "addLiquidityExactShares",
      args: [
        pool,
        salt,
        { binIdxs: [...deltas.binIdxs], shares: [...deltas.shares] },
        max0,
        max1,
        bounds,
        "0x",
      ],
    });
    assert.equal(viaSdk, direct);
  });

  it("encodeAddLiquidityExactSharesWithOwnerCalldata matches viem", () => {
    const viaSdk = sdk.encodeAddLiquidityExactSharesWithOwnerCalldata({
      pool,
      owner,
      salt,
      deltas,
      maxAmountToken0: 1n,
      maxAmountToken1: 2n,
    });
    const direct = encodeFunctionData({
      abi: MetricOmmPoolLiquidityAdderAbi,
      functionName: "addLiquidityExactShares",
      args: [
        pool,
        owner,
        salt,
        { binIdxs: [...deltas.binIdxs], shares: [...deltas.shares] },
        1n,
        2n,
        bounds,
        "0x",
      ],
    });
    assert.equal(viaSdk, direct);
  });

  it("encodeAddLiquidityWeightedSelfCalldata matches viem", () => {
    const viaSdk = sdk.encodeAddLiquidityWeightedSelfCalldata({
      pool,
      salt,
      weightDeltas: deltas,
      maxAmountToken0: 3n,
      maxAmountToken1: 4n,
      ...bounds,
    });
    const direct = encodeFunctionData({
      abi: MetricOmmPoolLiquidityAdderAbi,
      functionName: "addLiquidityWeighted",
      args: [
        pool,
        salt,
        { binIdxs: [...deltas.binIdxs], shares: [...deltas.shares] },
        3n,
        4n,
        bounds,
        "0x",
      ],
    });
    assert.equal(viaSdk, direct);
  });

  it("prepareAddLiquidityExactSharesSelfSupportingNativePaymentCalldata wraps multicall + refund", () => {
    const params = {
      pool,
      salt,
      deltas,
      maxAmountToken0: 1_000n,
      maxAmountToken1: 2_000n,
    };
    const data = sdk.prepareAddLiquidityExactSharesSelfSupportingNativePaymentCalldata(params);
    assert.ok(data.startsWith("0x"));
    assert.notEqual(data, sdk.encodeAddLiquidityExactSharesSelfCalldata(params));
  });

  it("encodeAddLiquidityExactSharesSelfThisPayerCalldata matches viem", () => {
    const viaSdk = sdk.encodeAddLiquidityExactSharesSelfThisPayerCalldata({
      pool,
      salt,
      deltas,
      maxAmountToken0: sdk.PAYER_BALANCE,
      maxAmountToken1: 2_000n,
    });
    const direct = encodeFunctionData({
      abi: MetricOmmPoolLiquidityAdderAbi,
      functionName: "addLiquidityExactSharesThisPayer",
      args: [
        pool,
        salt,
        { binIdxs: [...deltas.binIdxs], shares: [...deltas.shares] },
        sdk.PAYER_BALANCE,
        2_000n,
        bounds,
        "0x",
      ],
    });
    assert.equal(viaSdk, direct);
  });

  it("encodeAddLiquidityExactSharesWithOwnerThisPayerCalldata matches viem", () => {
    const viaSdk = sdk.encodeAddLiquidityExactSharesWithOwnerThisPayerCalldata({
      pool,
      owner,
      salt,
      deltas,
      maxAmountToken0: 1n,
      maxAmountToken1: sdk.PAYER_BALANCE,
    });
    const direct = encodeFunctionData({
      abi: MetricOmmPoolLiquidityAdderAbi,
      functionName: "addLiquidityExactSharesThisPayer",
      args: [
        pool,
        owner,
        salt,
        { binIdxs: [...deltas.binIdxs], shares: [...deltas.shares] },
        1n,
        sdk.PAYER_BALANCE,
        bounds,
        "0x",
      ],
    });
    assert.equal(viaSdk, direct);
  });

  it("encodeAddLiquidityWeightedSelfThisPayerCalldata matches viem", () => {
    const viaSdk = sdk.encodeAddLiquidityWeightedSelfThisPayerCalldata({
      pool,
      salt,
      weightDeltas: deltas,
      maxAmountToken0: sdk.PAYER_BALANCE,
      maxAmountToken1: 4n,
      ...bounds,
    });
    const direct = encodeFunctionData({
      abi: MetricOmmPoolLiquidityAdderAbi,
      functionName: "addLiquidityWeightedThisPayer",
      args: [
        pool,
        salt,
        { binIdxs: [...deltas.binIdxs], shares: [...deltas.shares] },
        sdk.PAYER_BALANCE,
        4n,
        bounds,
        "0x",
      ],
    });
    assert.equal(viaSdk, direct);
  });

  it("encodeAddLiquidityWeightedWithOwnerThisPayerCalldata matches viem", () => {
    const viaSdk = sdk.encodeAddLiquidityWeightedWithOwnerThisPayerCalldata({
      pool,
      owner,
      salt,
      weightDeltas: deltas,
      maxAmountToken0: 3n,
      maxAmountToken1: sdk.PAYER_BALANCE,
      ...bounds,
    });
    const direct = encodeFunctionData({
      abi: MetricOmmPoolLiquidityAdderAbi,
      functionName: "addLiquidityWeightedThisPayer",
      args: [
        pool,
        owner,
        salt,
        { binIdxs: [...deltas.binIdxs], shares: [...deltas.shares] },
        3n,
        sdk.PAYER_BALANCE,
        bounds,
        "0x",
      ],
    });
    assert.equal(viaSdk, direct);
  });
});
