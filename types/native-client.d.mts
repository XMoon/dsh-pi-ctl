//#region src/app/remote-process/native-client-interactions.d.ts
type NativeInteractionMode = 'callbacks' | 'live-query';
interface NativeInteractionRef {
  readonly scopeId: string;
  readonly instanceId: string;
  readonly sessionId: string;
  readonly kind: 'question' | 'approval';
  readonly eventId: string;
  readonly callId?: string;
}
interface NativeObservedQuestion {
  readonly ref: NativeInteractionRef & {
    readonly kind: 'question';
  };
  readonly timed?: boolean;
  readonly questions: readonly NativeQuestionItem[];
}
interface NativeObservedApproval {
  readonly ref: NativeInteractionRef & {
    readonly kind: 'approval';
  };
  readonly toolName: string;
  readonly reason?: string;
  readonly displayReason?: {
    readonly en: string;
    readonly [locale: string]: string;
  };
}
type NativeObservedInteraction = NativeObservedQuestion | NativeObservedApproval;
interface NativeReadPendingInteractionsOptions {
  readonly waitMs?: number;
  readonly signal?: AbortSignal;
}
interface NativeObservedInteractionsSnapshot {
  readonly completeness: 'observed-only';
  readonly interactions: readonly NativeObservedInteraction[];
}
type NativeLiveApprovalDecision = 'allowed-once' | 'rejected';
interface NativeRespondInteractionOptions {
  readonly signal?: AbortSignal;
}
type NativeInteractionRespondResult = {
  readonly kind: 'acknowledged-unconfirmed';
  readonly eventId: string;
} | {
  readonly kind: 'not-observed';
  readonly code: string;
  readonly message: string;
} | {
  readonly kind: 'revoked';
  readonly code: string;
  readonly message: string;
} | NativeNotDispatchedFailure | NativeRejectedFailure | NativeUnsupportedFailure | NativeUnavailableFailure | NativeStaleFailure | NativeClosedFailure | NativeUnknownFailure;
//#endregion
//#region src/app/remote-process/native-client-fork.d.ts
interface NativeForkSessionOptions {
  readonly atSeq?: number;
  readonly signal?: AbortSignal;
}
interface NativeForkSessionValue {
  readonly sessionId: string;
}
type NativeForkResult = {
  readonly kind: 'committed';
  readonly value: NativeForkSessionValue;
} | {
  readonly kind: 'published-with-error';
  readonly sessionId: string;
  readonly workspaceId?: string;
  readonly code: string;
  readonly message: string;
} | NativeNotDispatchedFailure | NativeRejectedFailure | NativeUnsupportedFailure | NativeUnavailableFailure | NativeClosedFailure | NativeUnknownFailure;
//#endregion
//#region src/app/remote-process/native-client-files.d.ts
/** One Host workspace location, never resolved against Client cwd. */
interface NativeFileListInput {
  /** Non-local execution host identifier; omit for the local filesystem. */
  readonly hostId?: string;
  /** Absolute Host directory path. */
  readonly path: string;
  readonly signal?: AbortSignal;
}
/** One direct child of the listed Host workspace directory. */
interface NativeFileDirectoryEntry {
  readonly name: string;
  readonly type: 'file' | 'directory' | 'other';
  readonly size?: number;
}
/** One detached official directory listing sample. */
interface NativeFileDirectoryListing {
  readonly path: string;
  readonly entries: readonly NativeFileDirectoryEntry[];
  readonly truncated: boolean;
}
//#endregion
//#region src/app/remote-process/native-client-schedule.d.ts
interface NativeScheduleDeliveryLimits {
  readonly newSessionIntervalSeconds: number;
}
interface NativeScheduleDailyInput {
  readonly time: string;
  readonly time_zone: string;
}
interface NativeScheduleWeeklyInput {
  readonly time: string;
  readonly time_zone: string;
  readonly weekdays: readonly number[];
}
interface NativeScheduleCronInput {
  readonly expression: string;
  readonly time_zone: string;
}
interface NativeScheduleLocalAtInput {
  readonly date: string;
  readonly time: string;
  readonly time_zone: string;
}
type NativeScheduleAtInput = string | NativeScheduleLocalAtInput;
type NativeScheduleTiming = {
  readonly kind: 'after';
  readonly after_seconds: number;
} | {
  readonly kind: 'at';
  readonly at: NativeScheduleAtInput;
} | {
  readonly kind: 'every';
  readonly every_seconds: number;
} | {
  readonly kind: 'daily';
  readonly daily: NativeScheduleDailyInput;
} | {
  readonly kind: 'weekly';
  readonly weekly: NativeScheduleWeeklyInput;
} | {
  readonly kind: 'cron';
  readonly cron: NativeScheduleCronInput;
} | {
  readonly kind: 'rrule';
  readonly rrule: string;
};
interface NativeScheduleSessionCreateSpec {
  readonly workspaceId?: string;
  readonly cwd?: string;
  readonly agentPreset?: string;
}
type NativeScheduleTargetRequest = {
  readonly kind: 'session';
  readonly sessionId: string;
} | {
  readonly kind: 'new_once';
  readonly create?: NativeScheduleSessionCreateSpec;
} | {
  readonly kind: 'new';
  readonly create?: NativeScheduleSessionCreateSpec;
};
type NativeScheduleTarget = {
  readonly kind: 'session';
  readonly sessionId: string;
} | {
  readonly kind: 'new_once';
  readonly sessionId: string;
  readonly create: NativeScheduleSessionCreateSpec;
} | {
  readonly kind: 'new';
  readonly create: NativeScheduleSessionCreateSpec;
};
interface NativeScheduleDeliveryReceipt {
  readonly scheduledAt: string;
  readonly deliveredAt: string;
  readonly messageId: string;
  readonly targetSessionId: string;
}
interface NativeScheduleDeliveryRecord extends NativeScheduleDeliveryReceipt {
  readonly prompt?: string;
}
interface NativeScheduleDeliveryRetentionBounds {
  readonly days: number;
  readonly records: number;
}
type NativeScheduleRecordBase = {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly scheduledAt: string;
};
type NativeScheduleRecord = (NativeScheduleRecordBase & {
  readonly kind: 'after';
  readonly afterSeconds: number;
}) | (NativeScheduleRecordBase & {
  readonly kind: 'at';
}) | (NativeScheduleRecordBase & {
  readonly kind: 'every';
  readonly everySeconds: number;
}) | (NativeScheduleRecordBase & {
  readonly kind: 'daily';
  readonly time: string;
  readonly timeZone: string;
}) | (NativeScheduleRecordBase & {
  readonly kind: 'weekly';
  readonly time: string;
  readonly timeZone: string;
  readonly weekdays: readonly number[];
}) | (NativeScheduleRecordBase & {
  readonly kind: 'cron';
  readonly expression: string;
  readonly timeZone: string;
}) | (NativeScheduleRecordBase & {
  readonly kind: 'rrule';
  readonly rrule: string;
});
type NativeScheduleCatalogEntry = NativeScheduleRecord & {
  readonly target: NativeScheduleTarget;
  readonly involvedSessionIds: readonly string[];
  readonly status: 'active' | 'paused' | 'ended';
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly executionActive?: true;
  readonly deliveryFloorEndsAt?: string;
  readonly lastDelivery?: NativeScheduleDeliveryReceipt;
};
interface NativeScheduleListInput extends NativeReadOptions {
  readonly active?: boolean;
  readonly limit?: number;
  readonly offset?: number;
}
interface NativeScheduleListResult {
  readonly items: readonly NativeScheduleCatalogEntry[];
  readonly shown: number;
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}
interface NativeScheduleHistoryInput extends NativeReadOptions {
  readonly limit: number;
  readonly before?: string;
}
interface NativeScheduleHistoryPage {
  readonly id: string;
  readonly records: readonly NativeScheduleDeliveryRecord[];
  readonly earlierRecordsUnavailable: boolean;
  readonly earlierRecordsPruned: boolean;
  readonly retention: NativeScheduleDeliveryRetentionBounds;
  readonly nextBefore?: string;
}
interface NativeScheduleCreateInput extends NativeReadOptions {
  readonly title: string;
  readonly prompt: string;
  readonly timing: NativeScheduleTiming;
  readonly target?: NativeScheduleTargetRequest;
}
interface NativeSchedulePatch {
  readonly title?: string;
  readonly prompt?: string;
  readonly timing?: NativeScheduleTiming;
  readonly target?: NativeScheduleTargetRequest;
  readonly active?: boolean;
}
interface NativeScheduleEditInput extends NativeReadOptions {
  readonly patch: NativeSchedulePatch;
  readonly expectedUpdatedAt?: string | null;
}
type NativeScheduleCreateResult = NativeMutationResult<NativeScheduleCatalogEntry> | NativeNotDispatchedFailure;
type NativeScheduleEditResult = NativeMutationResult<NativeScheduleCatalogEntry> | NativeNotDispatchedFailure;
type NativeScheduleRunResult = NativeAdmissionResult<NativeScheduleCatalogEntry> | NativeNotDispatchedFailure;
//#endregion
//#region src/app/remote-process/native-client-mcp.d.ts
/** Transport closure and local cleanup reported independently. */
interface NativeMcpCloseResult {
  readonly closeConfirmed: boolean;
  readonly cleanupError?: string;
}
type NativeMcpAuthorizationReason = 'missing' | 'expired' | 'binding' | 'rejected' | 'scope';
type NativeMcpServerStatus = {
  readonly state: 'disabled';
} | {
  readonly state: 'closed';
  readonly result: NativeMcpCloseResult;
} | {
  readonly state: 'waiting-credentials';
  readonly lastError: string;
} | {
  readonly state: 'waiting-authorization';
  readonly reason: NativeMcpAuthorizationReason;
  readonly lastError: string;
} | {
  readonly state: 'connecting';
  readonly attempt: number;
} | {
  readonly state: 'connected';
  readonly toolCount: number;
  readonly connectedAt: number;
} | {
  readonly state: 'reconnecting';
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly nextRetryAtMs: number;
  readonly lastError: string;
} | {
  readonly state: 'failed';
  readonly reason: 'load';
  readonly lastError: string;
} | {
  readonly state: 'failed';
  readonly reason: 'cleanup';
  readonly result: NativeMcpCloseResult;
} | {
  readonly state: 'failed';
  readonly reason: 'gave-up' | 'reconnect-disabled' | 'unclosed-generation';
  readonly lastError?: string;
};
/** Deliberately excludes OAuth authorization, configuration source, env, headers, command, URL and credentials. */
interface NativeMcpServerView {
  readonly name: string;
  readonly configured: boolean;
  readonly status: NativeMcpServerStatus;
}
interface NativeMcpProbeSuccess {
  readonly ok: true;
  readonly serverInfo?: {
    readonly name: string;
    readonly version: string;
  };
  readonly toolNames: readonly string[];
  readonly truncated: boolean;
  readonly durationMs: number;
}
interface NativeMcpProbeFailure {
  readonly ok: false;
  readonly stage: 'connect' | 'list';
  readonly message: string;
  readonly durationMs: number;
}
type NativeMcpProbeResult = (NativeMcpProbeSuccess | NativeMcpProbeFailure) & NativeMcpCloseResult;
type NativeMcpRestartResult = NativeAdmissionResult<undefined> | NativeNotDispatchedFailure;
//#endregion
//#region src/runtime/remote/pi-tui-native-contributions-types.d.ts
/**
 * The public DTOs of the private Native scoped-contribution surface.
 *
 * The wire contract also consumes these shapes; keeping the public declarations
 * in this small module prevents the packaged `native-client.d.mts` from
 * inlining the internal descriptor/parser region.
 *
 * @module @xmoon76/dsh-pi-tui/runtime/remote/pi-tui-native-contributions-types
 */
