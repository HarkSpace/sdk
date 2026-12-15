/**
 * Single-pool swap paying native ETH into nested WETH ERC-4626 vaults
 * (`ETH -> WETH -> vault1 -> vault2 -> tokenOut`). No token approval needed when paying purely
 * in native ETH; unspent shares are unwrapped back to ETH for `refundRecipient`.
 */
import type { Account, Address, Chain, Transport, WalletClient } from "viem";
import type { ChainAddresses, ExactInputSingleParams } from "../src/index.js";
// #region docs
import { prepareExactInputSingleSwapCalldata } from "../src/index.js";
// #endregion docs

export async function swapNativeNestedErc4626({
  walletClient,
  addresses,
  params,
  vault1,
  vault2,
  ethAmountIn,
  refundRecipient,
  chainId,
}: {
  walletClient: WalletClient<Transport, Chain, Account>;
  addresses: ChainAddresses;
  params: ExactInputSingleParams;
  vault1: Address;
  vault2: Address;
  ethAmountIn: bigint;
  refundRecipient: Address;
  chainId: number;
}) {
  // #region docs
  const data = prepareExactInputSingleSwapCalldata({
    params, // pool-level params: tokenIn = vault2 shares, tokenOut = output token
    simpleRouter: addresses.simpleRouter,
    input: {
      kind: "nativeErc4626Asset",
      vaults: [vault1, vault2], // innermost -> outermost (omit for single-vault pools)
    },
    output: { kind: "direct" },
    refundRecipient,
    chainId,
  });

  const hash = await walletClient.sendTransaction({
    to: addresses.simpleRouter,
    data,
    value: ethAmountIn,
  });
  // #endregion docs
  return { hash };
}
