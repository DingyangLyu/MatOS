// MatOS account context is supplied by the gateway on workspace subdomains only.
import { useEffect, useState } from 'react';

export interface MatOSGatewayInfo {
  username: string;
  scopeRef: string;
  isAdmin: boolean;
  unavailableSharedProjects?: string[];
}

let cached: MatOSGatewayInfo | null | undefined;
let inflight: Promise<MatOSGatewayInfo | null> | undefined;

async function probeMatOSGateway(): Promise<MatOSGatewayInfo | null> {
  if (typeof window === 'undefined' || !/^w-[0-9a-f]{32}\./.test(window.location.hostname)) return null;
  try {
    const resp = await fetch('/api/me', { headers: { accept: 'application/json' } });
    if (!resp.ok) return null;
    const body = (await resp.json()) as { username?: unknown; scopeRef?: unknown; isAdmin?: unknown; unavailableSharedProjects?: unknown };
    if (typeof body.username !== 'string' || typeof body.scopeRef !== 'string') return null;
    return {
      username: body.username,
      scopeRef: body.scopeRef,
      isAdmin: body.isAdmin === true,
      unavailableSharedProjects: Array.isArray(body.unavailableSharedProjects)
        ? body.unavailableSharedProjects.filter((id): id is string => typeof id === 'string')
        : [],
    };
  } catch {
    return null;
  }
}

export function fetchMatOSGatewayInfo(): Promise<MatOSGatewayInfo | null> {
  if (cached !== undefined) return Promise.resolve(cached);
  inflight ??= probeMatOSGateway().then((info) => {
    cached = info;
    inflight = undefined;
    return info;
  });
  return inflight;
}

/** Null while probing or when not behind the MatOS gateway. */
export function useMatOSGatewayInfo(): MatOSGatewayInfo | null {
  const [info, setInfo] = useState<MatOSGatewayInfo | null>(cached ?? null);
  useEffect(() => {
    let alive = true;
    void fetchMatOSGatewayInfo().then((next) => {
      if (alive) setInfo(next);
    });
    return () => {
      alive = false;
    };
  }, []);
  return info;
}
