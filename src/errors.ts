import {
  decodeErrorResult,
  decodeEventLog,
  isAddressEqual,
  keccak256,
  parseAbi,
  parseAbiItem,
  toBytes,
  toEventSelector,
  type Abi,
  type AbiParameter,
  type Address,
  type Hex,
} from "viem";
import {
  BinShareCapExtensionAbi,
  DepositAllowlistExtensionAbi,
  ImmutableAppPoolHelperAbi,
  MetricOmmPoolAbi,
  MetricOmmPoolDataProviderAbi,
  MetricOmmPoolFactoryAbi,
  MetricOmmPoolLiquidityAdderAbi,
  MetricOmmPoolLiquidityZapAbi,
  MetricOmmSimpleRouterAbi,
  MetricOmmSwapQuoterAbi,
  OracleErrorsAbi,
  OracleValueStopLossExtensionAbi,
  PriceVelocityGuardExtensionAbi,
  SwapAllowlistExtensionAbi,
} from "./abis/index.js";
import { StepStatus } from "./router/types.js";

const ZERO_SELECTOR = "0x00000000" as const;
const FAILED_CALL_SELECTOR = "0xd6bda275" as const;
const MAX_DECODE_DEPTH = 8;

const EXTRA_PROTOCOL_AND_OZ_ERRORS = parseAbi([
  "error UnauthorizedCaller()",
  "error InvalidRouter()",
  "error AddressEmptyCode(address target)",
  "error FailedCall()",
  "error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)",
  "error ERC20InvalidSender(address sender)",
  "error ERC20InvalidReceiver(address receiver)",
  "error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)",
  "error ERC20InvalidApprover(address approver)",
  "error ERC20InvalidSpender(address spender)",
  "error ERC4626ExceededMaxDeposit(address receiver, uint256 assets, uint256 max)",
  "error ERC4626ExceededMaxMint(address receiver, uint256 shares, uint256 max)",
  "error ERC4626ExceededMaxWithdraw(address owner, uint256 assets, uint256 max)",
  "error ERC4626ExceededMaxRedeem(address owner, uint256 shares, uint256 max)",
  "error SafeERC20FailedDecreaseAllowance(address spender, uint256 currentAllowance, uint256 requestedDecrease)",
]);

const SEQUENCE_STEP_FAILED_4ARG_EVENT = parseAbiItem(
  "event SequenceStepFailed(address indexed caller, uint256 index, bytes4 selector, bytes reason)",
);
const SEQUENCE_STEP_FAILED_3ARG_EVENT = parseAbiItem(
  "event SequenceStepFailed(address indexed caller, uint256 index, bytes4 reason)",
);

const SEQUENCE_STEP_FAILED_4ARG_TOPIC = toEventSelector(
  "SequenceStepFailed(address,uint256,bytes4,bytes)",
).toLowerCase();
const SEQUENCE_STEP_FAILED_3ARG_TOPIC = toEventSelector(
  "SequenceStepFailed(address,uint256,bytes4)",
).toLowerCase();

const BASE_METRIC_ABIS: readonly Abi[] = [
  MetricOmmPoolLiquidityZapAbi,
  MetricOmmSimpleRouterAbi,
  MetricOmmPoolAbi,
  MetricOmmPoolLiquidityAdderAbi,
  MetricOmmPoolFactoryAbi,
  MetricOmmSwapQuoterAbi,
  MetricOmmPoolDataProviderAbi,
  DepositAllowlistExtensionAbi,
  SwapAllowlistExtensionAbi,
  PriceVelocityGuardExtensionAbi,
  OracleValueStopLossExtensionAbi,
  BinShareCapExtensionAbi,
  ImmutableAppPoolHelperAbi,
  OracleErrorsAbi,
  EXTRA_PROTOCOL_AND_OZ_ERRORS,
];

function formatAbiParamType(param: AbiParameter): string {
  if (param.type.startsWith("tuple") && "components" in param && param.components) {
    const inner = param.components.map(formatAbiParamType).join(",");
    return `(${inner})${param.type.slice(5)}`;
  }
  return param.type;
}

type AbiErrorItem = Extract<Abi[number], { type: "error" }>;

