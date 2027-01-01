import { defineRailway, github, project, service, volume } from "railway/iac";

export default defineRailway(() => {
  const nycStorefrontVolume = volume("nyc-storefront-volume", { alerts: { usage: { "100": {}, "80": {}, "95": {} } }, allowOnlineResize: true, region: "us-east4-eqdc4a", sizeMB: 5000 });
  const nycStorefront = service("nyc-storefront", {
    source: github("pwolpe/nyc-storefront", { branch: "main", checkSuites: false }),
    build: { buildEnvironment: "V3", builder: "RAILPACK" },
    start: "node --import ./otel.mjs server.mjs",
    healthcheck: "/health",
    healthcheckTimeout: 60,
    replicas: { "us-east4-eqdc4a": 1 },
    domains: ["nycstorefront.com"],
    tracing: { enabled: true },
    cdn: { enabled: true, purgeOnDeploy: "all" },
    volumeMounts: { "/data": nycStorefrontVolume },
  });

  return project("nyc-storefront", {
    variables: { managed: false },
    resources: [nycStorefront, nycStorefrontVolume],
  });
});
