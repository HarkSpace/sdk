import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getAddress, type Address, type PublicClient } from "viem";
import { clearPoolTokenCache, resolveSwapPath, resolveZeroForOne } from "../src/swap/path.js";

const tokenA = "0x0000000000000000000000000000000000000001";
const tokenB = "0x0000000000000000000000000000000000000002";
const tokenC = "0x0000000000000000000000000000000000000003";
const poolAB = "0x00000000000000000000000000000000000000aa";
const poolBC = "0x00000000000000000000000000000000000000bb";

const POOLS: Record<string, { token0: Address; token1: Address }> = {
  [poolAB]: { token0: tokenA, token1: tokenB },
  [poolBC]: { token0: tokenB, token1: tokenC },
};

/** A client that answers `getImmutables` and counts reads per pool. */
function countingClient(
  options: {
    failFirst?: boolean;
    hangFirst?: boolean;
    uid?: string;
    chainId?: number;
    transportType?: string;
  } = {},
) {
  const reads: string[] = [];
  let failNext = options.failFirst ?? false;
  let hangNext = options.hangFirst ?? false;
  const client = {
    ...(options.uid ? { uid: options.uid } : {}),
    ...(options.chainId ? { chain: { id: options.chainId } } : {}),
    ...(options.transportType ? { transport: { type: options.transportType } } : {}),
    readContract: async ({ address, functionName }: { address: string; functionName: string }) => {
      assert.equal(functionName, "getImmutables");
      reads.push(address.toLowerCase());
      if (hangNext) {
        hangNext = false;
        return new Promise(() => {});
      }
      if (failNext) {
        failNext = false;
        throw new Error("transient RPC failure");
      }
      const imm = POOLS[address.toLowerCase()];
      if (!imm) throw new Error(`unknown pool: ${address}`);
      return imm;
    },
  } as unknown as PublicClient;
  return { client, reads };
}

let uidCounter = 0;
function freshUid(): string {
  uidCounter += 1;
  return `test-client-${uidCounter}`;
}

