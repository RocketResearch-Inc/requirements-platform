import { Compass, Cpu, Globe, Layers, Rocket, Shield, Sparkles, Terminal } from "lucide-react";
import { isSafeAvatarPngDataUrl, parseAvatarPreset, type AvatarPresetId } from "@/lib/profile-service";

interface UserAvatarProps {
  image?: string | null;
  label: string;
  size?: "xs" | "sm" | "md" | "lg";
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<UserAvatarProps["size"]>, { box: string; icon: number; text: string }> = {
  xs: { box: "h-5 w-5", icon: 11, text: "text-[10px]" },
  sm: { box: "h-6 w-6", icon: 13, text: "text-[11px]" },
  md: { box: "h-9 w-9", icon: 17, text: "text-xs" },
  lg: { box: "h-12 w-12", icon: 22, text: "text-base" },
};

const PRESET_STYLES: Record<AvatarPresetId, { bg: string; Icon: typeof Compass }> = {
  compass: { bg: "from-sky-500 to-cyan-400 text-slate-950", Icon: Compass },
  rocket: { bg: "from-indigo-500 to-sky-400 text-white", Icon: Rocket },
  sparkles: { bg: "from-amber-400 to-orange-500 text-slate-950", Icon: Sparkles },
  terminal: { bg: "from-emerald-500 to-teal-400 text-slate-950", Icon: Terminal },
  layers: { bg: "from-violet-500 to-fuchsia-400 text-white", Icon: Layers },
  cpu: { bg: "from-cyan-500 to-blue-500 text-white", Icon: Cpu },
  shield: { bg: "from-rose-500 to-amber-400 text-white", Icon: Shield },
  globe: { bg: "from-teal-500 to-emerald-400 text-slate-950", Icon: Globe },
};

const INITIAL_PALETTES = [
  "bg-sky-500/20 text-sky-300 border-sky-400/35",
  "bg-emerald-500/20 text-emerald-300 border-emerald-400/35",
  "bg-amber-500/20 text-amber-300 border-amber-400/35",
  "bg-violet-500/20 text-violet-300 border-violet-400/35",
  "bg-cyan-500/20 text-cyan-300 border-cyan-400/35",
  "bg-rose-500/20 text-rose-300 border-rose-400/35",
] as const;

function hashIndex(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i += 1) {
    h = (h * 31 + text.charCodeAt(i)) >>> 0;
  }
  return h % INITIAL_PALETTES.length;
}

function isSafeHttpsUrl(value: string | null | undefined): value is string {
  if (!value) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

export function UserAvatar({ image, label, size = "sm", className = "" }: UserAvatarProps) {
  const dim = SIZE_CLASSES[size];
  const preset = parseAvatarPreset(image);

  if (preset) {
    const { bg, Icon } = PRESET_STYLES[preset];
    return (
      <span
        aria-hidden="true"
        className={`user-avatar inline-grid shrink-0 place-items-center rounded-full bg-gradient-to-br ${bg} ${dim.box} ${className}`}
      >
        <Icon size={dim.icon} strokeWidth={2.2} />
      </span>
    );
  }

  if (isSafeAvatarPngDataUrl(image)) {
    return (
      <img
        src={image}
        alt=""
        aria-hidden="true"
        className={`user-avatar inline-block shrink-0 rounded-full border border-slate-700/70 bg-[#07090e] object-cover [image-rendering:pixelated] ${dim.box} ${className}`}
      />
    );
  }

  if (isSafeHttpsUrl(image)) {
    return (
      <img
        src={image}
        alt=""
        aria-hidden="true"
        referrerPolicy="no-referrer"
        loading="lazy"
        className={`user-avatar inline-block shrink-0 rounded-full border border-slate-700/70 object-cover ${dim.box} ${className}`}
      />
    );
  }

  const clean = label.replace(/^@/, "").trim() || "M";
  const initial = clean.slice(0, 1).toUpperCase();
  const palette = INITIAL_PALETTES[hashIndex(clean.toLowerCase())];

  return (
    <span
      aria-hidden="true"
      className={`user-avatar inline-grid shrink-0 place-items-center rounded-full border font-bold ${palette} ${dim.box} ${dim.text} ${className}`}
    >
      {initial}
    </span>
  );
}
