import { GenerationProgressSurface } from "@/studio-ext/components/generation-progress-surface";
export function ImageGenerationPending({ className, label, compact = false }: { className?: string; label?: string; compact?: boolean }) {
    return <GenerationProgressSurface status="running" fallbackLabel={label} variant={compact ? "inline" : "card"} className={className} />;
}
