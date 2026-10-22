import { defineRailway, postgres, preserve, project, service, volume } from "railway/iac";

export default defineRailway(() => {
  const Postgres = postgres("Postgres", { region: "europe-west4-drams3a" });
  Postgres.networking = { privateNetworkEndpoint: "postgres" };
  const postgresVolume = volume("postgres-volume", { alerts: { usage: { "100": {}, "80": {}, "95": {} } }, allowOnlineResize: true, region: "europe-west4-drams3a", sizeMB: 5000 });
  const worker = service("worker", {
    replicas: { "europe-west4-drams3a": 1 },
    // What railway.json used to say, for both roles: one image, one start command, and
    // bin/start.sh picks the role from TREYN_ROLE. Its restart policy (on failure, ten
    // retries) is Railway's default, which is what an unset policy means, so it is not
    // written here: set, it never reads back and every plan would show it as a change.
    build: { builder: "NIXPACKS" },
    deploy: { startCommand: "npm start" },
    env: { ANTHROPIC_API_KEY: preserve(), DATABASE_URL: preserve(), INBOUND_WEBHOOK_SECRET: preserve(), LOCATOR_HMAC_KEYS: preserve(), NODE_ENV: preserve(), SESSION_SECRET: preserve(), TOKEN_ENCRYPTION_KEYS: preserve(), TREYN_ROLE: preserve() },
  });
  const api = service("api", {
    replicas: { "europe-west4-drams3a": 1 },
    // What railway.json used to say, for both roles: one image, one start command, and
    // bin/start.sh picks the role from TREYN_ROLE. Its restart policy (on failure, ten
    // retries) is Railway's default, which is what an unset policy means, so it is not
    // written here: set, it never reads back and every plan would show it as a change.
    build: { builder: "NIXPACKS" },
    deploy: { startCommand: "npm start" },
    domains: ["api.treyn.app"],
    env: { ANTHROPIC_API_KEY: preserve(), APPLE_ROOT_CERTS_BASE64: preserve(), APPLE_TEAM_ID: preserve(), DATABASE_URL: preserve(), EARLY_ACCESS_NOTIFY: preserve(), EARLY_ACCESS_SECRET: preserve(), INBOUND_WEBHOOK_SECRET: preserve(), INTERNAL_STATS_TOKEN: preserve(), LOCATOR_HMAC_KEYS: preserve(), MAILGUN_SIGNING_KEY: preserve(), MAIL_FROM: preserve(), NODE_ENV: preserve(), PASS_CERTIFICATE_BASE64: preserve(), PASS_KEY_BASE64: preserve(), PASS_WWDR_BASE64: preserve(), RESEND_API_KEY: preserve(), REVIEW_CODE: preserve(), REVIEW_EMAIL: preserve(), SESSION_SECRET: preserve(), TOKEN_ENCRYPTION_KEYS: preserve(), TREYN_ROLE: preserve() },
  });

  return project("treyn", {
    resources: [worker, Postgres, api, postgresVolume],
  });
});
