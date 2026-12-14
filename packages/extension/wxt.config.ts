import { defineConfig } from "wxt";

export default defineConfig({
  manifest: {
    name: "Claake Rat",
    description: "Explique le design d'un composant ou d'une page à votre agent de code.",
    permissions: ["activeTab", "scripting", "storage"],
    browser_specific_settings: {
      gecko: { id: "claake-rat@claakecode", data_collection_permissions: { required: ["none"] } },
    },
  },
});
