/**
 * Live vault data.
 *
 * One query key for the record list; everything else (projects, environment
 * counts, category membership) is derived from it. Deriving rather than
 * fetching separately means the sidebar counts cannot disagree with the list
 * they describe.
 *
 * Nothing that carries secret material goes through React Query. Its mutation
 * cache keeps the arguments and result of every call, so creating, updating or
 * revealing a secret that way would leave the plaintext in memory long after
 * the form that sent it had closed.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";

import { environmentOrder, type Environment, type Project, type Secret } from "./envryn-data";
import * as ipc from "./ipc";
import {
  tauriVaultRepository,
  type CreateSecretInput,
  type UpdateSecretInput,
} from "./vault-repository";

const SECRETS_KEY = ["secrets"] as const;
const DEVICES_KEY = ["devices"] as const;
const PROJECTS_KEY = ["projects"] as const;
const SETTINGS_KEY = ["settings"] as const;
const CONFLICTS_KEY = ["conflicts"] as const;
const STATUS_KEY = ["vault-status"] as const;

const NO_SECRETS: Secret[] = [];

export function useSecrets() {
  return useQuery({
    queryKey: SECRETS_KEY,
    queryFn: () => tauriVaultRepository.listSecrets(),
  });
}

/**
 * The record list, or an empty array while there is none. For rendering only:
 * the vault layout shows loading and failure, so pages inside it can treat
 * this as the real list.
 */
export function useSecretList(): Secret[] {
  const { data } = useSecrets();
  return data ?? NO_SECRETS;
}

export function useVaultStatus() {
  return useQuery({ queryKey: STATUS_KEY, queryFn: () => ipc.vaultStatus() });
}

/** Edits set aside because two devices changed the same secret. */
export function useConflicts() {
  return useQuery({ queryKey: CONFLICTS_KEY, queryFn: () => ipc.conflictListAll() });
}

export function useSettings() {
  return useQuery({ queryKey: SETTINGS_KEY, queryFn: () => ipc.settingsGet() });
}

/** Change settings at once on screen, and put them back if saving fails. */
export function useUpdateSettings() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (settings: ipc.AppSettings) => ipc.settingsSet(settings),
    onMutate: (settings) => {
      const previous = client.getQueryData<ipc.AppSettings>(SETTINGS_KEY);
      client.setQueryData(SETTINGS_KEY, settings);
      return { previous };
    },
    onSuccess: (saved) => client.setQueryData(SETTINGS_KEY, saved),
    onError: (_error, _settings, context) => client.setQueryData(SETTINGS_KEY, context?.previous),
  });
}

export function useDevices() {
  return useQuery({
    queryKey: DEVICES_KEY,
    queryFn: () => tauriVaultRepository.listDevices(),
  });
}

export function useRenameDevice() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ deviceId, name }: { deviceId: string; name: string }) =>
      tauriVaultRepository.renameDevice(deviceId, name),
    onSuccess: () => client.invalidateQueries({ queryKey: DEVICES_KEY }),
  });
}

export function useRevokeDevice() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (deviceId: string) => tauriVaultRepository.revokeDevice(deviceId),
    onSuccess: () => client.invalidateQueries({ queryKey: DEVICES_KEY }),
  });
}

function useProjectQuery() {
  return useQuery({
    queryKey: PROJECTS_KEY,
    queryFn: () => tauriVaultRepository.listProjects(),
  });
}

/** Whether the project list has been read, so a missing project really is missing. */
export function useProjectsLoaded(): boolean {
  return !useProjectQuery().isPending;
}

/**
 * Merge stored projects with names that appear only on secrets.
 *
 * The merge keeps vaults created by older releases compatible while allowing
 * a new empty project to exist before its first secret is added. A name found
 * only on secrets is its own route ID, behind a prefix no stored ID starts
 * with. Reducing it to letters and digits would give "a-b" and "a b" the same
 * page, and a name in another script no page at all.
 */
