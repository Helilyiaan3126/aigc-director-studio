import { z } from "zod";

const resolution = z.enum(["480p", "768p", "1080p"]);
const offloadLevel = z.enum(["none", "light", "moderate", "unsupported"]);

const localHardware = z.object({
    probed: z.boolean(),
    platform: z.string(),
    gpuVendor: z.string(),
    gpuName: z.string(),
    vramTotalMb: z.number(),
    vramFreeMb: z.number().nullable(),
    computeCap: z.number().nullable(),
    ramTotalGb: z.number(),
    ramAvailGb: z.number().nullable(),
    tier: z.enum(["unsupported", "tier_480p_offload", "tier_768p_offload", "tier_16gb_sweetspot", "tier_24gb_full"]),
    localRunnable: z.boolean(),
    offloadLevel,
    recommendedVramBudget: z.enum(["auto", "12gb", "8gb"]),
    maxResolution: z.union([z.literal("none"), resolution]),
    supportedResolutions: z.array(resolution),
    summary: z.string(),
    reason: z.string(),
});

const localTela = z.object({
    binaryReady: z.boolean(),
    binaryPath: z.string(),
    modelsDir: z.string(),
    modelsReady: z.boolean(),
    missingModels: z.array(z.string()),
    presentModels: z.array(z.string()),
});

// Only expose the compute fields of Engine health. Older engines omit these reports.
export const computeStatusSchema = z.object({
    features: z.object({ localGpu: z.boolean(), cloudConfigured: z.boolean() }).partial().optional(),
    localHardware: localHardware.partial().nullish(),
    localTela: localTela.partial().nullish(),
});

export const profileAvailabilitySchema = z.object({
    localSupported: z.boolean(),
    localReady: z.boolean(),
    localOffloadLevel: offloadLevel,
    localReason: z.string(),
    localModelsMissing: z.union([z.array(z.string()), z.boolean()]),
    cloudReady: z.boolean(),
    runnable: z.boolean(),
}).partial();

export type LocalHardwareReport = z.infer<typeof localHardware>;
export type LocalTelaStatus = z.infer<typeof localTela>;
export type ComputeStatus = z.infer<typeof computeStatusSchema>;
export type ProfileAvailability = z.infer<typeof profileAvailabilitySchema>;
export type TargetAvailability = {
    supported?: boolean;
    disabledReason?: string;
    offloadLevel?: string;
    modelsReady?: boolean;
    binaryReady?: boolean;
    missingModels?: string[];
};
