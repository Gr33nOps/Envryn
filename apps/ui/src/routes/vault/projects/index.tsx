import * as React from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight, FolderClosed, Plus } from "lucide-react";
import { environmentLabel } from "@/lib/envryn-data";
import { useCreateProject, useProjects, useProjectsLoaded } from "@/lib/use-vault";
import { Button, EmptyState, Field, Input, Modal } from "@/components/envryn/ui";

export const Route = createFileRoute("/vault/projects/")({
  component: Projects,
});

function environmentDotClass(name: string): string {
  if (name === "Production") return "environment-dot environment-dot--production";
  if (name === "Staging") return "environment-dot environment-dot--staging";
  return "environment-dot";
}

/**
 * Projects are first-class encrypted vault metadata, so an empty project is
 * created immediately and can be opened before it contains any secrets.
 */
function NewProjectModal({
  open,
  onOpenChange,
  onCreated,
}: Readonly<{
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onCreated: (projectId: string) => void;
}>) {
  const [name, setName] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const createProject = useCreateProject();

  React.useEffect(() => {
    if (open) {
      setName("");
      setError(null);
    }
  }, [open]);

  async function submit() {
    const trimmed = name.trim();
    if (!trimmed || createProject.isPending) return;
    setError(null);
    try {
      const project = await createProject.mutateAsync(trimmed);
      onOpenChange(false);
      onCreated(project.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create this project.");
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      onSubmit={() => void submit()}
      title="New project"
      description="Give it a name, then add its first secret."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={!name.trim()}
            loading={createProject.isPending}
          >
            Create project
          </Button>
        </>
      }
    >
      <Field
        label="Project name"
        hint="You can add secrets after the project opens."
        error={error ?? undefined}
      >
        <Input
          autoFocus
          invalid={Boolean(error)}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
          placeholder="e.g. Rescripto"
        />
      </Field>
    </Modal>
  );
}

function Projects() {
  const projects = useProjects();
  const loaded = useProjectsLoaded();
  const navigate = useNavigate();
  const [newProjectOpen, setNewProjectOpen] = React.useState(false);
  return (
    <div className="min-h-full bg-background">
      <div className="content-wrap content-wrap--narrow">
        <header className="page-hero">
          <div>
            <p className="breadcrumb">
              Vault <span>/</span> Projects
            </p>
            <h1 className="mt-3 text-[22px] font-semibold tracking-[-0.035em]">Projects</h1>
            <p className="mt-1.5 text-[12.5px] text-muted-foreground">
              Keep credentials together by app and environment.
            </p>
          </div>
          <Button variant="primary" size="lg" onClick={() => setNewProjectOpen(true)}>
            <Plus />
            New project
          </Button>
        </header>

        <NewProjectModal
          open={newProjectOpen}
          onOpenChange={setNewProjectOpen}
          onCreated={(projectId) =>
            void navigate({
              to: "/vault/projects/$projectId",
              params: { projectId },
              search: { env: undefined },
            })
          }
        />

        <div className="mb-3 flex items-center justify-between border-y border-border/70 py-2.5 text-[11.5px] text-muted-foreground">
          <span>
            {projects.length} project{projects.length === 1 ? "" : "s"}
          </span>
          {projects.length > 0 && <span>Choose a project to see its secrets</span>}
        </div>

        {loaded && projects.length === 0 && (
          <EmptyState
            title="No projects yet"
            body="A project groups the secrets of one app. Create one, or type a project name when you add a secret."
            action={
              <Button variant="primary" onClick={() => setNewProjectOpen(true)}>
                <Plus />
                Create your first project
              </Button>
            }
          />
        )}

        <div
          hidden={projects.length === 0}
          className="project-list divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface"
        >
          {projects.map((project) => {
            const total = project.environments.reduce(
              (sum, environment) => sum + environment.count,
              0,
            );
            return (
              <Link
                key={project.id}
                to="/vault/projects/$projectId"
                params={{ projectId: project.id }}
                search={{ env: undefined }}
                className="project-row group flex items-center gap-4 px-4 py-4 transition-colors hover:bg-surface-2"
              >
                <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-surface-2 text-muted-foreground">
                  <FolderClosed className="size-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-foreground">
                    {project.name}
                  </span>
                  <span className="mt-2 flex flex-wrap gap-1.5">
                    {project.environments.map((environment) => (
                      <span key={environment.name} className="environment-chip">
                        <span className={environmentDotClass(environment.name)} />
                        {environmentLabel(environment.name)}{" "}
                        <span className="text-subtle-foreground">{environment.count}</span>
                      </span>
                    ))}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-2 text-right">
                  <span>
                    <span className="block font-mono text-[13px] text-foreground">{total}</span>
                    <span className="block text-[11px] text-subtle-foreground">
                      {total === 1 ? "secret" : "secrets"}
                    </span>
                  </span>
                  <ChevronRight className="size-4 text-subtle-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
                </span>
              </Link>
            );
          })}
        </div>
      </div>
    </div>
  );
}
