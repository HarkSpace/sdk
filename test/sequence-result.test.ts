import assert from "node:assert/strict";
import { it } from "node:test";
import { network } from "hardhat";
import {
  BaseError,
  ContractFunctionRevertedError,
  decodeFunctionData,
  decodeFunctionResult,
} from "viem";
import * as sdk from "../src/index.js";

it("decodes failed, successful, and unexecuted sequence steps", async () => {
  const { viem } = await network.connect();
  const [payer] = await viem.getWalletClients();
  const client = await viem.getPublicClient();
  const weth = await viem.deployContract("MockWETH9", []);
  const router = await viem.deployContract("MetricOmmSimpleRouter", [
    weth.address,
    payer.account.address,
  ]);
  const data = sdk.encodeSequenceCalldata([
    {
      data: sdk.encodeUnwrapWETH9Calldata(1n, payer.account.address),
      onSuccess: sdk.OnStepSuccess.CONTINUE,
      onFailure: sdk.OnStepFailure.CONTINUE,
    },
    {
      data: sdk.encodeRefundETHCalldata(),
      onSuccess: sdk.OnStepSuccess.STOP,
      onFailure: sdk.OnStepFailure.REVERT,
    },
    {
      data: sdk.encodeRefundETHCalldata(),
      onSuccess: sdk.OnStepSuccess.STOP,
      onFailure: sdk.OnStepFailure.REVERT,
    },
  ]);
  const response = await client.call({ account: payer.account.address, to: router.address, data });
  assert.ok(response.data);
  const [results, statuses] = decodeFunctionResult({
    abi: sdk.MetricOmmSimpleRouterAbi,
    functionName: "sequence",
    data: response.data,
  });
  assert.deepEqual(statuses, [
    sdk.StepStatus.FAILURE,
    sdk.StepStatus.SUCCESS,
    sdk.StepStatus.NOT_EXECUTED,
  ]);
  assert.equal(results.length, 3);
  assert.notEqual(results[0], "0x");
  assert.equal(results[1], "0x");
  assert.equal(results[2], "0x");
});

it("enforces requireGas and parses full 4-arg SequenceStepFailed logs on-chain", async () => {
  const { viem } = await network.connect();
  const [payer] = await viem.getWalletClients();
  const client = await viem.getPublicClient();
  const weth = await viem.deployContract("MockWETH9", []);
  const router = await viem.deployContract("MetricOmmSimpleRouter", [
    weth.address,
    payer.account.address,
  ]);

  const data = sdk.encodeSequenceCalldata(
    [
      {
        data: sdk.encodeUnwrapWETH9Calldata(5n, payer.account.address),
        onSuccess: sdk.OnStepSuccess.CONTINUE,
        onFailure: sdk.OnStepFailure.CONTINUE,
      },
      {
        data: sdk.encodeRefundETHCalldata(),
        onSuccess: sdk.OnStepSuccess.STOP,
        onFailure: sdk.OnStepFailure.REVERT,
      },
    ],
    { minGas: 300_000n },
  );

  const decodedCall = decodeFunctionData({ abi: sdk.MetricOmmSimpleRouterAbi, data });
  assert.equal(decodedCall.functionName, "sequence");
  if (decodedCall.functionName !== "sequence") assert.fail("Expected sequence");

  // Below minGas: hard-reverts SequenceFailed with InsufficientGas decoded by decodeMetricError.
  await assert.rejects(
    client.simulateContract({
      account: payer.account.address,
      address: router.address,
      abi: sdk.MetricOmmSimpleRouterAbi,
      functionName: "sequence",
      args: decodedCall.args,
      gas: 150_000n,
    }),
    (err: unknown) => {
      assert.ok(err instanceof BaseError);
      const revert = err.walk((e) => e instanceof ContractFunctionRevertedError);
      assert.ok(revert instanceof ContractFunctionRevertedError && revert.raw);
      const decoded = sdk.decodeMetricError(revert.raw);
      assert.equal(decoded.errorName, "SequenceFailed");
      assert.equal(decoded.innerError?.errorName, "InsufficientGas");
      assert.equal(decoded.sequenceSteps?.[0]?.status, sdk.StepStatus.FAILURE);
      return true;
    },
  );

  // Above minGas: soft-fails step 1 and emits full 4-arg SequenceStepFailed payload.
  const hash = await payer.sendTransaction({ to: router.address, data, gas: 600_000n });
  const receipt = await client.waitForTransactionReceipt({ hash });
  assert.equal(receipt.status, "success");

  const failedSteps = sdk.parseSequenceStepFailedLogs(receipt.logs, { address: router.address });
  assert.equal(failedSteps.length, 1);
  assert.equal(failedSteps[0]!.stepIndex, 1);
  assert.equal(failedSteps[0]!.isLegacy, false);
  assert.equal(failedSteps[0]!.isEmptyRevert, false);
  assert.equal(failedSteps[0]!.decoded?.errorName, "InsufficientWETH");
  assert.deepEqual(failedSteps[0]!.decoded?.args, [5n, 0n]);
});