/** One ordered name/value pair carried by the public MCP declaration. */
interface NativeScopedMcpEntry {
  readonly name: string;
  readonly value: string;
}
/**
 * One standard stdio or Streamable-HTTP MCP server declaration accepted by the
 * Native entry. This is the public DTO only; the Host remains the authority for
 * capacity, normalized-name uniqueness, path/URL/header validity and the real
 * Agent-scoped mount.
 */
type NativeScopedMcpServer = {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env: readonly NativeScopedMcpEntry[];
} | {
  readonly name: string;
  readonly type: 'http';
  readonly url: string;
  readonly headers: readonly NativeScopedMcpEntry[];
};
//#endregion
//#region src/app/remote-process/native-client.d.ts
declare const NATIVE_CLIENT_API_VERSION: 2;
type NativeJsonValue = null | boolean | number | string | readonly NativeJsonValue[] | {
  readonly [key: string]: NativeJsonValue;
};
interface NativeFailure {
  readonly code: string;
  readonly message: string;
}
type NativeNotDispatchedFailure = {
  readonly kind: 'not-dispatched';
} & NativeFailure;
type NativeRejectedFailure = {
  readonly kind: 'rejected';
} & NativeFailure;
type NativeUnsupportedFailure = {
  readonly kind: 'unsupported';
} & NativeFailure;
type NativeUnavailableFailure = {
  readonly kind: 'unavailable';
} & NativeFailure;
type NativeStaleFailure = {
  readonly kind: 'stale';
} & NativeFailure;
type NativeClosedFailure = {
  readonly kind: 'closed';
} & NativeFailure;
/** A dispatched write whose outcome could not be proven. */
type NativeUnknownFailure = {
  readonly kind: 'unknown';
} & NativeFailure;
/** A create/open unknown that genuinely knows the requested Session id. */
type NativeUnknownRequestedFailure = NativeUnknownFailure & {
  readonly requestedSessionId: string;
};
/** A permission/Plan unknown; commandId is known only after a settled execution. */
type NativeConfigurationUnknownFailure = NativeUnknownFailure & {
  readonly commandId?: string;
};
/** Actual read outcomes: no accepted, committed or unknown success claim. */
type NativeReadFailure = NativeRejectedFailure | NativeUnsupportedFailure | NativeUnavailableFailure | NativeStaleFailure | NativeClosedFailure;
type NativeReadResult<T> = {
  readonly kind: 'ok';
  readonly value: T;
} | NativeReadFailure;
/** A read result that can also prove a caller cancellation before dispatch. */
type NativeCancellableReadResult<T> = NativeReadResult<T> | NativeNotDispatchedFailure;
/** Actual mutation outcomes: no generic `ok` and no admission ACK. */
type NativeMutationFailure = NativeRejectedFailure | NativeUnknownFailure | NativeUnsupportedFailure | NativeUnavailableFailure | NativeStaleFailure | NativeClosedFailure;
type NativeMutationResult<T> = {
  readonly kind: 'committed';
  readonly value: T;
} | NativeMutationFailure;
/** A permission/Plan configuration mutation: only this family correlates a settled command. */
type NativeConfigurationMutationFailure = Exclude<NativeMutationFailure, NativeUnknownFailure> | NativeConfigurationUnknownFailure;
type NativeConfigurationMutationResult<T> = {
  readonly kind: 'committed';
  readonly value: T;
} | NativeConfigurationMutationFailure;
/** One official admission ACK; never a committed, stopped or terminal claim. */
type NativeAdmissionResult<T> = {
  readonly kind: 'accepted';
  readonly value: T;
} | NativeMutationFailure;
type NativeCreateResult = {
  readonly kind: 'committed';
  readonly value: {
    readonly sessionId: string;
  };
} | {
  readonly kind: 'published-with-error';
  readonly sessionId: string;
  readonly code: string;
  readonly message: string;
  readonly requestedSessionId?: string;
} | NativeRejectedFailure | NativeUnavailableFailure | NativeClosedFailure | NativeUnknownRequestedFailure;
type NativeOpenResult = {
  readonly kind: 'ok';
  readonly value: NativeSession;
} | NativeUnsupportedFailure | NativeUnavailableFailure | NativeStaleFailure | NativeClosedFailure | NativeUnknownRequestedFailure;
/**
 * One explicit scoped-contribution request for ONE owned Session open.
 * Undefined/empty values request no contribution. The Host remains the
 * authority for the complete MCP declaration; the Client only captures the
 * public shape synchronously.
 */
