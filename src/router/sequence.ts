import type { SequenceCall } from "./types.js";
import { encodeFunctionData, type Hex } from "viem";
import { SIMPLE_ROUTER_ABI } from "../constants.js";
import { OnStepFailure, OnStepSuccess } from "./types.js";

export interface EncodeSequenceOptions {
  /**
   * Minimum `gasleft()` enforced by prepending `Sequence.requireGas(minGas)` (`onSuccess: CONTINUE`,
   * `onFailure: REVERT`) when `minGas > 0n`. Forces wallet `eth_estimateGas` >= `minGas` without
   * charging users for unused gas on-chain.
   */
  minGas?: bigint;
}

export function assertValidMinGas(minGas: bigint): void {
  if (minGas < 0n) {
    throw new Error("minGas must be non-negative");
  }
}

/** Encode `Sequence.requireGas(minGas)` calldata. */
export function encodeRequireGasCalldata(minGas: bigint): Hex {
  assertValidMinGas(minGas);
  return encodeFunctionData({
    abi: SIMPLE_ROUTER_ABI,
    functionName: "requireGas",
    args: [minGas],
  });
}

/** Delegatecalls router operations, preserving the transaction's caller and value. */
export function encodeSequenceCalldata(
  calls: readonly SequenceCall[],
  options?: EncodeSequenceOptions,
): Hex {
  const minGas = options?.minGas;
  if (minGas !== undefined) {
    assertValidMinGas(minGas);
  }
  const finalCalls =
    minGas !== undefined && minGas > 0n
      ? [
          {
            data: encodeRequireGasCalldata(minGas),
            onSuccess: OnStepSuccess.CONTINUE,
            onFailure: OnStepFailure.REVERT,
          },
          ...calls,
        ]
      : calls;
  return encodeFunctionData({
    abi: SIMPLE_ROUTER_ABI,
    functionName: "sequence",
    args: [finalCalls],
  });
}

export type { SequenceCall } from "./types.js";
export { OnStepSuccess, OnStepFailure, StepStatus } from "./types.js";
