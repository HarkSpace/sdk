import type { Hex } from "viem";
import { encodeFunctionData } from "viem";
import { SIMPLE_ROUTER_ABI } from "../constants.js";
import type {
  ExactInputParams,
  ExactOutputParams,
  ExactInputSingleParams,
  ExactOutputSingleParams,
} from "./types.js";
import {
  toExactInputStruct,
  toExactOutputStruct,
  toExactInputSingleStruct,
  toExactOutputSingleStruct,
} from "./paramTransforms.js";

export type {
  ExactInputParams,
  ExactOutputParams,
  BuildExactInputParams,
  BuildExactOutputParams,
  ExactInputSingleParams,
  ExactOutputSingleParams,
  BuildExactInputSingleParams,
  BuildExactOutputSingleParams,
} from "./types.js";
export {
  buildExactInputParams,
  buildExactOutputParams,
  buildExactInputSingleParams,
  buildExactOutputSingleParams,
} from "./buildParams.js";
export { ceilDiv, toSlippageBps } from "./slippage.js";

/**
 * Encode `exactInputSingle` calldata for `addresses.simpleRouter`.
 * Approve `tokenIn` on the router before sending (unless using native ETH prepare helpers).
 * Send with `value: 0`: the router does not refund ETH attached to this call. To pay in ETH, use
 * the native-payment helpers.
 */
export function encodeExactInputSingleCalldata(params: ExactInputSingleParams): Hex {
  return encodeFunctionData({
    abi: SIMPLE_ROUTER_ABI,
    functionName: "exactInputSingle",
    args: [toExactInputSingleStruct(params)],
  });
}

/** Alias for {@link encodeExactInputSingleCalldata}. */
export const prepareExactInputSingleCalldata = encodeExactInputSingleCalldata;

/**
 * Encode `exactOutputSingle` calldata for `addresses.simpleRouter`.
 * Send with `value: 0`: the router does not refund ETH attached to this call. To pay in ETH, use
 * the native-payment helpers.
 */
export function encodeExactOutputSingleCalldata(params: ExactOutputSingleParams): Hex {
  return encodeFunctionData({
    abi: SIMPLE_ROUTER_ABI,
    functionName: "exactOutputSingle",
    args: [toExactOutputSingleStruct(params)],
  });
}

/** Alias for {@link encodeExactOutputSingleCalldata}. */
export const prepareExactOutputSingleCalldata = encodeExactOutputSingleCalldata;

/**
 * Encode `exactInput` multihop calldata.
 * Send with `value: 0`: the router does not refund ETH attached to this call. To pay in ETH, use
 * the native-payment helpers.
 */
export function encodeExactInputCalldata(params: ExactInputParams): Hex {
  return encodeFunctionData({
    abi: SIMPLE_ROUTER_ABI,
    functionName: "exactInput",
    args: [toExactInputStruct(params)],
  });
}

/** Alias for {@link encodeExactInputCalldata}. */
export const prepareExactInputCalldata = encodeExactInputCalldata;

/**
 * Encode `exactOutput` multihop calldata.
 * Send with `value: 0`: the router does not refund ETH attached to this call. To pay in ETH, use
 * the native-payment helpers.
 */
export function encodeExactOutputCalldata(params: ExactOutputParams): Hex {
  return encodeFunctionData({
    abi: SIMPLE_ROUTER_ABI,
    functionName: "exactOutput",
    args: [toExactOutputStruct(params)],
  });
}

/** Alias for {@link encodeExactOutputCalldata}. */
export const prepareExactOutputCalldata = encodeExactOutputCalldata;

/**
 * Encode `exactInputSingleThisPayer` calldata — pays `tokenIn` from the router's own balance.
 * Pass `PAYER_BALANCE` as `amountIn` to swap the router's entire `tokenIn` balance.
 */
export function encodeExactInputSingleThisPayerCalldata(params: ExactInputSingleParams): Hex {
  return encodeFunctionData({
    abi: SIMPLE_ROUTER_ABI,
    functionName: "exactInputSingleThisPayer",
    args: [toExactInputSingleStruct(params)],
  });
}

/**
 * Encode `exactOutputSingleThisPayer` calldata — pays `tokenIn` from the router's own balance.
 * `amountInMaximum` is a literal cap; unused input stays on the router for a later multicall step.
 */
export function encodeExactOutputSingleThisPayerCalldata(params: ExactOutputSingleParams): Hex {
  return encodeFunctionData({
    abi: SIMPLE_ROUTER_ABI,
    functionName: "exactOutputSingleThisPayer",
    args: [toExactOutputSingleStruct(params)],
  });
}

/**
 * Encode `exactInputThisPayer` multihop calldata — pays the first hop from the router's own balance.
 * Pass `PAYER_BALANCE` as `amountIn` to swap the router's entire `tokens[0]` balance.
 */
export function encodeExactInputThisPayerCalldata(params: ExactInputParams): Hex {
  return encodeFunctionData({
    abi: SIMPLE_ROUTER_ABI,
    functionName: "exactInputThisPayer",
    args: [toExactInputStruct(params)],
  });
}

/**
 * Encode `exactOutputThisPayer` multihop calldata — pays the first hop from the router's own balance.
 * `amountInMaximum` is a literal cap; unused input stays on the router for a later multicall step.
 */
export function encodeExactOutputThisPayerCalldata(params: ExactOutputParams): Hex {
  return encodeFunctionData({
    abi: SIMPLE_ROUTER_ABI,
    functionName: "exactOutputThisPayer",
    args: [toExactOutputStruct(params)],
  });
}

export { clearPoolTokenCache, encodeZeroForOneBitMap } from "../swap/path.js";
