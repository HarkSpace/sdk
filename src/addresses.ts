/**
 * MetricAMM SDK — v1 deployed addresses.
 *
 * All configured chains share the same protocol deployment addresses (CREATE2/CREATE3);
 * APP contracts (immutableAppPoolHelper, anchoredProviderFactory) are the current pair, null where not usable;
 * earlier pairs stay in legacyAppVersions, keyed by version, since existing pools keep using their version's helper.
 * Pool state reads (slot0, bins, position shares) and
 * depth/quote views use dataProvider (MetricOmmPoolDataProvider — the single
 * deployed lens per factory).
 */

import type { Address } from "viem";

// ============ Chain IDs ============

export const ChainId = {
  ETHEREUM: 1,
  BASE: 8453,
  ARBITRUM: 42161,
  AVALANCHE: 43114,
  BNB: 56,
  POLYGON: 137,
  MEGAETH: 4326,
  HYPEREVM: 999,
  MONAD: 143,
  ROBINHOOD: 4663,
  ELYSIUM: 99901,
  XLAYER: 196,
} as const;

export type ChainId = (typeof ChainId)[keyof typeof ChainId];

/** Chains that have entries in ADDRESSES for this SDK release. */
export type DeployedChainId =
  | typeof ChainId.ETHEREUM
  | typeof ChainId.BASE
  | typeof ChainId.ARBITRUM
  | typeof ChainId.AVALANCHE
  | typeof ChainId.BNB
  | typeof ChainId.POLYGON
  | typeof ChainId.MEGAETH
  | typeof ChainId.HYPEREVM
  | typeof ChainId.MONAD
  | typeof ChainId.ROBINHOOD
  | typeof ChainId.ELYSIUM
  | typeof ChainId.XLAYER;

// ============ Contract Address Types ============

/** An earlier ImmutableAppPoolHelper and the AnchoredProviderFactory whose providers it accepts. */
export interface LegacyAppVersion {
  immutableAppPoolHelper: Address;
  anchoredProviderFactory: Address;
}

export interface ChainAddresses {
  /** MetricOmmPoolFactory */
  factory: Address;
  /** MetricOmmPoolDeployer */
  poolDeployer: Address;
  /** MetricOmmPoolLiquidityAdder */
  liquidityAdder: Address;
  /** MetricOmmPoolLiquidityZap (single- or dual-token zap into a weighted bin shape). */
  liquidityZap: Address;
  /** MetricOmmPoolDataProvider (pool reads, swap depth, revert quotes). */
  dataProvider: Address;
  /** MetricOmmSimpleRouter (single- and multi-hop swaps). */
  simpleRouter: Address;
  /** ExternalSwapExecutor bound to simpleRouter (external swaps and fallbacks). */
  externalSwapExecutor: Address;
  /** MetricOmmSwapQuoter (live pool quotes via revert callback). */
  quoter: Address;
  /** ImmutableAppPoolHelper (pool creation with asymmetry override for immutable APP providers); null where not deployed. */
  immutableAppPoolHelper: Address | null;
  /** AnchoredProviderFactory (APP factory; deploys the price providers ImmutableAppPoolHelper accepts); null where not deployed. */
  anchoredProviderFactory: Address | null;
  /** Earlier APP pairs keyed by version (1 = first pair); each helper only accepts providers from its own factory. Empty where none is usable. */
  legacyAppVersions: Readonly<Record<number, LegacyAppVersion>>;
  /** Wrapped native token for this chain. */
  wrappedNative: Address;

  /** Per-pool extensions (configure at pool creation). */
  extensions: {
    depositAllowlistExtension: Address;
    swapAllowlistExtension: Address;
    oracleValueStopLossExtension: Address;
    priceVelocityGuardExtension: Address;
    binShareCapExtension: Address;
  };
}

// ============ Deployed addresses ============

/** APP pairs replaced on every chain that has APP contracts, keyed by version (1 = first pair). */
const LEGACY_APP_VERSIONS = {
  1: {
    immutableAppPoolHelper: "0xD993832465F58306EDa8F35D2d10A2B4bCF0C7FB",
    anchoredProviderFactory: "0xb0eAE19259500Ac4Ca59b9a5cb8cDB2Da8076F0A",
  },
} as const satisfies Record<number, LegacyAppVersion>;

/** Shared deterministic protocol deployment (CREATE2 and CREATE3). */
const PROTOCOL_ADDRESSES = {
  factory: "0x2a53833cc95548cf52c7b159110e22D3a9018f32",
  poolDeployer: "0x2E0A99A2E352043d1CA489cF45bf7B511BCcC738",
  liquidityAdder: "0x768587F812460B85adD52Ec6974Ca942E1fEF945",
  liquidityZap: "0xAAA7a405C7b357970361995C1061634e4df8E569",
  dataProvider: "0x9831026ce8D3C797D629A34D3200195194861116",
  simpleRouter: "0xfbE0C77E5Ac02bAd241fd430307478Eb91A8A92B",
  externalSwapExecutor: "0xBD083a5F73E4762a3F08C101661fFD236dE31227",
  quoter: "0x3A2fAa92eeC77A0Cc435760A710D7cE13F000D7c",
  immutableAppPoolHelper: "0xe546fFb5D6F50A5a2Cc4AF8820110405384eaB37",
  anchoredProviderFactory: "0x68c719EfA61e067330cCBBA648BD1310E79e4399",
  legacyAppVersions: LEGACY_APP_VERSIONS,
  extensions: {
    depositAllowlistExtension: "0x65FBa4Ee8f50772aB384f19e5520DdA420B1B47D",
    swapAllowlistExtension: "0x4Ca8d78873f0a66445CC05f9A1E705f1a58A6582",
    oracleValueStopLossExtension: "0xE4038fA09f0bB9963068afaF97BE0c045155090D",
    priceVelocityGuardExtension: "0xEbc53e61078976118E384f110c262A263decB84B",
    binShareCapExtension: "0x84fb7d80bD71766033D7a3BE5bDA6795E12800E9",
  },
} as const satisfies Omit<ChainAddresses, "wrappedNative">;

