import type { ComputeStatus, ProfileAvailability, TargetAvailability } from "./compute.ts";

export type { ComputeStatus, LocalHardwareReport, LocalTelaStatus, ProfileAvailability, TargetAvailability } from "./compute.ts";

export type StudioConfig = {
    studio_root: string;
    active_project: string | null;
    h3_engine?: {
        api_url?: string;
        default_local_profile?: string;
        default_cloud_profile?: string;
    };
    [key: string]: unknown;
};

export type StudioProjectSummary = {
    id: string;
    title: string;
    summary: string;
    path: string;
    aspect?: string;
    assetCount: number;
    canvasCount: number;
    cardCount: number;
    shotCount: number;
    adoptedShotCount: number;
    updatedAt?: string;
};

export type AssetKind = "image" | "video" | "audio" | "text" | "other";

export type ProjectAsset = {
    relPath: string;
    name: string;
    rootDir: "assets" | "docs" | "outputs" | "style_refs" | "characters" | "script";
    folderRelPath: string;
    kind: AssetKind;
    ext: string;
    sizeBytes: number;
    updatedAt: string;
    referencedByCardIds: string[];
    textPreview?: string;
};

export type AssetTreeNode = {
    name: string;
    relPath: string;
    children: AssetTreeNode[];
    fileCount: number;
};

export type CanvasDocument = {
    lastAuthor?: string;
    id: string;
    title: string;
    revision: number;
    createdAt: string;
    updatedAt: string;
    nodes: unknown[];
    connections: unknown[];
    chatSessions: unknown[];
    activeChatId: string | null;
    backgroundMode: string;
    showImageInfo: boolean;
    viewport: { x: number; y: number; k: number };
};

export type CanvasBridgeOp =
    | {
          type: "add_node";
          id?: string;
          nodeType?: string;
          title?: string;
          position?: { x: number; y: number };
          width?: number;
          height?: number;
          metadata?: Record<string, unknown>;
      }
    | {
          type: "update_node";
          id: string;
          title?: string;
          position?: { x: number; y: number };
          width?: number;
          height?: number;
          metadata?: Record<string, unknown>;
      }
    | {
          type: "delete_nodes";
          ids: string[];
      }
    | {
          type: "connect_nodes";
          id?: string;
          fromNodeId: string;
          toNodeId: string;
          slot?: string;
          targetHandle?: string;
      }
    | {
          type: "delete_connections";
          ids?: string[];
          all?: boolean;
      }
    | {
          type: "arrange_stage_layout";
      };

export type CanvasUndoBatch = {
    batchId: string;
    createdAt: string;
    summary: string;
    source: "agent" | "ui";
    touchedNodeIds: string[];
    beforeRevision: number;
    afterRevision?: number;
    beforeNodes: unknown[];
    beforeConnections: unknown[];
};

export type AnnotationAnchor =
    | {
          kind: "canvas_point";
          canvasId: string;
          x: number;
          y: number;
      }
    | {
          kind: "node";
          canvasId: string;
          nodeId: string;
          nodeTitle?: string;
          nodeType?: string;
      }
    | {
          kind: "image_region";
          canvasId?: string;
          nodeId?: string;
          cardId?: string;
          slotKey?: string;
          assetRelPath?: string;
          rect: { rx: number; ry: number; rw: number; rh: number };
      }
    | {
          kind: "card_slot";
          cardId?: string;
          slotKey: string;
          assetRelPath?: string;
          canvasId?: string;
          nodeId?: string;
      }
    | {
          kind: "asset_file";
          relPath: string;
      }
    | {
          kind: "text_selection";
          canvasId?: string;
          nodeId?: string;
          cardId?: string;
          field?: string;
          selectedText: string;
          nodeTitle?: string;
          startOffset?: number;
          endOffset?: number;
          contextBefore?: string;
          contextAfter?: string;
      };

export type AnnotationStatus =
    | "pending"
    | "in_progress"
    | "awaiting_review"
    | "resolved"
    | "rejected";

export type AnnotationCropArtifacts = {
    overviewRelPath?: string;
    cropRelPath?: string;
    naturalWidth?: number;
    naturalHeight?: number;
    pixelBox?: { x: number; y: number; w: number; h: number };
};

export type AnnotationReply = {
    id: string;
    author?: string;
    role?: "user" | "agent";
    message: string;
    createdAt: string;
};

