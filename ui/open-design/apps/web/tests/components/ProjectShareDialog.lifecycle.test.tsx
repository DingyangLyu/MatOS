// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DesignsTab } from '../../src/components/DesignsTab';
import { ProjectShareDialog } from '../../src/components/ProjectShareDialog';

vi.mock('../../src/matos-gateway', () => ({
  useMatOSGatewayInfo: () => ({ username: 'member', unavailableSharedProjects: ['missing'] }),
}));
vi.mock('../../src/providers/registry', () => ({
  fetchProjectPreviewFiles: vi.fn(async () => []),
  projectFileUrl: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('keeps expired and full links revocable and hides revoked links', async () => {
  const stale = { id: 'expired', maxUses: 3, usedCount: 1, active: false, expiresAt: new Date(0).toISOString() };
  const full = { id: 'full', maxUses: 2, usedCount: 2, active: false };
  const revoked = { ...full, id: 'revoked', label: 'Removed', revokedAt: new Date().toISOString() };
  const api = vi.fn()
    .mockResolvedValueOnce(Response.json({ invites: [stale, full, revoked] }))
    .mockResolvedValueOnce(Response.json({ invite: { ...stale, revokedAt: new Date().toISOString() } }));
  vi.stubGlobal('fetch', api);
  vi.stubGlobal('confirm', () => true);
  render(<ProjectShareDialog projectPath="/projects/one" projectName="One" onClose={vi.fn()} />);
  expect(await screen.findByText(/Expired · 1\/3/)).toBeTruthy();
  expect(screen.getByText(/Full · 2\/2/)).toBeTruthy();
  expect(screen.queryByText('Removed')).toBeNull();
  const buttons = screen.getAllByRole('button', { name: 'Revoke' });
  expect(buttons).toHaveLength(2);
  fireEvent.click(buttons[0]!);
  await waitFor(() => expect(screen.queryByText(/Expired ·/)).toBeNull());
  expect(api).toHaveBeenLastCalledWith('/api/projects/invites/expired/revoke', { method: 'POST' });
  expect(screen.getByText(/Full · 2\/2/)).toBeTruthy();
});

it('warns about missing shares and asks members to leave instead of deleting the owner’s files', async () => {
  const onDelete = vi.fn().mockResolvedValue(true);
  render(<DesignsTab projects={[{
    id: 'shared-id', name: 'Shared', skillId: null, createdAt: 1, updatedAt: 2,
    metadata: { kind: 'prototype', projectLocationId: 'shared-workspaces' },
  }]} skills={[]} onOpen={vi.fn()} onDelete={onDelete} isActive={false} />);
  fireEvent.click(screen.getByTestId('designs-filter-shared'));
  expect(screen.getByText(/Some shared projects are unavailable/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Leave project' }));
  const dialog = screen.getByRole('alertdialog');
  expect(dialog.textContent).toContain('Other members keep access');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Leave project' }));
  await waitFor(() => expect(onDelete).toHaveBeenCalledWith('shared-id'));
});
