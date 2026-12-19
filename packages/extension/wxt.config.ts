import { defineConfig } from "wxt";

export default defineConfig({
  manifest: ({ browser }) => ({
    name: "Claake Rat",
    description: "Explique le design d'un composant ou d'une page à votre agent de code.",
    homepage_url: "https://claakecode-web.vercel.app/claake-rat",
    permissions: ["activeTab", "scripting", "storage"],
    icons: {
      16: "icon/16.png",
      32: "icon/32.png",
      48: "icon/48.png",
      96: "icon/96.png",
      128: "icon/128.png",
    },
    action: {
      default_title: "Claake Rat",
      default_icon: {
        16: "icon/16.png",
        32: "icon/32.png",
        48: "icon/48.png",
        128: "icon/128.png",
      },
      ...(browser === "firefox" ? { default_area: "navbar" as const } : {}),
    },
    ...(browser === "firefox"
      ? {
          browser_specific_settings: {
            gecko: {
              id: "claake-rat@claakecode.dev",
              strict_min_version: "142.0",
              data_collection_permissions: { required: ["none"] },
            },
          },
        }
      : {}),
  }),
  zip: {
    name: "claake-rat",
  },
});
