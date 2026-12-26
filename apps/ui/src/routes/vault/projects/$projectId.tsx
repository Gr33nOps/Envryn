import * as React from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Check, EllipsisVertical, FileInput, Plus, X as XIcon } from "lucide-react";
import { toast } from "sonner";
import {
  environmentLabel,
  environmentOrder,
  type Environment,
  type Project,
} from "@/lib/envryn-data";
import * as ipc from "@/lib/ipc";
import {
  useDeleteProject,
  useProjects,
  useProjectsLoaded,
  useRenameProject,
  useSecretList,
} from "@/lib/use-vault";
import { ContextMenu } from "@/components/envryn/ContextMenu";
import { HeaderAction, PageHeader } from "@/components/envryn/PageHeader";
import { SecretList } from "@/components/envryn/SecretList";
import { useVaultUI } from "@/components/envryn/vault-context";
import { buttonVariants } from "@/components/envryn/button-styles";
import {
  Button,
  Chips,
  ConfirmDialog,
  EmptyState,
  IconButton,
  Input,
  SearchField,
  Select,
} from "@/components/envryn/ui";

function NotFound() {
  return (
    <EmptyState
      title="That project no longer exists"
      body="It may have been renamed or deleted, here or on another device."
      action={
        <Link to="/vault/projects" className={buttonVariants({ variant: "primary" })}>
          Back to projects
        </Link>
      }
    />
  );
}

export const Route = createFileRoute("/vault/projects/$projectId")({
  validateSearch: (s: Record<string, unknown>) => ({
    env: environmentOrder.find((env) => env === s["env"]),
  }),
  component: ProjectDetails,
});

/** Renaming moves the project's secrets with it, all or nothing, in the Rust core. */
function RenameProject({ project, onDone }: Readonly<{ project: Project; onDone: () => void }>) {
  const renameProject = useRenameProject();
  const navigate = useNavigate();
  const [name, setName] = React.useState(project.name);
  const [saving, setSaving] = React.useState(false);

  async function save() {
    const trimmed = name.trim();
    if (!trimmed || trimmed === project.name) {
      onDone();
      return;
    }
    setSaving(true);
    try {
      const renamed = await renameProject.mutateAsync({ name: project.name, newName: trimmed });
      onDone();
      toast(`Renamed to "${trimmed}"`);
      if (renamed.id !== project.id) {
        // It was known only from its secrets until now, and has just been
        // given an ID of its own.
        void navigate({
          to: "/vault/projects/$projectId",
          params: { projectId: renamed.id },
          search: { env: undefined },
          replace: true,
        });
      }
    } catch (err) {
      toast(
        err instanceof ipc.IpcError
          ? err.message
          : "This project could not be renamed. Nothing was changed.",
      );
      setSaving(false);
    }
  }

  return (
    <span className="flex items-center gap-1 font-normal">
      <Input
        autoFocus
        aria-label="Project name"
        value={name}
        disabled={saving}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") void save();
          if (event.key === "Escape") onDone();
        }}
        className="w-[260px] min-w-0 shrink"
      />
      <IconButton label="Save name" disabled={saving} onClick={() => void save()}>
        <Check />
      </IconButton>
      <IconButton label="Cancel rename" disabled={saving} onClick={onDone}>
        <XIcon />
      </IconButton>
    </span>
  );
}

function emptyTitle(query: string, environment: string, projectSecretCount: number): string {
  if (query) return `No results for “${query}”`;
  if (projectSecretCount === 0) return "No secrets yet";
  return `No secrets in ${environment}`;
}

function deleteProjectBody(count: number): string {
  const what =
    count === 0
      ? "This removes the empty project."
      : `This removes the project and its ${count} secret${count === 1 ? "" : "s"}.`;
  return `${what} Paired devices remove them too when they next sync. This can't be undone.`;
}

