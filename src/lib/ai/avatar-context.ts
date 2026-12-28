// The preview is editable independently of the profile and never saved as a draft.
export const AVATAR_CONTEXT_LIMIT = 460;

export function avatarProfilePreview(username: string, name: string, bio: string): string {
  return [username.trim() && "@" + username.trim(), name.trim(), bio.trim()]
    .filter(Boolean).join("\n").slice(0, AVATAR_CONTEXT_LIMIT);
}

export function parseAvatarContext(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > AVATAR_CONTEXT_LIMIT ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(raw)) return null;
  return raw.trim() || null;
}
