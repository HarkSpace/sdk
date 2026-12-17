/**
 * Read the pool oracle's bid/ask, then check whether any non-empty bin is halted by the
 * OracleValueStopLossExtension.
 */
import type { Address, PublicClient } from "viem";
import type { ChainAddresses } from "../src/index.js";
// #region docs
import { getOracleStopLossAnyBinStatus, getPriceProvider } from "../src/index.js";
import { PriceProviderAbi } from "../src/abis/index.js";
// #endregion docs

export async function getStopLossStatus({
  publicClient,
  addresses,
  pool,
}: {
  publicClient: PublicClient;
  addresses: ChainAddresses;
  pool: Address;
}) {
  // #region docs
  const priceProvider = await getPriceProvider(publicClient, addresses.dataProvider, pool);
  const blockNumber = await publicClient.getBlockNumber();
  const {
    result: [bidPriceX64, askPriceX64],
  } = await publicClient.simulateContract({
    address: priceProvider,
    abi: PriceProviderAbi,
    functionName: "getQuote",
    // The provider prices for msg.sender, so the call must come from the pool.
    account: pool,
    blockNumber,
  });

  const status = await getOracleStopLossAnyBinStatus({
    publicClient,
    extension: addresses.extensions.oracleValueStopLossExtension,
    dataProvider: addresses.dataProvider,
    pool,
    bidPriceX64,
    askPriceX64,
    blockNumber,
  });
  // #endregion docs
  return status;
}
