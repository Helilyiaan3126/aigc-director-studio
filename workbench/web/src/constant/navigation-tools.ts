import { Clapperboard, FileText, FolderKanban, ImagePlus, Images, Maximize2, Settings2, Video } from "lucide-react";

export const navigationTools = [
    {
        slug: "projects",
        icon: FolderKanban,
    },
    {
        slug: "canvas",
        icon: Maximize2,
    },
    {
        slug: "shots",
        icon: Clapperboard,
    },
    {
        slug: "assets",
        icon: Images,
    },
    {
        slug: "video",
        icon: Video,
    },
    {
        slug: "image",
        icon: ImagePlus,
    },
    {
        slug: "prompts",
        icon: FileText,
    },
    {
        slug: "config",
        icon: Settings2,
    },
] as const;

export type NavigationToolSlug = (typeof navigationTools)[number]["slug"];
