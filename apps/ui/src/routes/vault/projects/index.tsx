import * as React from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight, FolderClosed, Plus } from "lucide-react";
import { environmentLabel, environmentTone } from "@/lib/envryn-data";
import { useCreateProject, useProjects, useProjectsLoaded } from "@/lib/use-vault";
import { PageHeader } from "@/components/envryn/PageHeader";
import { Button, EmptyState, Field, Input, Modal, StatusDot } from "@/components/envryn/ui";

export const Route = createFileRoute("/vault/projects/")({
  component: Projects,
});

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
      <Field label="Project name" error={error ?? undefined}>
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
  const create = () => setNewProjectOpen(true);
  const empty = loaded && projects.length === 0;

  return (
    <>
      <PageHeader
        title="Projects"
        count={projects.length || undefined}
        action={empty ? undefined : { label: "New project", icon: Plus, onClick: create }}
      />

      {empty && (
        <EmptyState
          title="No projects yet"
          body="A project groups the secrets of one app. Create one, or type a project name when you add a secret."
          action={
            <Button variant="primary" onClick={create}>
              <Plus />
              New project
            </Button>
          }
        />
      )}

      <ul className="phone:pb-24">
        {projects.map((project) => {
          const total = project.environments.reduce((sum, { count }) => sum + count, 0);
          return (
            <li key={project.id}>
              <Link
                to="/vault/projects/$projectId"
                params={{ projectId: project.id }}
                search={{ env: undefined }}
                className="flex min-h-12 items-center gap-3 border-b border-border/70 px-(--gutter) py-2 text-sm transition-colors hover:bg-surface focus-visible:-outline-offset-2 phone:min-h-(--row) phone:gap-4 phone:active:bg-surface-2"
              >
                <FolderClosed className="size-4 shrink-0 text-subtle-foreground phone:size-6" />
                <span className="flex min-w-0 flex-1 items-center gap-4 phone:flex-col phone:items-stretch phone:gap-0.5">
                  <span className="min-w-0 flex-1 truncate font-semibold phone:text-base">
                    {project.name}
                  </span>
                  <span className="flex flex-1 flex-wrap items-center gap-x-4 gap-y-0.5 text-muted-foreground phone:gap-x-3 phone:text-xs">
                    {total === 0
                      ? "No secrets yet"
                      : project.environments.map((environment) => (
                          <span
                            key={environment.name}
                            className="inline-flex items-center gap-2 whitespace-nowrap phone:gap-1.5"
                          >
                            <StatusDot tone={environmentTone(environment.name)} />
                            {environmentLabel(environment.name)} {environment.count}
                          </span>
                        ))}
                  </span>
                </span>
                <ChevronRight className="size-4 shrink-0 text-subtle-foreground phone:size-5" />
              </Link>
            </li>
          );
        })}
      </ul>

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
    </>
  );
}