export function mergeProjects(stored: Project[], secrets: Secret[]): Project[] {
  const byName = new Map<
    string,
    { id: string; name: string; environments: Map<Environment, number> }
  >();
  for (const { id, name } of stored) {
    byName.set(name.toLowerCase(), { id, name, environments: new Map() });
  }
  for (const { project, environment } of secrets) {
    if (!project.trim() || project === "Unassigned") continue;
    const key = project.toLowerCase();
    let entry = byName.get(key);
    if (!entry) {
      entry = { id: `~${key}`, name: project, environments: new Map() };
      byName.set(key, entry);
    }
    entry.environments.set(environment, (entry.environments.get(environment) ?? 0) + 1);
  }
  return [...byName.values()]
    .map(({ id, name, environments }) => ({
      id,
      name,
      environments: environmentOrder
        .filter((env) => environments.has(env))
        .map((env) => ({ name: env, count: environments.get(env) ?? 0 })),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function useProjects(): Project[] {
  const secrets = useSecretList();
  const { data: stored } = useProjectQuery();
  return React.useMemo(() => mergeProjects(stored ?? [], secrets), [stored, secrets]);
}

export function useCreateProject() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => tauriVaultRepository.createProject(name),
    onSuccess: () => client.invalidateQueries({ queryKey: PROJECTS_KEY }),
  });
}

function useRefreshRecords() {
  const client = useQueryClient();
  return React.useCallback(
    () =>
      Promise.all([
        client.invalidateQueries({ queryKey: SECRETS_KEY }),
        client.invalidateQueries({ queryKey: PROJECTS_KEY }),
      ]),
    [client],
  );
}

/** Rename a project. Its secrets move with it, in one step in the Rust core. */
export function useRenameProject() {
  const refresh = useRefreshRecords();
  return useMutation({
    mutationFn: ({ name, newName }: { name: string; newName: string }) =>
      tauriVaultRepository.renameProject(name, newName),
    onSuccess: refresh,
  });
}

/** Delete a project and its secrets, then refresh both lists. */
export function useDeleteProject() {
  const refresh = useRefreshRecords();
  return useMutation({
    mutationFn: (name: string) => tauriVaultRepository.deleteProject(name),
    onSuccess: refresh,
  });
}

export function useDeleteSecret() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => tauriVaultRepository.deleteSecret(id),
    onSuccess: () => client.invalidateQueries({ queryKey: SECRETS_KEY }),
  });
}

/** Save secrets. Plain functions on purpose; see the note at the top of this file. */
export function useSaveSecret() {
  const client = useQueryClient();
  return React.useMemo(() => {
    const refresh = () => client.invalidateQueries({ queryKey: SECRETS_KEY });
    return {
      async create(input: CreateSecretInput) {
        await tauriVaultRepository.createSecret(input);
        await refresh();
      },
      async update(id: string, input: UpdateSecretInput) {
        await tauriVaultRepository.updateSecret(id, input);
        await refresh();
      },
      /**
       * Create several, reporting each outcome, and refresh the list once at
       * the end rather than after every one.
       */
      async createMany(inputs: CreateSecretInput[]): Promise<(string | null)[]> {
        const errors: (string | null)[] = [];
        for (const input of inputs) {
          try {
            await tauriVaultRepository.createSecret(input);
            errors.push(null);
          } catch (cause) {
            errors.push(cause instanceof ipc.IpcError ? cause.message : "Could not be saved.");
          }
        }
        await refresh();
        return errors;
      },
    };
  }, [client]);
}

/** Drop everything read from the vault. Called on lock so nothing survives in the cache. */
export function useClearVaultCache() {
  const client = useQueryClient();
  return React.useCallback(() => client.clear(), [client]);
}

/**
 * Refetch rather than clear, for when the vault changed underneath the UI: a
 * sync wrote to it, or a restore replaced it with a different set of records.
 */
export function useRefreshVaultCache() {
  const client = useQueryClient();
  return React.useCallback(() => client.invalidateQueries(), [client]);
}