interface NativeOpenSessionOptions {
  /** One ordinary literal SystemPrompt append; preserves the exact bytes. */
  readonly systemPromptAppend?: string;
  /** One exact-Agent scoped MCP server set (stdio or Streamable HTTP). */
  readonly mcpServers?: readonly NativeScopedMcpServer[];
}
type NativePromptFailure = NativeNotDispatchedFailure | NativeRejectedFailure | NativeUnsupportedFailure | NativeUnavailableFailure | NativeStaleFailure | NativeClosedFailure;
type NativePromptResult = {
  readonly kind: 'accepted';
  readonly requestId: string;
} | ({
  readonly kind: 'unknown';
  readonly requestId: string;
} & NativeFailure) | (NativePromptFailure & {
  readonly requestId?: string;
});
interface NativePromptResolutionOptions {
  readonly maxMessages?: number;
  readonly pageLimit?: number;
  readonly signal?: AbortSignal;
}
type NativePromptResolution = {
  readonly source: 'accepted-echo';
  readonly requestId: string;
} | {
  readonly source: 'inbox-insertion';
  readonly requestId: string;
  readonly messageId: string;
  readonly target: 'next-turn' | 'next-step';
  readonly seq: number;
} | {
  readonly source: 'user-message';
  readonly requestId: string;
  readonly messageId: string;
  readonly seq: number;
  readonly turn?: number;
  readonly step?: number;
};
type NativePromptResolutionResult = {
  readonly kind: 'accepted';
  readonly requestId: string;
  readonly value: NativePromptResolution;
} | ({
  readonly kind: 'unknown';
  readonly requestId: string;
} & NativeFailure) | NativePromptFailure;
interface NativeDarwinKernelIdentity {
  readonly platform: 'darwin';
  readonly pid: number;
  readonly bootUUID: string;
  readonly uniqueId: string;
  readonly parentUniqueId: string;
  readonly processUUID: string;
  readonly startSec: string;
  readonly startUsec: string;
  readonly ppid: number;
  readonly pgid: number;
  readonly sid: number;
  readonly uid: number;
  readonly state: number;
}
type NativeHostKernelIdentity = {
  readonly platform: 'linux';
  readonly hostStarttime: string;
} | NativeDarwinKernelIdentity | {
  readonly platform: 'win32';
  readonly pid: number;
  readonly ownerSid: string;
  readonly creationFiletime: string;
};
interface NativeHostIdentity {
  readonly scopeId: string;
  readonly instanceId: string;
  readonly hostPid: number;
  readonly kernel: NativeHostKernelIdentity;
  readonly protocol: string;
  readonly dshVersion: string;
  readonly bundleVersion: string;
  readonly buildId: string;
}
type NativeLocalizedText = string | {
  readonly en: string;
  readonly [locale: string]: string;
};
interface NativeQuestionOption {
  readonly label: string;
  readonly description?: string;
}
type NativeQuestionIntent = {
  readonly kind: 'plan-review';
  readonly approve: string;
  readonly callId?: string;
} | {
  readonly kind: 'approval';
  readonly approve: string;
  readonly reject: string;
  readonly always?: string;
  readonly subject?: {
    readonly name: string;
    readonly icon?: string;
  };
  readonly display?: {
    readonly question: {
      readonly en: string;
      readonly [locale: string]: string;
    };
    readonly detail?: {
      readonly en: string;
      readonly [locale: string]: string;
    };
    readonly approve?: {
      readonly en: string;
      readonly [locale: string]: string;
    };
  };
};
interface NativeQuestionItem {
  readonly id: string;
  readonly question: string;
  readonly detail?: string;
  readonly header?: string;
  readonly options?: readonly NativeQuestionOption[];
  readonly multiSelect?: boolean;
  readonly intent?: NativeQuestionIntent;
}
interface NativeQuestionRequest {
  readonly sessionId: string;
  readonly callId?: string;
  readonly timed?: boolean;
  readonly questions: readonly NativeQuestionItem[];
  readonly signal?: AbortSignal;
}
interface NativeQuestionAnswer {
  readonly answers: readonly {
    readonly id: string;
    readonly selected: readonly string[];
    readonly custom?: string;
  }[];
}
interface NativeApprovalRequest {
  readonly sessionId: string;
  readonly callId?: string;
  readonly toolName: string;
  readonly reason?: string;
  readonly displayReason?: {
    readonly en: string;
    readonly [locale: string]: string;
  };
  readonly signal?: AbortSignal;
}
type NativeApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable';
interface NativeAttachOptions {
  readonly dshAnchor: string;
  readonly profile: string;
  readonly expectedScopeId?: string;
  readonly expectedInstanceId?: string;
  readonly signal?: AbortSignal;
  /**
   * Interaction delivery mode for this Native Client root. The default
   * `'callbacks'` mode keeps the existing onQuestion/onApproval receiver.
   * `'live-query'` mounts the query/respond receiver instead and is mutually
   * exclusive with onQuestion/onApproval.
   */
  readonly interactionMode?: NativeInteractionMode;
  readonly onQuestion?: (request: NativeQuestionRequest) => Promise<NativeQuestionAnswer>;
  readonly onApproval?: (request: NativeApprovalRequest) => Promise<NativeApprovalOutcome>;
}
interface NativeClientStatus {
  readonly transport: 'connecting' | 'connected' | 'disconnected' | 'closed';
  readonly generationId?: number;
  readonly sessionAccess: 'current' | 'expired' | 'closed';
  readonly pendingInteractions: number;
  readonly identity: NativeHostIdentity;
}
/** The typed public identity of one authenticated Remote Host (no local kernel facts). */
interface NativeRemoteHostIdentity {
  readonly kind: 'remote';
  readonly scopeId: string;
  readonly instanceId: string;
  readonly protocol: string;
  readonly dshVersion: string;
  readonly bundleVersion: string;
  readonly buildId: string;
  readonly hostPlatform: 'linux' | 'darwin' | 'win32';
}
/** Additive Remote attach options: the same headless root plus one canonical URL. */
interface NativeRemoteAttachOptions extends NativeAttachOptions {
  readonly baseUrl: string;
}
/** The Remote root status keeps every local status field and swaps only identity. */
type NativeRemoteClientStatus = Omit<NativeClientStatus, 'identity'> & {
  readonly identity: NativeRemoteHostIdentity;
};
/** The additive Remote root replaces only its typed status entry points. */
type NativeRemoteClient = Omit<NativeClient, 'status' | 'subscribeStatus'> & {
  status(): NativeReadResult<NativeRemoteClientStatus>;
  subscribeStatus(listener: (result: NativeReadResult<NativeRemoteClientStatus>) => void): () => void;
};
interface NativeSessionSummary {
  readonly sessionId: string;
  readonly title?: string;
  readonly cwd?: string;
  readonly agentAvailable: boolean;
  readonly running: boolean;
  readonly blank: boolean;
  readonly updatedAt: number;
  readonly parentSessionId?: string;
  readonly origin?: 'subagent' | 'side' | 'rewind';
  readonly formatStatus?: 'current' | 'migration-required';
}
interface NativeHistoryOptions {
  readonly beforeSeq?: number;
  readonly throughSeq?: number;
  readonly maxMessages?: number;
  readonly turnWindow?: {
    readonly minMessages: number;
    readonly minTurns: number;
  };
}
/** Cancellation for one root passive read. */
interface NativeReadOptions {
  readonly signal?: AbortSignal;
}
interface NativeRootHistoryOptions extends NativeHistoryOptions, NativeReadOptions {}
interface NativeWaitOptions extends NativeReadOptions {
  readonly timeoutMs?: number;
  readonly afterSeq?: number;
  readonly maxMessages?: number;
}
interface NativeSessionEvent {
  readonly type: string;
  readonly seq: number;
  readonly time: number;
  readonly data: NativeJsonValue;
  readonly ignorable?: true;
  readonly surfaceOp?: 'append' | {
    readonly op: 'replace';
    readonly startSeq: number;
    readonly endSeq: number;
  };
  readonly sourceEventSeqs?: readonly number[];
}
interface NativeLiveChunkEvent {
  readonly type: 'assistant/live-chunk';
  readonly seq: number;
  readonly time: number;
  readonly data: {
    readonly attemptId: string;
    readonly turn: number;
    readonly step: number;
    readonly chunk: NativeJsonValue;
  };
}
type NativeSessionEventEntry = {
  readonly type: 'event';
  readonly event: NativeSessionEvent;
} | {
  readonly type: 'transient';
  readonly event: NativeLiveChunkEvent;
};
type NativeSessionChange = {
  readonly kind: 'baseline';
} | {
  readonly kind: 'state';
} | {
  readonly kind: 'append';
  readonly entries: readonly NativeSessionEventEntry[];
} | {
  readonly kind: 'settle-assistant';
  readonly attemptId: string;
  readonly entry?: NativeSessionEventEntry;
};
interface NativeHistoryPage {
  readonly cursor: number;
  readonly records: readonly NativeSessionEventEntry[];
  readonly hasMore: boolean;
}
/** One passive Session header, read from its exact official follow opening. */
interface NativeSessionInfo {
  readonly sessionId: string;
  readonly createdAt: number;
  readonly cwd?: string;
  readonly parentSessionId?: string;
  readonly isSeeded: boolean;
  readonly origin?: 'subagent' | 'side' | 'rewind';
  readonly delegationDepth?: number;
  readonly agentPreset?: string;
}
/** One bounded official Session content-search result. */
type NativeSessionSearchArchived = 'exclude' | 'include' | 'only';
type NativeSessionSearchProgressState = 'indexing' | 'settled' | 'failed';
interface NativeSessionSearchOptions extends NativeReadOptions {
  /** Which archived Sessions to include; defaults to `'include'` for Native API 2 backward compatibility. */
  readonly archived?: NativeSessionSearchArchived;
  /** Request the larger official bounded result window after an initial page. */
  readonly expanded?: boolean;
  /** Previously returned Session ids to skip when fetching another bounded page. */
  readonly seen?: readonly string[];
  /** Follow an existing query without starting a new discovery sweep. */
  readonly continuation?: boolean;
}
interface NativeSessionSearchResult {
  readonly items: readonly {
    readonly sessionId: string;
    readonly snippet: string;
  }[];
  readonly hasMore: boolean;
  readonly available: boolean;
  readonly complete: boolean;
  readonly progressState?: NativeSessionSearchProgressState;
}
interface NativeSessionQueuedItem {
  readonly id: string;
  readonly placement: 'queued' | 'steering' | 'context';
  readonly rpcId?: string;
  readonly content: readonly NativeJsonValue[];
}
interface NativeSessionState {
  readonly cursor: number;
  readonly active: boolean;
  readonly running: boolean;
  readonly queue: readonly NativeSessionQueuedItem[] | null;
  readonly pendingInput: readonly ('approval' | 'question' | 'other')[];
}
interface NativeSessionWaitResult {
  readonly reason: 'idle' | 'input-required' | 'timeout';
  readonly state: NativeSessionState;
  readonly output: {
    readonly records: readonly NativeSessionEventEntry[];
    readonly truncated: boolean;
  };
}
interface NativeSessionHistoryWindow {
  readonly entries: readonly NativeSessionEventEntry[];
  readonly hasMore: boolean;
  readonly revision: number;
  readonly change: NativeSessionChange;
}
interface NativeFileAttachmentRef {
  readonly attachmentId: string;
  readonly name: string;
  readonly bytes: number;
}
interface NativeImageAttachmentRef {
  readonly attachmentId: string;
  readonly mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
  readonly name?: string;
  readonly originalDimensions?: {
    readonly width: number;
    readonly height: number;
  };
}
interface NativePendingSubmission {
  readonly requestId: string;
  readonly placement: 'transcript' | 'queued' | 'steering';
  readonly time: number;
  readonly text: string;
  readonly attachments: readonly ({
    readonly type: 'image';
    readonly value: {
      readonly previewUrl?: string;
      readonly name?: string;
      readonly width?: number;
      readonly height?: number;
    };
  } | {
    readonly type: 'file';
    readonly value: NativeFileAttachmentRef;
  })[];
}
interface NativePlanProjection {
  readonly active: boolean;
  readonly pending: boolean;
}
interface NativeTokenUsage {
  readonly uncachedInputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
}
interface NativeContextPressure {
  readonly pressureTokens?: number;
  readonly projectedTokens?: number;
  readonly contextWindow?: number;
}
interface NativeUserQuestionProjection {
  readonly active: readonly {
    readonly callId: string;
    readonly questions: readonly NativeQuestionItem[];
    readonly state: 'open' | 'continued';
  }[];
  readonly settled: readonly {
    readonly callId: string;
    readonly answers: readonly {
      readonly id: string;
      readonly selected: readonly string[];
      readonly custom?: string;
    }[];
  }[];
}
/** The official projection values only while their read is current. */
type NativeSessionProjections = {
  readonly state: 'current';
  readonly title?: string | null;
  readonly plan?: NativePlanProjection;
  readonly tokenUsage?: NativeTokenUsage;
  readonly contextPressure?: NativeContextPressure;
  readonly userQuestions?: NativeUserQuestionProjection;
  readonly inbox?: {
    readonly 'next-turn': readonly NativeJsonValue[];
    readonly 'next-step': readonly NativeJsonValue[];
  };
} | {
  readonly state: 'unavailable';
  readonly reason: 'idle' | 'loading' | 'migration-required';
} | {
  readonly state: 'unavailable';
  readonly reason: 'error';
  readonly error: NativeFailure;
};
interface NativeSessionSnapshot {
  readonly sessionId: string;
  readonly pendingSubmissions: readonly NativePendingSubmission[];
  readonly running: boolean;
  readonly subagent: {
    readonly parentSessionId: string;
    readonly childSessionId: string;
    readonly mode: 'one-shot' | 'continuable' | 'unknown';
  } | null;
  readonly removed: boolean;
  readonly openState: 'cold' | 'loading' | 'open' | 'error';
  readonly openError: NativeFailure | null;
  readonly historyWasPartial: boolean;
  readonly blank: boolean;
  readonly lastAgentError: string | null;
  readonly awaitingFirstTurn: boolean;
  readonly projections: NativeSessionProjections;
}
interface NativeSessionView {
  readonly sessionId: string;
  readonly snapshot: NativeSessionSnapshot;
  readonly window: NativeSessionHistoryWindow;
}
type NativePromptPart = {
  readonly type: 'text';
  readonly text: string;
} | {
  readonly type: 'image';
  readonly mediaType: NativeImageAttachmentRef['mediaType'];
  readonly bytes: Uint8Array;
  readonly name?: string;
} | {
  readonly type: 'file';
  readonly name: string;
  readonly bytes: Uint8Array;
};
interface NativePromptInput {
  readonly content: readonly NativePromptPart[];
  readonly mode?: 'queue' | 'steer';
  readonly signal?: AbortSignal;
  /**
   * Synchronous observation of the official request id after the submission is
   * minted and before the business prompt is dispatched. Not an acceptance ACK.
   */
  readonly onRequestId?: (requestId: string) => void;
}
type NativeQueueAction = {
  readonly kind: 'edit';
  readonly content: readonly {
    readonly type: 'text';
    readonly text: string;
  }[];
} | {
  readonly kind: 'remove';
} | {
  readonly kind: 'steer';
};
interface NativeModelSelection {
  readonly provider: string;
  readonly model: string;
  readonly reasoningEffort?: string;
}
interface NativeModelSelectionProjection {
  readonly lastUsed: NativeModelSelection | null;
  readonly next: NativeModelSelection | null;
}
interface NativeModelCatalog {
  readonly default: NativeModelSelection;
  readonly routableProviders: readonly string[];
  readonly groups: readonly {
    readonly id: string;
    readonly name: string;
    readonly models: readonly {
      readonly id: string;
      readonly name: string;
      readonly description?: string;
      readonly reasoning?: {
        readonly efforts: readonly {
          readonly id: string;
          readonly name: string;
          readonly description?: string;
        }[];
        readonly defaultEffort?: string;
      };
      readonly badge?: {
        readonly text: NativeLocalizedText;
        readonly tone: 'neutral' | 'info' | 'success' | 'warning';
      };
    }[];
  }[];
  readonly failures: readonly {
    readonly id: string;
    readonly name: string;
    readonly message: string;
  }[];
}
interface NativePresetRoster {
  readonly presets: readonly {
    readonly id: string;
    readonly isDefault?: boolean;
    readonly name?: string;
    readonly description?: string;
    readonly broken?: string;
  }[];
}
interface NativePermissionCatalog {
  readonly options: readonly {
    readonly value: string;
    readonly name: string;
    readonly description?: string;
  }[];
  readonly defaultOptions: readonly {
    readonly value: string;
    readonly name: string;
    readonly description?: string;
  }[];
  readonly defaultPreset: string;
}
interface NativePermissionSelection {
  readonly currentValue: string;
}
type NativePolicySide<T extends string> = {
  readonly state: 'ready';
  readonly effective: T;
  readonly override?: T;
} | {
  readonly state: 'unavailable';
  readonly reason: 'service-not-installed';
};
type NativeSessionPolicyRead = {
  readonly kind: 'ready';
  readonly sessionId: string;
  readonly approval: NativePolicySide<'ask' | 'never'>;
  readonly sandbox: NativePolicySide<'read-only' | 'workspace-write' | 'danger-full-access'>;
};
interface NativeSessionConfiguration {
  readonly modelSelection?: NativeModelSelectionProjection;
  readonly currentModel?: NativeModelSelection;
  readonly agentPreset?: string | null;
  readonly title?: string | null;
  readonly permissions?: NativePermissionSelection;
  readonly plan?: NativePlanProjection;
}
interface NativeCommandDescriptor {
  readonly definitionId?: string;
  readonly name: string;
  readonly description: string;
  readonly input?: {
    readonly hint: string;
    readonly attachments?: boolean;
  };
}
/** One official human-invocable skill in the current owned Session. */
interface NativeSkillDescriptor {
  readonly name: string;
  readonly description: string;
  readonly whenToUse?: string;
  readonly modelInvocable: boolean;
}
type NativeCommandResult = {
  readonly kind: 'success';
  readonly text?: string;
  readonly sourceEventSeq?: number;
} | {
  readonly kind: 'error';
  readonly text: string;
};
interface NativeCommandExecution {
  readonly commandId: string;
  readonly result: NativeCommandResult;
}
/** One ordered command attachment: the existing image or file part shape only. */
type NativeCommandAttachment = Exclude<NativePromptPart, {
  readonly type: 'text';
}>;
interface NativeCommandInput {
  /** The complete slash-command line; the Client neither trims nor parses it. */
  readonly line: string;
  readonly attachments?: readonly NativeCommandAttachment[];
  readonly signal?: AbortSignal;
}
/**
 * The truthful settlement of one command invocation. `completed` carries the
 * official returned execution; `not-matched` proves the official owner resolved
 * no command; the failure arms mirror the actual pre-invocation refusal and
 * post-dispatch unknown boundaries. No `committed`/`accepted` wrapper exists.
 */
