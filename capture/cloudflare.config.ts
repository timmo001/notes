import { bindings, defineConfig } from "cf/config";

// Only the Worker's shape for dev and the build: the deployed Worker's
// settings come from alchemy.run.ts
export default defineConfig({
  worker: {
    name: "notes-capture",
    entrypoint: "src/worker.ts",
    compatibilityDate: "2026-07-21",
    compatibilityFlags: ["nodejs_compat"],
    assets: { runWorkerFirst: true },
    env: {
      ASSETS: bindings.assets(),
      ACCESS_AUD: bindings.text("development"),
      ACCESS_TEAM_DOMAIN: bindings.text("example.cloudflareaccess.com"),
      GITHUB_OWNER: bindings.text("example-owner"),
      GITHUB_REPO: bindings.text("private-notes"),
      CAPTURE_REPOSITORIES: bindings.text(
        '[{"label":"Private notes","repository":"example-owner/private-notes"}]',
      ),
      GITHUB_TOKEN: bindings.secret(),
      QUEUE_LABEL: bindings.text("agent:ready"),
    },
    observability: { enabled: true, headSamplingRate: 1 },
  },
});
