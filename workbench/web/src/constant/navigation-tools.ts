import { Clapperboard, FileText, FolderKanban, ImagePlus, Images, Maximize2, Settings2, Video } from "lucide-react";

export const primaryNavigationTools = [
    {
        slug: "projects",
        icon: FolderKanban,
    },
    {
        slug: "canvas",
        icon: Maximize2,
    },
    {
        slug: "image",
        icon: ImagePlus,
    },
    {
        slug: "video",
        icon: Video,
    },
    {
        slug: "assets",
        icon: Images,
    },
] as const;

export const secondaryNavigationTools = [
    { slug: "workflows", icon: Settings2 },
    {
        slug: "shots",
        icon: Clapperboard,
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

export const navigationTools = [...primaryNavigationTools, ...secondaryNavigationTools] as const;

export type PrimaryNavigationToolSlug = (typeof primaryNavigationTools)[number]["slug"];
export type SecondaryNavigationToolSlug = (typeof secondaryNavigationTools)[number]["slug"];
export type NavigationToolSlug = (typeof navigationTools)[number]["slug"];
