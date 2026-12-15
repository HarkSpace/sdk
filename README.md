# @metric.xyz/metric-omm-sdk-v1

TypeScript SDK for the v1 Metric OMM contracts, built on [viem](https://viem.sh): swaps through
the SimpleRouter, live quotes, adding and removing liquidity, pool creation, extensions and pool
reads. Every helper is exported from the package root; ABIs come from the `/abis` subpath.

## Install

```bash
npm install @metric.xyz/metric-omm-sdk-v1 viem
```

## Quick start

Create the clients and load the deployed addresses for your chain. `privateKey` is your hex key.

<!-- snippet: examples/setupClients.ts -->
```typescript
import * as v1 from "@metric.xyz/metric-omm-sdk-v1";
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { mainnet } from "viem/chains";

const account = privateKeyToAccount(privateKey);
const publicClient = createPublicClient({ chain: mainnet, transport: http() });
const walletClient = createWalletClient({ account, chain: mainnet, transport: http() });

const addresses = v1.getAddressesOrThrow(v1.ChainId.ETHEREUM);
```
<!-- /snippet -->

Swap `amountIn` of `tokenIn` for `tokenOut` in one `pool`. Addresses are viem `Address` values
and amounts are `bigint` base units (`parseUnits("1.5", decimals)`). The builder quotes the pool
and turns `slippagePercent` into `amountOutMinimum`; the router pulls `tokenIn`, so approve it
first.

<!-- snippet: examples/swapSingleHop.ts -->
```typescript
import { erc20Abi } from "viem";
import {
  buildExactInputSingleParams,
  encodeExactInputSingleCalldata,
} from "@metric.xyz/metric-omm-sdk-v1";

const params = await buildExactInputSingleParams({
  publicClient,
  pool,
  tokenIn,
  tokenOut,
  recipient: walletClient.account.address,
  amountIn,
  slippagePercent: 0.5,
  deadline: BigInt(Math.floor(Date.now() / 1000) + 20 * 60),
  quoterAddress: addresses.quoter,
});

const approveHash = await walletClient.writeContract({
  address: tokenIn,
  abi: erc20Abi,
  functionName: "approve",
  args: [addresses.simpleRouter, amountIn],
});
await publicClient.waitForTransactionReceipt({ hash: approveHash });

const hash = await walletClient.sendTransaction({
  to: addresses.simpleRouter,
  data: encodeExactInputSingleCalldata(params),
});
```
<!-- /snippet -->

Every other task has a tested recipe in [HOW_TO.md](./HOW_TO.md):

| Task | Recipe | Send to | Approve |
| --- | --- | --- | --- |
| Swap, multihop, ETH or ERC-4626 | [Swaps](./HOW_TO.md#swaps) | `addresses.simpleRouter` | `tokenIn` (or underlying `asset`) on the router (paying in ETH: WETH, for any shortfall) |
| Quote without swapping | [Quotes](./HOW_TO.md#quotes) | read only | — |
| Add liquidity (ERC-20, ETH or ERC-4626) | [Add liquidity](./HOW_TO.md#add-liquidity) | `addresses.liquidityAdder` | both pool tokens (or underlying `asset`) on the adder |
| Remove liquidity | [Remove liquidity](./HOW_TO.md#remove-liquidity) | the pool, from the position owner | nothing |
| Create a pool | [Create a pool](./HOW_TO.md#create-a-pool) | `addresses.factory` | nothing |
| Read pool state | [Read a pool](./HOW_TO.md#read-a-pool) | read only | — |
| Swap with an aggregator fallback | [External swap fallback](./HOW_TO.md#swap-with-an-external-fallback) | `addresses.simpleRouter` | `tokenIn` on the router |

Builders and encoders return params or calldata and never send; send it to the **Send to**
address. Only helpers that take a `walletClient` (`createPool`, `registerPool`) submit
transactions themselves. For swaps, `addresses.simpleRouter` is also the approval spender and any
`simpleRouter` argument.

## Supported chains and addresses

`getAddressesOrThrow(chainId)` returns every address below. `getSupportedChainIds()` lists the 12
bundled chains (Ethereum, Base, Arbitrum, Avalanche, BNB, Polygon, MegaETH, HyperEVM, Monad,
Robinhood, Elysium and X Layer); `isChainSupported(chainId)` checks one.

The protocol contracts have the same address on every chain:

| Contract | Address |
| -------- | ------- |
| MetricOmmPoolFactory | `0x2a53833cc95548cf52c7b159110e22D3a9018f32` |
| MetricOmmPoolDeployer | `0x2E0A99A2E352043d1CA489cF45bf7B511BCcC738` |
| MetricOmmPoolLiquidityAdder | `0x768587F812460B85adD52Ec6974Ca942E1fEF945` |
| MetricOmmPoolLiquidityZap | `0xAAA7a405C7b357970361995C1061634e4df8E569` |
| MetricOmmPoolDataProvider | `0x9831026ce8D3C797D629A34D3200195194861116` |
| MetricOmmSimpleRouter | `0xfbE0C77E5Ac02bAd241fd430307478Eb91A8A92B` |
| ExternalSwapExecutor | `0xBD083a5F73E4762a3F08C101661fFD236dE31227` |
| MetricOmmSwapQuoter | `0x3A2fAa92eeC77A0Cc435760A710D7cE13F000D7c` |
| DepositAllowlistExtension | `0x65FBa4Ee8f50772aB384f19e5520DdA420B1B47D` |
| SwapAllowlistExtension | `0x4Ca8d78873f0a66445CC05f9A1E705f1a58A6582` |
| OracleValueStopLossExtension | `0xE4038fA09f0bB9963068afaF97BE0c045155090D` |
| PriceVelocityGuardExtension | `0xEbc53e61078976118E384f110c262A263decB84B` |
| BinShareCapExtension | `0x84fb7d80bD71766033D7a3BE5bDA6795E12800E9` |
| ImmutableAppPoolHelper (not on Elysium) | `0xe546fFb5D6F50A5a2Cc4AF8820110405384eaB37` |
| AnchoredProviderFactory (not on Elysium) | `0x68c719EfA61e067330cCBBA648BD1310E79e4399` |
| ImmutableAppPoolHelper, legacy version 1 (existing pools; not on Elysium) | `0xD993832465F58306EDa8F35D2d10A2B4bCF0C7FB` |
| AnchoredProviderFactory, legacy version 1 (not on Elysium) | `0xb0eAE19259500Ac4Ca59b9a5cb8cDB2Da8076F0A` |

`addresses.immutableAppPoolHelper` / `anchoredProviderFactory` are the current APP pair. Earlier
pairs are in `addresses.legacyAppVersions`, keyed by version (`legacyAppVersions[1]` is the first
pair): a helper only accepts providers from its own factory, so pools on an earlier factory's
providers keep using that version's helper. `getImmutableAppPoolHelperForFactory(chainId, factory)`
returns the right helper for any bundled factory, current or legacy.

The wrapped native token (`addresses.wrappedNative`) differs per chain:

| Chain | Wrapped native |
| ----- | -------------- |
| Ethereum | WETH `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` |
| Base, MegaETH | WETH `0x4200000000000000000000000000000000000006` |
| Arbitrum | WETH `0x82aF49447D8a07e3bd95BD0d56f35241523fBab1` |
| Avalanche | WAVAX `0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7` |
| BNB | WBNB `0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c` |
| Polygon | WMATIC `0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270` |
| Robinhood | WETH `0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73` |
| HyperEVM | WHYPE `0x5555555555555555555555555555555555555555` |
| Monad | WMON `0x3bd359C1119dA7Da1D913D1C4D2B7c461115433A` |
| Elysium | WHYPE `0xbA876237B0F021A6c6D852d6c26E107997cC5E81` |
| X Layer | WOKB `0xe538905cf8410324e03A5A23C1c177a474D59b2b` |

Pool state reads (slot0, bins, positions, price provider) go through the data provider: pass
`addresses.dataProvider` wherever a helper asks for `dataProviderAddress`.

## Pools priced at trade time

Some pools get their oracle price inside the swap transaction itself (for example, several
WETH/USDC pools on Ethereum). Between trades there is no price on-chain, so every simulation
reverts: `quoteLive*`, the `buildExact*Params` swap builders (they quote live), `getQuote` on the
pool's price provider, and any `eth_call` of a swap. This is expected, not an integration error.
Get prices and quotes for these pools from the Metric API.

## ABIs

Import ABIs from the `/abis` subpath. `MetricOmmPoolFactoryAbi`, `ImmutableAppPoolHelperAbi`,
`PriceProviderAbi` and `OracleErrorsAbi` are there too.

<!-- snippet: examples/imports.ts#abis -->
```typescript
import {
  MetricOmmPoolAbi,
  MetricOmmPoolDataProviderAbi,
  MetricOmmSimpleRouterAbi,
  MetricOmmSwapQuoterAbi,
  MetricOmmPoolLiquidityAdderAbi,
  DepositAllowlistExtensionAbi,
  SwapAllowlistExtensionAbi,
  PriceVelocityGuardExtensionAbi,
  OracleValueStopLossExtensionAbi,
  OracleProviderAbi,
} from "@metric.xyz/metric-omm-sdk-v1/abis";
```
<!-- /snippet -->

## Contributing

Built against metric-periphery `5579f02aaac7e270ac00b503761c34d8bcda837b` (Metric Core
`d4d0e2a3a7d690fdfed9829239e5ec3d8c4c9575`).

```bash
npm ci
npm run setup:contracts    # init contract submodules and sync ABIs from the pins
npm test                   # Hardhat tests
npm run verify             # lint, format, typecheck, docs:check, test; run before publishing
```

Code blocks in this README and HOW_TO.md are generated: edit the `// #region docs` blocks in
`examples/*.ts` (`test/examples.test.ts` runs them; the setup, import and standalone-unwrap
examples are only typechecked), then run `npm run docs:sync`.
`npm run docs:check` fails when a doc is out of date.

Contract pins match `versions.env` in the sibling `metric-deploy` checkout; refresh them with
`npm run sync:versions:env`. To publish (`prepublishOnly` runs `verify` first):

```bash
npm publish --access public
```
