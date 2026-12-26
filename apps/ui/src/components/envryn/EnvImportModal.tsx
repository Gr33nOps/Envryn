import { cn } from "@/lib/utils";
import * as React from "react";
import { Eye, EyeOff, FileUp } from "lucide-react";
import { toast } from "sonner";
import {
  Button,
  Field,
  IconButton,
  Input,
  Modal,
  Select,
  Textarea,
  TextButton,
} from "@/components/envryn/ui";
import {
  environmentLabel,
  environmentOrder,
  secretTypes,
  type Environment,
  type SecretType,
} from "@/lib/envryn-data";
import { parseEnvFile } from "@/lib/env-file";
import { expectFilePicker, isAndroidClient } from "@/lib/platform";
import type { ImportPreset } from "@/components/envryn/vault-context";
import { useProjects, useSaveSecret } from "@/lib/use-vault";
import { dateInputToMs, KIND_TO_TYPE } from "@/lib/vault-repository";
import * as ipc from "@/lib/ipc";

interface ParsedEntry {
  key: string;
  value: string;
  type: SecretType;
  include: boolean;
  revealed: boolean;
  /** Something the user should know about this line, such as why it failed. */
  problem?: string;
}

/**
 * Rule-based type detection for every parsed entry: the value's prefix or
 * shape first, then the variable name (so `IGDB_CLIENT_SECRET` is recognised
 * even when its value is opaque). Unrecognised entries keep the default
 * "Environment" type for the user to review.
 */
async function detectTypes(draft: ParsedEntry[]): Promise<void> {
  await Promise.all(
    draft.map(async (entry) => {
      const found = await ipc.classifyValue(entry.value, entry.key).catch(() => null);
      if (found) entry.type = KIND_TO_TYPE[found.kind];
    }),
  );
}

function envImportDescription(stage: "paste" | "review", entryCount: number): string {
  if (stage === "paste") {
    // A phone has nothing to drag a file from.
    return isAndroidClient()
      ? "Choose a file, or paste its contents."
      : "Choose a file, drop one here, or paste its contents.";
  }
  return `Review ${entryCount} variable${entryCount === 1 ? "" : "s"} before saving.`;
}