function errorSignature(item: AbiErrorItem): string {
  return `${item.name}(${item.inputs.map(formatAbiParamType).join(",")})`;
}

function errorSelector(item: AbiErrorItem): Hex {
  return keccak256(toBytes(errorSignature(item)))
    .slice(0, 10)
    .toLowerCase() as Hex;
}

interface ErrorRegistry {
  seenSignatures: Set<string>;
  abi: AbiErrorItem[];
  selectorNames: Map<Hex, string>;
}

function collectErrorItems(abis: readonly Abi[], seed?: ErrorRegistry): ErrorRegistry {
  const seenSignatures = seed ? new Set(seed.seenSignatures) : new Set<string>();
  const abi: AbiErrorItem[] = seed ? [...seed.abi] : [];
  const selectorNames = seed
    ? new Map(seed.selectorNames)
    : new Map<Hex, string>([
        ["0x08c379a0", "Error"],
        ["0x4e487b71", "Panic"],
      ]);

  for (const sourceAbi of abis) {
    for (const item of sourceAbi) {
      if (item.type !== "error") continue;
      const sig = errorSignature(item);
      if (seenSignatures.has(sig)) continue;
      seenSignatures.add(sig);
      abi.push(item);
      const selector = errorSelector(item);
      if (!selectorNames.has(selector)) {
        selectorNames.set(selector, item.name);
      }
    }
  }

  return { seenSignatures, abi, selectorNames };
}

const BASE_ERRORS = collectErrorItems(BASE_METRIC_ABIS);

function resolveErrorRegistry(extraAbis?: readonly Abi[]): ErrorRegistry {
  if (!extraAbis || extraAbis.length === 0) {
    return BASE_ERRORS;
  }
  return collectErrorItems(extraAbis, BASE_ERRORS);
}

// ============ Types ============

export interface DecodeMetricErrorOptions {
  /** Additional ABIs (e.g. external aggregators or custom extensions) checked after Metric + Oracle ABIs. */
  extraAbis?: readonly Abi[];
}

export interface DecodedSequenceStep {
  stepIndex: number;
  status: StepStatus;
  raw: Hex;
  /** Decoded error when `status === StepStatus.FAILURE`; `null` for `SUCCESS` or `NOT_EXECUTED`. */
  error: DecodedMetricError | null;
}

export interface DecodedMetricError {
  /** Raw hex revert payload passed in (`"0x"` when empty). */
  raw: Hex;
  /** 4-byte error selector (`0x...`), or `null` when payload has fewer than 4 bytes. */
  selector: Hex | null;
  /** Decoded Solidity error name (e.g. `"FeedStalled"`, `"PriceProviderFailed"`, `"Error"`, `"Panic"`), or `null` if unknown/empty. */
  errorName: string | null;
  /** Decoded positional error arguments for errors with inputs, otherwise `undefined`. */
  args: readonly unknown[] | undefined;
  /** True for empty reverts (`"0x"`) and OpenZeppelin `Errors.FailedCall()` (`0xd6bda275`). */
  isEmptyRevert: boolean;
  /**
   * Recursively decoded nested error:
   * - `PriceProviderFailed(bytes reason)` -> decoded `reason`
   * - `WrappedError(address target, bytes4 selector, bytes reason)` -> decoded `reason`
   * - `SequenceFailed(bytes[] results, StepStatus[] statuses)` -> triggering (`FAILURE`) step
   */
  innerError: DecodedMetricError | null;
  /** Per-step decoded outcomes when `errorName === "SequenceFailed"`. */
  sequenceSteps?: readonly DecodedSequenceStep[];
}

export interface SequenceStepFailedLogInput {
  address?: Address;
  data: Hex;
  topics: readonly Hex[];
}

export interface ParseSequenceStepFailedLogsOptions extends DecodeMetricErrorOptions {
  /** Only include logs emitted by this contract address (case-insensitive). */
  address?: Address;
  /**
   * Also parse legacy 3-arg `SequenceStepFailed(address indexed caller, uint256 index, bytes4 reason)`
   * logs emitted by pre-upgrade deployments during rollout. Defaults to `true`.
   */
  includeLegacy?: boolean;
}

