import { resolve } from "node:path";

export default {
  devIndicators: false,
  outputFileTracingRoot: resolve(import.meta.dirname, ".."),
  webpack(config) {
    config.resolve.extensionAlias = {
      ".ts": [".ts"],
      ".js": [".js", ".ts", ".tsx"],
    };
    return config;
  },
};