type NativeCommandOutcome = {
  readonly kind: 'not-matched';
} | ({
  readonly kind: 'completed';
} & NativeCommandExecution) | NativeMutationFailure | NativeNotDispatchedFailure;
/** One directory resource belonging to a Host Workspace environment. */
interface NativeWorkspaceEnvironmentResource {
  readonly kind: 'dir';
  readonly path: string;
}
/** One saved Host Workspace environment snapshot. */
interface NativeWorkspaceEnvironment {
  readonly environmentId: string;
  /** Complete resource list in Host order; the first entry is the main directory. */
  readonly resources: readonly NativeWorkspaceEnvironmentResource[];
}
/** One passive availability check over candidate Host environment resources. */
interface NativeWorkspaceEnvironmentCheckResult {
  /** Unavailable resources in the order they were supplied. */
  readonly unavailable: readonly NativeWorkspaceEnvironmentResource[];
}
interface NativeWorkspace {
  readonly workspaceId: string;
  readonly path: string;
  readonly title: string;
  /** Official default environment id when supplied by the Host. */
  readonly environmentId?: string;
}
interface NativeWorkspaceSummary extends NativeWorkspace {
  readonly sessionIds: readonly string[];
  /** Additional directory paths beyond the main `path`, in Host order, when supplied by the Host baseline. */
  readonly additionalPaths?: readonly string[];
}
interface NativeWorkspaceCreateResult {
  readonly workspace: NativeWorkspace;
  readonly created: boolean;
}
/** One official Workspace-registry baseline, including the global archive/pin sets. */
interface NativeWorkspaceRoster {
  readonly items: readonly NativeWorkspaceSummary[];
  readonly archivedSessionIds: readonly string[];
  readonly pinnedSessionIds: readonly string[];
}
/** The complete registry-global archive set returned by one archive/unarchive. */
interface NativeSessionArchiveResult {
  readonly archivedSessionIds: readonly string[];
}
/** One exact child LLM route authorized by the official settings policy. */
interface NativeSubagentAllowedModelRoute {
  readonly provider: string;
  readonly model: string;
}
/** One detached typed subagent model-selection value. */
interface NativeSubagentModelSelection {
  readonly enabled: boolean;
  readonly allowedModels: readonly NativeSubagentAllowedModelRoute[];
}
/**
 * Module-private brand of the original read capture. It is never exported as a
 * value: a caller can only obtain a capture from `readSubagentModelSettings`.
 */
