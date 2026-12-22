'use server';

import { revalidatePath } from 'next/cache';
import { AppError } from '@/lib/errors';
import { getSession } from '@/lib/session';
import { saveChecklist, saveWorkflow } from '@/lib/services/definitions';
import {
  addAsset, addLocation, addPerson, changeOwnPassword, changeRole, createProject, deleteAsset, deleteLocation, importPlaces,
  removePerson, resetPassword, updateAsset, updateLocation, updateProject, type ImportResult, type Kind,
} from '@/lib/services/project-setup';
import { setModelEnabled } from '@/lib/services/hazard-models';
import { setWatchAllowed } from '@/lib/services/watch-mode';
import type { Role } from '@/lib/workflow';


export type SaveResult = { ok: true; name: string; version: number } | { ok: false; problems: string[] };

async function run(projectId: string, fn: (ctx: NonNullable<Awaited<ReturnType<typeof getSession>>>) => Promise<{ name: string; version: number }>): Promise<SaveResult> {
  try {
    const ctx = await getSession();
    if (!ctx) return { ok: false, problems: ['Your session ended. Sign in again.'] };
    const out = await fn(ctx);
    revalidatePath(`/p/${projectId}/setup`, 'layout');
    return { ok: true, ...out };
  } catch (e) {
    if (e instanceof AppError) {
      const list = (e.details as { problems?: string[] } | undefined)?.problems;
      return { ok: false, problems: list?.length ? list : [e.message[0].toUpperCase() + e.message.slice(1) + '.'] };
    }
    console.error('save definition failed', e);
    return { ok: false, problems: ['Something went wrong. Try again.'] };
  }
}

export async function saveChecklistAction(projectId: string, definition: unknown, note: string) {
  return run(projectId, (ctx) => saveChecklist(ctx, { projectId, definition, note }));
}

export async function saveWorkflowAction(projectId: string, definition: string, note: string) {
  return run(projectId, (ctx) => saveWorkflow(ctx, { projectId, definition, note }));
}

// ---------------------------------------------------------------- project setup

export type ActionResult<T = object> = ({ ok: true } & T) | { ok: false; message: string };

async function act<T extends object>(path: string | null, fn: (ctx: NonNullable<Awaited<ReturnType<typeof getSession>>>) => Promise<T | void>): Promise<ActionResult<T>> {
  try {
    const ctx = await getSession();
    if (!ctx) return { ok: false, message: 'Your session ended. Sign in again.' };
    const out = (await fn(ctx)) ?? ({} as T);
    if (path) revalidatePath(path, 'layout');
    return { ok: true, ...out };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, message: e.message[0].toUpperCase() + e.message.slice(1) + (/[.?!]$/.test(e.message) ? '' : '.') };
    console.error('setup action failed', e);
    return { ok: false, message: 'Something went wrong. Try again.' };
  }
}

const base = (p: string) => `/p/${p}`;

export async function createProjectAction(input: { name: string; timeZone?: string; copyFrom?: string }) {
  return act<{ projectId: string }>('/', (ctx) => createProject(ctx, input));
}
export async function updateProjectAction(projectId: string, input: { name?: string; timeZone?: string | null; cameraEnabled?: boolean }) {
  return act(base(projectId), (ctx) => updateProject(ctx, { projectId, ...input }));
}
export async function addLocationAction(projectId: string, input: { parentId?: string | null; kind: Kind; name: string }) {
  return act<{ locationId: string }>(base(projectId), (ctx) => addLocation(ctx, { projectId, ...input }));
}
export async function updateLocationAction(projectId: string, input: { locationId: string; name?: string; kind?: Kind; parentId?: string | null }) {
  return act(base(projectId), (ctx) => updateLocation(ctx, { projectId, ...input }));
}
export async function deleteLocationAction(projectId: string, locationId: string) {
  return act(base(projectId), (ctx) => deleteLocation(ctx, { projectId, locationId }));
}
export async function addAssetAction(projectId: string, input: { locationId: string; tag: string; type: string; description?: string }) {
  return act<{ assetId: string }>(base(projectId), (ctx) => addAsset(ctx, { projectId, ...input }));
}
export async function updateAssetAction(projectId: string, input: { assetId: string; tag?: string; type?: string; description?: string | null; locationId?: string }) {
  return act(base(projectId), (ctx) => updateAsset(ctx, { projectId, ...input }));
}
export async function deleteAssetAction(projectId: string, assetId: string) {
  return act(base(projectId), (ctx) => deleteAsset(ctx, { projectId, assetId }));
}
export async function importPlacesAction(projectId: string, csv: string, dryRun: boolean) {
  return act<{ result: ImportResult }>(dryRun ? null : base(projectId), async (ctx) => ({ result: await importPlaces(ctx, { projectId, csv, dryRun }) }));
}
export async function addPersonAction(projectId: string, input: { name: string; email: string; role: Role }) {
  return act<{ tempPassword: string | null }>(base(projectId), async (ctx) => ({ tempPassword: (await addPerson(ctx, { projectId, ...input })).tempPassword }));
}
export async function changeRoleAction(projectId: string, userId: string, role: Role) {
  return act(base(projectId), (ctx) => changeRole(ctx, { projectId, userId, role }));
}
export async function removePersonAction(projectId: string, userId: string) {
  return act(base(projectId), (ctx) => removePerson(ctx, { projectId, userId }));
}
export async function resetPasswordAction(projectId: string, userId: string) {
  return act<{ tempPassword: string }>(null, (ctx) => resetPassword(ctx, { projectId, userId }));
}
export async function setModelEnabledAction(projectId: string, key: string, enabled: boolean) {
  return act(base(projectId), (ctx) => setModelEnabled(ctx, { projectId, key, enabled }));
}
export async function setWatchAllowedAction(projectId: string, allowed: boolean, beforeGate: boolean) {
  return act(base(projectId), (ctx) => setWatchAllowed(ctx, { projectId, allowed, beforeGate }));
}
export async function changeOwnPasswordAction(password: string) {
  return act(null, (ctx) => changeOwnPassword(ctx, { password }));
}
