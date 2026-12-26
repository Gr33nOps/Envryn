import { createFileRoute } from "@tanstack/react-router";
import { SecretsPage } from "@/components/envryn/SecretsPage";

export const Route = createFileRoute("/vault/")({ component: () => <SecretsPage /> });