export interface ParsedSequenceStepFailedLog {
  address?: Address;
  caller: Address;
  stepIndex: number;
  selector: Hex;
  /** Full revert bytes (`"0x"` when empty; on legacy 3-arg logs without full bytes, equal to `"0x"` or `selector`). */
  rawReason: Hex;
  /** Decoded outer error (`null` when empty, unrecognized, or legacy 3-arg selector-only). */
  decoded: DecodedMetricError | null;
  /** Unwrapped inner error (e.g. `FeedStalled` inside `PriceProviderFailed`), or `null`. */
  innerError: DecodedMetricError | null;
  isEmptyRevert: boolean;
  /** True when parsed from a legacy 3-arg `SequenceStepFailed` log (no full `bytes reason`). */
  isLegacy: boolean;
  /** Matched error name (falls back to selector lookup on 4096-byte truncated 4-arg reasons and legacy 3-arg logs). */
  errorName: string | null;
}

// ============ Decoders ============

function decodeSequenceSteps(
  results: readonly Hex[],
  statuses: readonly number[],
  abi: Abi,
  depth: number,
): { sequenceSteps: DecodedSequenceStep[]; triggeringError: DecodedMetricError | null } {
  const count = Math.min(results.length, statuses.length);
  const sequenceSteps: DecodedSequenceStep[] = [];
  let triggeringError: DecodedMetricError | null = null;

  for (let i = 0; i < count; i++) {
    const status = statuses[i] as StepStatus;
    const raw = results[i]!;
    const error =
      status === StepStatus.FAILURE ? decodeMetricErrorInternal(raw, abi, depth + 1) : null;
    sequenceSteps.push({ stepIndex: i, status, raw, error });
    if (error !== null) {
      triggeringError = error;
    }
  }

  return { sequenceSteps, triggeringError };
}

function decodeMetricErrorInternal(data: Hex, abi: Abi, depth: number): DecodedMetricError {
  if (data.length < 10) {
    return {
      raw: data,
      selector: null,
      errorName: null,
      args: undefined,
      isEmptyRevert: data.length <= 2,
      innerError: null,
    };
  }

  const selector = data.slice(0, 10).toLowerCase() as Hex;
  let errorName: string;
  let args: readonly unknown[] | undefined;

  try {
    const decoded = decodeErrorResult({ abi, data });
    errorName = decoded.errorName;
    args = decoded.args;
  } catch {
    return {
      raw: data,
      selector,
      errorName: null,
      args: undefined,
      isEmptyRevert: false,
      innerError: null,
    };
  }

  const isEmptyRevert = errorName === "FailedCall";
  let innerError: DecodedMetricError | null = null;
  let sequenceSteps: DecodedSequenceStep[] | undefined;

  if (depth < MAX_DECODE_DEPTH) {
    if (errorName === "PriceProviderFailed" && typeof args?.[0] === "string") {
      innerError = decodeMetricErrorInternal(args[0] as Hex, abi, depth + 1);
    } else if (errorName === "WrappedError" && typeof args?.[2] === "string") {
      innerError = decodeMetricErrorInternal(args[2] as Hex, abi, depth + 1);
    } else if (
      errorName === "SequenceFailed" &&
      Array.isArray(args?.[0]) &&
      Array.isArray(args?.[1])
    ) {
      const steps = decodeSequenceSteps(
        args[0] as readonly Hex[],
        args[1] as readonly number[],
        abi,
        depth,
      );
      sequenceSteps = steps.sequenceSteps;
      innerError = steps.triggeringError;
    }
  }

  const result: DecodedMetricError = {
    raw: data,
    selector,
    errorName,
    args,
    isEmptyRevert,
    innerError,
  };
  if (sequenceSteps !== undefined) {
    result.sequenceSteps = sequenceSteps;
  }
  return result;
}

/**
 * Decode revert bytes against all Metric protocol, extension, OpenZeppelin token/vault, and
 * `OracleErrorsAbi` custom errors plus standard `Error(string)` / `Panic(uint256)`.
 * Recursively unwraps `PriceProviderFailed`, `WrappedError`, and `SequenceFailed`, and flags
 * empty reverts (`0x` and `Errors.FailedCall`) with `isEmptyRevert: true`.
 */
