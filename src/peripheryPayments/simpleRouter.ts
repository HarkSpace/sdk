/** MetricOmmSimpleRouter multicall and PeripheryPayments calldata encoders. */

import type { Address, Hex } from "viem";
import { encodeFunctionData } from "viem";
import { SIMPLE_ROUTER_ABI } from "../constants.js";

/** `multicall(bytes[])`. */
export function encodeMulticallCalldata(calls: readonly Hex[]): Hex {
  return encodeFunctionData({
    abi: SIMPLE_ROUTER_ABI,
    functionName: "multicall",
    args: [calls],
  });
}

/** `refundETH()` — unused native balance on the router back to caller. */
export function encodeRefundETHCalldata(): Hex {
  return encodeFunctionData({
    abi: SIMPLE_ROUTER_ABI,
    functionName: "refundETH",
  });
}

/** `wrapETH()` — wraps all native ETH held by the periphery contract into WETH on the contract. */
export function encodeWrapETHCalldata(): Hex {
  return encodeFunctionData({
    abi: SIMPLE_ROUTER_ABI,
    functionName: "wrapETH",
  });
}

/** `unwrapWETH9(amountMinimum, recipient)`. */
export function encodeUnwrapWETH9Calldata(amountMinimum: bigint, recipient: Address): Hex {
  return encodeFunctionData({
    abi: SIMPLE_ROUTER_ABI,
    functionName: "unwrapWETH9",
    args: [amountMinimum, recipient],
  });
}

/** Sweeps the router's entire token balance after checking the minimum. */
export function encodeSweepTokenCalldata(
  token: Address,
  amountMinimum: bigint,
  recipient: Address,
): Hex {
  return encodeFunctionData({
    abi: SIMPLE_ROUTER_ABI,
    functionName: "sweepToken",
    args: [token, amountMinimum, recipient],
  });
}

/** `pull(token, amount)` — transfers `amount` of `token` from `msg.sender` to the periphery contract. */
export function encodePullCalldata(token: Address, amount: bigint): Hex {
  return encodeFunctionData({
    abi: SIMPLE_ROUTER_ABI,
    functionName: "pull",
    args: [token, amount],
  });
}

/**
 * `wrapERC4626(vault, recipient)` — deposits the contract's entire balance of `vault.asset()` into
 * `vault` (wrapping held native ETH first when `vault.asset() == WETH`), sending shares to `recipient`.
 */
export function encodeWrapERC4626Calldata(vault: Address, recipient: Address): Hex {
  return encodeFunctionData({
    abi: SIMPLE_ROUTER_ABI,
    functionName: "wrapERC4626",
    args: [vault, recipient],
  });
}

/**
 * `unwrapERC4626(vault, recipient)` — redeems the contract's entire balance of `vault` shares for
 * `vault.asset()`, sending assets to `recipient`. Has no minimum-out check; redeem to the contract
 * and follow with `sweepToken` (or `unwrapWETH9`) to enforce one.
 */
export function encodeUnwrapERC4626Calldata(vault: Address, recipient: Address): Hex {
  return encodeFunctionData({
    abi: SIMPLE_ROUTER_ABI,
    functionName: "unwrapERC4626",
    args: [vault, recipient],
  });
}