describe("pool token cache", () => {
  it("reads each pool once per client across repeated path resolutions", async () => {
    const { client, reads } = countingClient();

    for (let i = 0; i < 5; i++) {
      const path = await resolveSwapPath(client, tokenA, tokenC, [poolAB, poolBC]);
      assert.deepEqual(path.zeroForOnes, [true, true]);
      assert.deepEqual(
        path.tokens,
        [tokenA, tokenB, tokenC].map((token) => getAddress(token)),
      );
    }
    assert.equal(await resolveZeroForOne(client, poolBC, tokenC, tokenB), false);

    assert.deepEqual(reads, [poolAB, poolBC]);
  });

  it("shares one in-flight read between concurrent callers", async () => {
    const { client, reads } = countingClient();

    const results = await Promise.all(
      Array.from({ length: 4 }, () => resolveZeroForOne(client, poolAB, tokenB, tokenA)),
    );

    assert.deepEqual(results, [false, false, false, false]);
    assert.deepEqual(reads, [poolAB]);
  });

  it("treats checksummed and lowercase pool addresses as the same pool", async () => {
    const { client, reads } = countingClient();

    await resolveZeroForOne(client, poolAB, tokenA, tokenB);
    await resolveZeroForOne(client, getAddress(poolAB), tokenA, tokenB);

    assert.deepEqual(reads, [poolAB]);
  });

  it("does not remember a failed read", async () => {
    const { client, reads } = countingClient({ failFirst: true });

    await assert.rejects(
      resolveZeroForOne(client, poolAB, tokenA, tokenB),
      /transient RPC failure/,
    );
    assert.equal(await resolveZeroForOne(client, poolAB, tokenA, tokenB), true);
    assert.equal(await resolveZeroForOne(client, poolAB, tokenA, tokenB), true);

    assert.deepEqual(reads, [poolAB, poolAB]);
  });

  it("keeps a separate cache per client", async () => {
    const first = countingClient();
    const second = countingClient();

    await resolveZeroForOne(first.client, poolAB, tokenA, tokenB);
    await resolveZeroForOne(second.client, poolAB, tokenA, tokenB);

    assert.deepEqual(first.reads, [poolAB]);
    assert.deepEqual(second.reads, [poolAB]);
  });

  it("shares the cache between client objects with the same uid, as `extend` produces", async () => {
    const uid = freshUid();
    const first = countingClient({ uid, chainId: 1 });
    // wagmi's getPublicClient returns a fresh `client.extend(...)` object per call.
    const second = { ...first.client } as PublicClient;

    await resolveZeroForOne(first.client, poolAB, tokenA, tokenB);
    await resolveZeroForOne(second, poolAB, tokenA, tokenB);

    assert.deepEqual(first.reads, [poolAB]);
  });

  it("keeps chains apart for one uid", async () => {
    const uid = freshUid();
    const mainnet = countingClient({ uid, chainId: 1 });
    const base = countingClient({ uid, chainId: 8453 });

    await resolveZeroForOne(mainnet.client, poolAB, tokenA, tokenB);
    await resolveZeroForOne(base.client, poolAB, tokenA, tokenB);

    assert.deepEqual(mainnet.reads, [poolAB]);
    assert.deepEqual(base.reads, [poolAB]);
  });

  it("re-reads after clearPoolTokenCache", async () => {
    const { client, reads } = countingClient({ uid: freshUid(), chainId: 1 });

    await resolveZeroForOne(client, poolAB, tokenA, tokenB);
    clearPoolTokenCache();
    await resolveZeroForOne(client, poolAB, tokenA, tokenB);

    assert.deepEqual(reads, [poolAB, poolAB]);
  });

  it("stops sharing a read that has not answered after the deadline", async (t) => {
    let now = 1_000_000;
    t.mock.method(Date, "now", () => now);
    const { client, reads } = countingClient({ uid: freshUid(), chainId: 1, hangFirst: true });

    const hung = resolveZeroForOne(client, poolAB, tokenA, tokenB);
    now += 5_000;
    const sharing = resolveZeroForOne(client, poolAB, tokenA, tokenB);
    assert.deepEqual(reads, [poolAB]);

    now += 6_000;
    assert.equal(await resolveZeroForOne(client, poolAB, tokenA, tokenB), true);
    assert.equal(await resolveZeroForOne(client, poolAB, tokenA, tokenB), true);
    assert.deepEqual(reads, [poolAB, poolAB]);

    void hung;
    void sharing;
  });

  it("lets a caller that joined a slow read wait for its answer", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    let answer: (value: unknown) => void = () => {};
    const reads: string[] = [];
    const client = {
      uid: freshUid(),
      chain: { id: 1 },
      transport: { type: "http" },
      readContract: ({ address }: { address: string }) => {
        reads.push(address.toLowerCase());
        return new Promise((resolve) => {
          answer = resolve;
        });
      },
    } as unknown as PublicClient;

    const first = resolveZeroForOne(client, poolAB, tokenA, tokenB);
    t.mock.timers.tick(4_000);
    const joined = resolveZeroForOne(client, poolAB, tokenA, tokenB);
    t.mock.timers.tick(8_000);
    answer(POOLS[poolAB]);

    assert.deepEqual(await Promise.all([first, joined]), [true, true]);
    assert.deepEqual(reads, [poolAB]);
  });

  it("reads live on every call through a wallet-backed (custom) transport", async () => {
    const { client, reads } = countingClient({
      uid: freshUid(),
      chainId: 1,
      transportType: "custom",
    });

    await resolveZeroForOne(client, poolAB, tokenA, tokenB);
    await resolveZeroForOne(client, poolAB, tokenA, tokenB);

    assert.deepEqual(reads, [poolAB, poolAB]);
  });

  it("caches through an http transport", async () => {
    const { client, reads } = countingClient({
      uid: freshUid(),
      chainId: 1,
      transportType: "http",
    });

    await resolveZeroForOne(client, poolAB, tokenA, tokenB);
    await resolveZeroForOne(client, poolAB, tokenA, tokenB);

    assert.deepEqual(reads, [poolAB]);
  });

  it("still rejects a token that is not in the pool, from cached tokens", async () => {
    const { client, reads } = countingClient();

    await resolveZeroForOne(client, poolAB, tokenA, tokenB);
    await assert.rejects(
      resolveZeroForOne(client, poolAB, tokenC, tokenB),
      /is not a token in pool/,
    );

    assert.deepEqual(reads, [poolAB]);
  });
});