/** Same protocol addresses on each chain below. */
export const ADDRESSES: Record<DeployedChainId, ChainAddresses> = {
  [ChainId.ETHEREUM]: {
    ...PROTOCOL_ADDRESSES,
    wrappedNative: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
  },
  [ChainId.BASE]: {
    ...PROTOCOL_ADDRESSES,
    wrappedNative: "0x4200000000000000000000000000000000000006",
  },
  [ChainId.ARBITRUM]: {
    ...PROTOCOL_ADDRESSES,
    wrappedNative: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
  },
  [ChainId.AVALANCHE]: {
    ...PROTOCOL_ADDRESSES,
    wrappedNative: "0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7",
  },
  [ChainId.BNB]: {
    ...PROTOCOL_ADDRESSES,
    wrappedNative: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c",
  },
  [ChainId.POLYGON]: {
    ...PROTOCOL_ADDRESSES,
    wrappedNative: "0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270",
  },
  [ChainId.MEGAETH]: {
    ...PROTOCOL_ADDRESSES,
    wrappedNative: "0x4200000000000000000000000000000000000006",
  },
  [ChainId.ROBINHOOD]: {
    ...PROTOCOL_ADDRESSES,
    wrappedNative: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
  },
  [ChainId.HYPEREVM]: {
    ...PROTOCOL_ADDRESSES,
    wrappedNative: "0x5555555555555555555555555555555555555555",
  },
  [ChainId.MONAD]: {
    ...PROTOCOL_ADDRESSES,
    wrappedNative: "0x3bd359C1119dA7Da1D913D1C4D2B7c461115433A",
  },
  [ChainId.ELYSIUM]: {
    ...PROTOCOL_ADDRESSES,
    immutableAppPoolHelper: null,
    anchoredProviderFactory: null,
    legacyAppVersions: {},
    wrappedNative: "0xbA876237B0F021A6c6D852d6c26E107997cC5E81",
  },
  [ChainId.XLAYER]: {
    ...PROTOCOL_ADDRESSES,
    wrappedNative: "0xe538905cf8410324e03A5A23C1c177a474D59b2b",
  },
} as const;

// ============ Helper Functions ============

const DEPLOYED_CHAIN_IDS: readonly DeployedChainId[] = [
  ChainId.ETHEREUM,
  ChainId.BASE,
  ChainId.ARBITRUM,
  ChainId.AVALANCHE,
  ChainId.BNB,
  ChainId.POLYGON,
  ChainId.MEGAETH,
  ChainId.HYPEREVM,
  ChainId.MONAD,
  ChainId.ROBINHOOD,
  ChainId.ELYSIUM,
  ChainId.XLAYER,
];

export function getAddresses(chainId: number): ChainAddresses | undefined {
  return isChainSupported(chainId) ? ADDRESSES[chainId] : undefined;
}

export function getAddressesOrThrow(chainId: number): ChainAddresses {
  const addresses = getAddresses(chainId);
  if (!addresses) {
    throw new Error(`Chain ${chainId} has no v1 deployment in this SDK`);
  }
  return addresses;
}

export function isChainSupported(chainId: number): chainId is DeployedChainId {
  return DEPLOYED_CHAIN_IDS.includes(chainId as DeployedChainId);
}

export function getSupportedChainIds(): DeployedChainId[] {
  return [...DEPLOYED_CHAIN_IDS];
}

/**
 * Returns the ImmutableAppPoolHelper that accepts providers from anchoredProviderFactory on chainId, current or
 * legacy; undefined when the factory is not bundled for that chain.
 */
export function getImmutableAppPoolHelperForFactory(
  chainId: number,
  anchoredProviderFactory: Address,
): Address | undefined {
  const addresses = getAddresses(chainId);
  if (!addresses) return undefined;
  const wanted = anchoredProviderFactory.toLowerCase();
  const pairs = [
    {
      immutableAppPoolHelper: addresses.immutableAppPoolHelper,
      anchoredProviderFactory: addresses.anchoredProviderFactory,
    },
    ...Object.values(addresses.legacyAppVersions),
  ];
  const pair = pairs.find(
    (candidate) => candidate.anchoredProviderFactory?.toLowerCase() === wanted,
  );
  return pair?.immutableAppPoolHelper ?? undefined;
}

export function isChainDeployed(chainId: number): boolean {
  const addresses = getAddresses(chainId);
  if (!addresses) return false;
  return addresses.factory !== "0x0000000000000000000000000000000000000000";
}