export type WorkbenchAnnotation = {
    author?: string;
    id: string;
    projectId: string;
    canvasId?: string;
    anchor: AnnotationAnchor;
    content: string;
    mode: "staged" | "direct";
    status: AnnotationStatus;
    crops?: AnnotationCropArtifacts;
    agentSummary?: string;
    agentTouchedNodeIds?: string[];
    agentBatchId?: string;
    replies: AnnotationReply[];
    createdAt: string;
    updatedAt: string;
    resolvedAt?: string;
};

export type WorkbenchAnnotationDetail = {
    annotation: WorkbenchAnnotation;
    overviewAbsPath?: string;
    cropAbsPath?: string;
    assetAbsPath?: string;
    targetNode?: Record<string, unknown> | null;
    targetCard?: VideoCard | null;
};

export type WorkbenchContextDigest = {
    projectId: string;
    canvas: {
        id: string;
        title: string;
        revision: number;
        totalNodeCount: number;
        totalConnectionCount: number;
    } | null;
    activeAnnotations: Array<{
        annotation: WorkbenchAnnotation;
        overviewAbsPath?: string;
        cropAbsPath?: string;
        assetAbsPath?: string;
    }>;
    recentResolved: Array<{
        id: string;
        content: string;
        agentSummary?: string;
        resolvedAt?: string;
    }>;
    focusedNodes: Record<string, unknown>[];
    focusedConnections: unknown[];
    focusedCards: Array<{
        id: string;
        shotId?: string;
        title: string;
        profileId: string;
        revision: number;
        promptPrimary: string;
        promptZhNote: string;
        slots: Record<string, string>;
        adoptedCandidateId?: string;
    }>;
};

export type ProfileSlotSchema = {
    key: string;
    label: string;
    mediaType: "image" | "video" | "audio";
    required: boolean;
    maxCount: number;
    description?: string;
};

export type ProfileParamSchema = {
    key: string;
    label: string;
    type: "select" | "number" | "boolean" | "text";
    options?: Array<string | number>;
    min?: number;
    max?: number;
    step?: number;
    default: unknown;
    locked?: boolean;
};

export type ProfileHints = {
    forbiddenPhrases: string[];
    frameGrid: string | null;
    fps: number;
    minFrames?: number;
    maxFrames?: number;
    promptLanguage?: "zh" | "en" | "any";
};

export type ProfileSchema = ProfileAvailability & {
    supports_keyframe_guides?: boolean;
    enabled?: boolean;
    pro_enabled?: boolean;
    default_target?: string;
    order?: number;
    version?: string;
    tags?: string[];
    notes?: string;
    id: string;
    label: string;
    backend: "local" | "cloud" | "tela";
    mode: string;
    kind: "video" | "image" | "upscale";
    steps: number;
    sampler: string;
    fps: number;
    uses_speed_slider: boolean;
    max_refs?: number;
    default_duration_sec?: number;
    default_upscale_2k?: boolean;
    presets: Record<string, string>;
    summary: string;
    slots: ProfileSlotSchema[];
    params: ProfileParamSchema[];
    hints: ProfileHints;
};

export type FrozenReference = {
    slotKey: string;
    originalRelPath: string;
    sha256: string;
    frozenBlobRelPath: string;
    frozenBlobFile: string;
    mediaType: "image" | "video" | "audio";
};

export type FrozenRun = {
    promptPrimary: string;
    promptZhNote: string;
    profileId: string;
    params: Record<string, unknown>;
    seed: number;
    references: FrozenReference[];
};

export type JobProgress = {
    stage?: string;
    label?: string;
    message?: string;
    percent?: number;
    currentStep?: number;
    totalSteps?: number;
    nodeType?: string;
    queuePosition?: number;
    elapsedSec?: number;
};

export type CandidateUpscale = {
    progress?: JobProgress;
    status: "queued" | "running" | "completed" | "failed";
    engineJobId?: string;
    engineBatchId?: string;
    outputRelPath?: string;
    error?: string;
    createdAt: string;
    completedAt?: string;
};

export type Candidate = {
    id: string;
    cardId: string;
    status: "queued" | "running" | "completed" | "failed";
    rejected: boolean;
    createdAt: string;
    completedAt?: string;
    outputRelPath?: string;
    engineBatchId?: string;
    engineJobId?: string;
    dispatchMode: "local" | "cloud";
    progress?: JobProgress;
    error?: string;
    rawLog?: string;
    compileWarnings?: string[];
    frozenRun: FrozenRun;
    upscale?: CandidateUpscale;
};

