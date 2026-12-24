import rules from "./rules.js?v=__HASH__";

/* The seal: drag, or use the arrow keys, to move it across the file. */

const file = document.querySelector("[data-seal]");
if (file) {
  const range = file.querySelector("input");
  const rest = Number(range.value);
  let touched = false;

  const show = (value) => {
    file.style.setProperty("--cut", `${value}%`);
    range.setAttribute("aria-valuetext", `${Math.round(value)}% readable`);
  };

  range.addEventListener("pointerdown", () => (touched = true));
  range.addEventListener("input", () => {
    touched = true;
    show(Number(range.value));
  });

  // One pass on load: the file starts fully readable, then gets sealed.
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const DELAY = 500;
    const DURATION = 1300;
    let start;
    show(100);
    const step = (now) => {
      start ??= now;
      if (touched) return;
      const t = Math.min(1, Math.max(0, (now - start - DELAY) / DURATION));
      show(100 - (100 - rest) * (1 - (1 - t) ** 4));
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
}

/* Recognising keys, following classify.rs: the longest match wins. */

const KINDS = {
  ApiKey: "API key",
  Token: "Token",
  Database: "Database",
  Ssh: "SSH key",
  OAuth: "OAuth",
  Webhook: "Webhook",
};

const longest = (list, matches) =>
  list
    .filter(([prefix]) => matches(prefix))
    .reduce((best, rule) => (best && best[0].length >= rule[0].length ? best : rule), undefined);

function classify(value) {
  const lower = value.toLowerCase();
  const rule =
    longest(rules.prefixes, (prefix) => value.startsWith(prefix)) ??
    longest(rules.schemes, (scheme) => lower.startsWith(scheme));
  if (rule) return { kind: rule[1], provider: rule[2] };
  if (value.startsWith("-----BEGIN ") && value.includes("PRIVATE KEY-----")) return { kind: "Ssh" };
  if (/^[\w-]{4,}\.[\w-]{4,}\.[\w-]{4,}$/.test(value)) return { kind: "Token", provider: "JWT" };
  return undefined;
}

function suggestName(value, found) {
  const line = value.match(/^(?:export\s+)?([A-Z_][A-Z0-9_]+)\s*=\s*[^=\s]/);
  if (line) return line[1];
  const named = longest(rules.names, (prefix) => value.startsWith(prefix));
  if (named) return named[1];
  if (found?.kind === "Ssh") return "SSH_PRIVATE_KEY";
  return rules.providers[found?.provider];
}

const box = document.querySelector("[data-try]");
if (box) {
  const input = box.querySelector("input");
  const type = box.querySelector("[data-type]");
  const name = box.querySelector("[data-name]");
  const samples = [...box.querySelectorAll("[data-sample]")];

  const update = () => {
    const value = input.value.trim();
    const found = classify(value);
    const suggestion = suggestName(value, found);
    const empty = value === "" ? "Waiting for a key" : "Unknown";
    type.textContent = found
      ? [found.provider, KINDS[found.kind]].filter(Boolean).join(" ")
      : empty;
    name.textContent = suggestion ?? empty;
    name.classList.toggle("found", Boolean(suggestion));
    for (const sample of samples) {
      sample.setAttribute("aria-pressed", String(sample.dataset.sample === input.value));
    }
  };

  input.addEventListener("input", update);
  for (const sample of samples) {
    sample.addEventListener("click", () => {
      input.value = sample.dataset.sample;
      update();
    });
  }
  input.value = samples[0].dataset.sample;
  update();
  box.hidden = false;
}

/* Offer the right download first. */

const agent = navigator.userAgent;
const main = document.querySelector("[data-download]");
const other = document.querySelector("[data-other]");
if (main && other) {
  if (/Android/i.test(agent)) {
    const windows = main.href;
    main.href = other.href;
    main.textContent = "Download for Android";
    other.href = windows;
    other.textContent = "Get the Windows app";
    const android = document.querySelector("[data-android]");
    android.parentElement.prepend(android);
  } else if (!/Windows/i.test(agent)) {
    main.href = "#download";
    main.textContent = "See the downloads";
    other.remove();
    document.querySelector("[data-note]").prepend("For Windows and Android. ");
  }
}

/* Settings > Check for updates opens this page with #installed=<version>. A
   browser keeps that part of the address to itself. */

const answer = document.querySelector("[data-installed]");
const installed = location.hash.match(/^#installed=(\d+)\.(\d+)\.(\d+)$/);
if (answer && installed) {
  const have = installed.slice(1).map(Number);
  const latest = answer.dataset.installed.split(".").map(Number);
  const at = latest.findIndex((part, index) => part !== have[index]);
  const behind = at >= 0 && latest[at] > have[at];
  answer.textContent = behind
    ? `You have ${have.join(".")}. Download the new version and install it over the old one. Your vault stays in place.`
    : `You have ${have.join(".")}, the newest version. There is nothing to install.`;
  answer.hidden = false;
  document.getElementById("download").scrollIntoView({ behavior: "instant" });
}

for (const button of document.querySelectorAll("[data-copy]")) {
  if (!navigator.clipboard) continue;
  button.hidden = false;
  button.addEventListener("click", async () => {
    const label = button.textContent;
    try {
      await navigator.clipboard.writeText(document.getElementById(button.dataset.copy).textContent);
      button.textContent = "Copied";
    } catch {
      button.textContent = "Select the text to copy it";
    }
    setTimeout(() => (button.textContent = label), 2000);
  });
}
