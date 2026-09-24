import { defineRailway, postgres, preserve, project, service, volume } from "railway/iac";

export default defineRailway(() => {
  const Postgres = postgres("Postgres", { region: "europe-west4-drams3a" });
  Postgres.networking = { privateNetworkEndpoint: "postgres" };
  const postgresVolume = volume("postgres-volume", { alerts: { usage: { "100": {}, "80": {}, "95": {} } }, allowOnlineResize: true, region: "europe-west4-drams3a", sizeMB: 5000 });
  const worker = service("worker", {
    replicas: { "europe-west4-drams3a": 1 },
    env: { DATABASE_URL: preserve(), INBOUND_WEBHOOK_SECRET: preserve(), LOCATOR_HMAC_KEYS: preserve(), NODE_ENV: preserve(), SESSION_SECRET: preserve(), TOKEN_ENCRYPTION_KEYS: preserve(), TREYN_ROLE: preserve() },
  });
  const api = service("api", {
    replicas: { "europe-west4-drams3a": 1 },
    env: { DATABASE_URL: preserve(), INBOUND_WEBHOOK_SECRET: preserve(), LOCATOR_HMAC_KEYS: preserve(), NODE_ENV: preserve(), SESSION_SECRET: preserve(), TOKEN_ENCRYPTION_KEYS: preserve(), TREYN_ROLE: preserve() },
  });

  return project("merry-curiosity", {
    resources: [worker, Postgres, api, postgresVolume],
  });
});
