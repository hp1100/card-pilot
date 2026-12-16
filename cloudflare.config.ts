import type { CloudflareConfig } from "cf/config";

export default {
  worker: {
    "name": "cardpilot",
    "compatibilityDate": "2026-12-15",
    "observability": {
      "enabled": true,
      "traces": {
        "enabled": true
      }
    },
    "assets": {
      "notFoundHandling": "single-page-application"
    }
  }
} satisfies CloudflareConfig;