function ProjectDetails() {
  const secrets = useSecretList();
  const projects = useProjects();
  const projectsLoaded = useProjectsLoaded();
  const { projectId } = Route.useParams();
  const { env } = Route.useSearch();
  const { openAdd, openImport } = useVaultUI();
  const navigate = useNavigate();
  const deleteProject = useDeleteProject();
  const [confirmingDelete, setConfirmingDelete] = React.useState(false);
  const [q, setQ] = React.useState("");
  const [sort, setSort] = React.useState("name");
  const [renaming, setRenaming] = React.useState(false);
  const [menu, setMenu] = React.useState<{ x: number; y: number } | null>(null);

  const closeMenu = React.useCallback(() => setMenu(null), []);

  // Projects include encrypted project metadata and legacy names inferred
  // from records, both of which are loaded through vault queries.
  const project = projects.find((p) => p.id === projectId);
  const [active, setActive] = React.useState<Environment | null>(env ?? null);

  const currentEnvironment: Environment =
    // The chosen one may be gone, if its last secret was moved or deleted.
    project?.environments.find((e) => e.name === active)?.name ??
    project?.environments[0]?.name ??
    "—";
  const projectName = project?.name.toLowerCase();
  const items = secrets
    .filter(
      (s) =>
        s.project.toLowerCase() === projectName &&
        s.environment === currentEnvironment &&
        s.name.toLowerCase().includes(q.trim().toLowerCase()),
    )
    .sort((a, b) =>
      sort === "name" ? a.name.localeCompare(b.name) : a.type.localeCompare(b.type),
    );

  if (!project) return projectsLoaded ? <NotFound /> : null;

  const projectSecretCount = project.environments.reduce((sum, e) => sum + e.count, 0);

  const place = { project: project.name, environment: currentEnvironment };
  const add = () => openAdd(place);
  const importFile = () => openImport(place);

  return (
    <div className="[--list-top:calc(var(--header)+var(--toolbar))]">
      <PageHeader
        title={
          renaming ? (
            <RenameProject project={project} onDone={() => setRenaming(false)} />
          ) : (
            project.name
          )
        }
        back={{ to: "/vault/projects", label: "Back to projects" }}
        action={items.length > 0 ? { label: "Add secret", icon: Plus, onClick: add } : undefined}
      >
        {!renaming && (
          <>
            {items.length > 0 && (
              <HeaderAction label="Import .env" icon={FileInput} onClick={importFile} />
            )}
            <IconButton
              label="Project options"
              aria-haspopup="menu"
              className="size-(--control) phone:[&_svg]:size-6"
              onClick={(event) => {
                const box = event.currentTarget.getBoundingClientRect();
                setMenu({ x: box.left, y: box.bottom + 4 });
              }}
            >
              <EllipsisVertical />
            </IconButton>
          </>
        )}
      </PageHeader>

      {projectSecretCount > 0 && (
        <div className="@container sticky top-(--header) z-10 bg-background px-(--gutter) phone:@container-normal phone:static">
          <div className="flex h-(--toolbar) items-start gap-2 @max-[600px]:h-auto @max-[600px]:flex-wrap @max-[600px]:pb-3 phone:h-auto phone:flex-col phone:items-stretch phone:gap-0 phone:py-1">
            <Chips
              label="Environment"
              items={project.environments.map((e) => ({
                value: e.name,
                label: environmentLabel(e.name),
                count: e.count,
              }))}
              value={currentEnvironment}
              onChange={(value) => setActive(value as Environment)}
              className="h-(--control) @max-[600px]:basis-full phone:-mx-(--gutter) phone:px-(--gutter)"
            />
            <SearchField
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Filter by name"
              className="ml-auto w-[200px] min-w-0 @max-[600px]:flex-1 phone:hidden"
            />
            <Select
              quiet
              aria-label="Sort secrets"
              value={sort}
              onChange={(e) => setSort(e.target.value)}
              className="w-[112px] phone:-ml-2 phone:self-start"
            >
              <option value="name">By name</option>
              <option value="type">By type</option>
            </Select>
          </div>
        </div>
      )}

      {items.length === 0 ? (
        <EmptyState
          title={emptyTitle(q, environmentLabel(currentEnvironment), projectSecretCount)}
          body={
            q
              ? "Try another name, or look in another environment."
              : "Add one here, or import a .env file."
          }
          action={
            q ? (
              <Button onClick={() => setQ("")}>Clear search</Button>
            ) : (
              <>
                <Button variant="primary" onClick={add}>
                  <Plus />
                  Add secret
                </Button>
                <Button onClick={importFile}>
                  <FileInput />
                  Import .env
                </Button>
              </>
            )
          }
        />
      ) : (
        <SecretList items={items} layout="project" />
      )}

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label="Project options"
          onClose={closeMenu}
          items={[
            { label: "Rename project", onSelect: () => setRenaming(true) },
            {
              label: "Delete project",
              danger: true,
              onSelect: () => setConfirmingDelete(true),
            },
          ]}
        />
      )}
      <ConfirmDialog
        open={confirmingDelete}
        onOpenChange={setConfirmingDelete}
        title={`Delete ${project.name}?`}
        body={deleteProjectBody(projectSecretCount)}
        confirmLabel="Delete project"
        onConfirm={() => {
          void (async () => {
            try {
              const removed = await deleteProject.mutateAsync(project.name);
              toast(
                `Deleted ${project.name}`,
                removed
                  ? { description: `${removed} secret${removed === 1 ? "" : "s"} removed.` }
                  : {},
              );
              void navigate({ to: "/vault/projects" });
            } catch (err) {
              toast(
                err instanceof ipc.IpcError ? err.message : "This project could not be deleted.",
              );
            }
          })();
        }}
      />
    </div>
  );
}