export function EnvImportModal({
  open,
  onOpenChange,
  preset,
}: Readonly<{
  open: boolean;
  onOpenChange: (v: boolean) => void;
  preset?: ImportPreset | undefined;
}>) {
  const projects = useProjects();
  const saveSecret = useSaveSecret();
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const [stage, setStage] = React.useState<"paste" | "review">("paste");
  const [text, setText] = React.useState("");
  const [project, setProject] = React.useState("");
  const [environment, setEnvironment] = React.useState<Environment>("Development");
  const [expiresDate, setExpiresDate] = React.useState("");
  const [entries, setEntries] = React.useState<ParsedEntry[]>([]);
  const [skipped, setSkipped] = React.useState<number[]>([]);
  const [projectError, setProjectError] = React.useState<string | undefined>();
  const [classifying, setClassifying] = React.useState(false);
  const [importing, setImporting] = React.useState(false);
  const [dragOver, setDragOver] = React.useState(false);

  React.useEffect(() => {
    // On close as well as on open, so no value stays in memory behind it.
    setStage("paste");
    setText("");
    setEntries([]);
    setSkipped([]);
    if (!open) return;
    setProjectError(undefined);
    setProject(preset?.project ?? "");
    setEnvironment(preset?.environment ?? "Development");
    setExpiresDate("");
    setImporting(false);
    setDragOver(false);
  }, [open, preset]);

  /**
   * Load one or more dropped/picked files into the textarea. `.env` files are
   * plain text and small, so reading them in the webview with `File.text()`
   * needs no Rust plugin -- and nothing leaves the device. Several files are
   * concatenated so a folder of `.env` / `.env.local` can go in at once.
   */
  async function loadFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    try {
      const contents = await Promise.all(Array.from(files, (file) => file.text()));
      setText((current) => [current.trim(), ...contents].filter(Boolean).join("\n"));
      toast(
        files.length === 1
          ? `Loaded ${files[0]?.name ?? "file"}.`
          : `Loaded ${files.length} files.`,
      );
    } catch {
      toast("That file could not be read.");
    }
  }

  /** Parse the pasted/dropped text, detect each entry's type, then review. */
  async function parseAndClassify() {
    const parsed = parseEnvFile(text);
    if (parsed.entries.length === 0) {
      toast("No KEY=VALUE lines were found in that text.");
      return;
    }
    if (!project.trim()) {
      setProjectError("Name a project for these secrets.");
      return;
    }

    // When a name is set twice, programs use the last one.
    const lastIndex = new Map(parsed.entries.map(({ key }, index) => [key, index]));
    const draft: ParsedEntry[] = parsed.entries.map(({ key, value }, index) => {
      const repeated = lastIndex.get(key) !== index;
      return {
        key,
        value,
        type: "Environment",
        include: !repeated,
        revealed: false,
        ...(repeated ? { problem: "Set again further down" } : {}),
      };
    });

    setClassifying(true);
    try {
      await detectTypes(draft);
    } finally {
      setClassifying(false);
    }

    setEntries(draft);
    setSkipped(parsed.skipped);
    setStage("review");
  }

  function toggleInclude(index: number) {
    setEntries((prev) =>
      prev.map((entry, i) => (i === index ? { ...entry, include: !entry.include } : entry)),
    );
  }

  function toggleReveal(index: number) {
    setEntries((prev) =>
      prev.map((entry, i) => (i === index ? { ...entry, revealed: !entry.revealed } : entry)),
    );
  }

  function setType(index: number, type: SecretType) {
    setEntries((prev) => prev.map((entry, i) => (i === index ? { ...entry, type } : entry)));
  }

  async function runImport() {
    const selected = entries.filter((entry) => entry.include);
    if (selected.length === 0) {
      toast("Select at least one variable to import.");
      return;
    }

    const expiresMs = expiresDate ? dateInputToMs(expiresDate) : null;

    setImporting(true);
    const errors = await saveSecret.createMany(
      selected.map((entry) => ({
        name: entry.key,
        project: project.trim(),
        environment,
        type: entry.type,
        value: entry.value,
        expiresMs,
        notes: "",
        // Import is an action, not a useful permanent category. Do not add
        // a visible tag to every environment variable unless the user
        // explicitly chooses one later.
        tags: [],
      })),
    );
    setImporting(false);

    // Keep only what failed on screen, so trying again cannot save the
    // others a second time.
    const failed = selected.flatMap((entry, index) => {
      const problem = errors[index];
      return problem ? [{ ...entry, problem }] : [];
    });
    if (failed.length === 0) {
      toast(`Imported ${selected.length} secret${selected.length === 1 ? "" : "s"}.`);
      onOpenChange(false);
      return;
    }
    setEntries(failed);
    toast(`Imported ${selected.length - failed.length} of ${selected.length}.`, {
      description: "The ones still listed could not be saved.",
    });
  }

  const includedCount = entries.filter((e) => e.include).length;

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      width={stage === "review" ? "sm:max-w-[640px]" : "sm:max-w-[540px]"}
      keepOpen
      title="Import a .env file"
      description={envImportDescription(stage, entries.length)}
      footer={
        stage === "paste" ? (
          <>
            <Button onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button variant="primary" loading={classifying} onClick={() => void parseAndClassify()}>
              {classifying ? "Detecting types..." : "Continue"}
            </Button>
          </>
        ) : (
          <>
            <Button onClick={() => setStage("paste")}>Back</Button>
            <Button
              variant="primary"
              loading={importing}
              disabled={includedCount === 0}
              onClick={() => void runImport()}
            >
              Import {includedCount} secret{includedCount === 1 ? "" : "s"}
            </Button>
          </>
        )
      }
    >
      {stage === "paste" ? (
        <div className="space-y-4">
          <Field label=".env contents">
            <div
              onDragOver={(event) => {
                event.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragOver(false);
                void loadFiles(event.dataTransfer.files);
              }}
              className="relative"
            >
              <Textarea
                aria-label=".env contents"
                spellCheck={false}
                rows={8}
                value={text}
                onChange={(event) => setText(event.target.value)}
                className="block placeholder:font-mono"
                placeholder={"DATABASE_URL=postgres://...\nSTRIPE_SECRET_KEY=sk_live_..."}
              />
              {dragOver && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 rounded-md bg-primary text-sm font-semibold text-primary-foreground">
                  <FileUp className="size-4" />
                  Drop to load
                </div>
              )}
            </div>
            <div className="mt-2 flex items-center gap-4">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".env,.env.*,text/plain"
                className="hidden"
                onChange={(event) => {
                  void loadFiles(event.target.files);
                  // Reset so choosing the same file again still fires onChange.
                  event.target.value = "";
                }}
              />
              <Button
                onClick={() => {
                  expectFilePicker();
                  fileInputRef.current?.click();
                }}
              >
                <FileUp />
                Choose .env file
              </Button>
              {text.trim() && <TextButton onClick={() => setText("")}>Clear</TextButton>}
            </div>
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 phone:grid-cols-1">
            <Field label="Project" error={projectError}>
              <Input
                value={project}
                invalid={Boolean(projectError)}
                list="envryn-import-projects"
                onChange={(event) => {
                  setProject(event.target.value);
                  setProjectError(undefined);
                }}
                placeholder="New or existing"
              />
              <datalist id="envryn-import-projects">
                {projects.map((p) => (
                  <option key={p.id} value={p.name} />
                ))}
              </datalist>
            </Field>
            <Field label="Environment">
              <Select
                value={environment}
                onChange={(event) => setEnvironment(event.target.value as Environment)}
              >
                {environmentOrder.map((env) => (
                  <option key={env} value={env}>
                    {environmentLabel(env)}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Expires" hint="Optional. Applies to every secret in this import.">
            <div className="flex items-center gap-4">
              <Input
                type="date"
                value={expiresDate}
                onChange={(event) => setExpiresDate(event.target.value)}
                className="sm:max-w-[190px] phone:max-w-none"
              />
              {expiresDate && <TextButton onClick={() => setExpiresDate("")}>Clear</TextButton>}
            </div>
          </Field>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            The types are a guess from each name and value. Change any that are wrong.
          </p>
          {skipped.length > 0 && (
            <p role="status" className="text-sm text-warning">
              {skipped.length === 1 ? "Line" : "Lines"} {skipped.slice(0, 8).join(", ")}
              {skipped.length > 8 ? ` and ${skipped.length - 8} more` : ""} had no variable with a
              value and {skipped.length === 1 ? "was" : "were"} left out.
            </p>
          )}
          <ul className="border-t border-border">
            {entries.map((entry, index) => (
              <li
                key={`${entry.key}-${index}`}
                className="flex flex-wrap items-center gap-x-3 border-b border-border py-1.5 phone:py-2"
              >
                <label className="flex min-h-(--control-sm) min-w-0 flex-1 cursor-pointer items-center gap-3 phone:basis-full">
                  <input
                    type="checkbox"
                    checked={entry.include}
                    onChange={() => toggleInclude(index)}
                    aria-label={`Import ${entry.key}`}
                    className="size-4 shrink-0 accent-primary phone:size-5"
                  />
                  <span className="min-w-0 break-all font-mono text-sm">
                    {entry.key}
                    {entry.problem && (
                      <span className="block break-normal font-sans text-xs text-warning">
                        {entry.problem}
                      </span>
                    )}
                  </span>
                </label>
                <div className="flex min-w-0 flex-1 items-center gap-1 phone:pl-8">
                  <span
                    className={cn(
                      "min-w-0 flex-1 font-mono text-sm text-muted-foreground",
                      entry.revealed ? "break-all" : "overflow-hidden whitespace-nowrap",
                    )}
                  >
                    {entry.revealed ? entry.value : "•".repeat(8)}
                  </span>
                  <IconButton
                    label={`${entry.revealed ? "Hide" : "Show"} value of ${entry.key}`}
                    onClick={() => toggleReveal(index)}
                  >
                    {entry.revealed ? <EyeOff /> : <Eye />}
                  </IconButton>
                </div>
                <Select
                  aria-label={`Type for ${entry.key}`}
                  value={entry.type}
                  onChange={(event) => setType(index, event.target.value as SecretType)}
                  className="w-[132px] shrink-0 phone:w-[156px]"
                >
                  {secretTypes.map((item) => (
                    <option key={item}>{item}</option>
                  ))}
                </Select>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Modal>
  );
}