export type VideoCard = {
    id: string;
    projectId: string;
    shotId?: string;
    title: string;
    profileId: string;
    promptPrimary: string;
    promptZhNote: string;
    slots: Record<string, string>;
    params: Record<string, unknown>;
    adoptedCandidateId?: string;
    candidates: Candidate[];
    missingSlotKeys?: string[];
    revision: number;
    createdAt: string;
    updatedAt: string;
};

export type ShotBoardItem = {
    shotId: string;
    cardId: string;
    title: string;
    status: "pending" | "running" | "candidates_ready" | "adopted";
    adoptedCandidate?: Candidate;
    latestCandidate?: Candidate;
    totalCandidates: number;
    activeCandidates: number;
    canvasId?: string;
    canvasNodeId?: string;
    card: VideoCard;
};

export type RemoteEndpointHealth = {
    configured: boolean;
    host?: string;
    reachable?: boolean | null;
    checkedAt?: string;
};

export type StudioEdition = "pro" | "friend";

export type ComputeTargetInfo = TargetAvailability & {
    id: string;
    label: string;
    kind: "local" | "cloud";
    mediaScope: "video" | "image" | "all";
    slot?: string;
    configured: boolean;
    available: boolean;
    reachable: boolean;
    busy: boolean;
    activeJobs: number;
    queueBusy?: boolean;
    phase?: string;
    maskedInstance?: string;
    maskedHost?: string;
    idleRemainingSeconds?: number | null;
    errorHold?: boolean;
    message?: string;
    lastError?: string | null;
    checkedAt?: string;
};

export type WorkflowRecord = { id: string; [key: string]: unknown };
export type WorkflowDetailResponse = { workflow: WorkflowRecord; [key: string]: unknown };
export type WorkflowPreflightResult = { ok: boolean; [key: string]: unknown };

export type CloudPowerSlotStatus = Omit<CloudPowerStatus, "slots" | "preferredSlot" | "concurrencyMode"> & {
    slot: string;
};

export type CloudPowerStatus = {
    concurrencyMode?: "failover" | "parallel";
    preferredSlot?: string;
    slots?: CloudPowerSlotStatus[];
    configured: boolean;
    phase: "unconfigured" | "idle" | "waking" | "waiting_comfy" | "ready" | "stopping" | "error";
    instanceStatus?: string;
    activeSlot?: "primary" | "backup" | null;
    maskedInstance?: string;
    maskedHost?: string;
    comfyReady?: boolean | null;
    idleShutdownMinutes?: number;
    idleRemainingSeconds?: number | null;
    errorHold?: boolean;
    message?: string;
    lastError?: string | null;
    checkedAt?: string;
};

export type BridgeHealth = ComputeStatus & {
    edition: StudioEdition;
    computeTargets?: ComputeTargetInfo[];
    ok: boolean;
    service: string;
    port: number;
    studioRoot: string;
    activeProject: string | null;
    engineUrl: string;
    engineHealthy: boolean;
    codexImageAvailable?: boolean;
    remoteComfy?: {
        primary: RemoteEndpointHealth;
        backup: RemoteEndpointHealth;
    };
    cloudPower?: CloudPowerStatus | null;
};

export type SystemUpdateState = "idle" | "updating" | "succeeded" | "failed";

export type SystemUpdateStatus = {
    branch?: string;
    supported: boolean;
    canAutoRestart: boolean;
    state: SystemUpdateState;
    phase?: string;
    currentCommit: string | null;
    remoteCommit: string | null;
    hasUpdate: boolean;
    checkedAt?: string;
    updatedAt?: string;
    message?: string;
    checkError?: string;
};

export interface BranchSandboxInfo {
    slug: string;
    branch: string;
    commit: string | null;
    edition: StudioEdition;
    slot: number;
    isMain: boolean;
    ports: { web: number; bridge: number; engine: number };
    url: string;
    worktreePath: string;
    startScript: string | null;
    stopScript: string | null;
    desktopShortcut: string | null;
    running: boolean;
    services: { engine: boolean; bridge: boolean; web: boolean };
    createdAt?: string;
}

export interface BranchListResponse {
    ok: boolean;
    currentBranch: string;
    availableBranches: string[];
    launcherDir: string;
    sandboxes: BranchSandboxInfo[];
}

export type PresencePeer = {
    clientId: string;
    author: string;
    projectId: string;
    canvasId?: string | null;
    view?: string;
    connectedAt: string;
    updatedAt: string;
};
