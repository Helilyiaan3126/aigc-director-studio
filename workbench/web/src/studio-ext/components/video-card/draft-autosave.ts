export type DraftSaveStatus = {
    draftVersion: number;
    savedVersion: number;
    dirty: boolean;
    saving: boolean;
    error: string | null;
};

export type DraftAutoSaveOptions<TDraft, TResult> = {
    debounceMs?: number;
    save: (cardId: string, draft: TDraft, submittedVersion: number) => Promise<TResult>;
    onStateChange?: (cardId: string, status: DraftSaveStatus) => void;
    onSaved?: (cardId: string, result: TResult, submittedVersion: number) => void;
    onError?: (cardId: string, error: unknown, submittedVersion: number) => void;
};

type CardDraftEntry<TDraft, TResult> = {
    cardId: string;
    draftVersion: number;
    savedVersion: number;
    dirty: boolean;
    saving: boolean;
    error: string | null;
    latestDraft: TDraft | null;
    debounceTimer: ReturnType<typeof setTimeout> | null;
    inFlightPromise: Promise<TResult | null> | null;
};

const IDLE_STATUS: DraftSaveStatus = Object.freeze({
    draftVersion: 0,
    savedVersion: 0,
    dirty: false,
    saving: false,
    error: null,
});

function toErrorMessage(err: unknown): string {
    if (err instanceof Error && err.message.trim()) return err.message;
    if (typeof err === "string" && err.trim()) return err;
    return "自动保存失败，请重试";
}

export class DraftAutoSaveController<TDraft, TResult = unknown> {
    private readonly debounceMs: number;
    private readonly saveFn: DraftAutoSaveOptions<TDraft, TResult>["save"];
    private readonly onStateChange?: DraftAutoSaveOptions<TDraft, TResult>["onStateChange"];
    private readonly onSaved?: DraftAutoSaveOptions<TDraft, TResult>["onSaved"];
    private readonly onError?: DraftAutoSaveOptions<TDraft, TResult>["onError"];
    private readonly entries = new Map<string, CardDraftEntry<TDraft, TResult>>();

    constructor(options: DraftAutoSaveOptions<TDraft, TResult>) {
        this.debounceMs = options.debounceMs ?? 450;
        this.saveFn = options.save;
        this.onStateChange = options.onStateChange;
        this.onSaved = options.onSaved;
        this.onError = options.onError;
    }

    private ensureEntry(cardId: string): CardDraftEntry<TDraft, TResult> {
        let entry = this.entries.get(cardId);
        if (!entry) {
            entry = {
                cardId,
                draftVersion: 0,
                savedVersion: 0,
                dirty: false,
                saving: false,
                error: null,
                latestDraft: null,
                debounceTimer: null,
                inFlightPromise: null,
            };
            this.entries.set(cardId, entry);
        }
        return entry;
    }

    private clearDebounce(entry: CardDraftEntry<TDraft, TResult>): void {
        if (entry.debounceTimer !== null) {
            clearTimeout(entry.debounceTimer);
            entry.debounceTimer = null;
        }
    }

    private snapshot(entry: CardDraftEntry<TDraft, TResult>): DraftSaveStatus {
        return {
            draftVersion: entry.draftVersion,
            savedVersion: entry.savedVersion,
            dirty: entry.dirty,
            saving: entry.saving,
            error: entry.error,
        };
    }

    private notify(entry: CardDraftEntry<TDraft, TResult>): void {
        this.onStateChange?.(entry.cardId, this.snapshot(entry));
    }

    getStatus(cardId: string | null | undefined): DraftSaveStatus {
        if (!cardId) return IDLE_STATUS;
        const entry = this.entries.get(cardId);
        return entry ? this.snapshot(entry) : IDLE_STATUS;
    }

    getLatestDraft(cardId: string): TDraft | null {
        return this.entries.get(cardId)?.latestDraft ?? null;
    }

    isDirty(cardId: string | null | undefined): boolean {
        if (!cardId) return false;
        return Boolean(this.entries.get(cardId)?.dirty);
    }

    isSaving(cardId: string | null | undefined): boolean {
        if (!cardId) return false;
        return Boolean(this.entries.get(cardId)?.saving);
    }

    hasPendingWork(cardId: string | null | undefined): boolean {
        if (!cardId) return false;
        const entry = this.entries.get(cardId);
        return Boolean(entry && (entry.dirty || entry.saving));
    }

    recordEdit(cardId: string, draft: TDraft, options?: { immediate?: boolean }): number {
        const entry = this.ensureEntry(cardId);
        entry.draftVersion += 1;
        entry.latestDraft = draft;
        entry.dirty = true;
        entry.error = null;
        this.clearDebounce(entry);
        this.notify(entry);

        if (options?.immediate) {
            void this.flush(cardId).catch(() => {});
        } else if (!entry.inFlightPromise) {
            entry.debounceTimer = setTimeout(() => {
                entry.debounceTimer = null;
                void this.flush(cardId).catch(() => {});
            }, this.debounceMs);
        }

        return entry.draftVersion;
    }

    flush(cardId: string): Promise<TResult | null> {
        const entry = this.entries.get(cardId);
        if (!entry) return Promise.resolve(null);

        this.clearDebounce(entry);

        if (entry.inFlightPromise) {
            return entry.inFlightPromise;
        }

        if (!entry.dirty || entry.latestDraft === null) {
            return Promise.resolve(null);
        }

        const drain = (async (): Promise<TResult | null> => {
            let lastResult: TResult | null = null;
            try {
                while (entry.draftVersion > entry.savedVersion && entry.latestDraft !== null) {
                    this.clearDebounce(entry);
                    const submittedVersion = entry.draftVersion;
                    const payload = entry.latestDraft;
                    entry.saving = true;
                    entry.error = null;
                    this.notify(entry);

                    try {
                        lastResult = await this.saveFn(cardId, payload, submittedVersion);
                    } catch (err) {
                        entry.dirty = true;
                        entry.saving = false;
                        entry.error = toErrorMessage(err);
                        this.notify(entry);
                        this.onError?.(cardId, err, submittedVersion);
                        throw err;
                    }

                    entry.savedVersion = Math.max(entry.savedVersion, submittedVersion);
                    entry.dirty = entry.draftVersion > entry.savedVersion;
                    entry.error = null;
                    this.onSaved?.(cardId, lastResult, submittedVersion);

                    if (entry.dirty) {
                        // Keep saving=true and notify observers that newer edits remain unsaved before starting follow-up save.
                        this.notify(entry);
                    }
                }

                entry.saving = false;
                this.notify(entry);
                return lastResult;
            } finally {
                entry.inFlightPromise = null;
                if (entry.saving) {
                    entry.saving = false;
                    this.notify(entry);
                }
            }
        })();

        entry.inFlightPromise = drain;
        return drain;
    }

    retry(cardId: string): Promise<TResult | null> {
        return this.flush(cardId);
    }

    flushInBackground(cardId: string | null | undefined): Promise<TResult | null> {
        if (!cardId) return Promise.resolve(null);
        return this.flush(cardId).catch(() => null);
    }

    flushAllPending(): Promise<Array<TResult | null>> {
        const promises: Array<Promise<TResult | null>> = [];
        for (const entry of this.entries.values()) {
            this.clearDebounce(entry);
            if ((entry.dirty && !entry.error) || entry.inFlightPromise) {
                promises.push(this.flush(entry.cardId).catch(() => null));
            }
        }
        return Promise.all(promises);
    }
}
