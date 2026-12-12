/**
 * Single-pool swap where the pool trades ERC-4626 vault shares (`vaultIn`, `vaultOut`), while the
 * caller holds `assetIn` and wants `assetOut`. Approve `assetIn` on `addresses.simpleRouter`.
 */
import type { Account, Address, Chain, Transport, WalletClient } from "viem";
import type { ChainAddresses, ExactInputSingleParams } from "../src/index.js";
// #region docs
import { prepareExactInputSingleSwapCalldata } from "../src/index.js";
// #endregion docs

export async function swapErc4626Underlying({
  walletClient,
  addresses,
  params,
  assetIn,
  assetAmountIn,
  assetOut,
  assetAmountOutMinimum,
}: {
  walletClient: WalletClient<Transport, Chain, Account>;
  addresses: ChainAddresses;
  params: ExactInputSingleParams;
  assetIn: Address;
  assetAmountIn: bigint;
  assetOut: Address;
  assetAmountOutMinimum: bigint;
}) {
  // #region docs
  const data = prepareExactInputSingleSwapCalldata({
    params, // pool-level params: tokenIn = vaultIn shares, tokenOut = vaultOut shares
    simpleRouter: addresses.simpleRouter,
    input: { kind: "erc4626Asset", asset: assetIn, amount: assetAmountIn },
    output: { kind: "erc4626Asset", asset: assetOut, amountOutMinimum: assetAmountOutMinimum },
  });

  const hash = await walletClient.sendTransaction({
    to: addresses.simpleRouter,
    data,
  });
  // #endregion docs
  return { hash };
}