declare const nativeSettingsExpectedBrand: unique symbol;
/** Opaque writer provenance for one original Host settings read. */
interface NativeSubagentModelSettingsExpected {
  readonly [nativeSettingsExpectedBrand]: true;
}
/**
 * One current typed subagent model-selection read. `revision` is display and
 * diagnostic only; only `expected` proves the writer's original-read
 * provenance.
 */
interface NativeSubagentModelSettings {
  readonly effective: NativeSubagentModelSelection;
  readonly inherited: NativeSubagentModelSelection;
  readonly writable: boolean;
  readonly revision: number;
  readonly expected: NativeSubagentModelSettingsExpected;
}
/** One two-field CAS write that keeps its original read capture. */
interface NativeSubagentModelSettingsInput extends NativeSubagentModelSelection {
  readonly expected: NativeSubagentModelSettingsExpected;
}
/**
 * The settings write result keeps the official ACK, the fresh same-authority
 * confirmation and every unproven outcome distinct.
 */
type NativeSubagentModelSettingsMutationResult = {
  readonly kind: 'confirmed';
  readonly value: NativeSubagentModelSettings;
} | ({
  readonly kind: 'accepted-unverified';
} & NativeFailure) | NativeMutationFailure;
interface NativeFileReadInput {
  /** Non-local execution host identifier; omit for the local filesystem. */
  readonly hostId?: string;
  /** Absolute Host file path, or relative to `baseFile` when supplied. */
  readonly path: string;
  /** Absolute Host base file; a relative `path` resolves from its directory. */
  readonly baseFile?: string;
  readonly range?: {
    readonly offset?: number;
    readonly length?: number;
  };
  readonly signal?: AbortSignal;
}
interface NativeFileBytes {
  readonly absolutePath: string;
  readonly version: string;
  readonly bytes?: number;
  readonly offset: number;
  readonly data: Uint8Array;
  readonly eof: boolean;
}
interface NativeStoredImage {
  readonly attachment: NativeImageAttachmentRef;
  readonly data: Uint8Array;
}
interface NativeJob {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly status: 'running' | 'stopping' | 'completed' | 'killed' | 'failed';
  readonly progress?: string;
  readonly detail?: string;
  readonly startedAt: number;
  readonly finishedAt?: number;
}
/** One chunk of a job's retained output ring at its absolute UTF-8 byte offset. */
interface NativeJobChunk {
  readonly at: number;
  readonly text: string;
  readonly channel?: 'stdout' | 'stderr' | 'log';
  readonly gapBefore?: true;
}
/** One frame of the non-consuming single-generation job observation stream. */
type NativeJobFollowFrame = {
  readonly type: 'opened';
  readonly job: NativeJob & {
    readonly output: {
      readonly earliest: number;
      readonly total: number;
    };
  };
  readonly from: number;
} | {
  readonly type: 'output';
  readonly chunks: readonly NativeJobChunk[];
  readonly next: number;
  readonly lossy?: true;
} | {
  readonly type: 'status';
  readonly job: NativeJob & {
    readonly output: {
      readonly earliest: number;
      readonly total: number;
    };
  };
};
type NativeSubagentEntry = {
  readonly kind: 'child';
  readonly id: string;
  readonly label?: string;
  readonly mode: 'one-shot' | 'continuable' | 'external';
  readonly activity: 'running' | 'inactive';
  readonly hasChildren: boolean;
  readonly parentId: string;
  readonly depth: number;
  readonly path?: string;
} | {
  readonly kind: 'diagnostic';
  readonly id: string;
  readonly reason: 'corrupt' | 'unsupported' | 'unavailable';
  readonly parentId: string;
  readonly depth: number;
};
interface NativeSubagentSnapshot {
  readonly parentSessionId: string;
  readonly parentAvailable: boolean;
  readonly descendants: readonly NativeSubagentEntry[];
}
interface NativeSession {
  snapshot(): NativeReadResult<NativeSessionSnapshot>;
  history(options?: NativeHistoryOptions): Promise<NativeReadResult<NativeHistoryPage>>;
  subscribe(listener: (result: NativeReadResult<NativeSessionView>) => void): () => void;
  prompt(input: NativePromptInput): Promise<NativePromptResult>;
  cancel(): Promise<NativeAdmissionResult<undefined>>;
  updateQueue(itemId: string, action: NativeQueueAction): Promise<NativeAdmissionResult<undefined>>;
  resumeQueue(): Promise<NativeAdmissionResult<undefined>>;
  rename(title: string): Promise<NativeMutationResult<{
    readonly title: string;
    readonly seq: number;
  }>>;
  selectModel(input: Omit<NativeModelSelection, 'reasoningEffort'> & {
    readonly reasoningEffort?: string;
  }): Promise<NativeMutationResult<NativeModelSelection>>;
  selectPreset(presetId: string): Promise<NativeMutationResult<string>>;
  selectPermissionPreset(presetId: string): Promise<NativeConfigurationMutationResult<NativePermissionSelection>>;
  selectPlanMode(active: boolean): Promise<NativeConfigurationMutationResult<NativePlanProjection>>;
  commands(): Promise<NativeReadResult<readonly NativeCommandDescriptor[]>>;
  skills(): Promise<NativeReadResult<readonly NativeSkillDescriptor[]>>;
  command(input: NativeCommandInput): Promise<NativeCommandOutcome>;
  observeSubagents(listener: (result: NativeReadResult<NativeSubagentSnapshot>) => void): () => void;
  readPendingInteractions(options?: NativeReadPendingInteractionsOptions): Promise<NativeCancellableReadResult<NativeObservedInteractionsSnapshot>>;
  answerQuestion(ref: NativeInteractionRef, answer: NativeQuestionAnswer, options?: NativeRespondInteractionOptions): Promise<NativeInteractionRespondResult>;
  respondApproval(ref: NativeInteractionRef, decision: NativeLiveApprovalDecision, options?: NativeRespondInteractionOptions): Promise<NativeInteractionRespondResult>;
  close(): Promise<void>;
}
interface NativeClient {
  status(): NativeReadResult<NativeClientStatus>;
  subscribeStatus(listener: (result: NativeReadResult<NativeClientStatus>) => void): () => void;
  listSessions(options?: NativeReadOptions): Promise<NativeCancellableReadResult<readonly NativeSessionSummary[]>>;
  searchSessions(query: string, options?: NativeSessionSearchOptions): Promise<NativeCancellableReadResult<NativeSessionSearchResult>>;
  readSessionInfo(sessionId: string, options?: NativeReadOptions): Promise<NativeCancellableReadResult<NativeSessionInfo>>;
  readSessionState(sessionId: string, options?: NativeReadOptions): Promise<NativeCancellableReadResult<NativeSessionState>>;
  waitSession(sessionId: string, options?: NativeWaitOptions): Promise<NativeCancellableReadResult<NativeSessionWaitResult>>;
  listWorkspaces(): Promise<NativeReadResult<NativeWorkspaceRoster>>;
  readSession(sessionId: string, options?: NativeRootHistoryOptions): Promise<NativeCancellableReadResult<NativeHistoryPage>>;
  readFile(sessionId: string, input: NativeFileReadInput): Promise<NativeCancellableReadResult<NativeFileBytes>>;
  listFiles(sessionId: string, input: NativeFileListInput): Promise<NativeCancellableReadResult<NativeFileDirectoryListing>>;
  readScheduleDeliveryLimits(options?: NativeReadOptions): Promise<NativeCancellableReadResult<NativeScheduleDeliveryLimits>>;
  scheduleCatalog(options?: NativeReadOptions): Promise<NativeCancellableReadResult<readonly NativeScheduleCatalogEntry[]>>;
  listSchedules(input?: NativeScheduleListInput): Promise<NativeCancellableReadResult<NativeScheduleListResult>>;
  readSchedule(scheduleId: string, options?: NativeReadOptions): Promise<NativeCancellableReadResult<NativeScheduleCatalogEntry>>;
  readScheduleHistory(scheduleId: string, input: NativeScheduleHistoryInput): Promise<NativeCancellableReadResult<NativeScheduleHistoryPage>>;
  createSchedule(input: NativeScheduleCreateInput): Promise<NativeScheduleCreateResult>;
  editSchedule(scheduleId: string, input: NativeScheduleEditInput): Promise<NativeScheduleEditResult>;
  runSchedule(scheduleId: string, options?: NativeReadOptions): Promise<NativeScheduleRunResult>;
  listMcpServers(options?: NativeReadOptions): Promise<NativeCancellableReadResult<readonly NativeMcpServerView[]>>;
  probeMcpServer(name: string, options?: NativeReadOptions): Promise<NativeCancellableReadResult<NativeMcpProbeResult>>;
  restartMcpServer(name: string, options?: NativeReadOptions): Promise<NativeMcpRestartResult>;
  readAttachment(sessionId: string, attachment: NativeImageAttachmentRef, options?: {
    readonly signal?: AbortSignal;
  }): Promise<NativeCancellableReadResult<NativeStoredImage>>;
  observeJobs(sessionId: string, listener: (result: NativeReadResult<readonly NativeJob[]>) => void): () => void;
  followJob(sessionId: string, jobId: string, options?: {
    readonly from?: number;
    readonly signal?: AbortSignal;
  }): AsyncIterable<NativeCancellableReadResult<NativeJobFollowFrame>>;
  stopJob(sessionId: string, jobId: string): Promise<NativeAdmissionResult<{
    readonly outcome: 'requested' | 'already-finished';
  }>>;
  resolvePrompt(sessionId: string, requestId: string, options?: NativePromptResolutionOptions): Promise<NativePromptResolutionResult>;
  createWorkspace(path: string): Promise<NativeMutationResult<NativeWorkspaceCreateResult>>;
  updateWorkspaceEnvironment(environmentId: string, resources: readonly NativeWorkspaceEnvironmentResource[]): Promise<NativeMutationResult<NativeWorkspaceEnvironment>>;
  checkWorkspaceEnvironmentResources(resources: readonly NativeWorkspaceEnvironmentResource[], options?: NativeReadOptions): Promise<NativeCancellableReadResult<NativeWorkspaceEnvironmentCheckResult>>;
  createSession(input?: {
    readonly workspaceId?: string;
    readonly cwd?: string;
    readonly sessionId?: string;
    readonly agentPreset?: string;
  }): Promise<NativeCreateResult>;
  forkSession(sourceSessionId: string, options?: NativeForkSessionOptions): Promise<NativeForkResult>;
  setSessionArchived(sessionId: string, archived: boolean): Promise<NativeMutationResult<NativeSessionArchiveResult>>;
  readSubagentModelSettings(options?: NativeReadOptions): Promise<NativeCancellableReadResult<NativeSubagentModelSettings>>;
  setSubagentModelSettings(input: NativeSubagentModelSettingsInput): Promise<NativeSubagentModelSettingsMutationResult>;
  openSession(sessionId: string, options?: NativeOpenSessionOptions): Promise<NativeOpenResult>;
  readConfiguration(sessionId: string, options?: NativeReadOptions): Promise<NativeCancellableReadResult<NativeSessionConfiguration>>;
  readSessionPolicy(sessionId: string, options?: NativeReadOptions): Promise<NativeCancellableReadResult<NativeSessionPolicyRead>>;
  modelCatalog(): Promise<NativeReadResult<NativeModelCatalog>>;
  listPresets(): Promise<NativeReadResult<NativePresetRoster>>;
  permissionCatalog(): Promise<NativeReadResult<NativePermissionCatalog>>;
  close(): Promise<void>;
}
declare function attachNativeClient(options: NativeAttachOptions): Promise<NativeClient>;
declare function attachRemoteNativeClient(options: NativeRemoteAttachOptions): Promise<NativeRemoteClient>;
declare function loginNativeRemote(options: {
  readonly dshAnchor: string;
  readonly profile: string;
  readonly baseUrl: string;
  readonly signal?: AbortSignal;
  readonly relogin?: boolean;
}): Promise<{
  readonly kind: 'persisted' | 'already-authenticated';
  readonly identity: NativeRemoteHostIdentity;
}>;
declare function logoutNativeRemote(options: {
  readonly dshAnchor: string;
  readonly profile: string;
  readonly baseUrl: string;
  readonly signal?: AbortSignal;
}): Promise<'removed' | 'absent'>;
//#endregion
export { NATIVE_CLIENT_API_VERSION, NativeAdmissionResult, NativeApprovalOutcome, NativeApprovalRequest, NativeAttachOptions, NativeCancellableReadResult, NativeClient, NativeClientStatus, NativeClosedFailure, NativeCommandAttachment, NativeCommandDescriptor, NativeCommandExecution, NativeCommandInput, NativeCommandOutcome, NativeCommandResult, NativeConfigurationMutationFailure, NativeConfigurationMutationResult, NativeConfigurationUnknownFailure, NativeContextPressure, NativeCreateResult, NativeDarwinKernelIdentity, NativeFailure, NativeFileAttachmentRef, NativeFileBytes, type NativeFileDirectoryEntry, type NativeFileDirectoryListing, type NativeFileListInput, NativeFileReadInput, type NativeForkResult, type NativeForkSessionOptions, type NativeForkSessionValue, NativeHistoryOptions, NativeHistoryPage, NativeHostIdentity, NativeHostKernelIdentity, NativeImageAttachmentRef, type NativeInteractionMode, type NativeInteractionRef, type NativeInteractionRespondResult, NativeJob, NativeJobChunk, NativeJobFollowFrame, NativeJsonValue, type NativeLiveApprovalDecision, NativeLiveChunkEvent, NativeLocalizedText, type NativeMcpAuthorizationReason, type NativeMcpCloseResult, type NativeMcpProbeFailure, type NativeMcpProbeResult, type NativeMcpProbeSuccess, type NativeMcpRestartResult, type NativeMcpServerStatus, type NativeMcpServerView, NativeModelCatalog, NativeModelSelection, NativeModelSelectionProjection, NativeMutationFailure, NativeMutationResult, NativeNotDispatchedFailure, type NativeObservedApproval, type NativeObservedInteraction, type NativeObservedInteractionsSnapshot, type NativeObservedQuestion, NativeOpenResult, NativeOpenSessionOptions, NativePendingSubmission, NativePermissionCatalog, NativePermissionSelection, NativePlanProjection, NativePolicySide, NativePresetRoster, NativePromptFailure, NativePromptInput, NativePromptPart, NativePromptResolution, NativePromptResolutionOptions, NativePromptResolutionResult, NativePromptResult, NativeQuestionAnswer, NativeQuestionIntent, NativeQuestionItem, NativeQuestionOption, NativeQuestionRequest, NativeQueueAction, NativeReadFailure, NativeReadOptions, type NativeReadPendingInteractionsOptions, NativeReadResult, NativeRejectedFailure, NativeRemoteAttachOptions, NativeRemoteClient, NativeRemoteClientStatus, NativeRemoteHostIdentity, type NativeRespondInteractionOptions, NativeRootHistoryOptions, type NativeScheduleAtInput, type NativeScheduleCatalogEntry, type NativeScheduleCreateInput, type NativeScheduleCreateResult, type NativeScheduleCronInput, type NativeScheduleDailyInput, type NativeScheduleDeliveryLimits, type NativeScheduleDeliveryReceipt, type NativeScheduleDeliveryRecord, type NativeScheduleDeliveryRetentionBounds, type NativeScheduleEditInput, type NativeScheduleEditResult, type NativeScheduleHistoryInput, type NativeScheduleHistoryPage, type NativeScheduleListInput, type NativeScheduleListResult, type NativeScheduleLocalAtInput, type NativeSchedulePatch, type NativeScheduleRecord, type NativeScheduleRunResult, type NativeScheduleSessionCreateSpec, type NativeScheduleTarget, type NativeScheduleTargetRequest, type NativeScheduleTiming, type NativeScheduleWeeklyInput, type NativeScopedMcpEntry, type NativeScopedMcpServer, NativeSession, NativeSessionArchiveResult, NativeSessionChange, NativeSessionConfiguration, NativeSessionEvent, NativeSessionEventEntry, NativeSessionHistoryWindow, NativeSessionInfo, NativeSessionPolicyRead, NativeSessionProjections, NativeSessionQueuedItem, NativeSessionSearchArchived, NativeSessionSearchOptions, NativeSessionSearchProgressState, NativeSessionSearchResult, NativeSessionSnapshot, NativeSessionState, NativeSessionSummary, NativeSessionView, NativeSessionWaitResult, NativeSkillDescriptor, NativeStaleFailure, NativeStoredImage, NativeSubagentAllowedModelRoute, NativeSubagentEntry, NativeSubagentModelSelection, NativeSubagentModelSettings, NativeSubagentModelSettingsExpected, NativeSubagentModelSettingsInput, NativeSubagentModelSettingsMutationResult, NativeSubagentSnapshot, NativeTokenUsage, NativeUnavailableFailure, NativeUnknownFailure, NativeUnknownRequestedFailure, NativeUnsupportedFailure, NativeUserQuestionProjection, NativeWaitOptions, NativeWorkspace, NativeWorkspaceCreateResult, NativeWorkspaceEnvironment, NativeWorkspaceEnvironmentCheckResult, NativeWorkspaceEnvironmentResource, NativeWorkspaceRoster, NativeWorkspaceSummary, attachNativeClient, attachRemoteNativeClient, loginNativeRemote, logoutNativeRemote };