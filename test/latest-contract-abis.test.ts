import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MetricOmmPoolAbi,
  MetricOmmPoolFactoryAbi,
  MetricOmmPoolLiquidityAdderAbi,
  MetricOmmPoolLiquidityZapAbi,
  MetricOmmSimpleRouterAbi,
  OracleErrorsAbi,
} from "../src/abis/index.js";

function hasAbiItem(abi: readonly { name?: string; type: string }[], type: string, name: string) {
  return abi.some((item) => item.type === type && item.name === name);
}

describe("latest Metric contract ABIs", () => {
  it("exposes the new pool fee-transfer event and liquidity overflow error", () => {
    assert.equal(hasAbiItem(MetricOmmPoolAbi, "event", "FeeTransferFailed"), true);
    assert.equal(hasAbiItem(MetricOmmPoolAbi, "error", "SharesAmountTooLarge"), true);
  });

  it("drops the obsolete factory fee-collection failure event", () => {
    assert.equal(hasAbiItem(MetricOmmPoolFactoryAbi, "event", "PoolCollectFeeFailed"), false);
  });

  it("exposes requireGas, InsufficientGas, 4-arg SequenceStepFailed, raw Multicall, and OracleErrorsAbi", () => {
    for (const seqAbi of [MetricOmmSimpleRouterAbi, MetricOmmPoolLiquidityZapAbi]) {
      assert.equal(hasAbiItem(seqAbi, "function", "requireGas"), true);
      assert.equal(hasAbiItem(seqAbi, "error", "InsufficientGas"), true);
      const stepFailed = seqAbi.find(
        (item) => item.type === "event" && item.name === "SequenceStepFailed",
      );
      assert.ok(stepFailed && "inputs" in stepFailed);
      assert.equal(stepFailed.inputs.length, 4);
      assert.equal(hasAbiItem(seqAbi, "error", "FailedCall"), false);
    }
    assert.equal(hasAbiItem(MetricOmmPoolLiquidityAdderAbi, "error", "FailedCall"), false);
    assert.equal(hasAbiItem(OracleErrorsAbi, "error", "FeedStalled"), true);
  });
});
