import * as React from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Plus, ChevronLeft, Pencil, Check, Trash2, Upload, X as XIcon } from "lucide-react";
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
import { SecretList } from "@/components/envryn/SecretList";
import { useVaultUI } from "@/components/envryn/vault-context";
import { buttonVariants } from "@/components/envryn/button-styles";
import {
  Button,
  ConfirmDialog,
  EmptyState,
  IconButton,
  Input,
  PageHeader,
  SearchField,
  Select,
  Tabs,
} from "@/components/envryn/ui";

function NotFound() {
  return (
    <div className="px-5 py-10">
      <EmptyState
        title="That project no longer exists"
        body="It may have been renamed or deleted, here or on another device."
        action={
          <Link to="/vault/projects" className={buttonVariants({ variant: "primary" })}>
            Back to projects
          </Link>
        }
      />
    </div>
  );
}

export const Route = createFileRoute("/vault/projects/$projectId")({
  validateSearch: (s: Record<string, unknown>) => ({
    env: environmentOrder.find((env) => env === s["env"]),
  }),
  component: ProjectDetails,
});

/** Renaming moves the project's secrets with it, all or nothing, in the Rust core. */
function ProjectTitle({ project }: Readonly<{ project: Project }>) {
  const renameProject = useRenameProject();
  const navigate = useNavigate();
  const [renaming, setRenaming] = React.useState(false);
  const [name, setName] = React.useState(project.name);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (!renaming) setName(project.name);
  }, [project.name, renaming]);

  function cancel() {
    setRenaming(false);
    setName(project.name);
  }

  async function save() {
    const trimmed = name.trim();
    if (!trimmed || trimmed === project.name) {
      cancel();
      return;
    }
    setSaving(true);
    try {
      const renamed = await renameProject.mutateAsync({ name: project.name, newName: trimmed });
      setRenaming(false);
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
    } finally {
      setSaving(false);
    }
  }

  if (renaming) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <Input
          autoFocus
          aria-label="Project name"
          value={name}
          disabled={saving}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void save();
            if (event.key === "Escape") cancel();
          }}
          className="h-7 w-[220px] text-[13px]"
        />
        <IconButton label="Save name" disabled={saving} onClick={() => void save()}>
          <Check />
        </IconButton>
        <IconButton label="Cancel rename" disabled={saving} onClick={cancel}>
          <XIcon />
        </IconButton>
      </span>
    );
  }

  return (
    <span className="group inline-flex items-center gap-1.5">
      {project.name}
      <IconButton
        label="Rename project"
        // Hover-revealed on desktop; always visible on touch screens, which
        // have no hover, and when reached by keyboard.
        className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
        onClick={() => setRenaming(true)}
      >
        <Pencil />
      </IconButton>
    </span>
  );
}

/** Project and environment are the page itself, so the rows need not repeat them. */
const COLUMNS: ("type" | "updated")[] = ["type", "updated"];

function emptyTitle(query: string, environment: string, projectSecretCount: number): string {
  if (query) return `No results for "${query}"`;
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

  return (
    <>
      <PageHeader
        title={<ProjectTitle project={project} />}
        back={
          <Link
            to="/vault/projects"
            className="mb-1 inline-flex items-center gap-1 text-[11.5px] text-muted-foreground hover:text-foreground"
          >
            <ChevronLeft className="size-3" />
            Projects
          </Link>
        }
        actions={
          <div className="project-actions flex items-center gap-2">
            <Button
              variant="secondary"
              aria-label="Delete project"
              title="Delete project"
              className="project-delete"
              onClick={() => setConfirmingDelete(true)}
            >
              <Trash2 />
            </Button>
            <Button
              variant="secondary"
              onClick={() =>
                openImport({
                  project: project.name,
                  environment: currentEnvironment,
                })
              }
            >
              <Upload />
              Import .env
            </Button>
            <Button
              variant="primary"
              onClick={() => openAdd({ project: project.name, environment: currentEnvironment })}
            >
              <Plus />
              Add secret
            </Button>
          </div>
        }
      />

      <div className="space-y-3 px-5 pb-5">
        {project.environments.length > 0 && (
          <Tabs
            variant="segmented"
            items={project.environments.map((e) => ({
              value: e.name,
              label: environmentLabel(e.name),
              count: e.count,
            }))}
            value={currentEnvironment}
            onChange={(value) => setActive(value as Environment)}
          />
        )}

        <div className="flex items-center gap-2">
          <SearchField
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={
              currentEnvironment === "—"
                ? "Search secrets..."
                : `Search ${currentEnvironment.toLowerCase()} secrets...`
            }
            className="max-w-[260px]"
          />
          <Select
            aria-label="Sort secrets"
            value={sort}
            onChange={(e) => setSort(e.target.value)}
            className="w-[130px]"
          >
            <option value="name">Sort by name</option>
            <option value="type">Sort by type</option>
          </Select>
        </div>

        {items.length === 0 ? (
          <EmptyState
            title={emptyTitle(q, environmentLabel(currentEnvironment), projectSecretCount)}
            body={
              q
                ? "Try another name, or look in another environment."
                : projectSecretCount === 0
                  ? "Add a secret, or import a .env file."
                  : "Add a secret to this environment."
            }
            action={
              q ? undefined : (
                <div className="flex items-center justify-center gap-2">
                  <Button
                    variant="primary"
                    onClick={() =>
                      openAdd({
                        project: project.name,
                        environment: currentEnvironment,
                      })
                    }
                  >
                    <Plus />
                    Add secret
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() =>
                      openImport({
                        project: project.name,
                        environment: currentEnvironment,
                      })
                    }
                  >
                    <Upload />
                    Import .env
                  </Button>
                </div>
              )
            }
          />
        ) : (
          <SecretList items={items} columns={COLUMNS} />
        )}
      </div>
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
    </>
  );
}
