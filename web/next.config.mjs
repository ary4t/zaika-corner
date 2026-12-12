export default {
  devIndicators: false,
  webpack(config) {
    config.resolve.extensionAlias = {
      ".ts": [".ts"],
      ".js": [".js", ".ts", ".tsx"],
    };
    return config;
  },
};
