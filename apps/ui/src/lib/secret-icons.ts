import {
  Bot,
  Braces,
  Cloud,
  CloudCog,
  CodeXml,
  CreditCard,
  Database,
  FileLock2,
  Film,
  GitBranch,
  Globe2,
  KeyRound,
  Laptop,
  MessageSquare,
  Smartphone,
  Terminal,
  Webhook,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { Secret } from "./envryn-data";

const typeIcons: Partial<Record<Secret["type"], LucideIcon>> = {
  "API Key": KeyRound,
  Token: KeyRound,
  Environment: Braces,
  Database,
  SSH: Terminal,
  OAuth: KeyRound,
  Webhook,
  Note: FileLock2,
  Custom: Braces,
};

const providerIcons: Array<{ terms: string[]; icon: LucideIcon }> = [
  {
    terms: ["postgres", "mysql", "mariadb", "mongo", "redis", "database", "supabase"],
    icon: Database,
  },
  { terms: ["aws", "azure", "google cloud", "cloudflare", "digitalocean"], icon: Cloud },
  { terms: ["vercel", "netlify", "render", "railway", "cli"], icon: CloudCog },
  { terms: ["github", "gitlab", "bitbucket"], icon: GitBranch },
  {
    terms: ["openai", "anthropic", "groq", "perplexity", "hugging face", "replicate", "ai"],
    icon: Bot,
  },
  { terms: ["stripe", "paypal", "payment"], icon: CreditCard },
  { terms: ["slack", "discord", "telegram", "twilio"], icon: MessageSquare },
  { terms: ["igdb", "tmdb", "movie", "game"], icon: Film },
  { terms: ["api", "web", "http"], icon: Globe2 },
  { terms: ["environment", "env", "config"], icon: CodeXml },
];

/** An icon that helps tell rows apart: the service if its name gives it away, else the type. */
export function iconForSecret(secret: Pick<Secret, "name" | "provider" | "type">): LucideIcon {
  const searchable = `${secret.provider ?? ""} ${secret.name}`.toLowerCase();
  const words = searchable.split(/[^a-z0-9]+/).filter(Boolean);
  return (
    providerIcons.find(({ terms }) =>
      terms.some((term) => (term.length <= 3 ? words.includes(term) : searchable.includes(term))),
    )?.icon ??
    typeIcons[secret.type] ??
    Braces
  );
}

/** Pairing sends no kind of device, so the name is all there is to go on. */
export function deviceIcon(name: string): LucideIcon {
  return /android|phone|mobile|pixel|galaxy|xiaomi|redmi|oneplus/i.test(name) ? Smartphone : Laptop;
}