export function decodeMetricError(
  data: Hex,
  options?: DecodeMetricErrorOptions,
): DecodedMetricError {
  const { abi } = resolveErrorRegistry(options?.extraAbis);
  return decodeMetricErrorInternal(data, abi, 0);
}

function toSafeStepIndex(index: bigint): number {
  if (index < 0n || index > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`SequenceStepFailed index out of safe integer range: ${index}`);
  }
  return Number(index);
}

/**
 * Extract and decode `SequenceStepFailed` logs from a transaction receipt.
 * Supports both the 4-arg event `(caller, index, selector, reason)` and, unless
 * `includeLegacy: false` is passed, legacy 3-arg `(caller, index, bytes4 reason)` logs.
 */
export function parseSequenceStepFailedLogs(
  logs: readonly SequenceStepFailedLogInput[],
  options?: ParseSequenceStepFailedLogsOptions,
): ParsedSequenceStepFailedLog[] {
  const includeLegacy = options?.includeLegacy ?? true;
  const registry = resolveErrorRegistry(options?.extraAbis);
  const parsed: ParsedSequenceStepFailedLog[] = [];

  for (const log of logs) {
    if (options?.address && (!log.address || !isAddressEqual(log.address, options.address))) {
      continue;
    }
    const topic0 = log.topics[0]?.toLowerCase();
    if (!topic0) continue;

    const is4Arg = topic0 === SEQUENCE_STEP_FAILED_4ARG_TOPIC;
    const is3Arg = includeLegacy && topic0 === SEQUENCE_STEP_FAILED_3ARG_TOPIC;
    if (!is4Arg && !is3Arg) continue;

    if (is4Arg) {
      let decodedLog;
      try {
        decodedLog = decodeEventLog({
          abi: [SEQUENCE_STEP_FAILED_4ARG_EVENT],
          data: log.data,
          topics: log.topics as [Hex, ...Hex[]],
          strict: true,
        });
      } catch {
        continue;
      }
      const { caller, index, selector, reason } = decodedLog.args;
      if (
        caller === undefined ||
        index === undefined ||
        selector === undefined ||
        reason === undefined
      ) {
        continue;
      }
      const normalizedSelector = selector.toLowerCase() as Hex;
      const decodedResult = decodeMetricErrorInternal(reason, registry.abi, 0);
      const errorName =
        decodedResult.errorName ??
        (normalizedSelector !== ZERO_SELECTOR
          ? (registry.selectorNames.get(normalizedSelector) ?? null)
          : null);
      parsed.push({
        ...(log.address !== undefined ? { address: log.address } : {}),
        caller,
        stepIndex: toSafeStepIndex(index),
        selector: normalizedSelector,
        rawReason: reason,
        decoded: decodedResult.errorName !== null ? decodedResult : null,
        innerError: decodedResult.innerError,
        isEmptyRevert: decodedResult.isEmptyRevert,
        isLegacy: false,
        errorName,
      });
      continue;
    }

    let decodedLegacy;
    try {
      decodedLegacy = decodeEventLog({
        abi: [SEQUENCE_STEP_FAILED_3ARG_EVENT],
        data: log.data,
        topics: log.topics as [Hex, ...Hex[]],
        strict: true,
      });
    } catch {
      continue;
    }
    const { caller, index, reason } = decodedLegacy.args;
    if (caller === undefined || index === undefined || reason === undefined) {
      continue;
    }
    const selector = reason.toLowerCase() as Hex;
    const isZeroSelector = selector === ZERO_SELECTOR;
    const isEmptyRevert = isZeroSelector || selector === FAILED_CALL_SELECTOR;
    const errorName = isZeroSelector ? null : (registry.selectorNames.get(selector) ?? null);
    parsed.push({
      ...(log.address !== undefined ? { address: log.address } : {}),
      caller,
      stepIndex: toSafeStepIndex(index),
      selector,
      rawReason: isZeroSelector ? "0x" : selector,
      decoded: null,
      innerError: null,
      isEmptyRevert,
      isLegacy: true,
      errorName,
    });
  }

  return parsed;
}
