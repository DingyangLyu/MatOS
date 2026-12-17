const PROJECT_INVITE_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

export type MatOSInviteKind = 'project' | 'asset';

export interface MatOSInviteInput {
  kind: MatOSInviteKind;
  token: string;
  path: string;
}

export function matOSInviteFromInput(value: string): MatOSInviteInput | null {
  const trimmed = value.trim();
  if (PROJECT_INVITE_TOKEN_RE.test(trimmed)) {
    return { kind: 'project', token: trimmed, path: `/invite/${trimmed}` };
  }

  try {
    const parsed = new URL(trimmed, 'https://matos.local');
    const match = parsed.pathname.match(
      /^\/(invite|asset-invite)\/([A-Za-z0-9_-]{16,128})(?:\/accept)?\/?$/,
    );
    if (!match) return null;
    const kind = match[1] === 'asset-invite' ? 'asset' : 'project';
    return {
      kind,
      token: match[2]!,
      path: `/${match[1]}/${match[2]}`,
    };
  } catch {
    return null;
  }
}

export function projectInviteTokenFromInput(value: string): string | null {
  const invite = matOSInviteFromInput(value);
  return invite?.kind === 'project' ? invite.token : null;
}

export function projectInvitePathFromInput(value: string): string | null {
  const token = projectInviteTokenFromInput(value);
  return token ? `/invite/${token}` : null;
}

export function canonicalProjectInviteUrl(
  value: string,
  browserOrigin: string,
): string {
  const path = projectInvitePathFromInput(value);
  if (!path) return value;
  return `${browserOrigin.replace(/\/$/, '')}${path}`;
}

export function canonicalMatOSInviteUrl(
  value: string,
  browserOrigin: string,
): string {
  const invite = matOSInviteFromInput(value);
  if (!invite) return value;
  return `${browserOrigin.replace(/\/$/, '')}${invite.path}`;
}
