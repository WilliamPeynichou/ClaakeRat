# Soumission aux boutiques — Claake Rat

## Archives générées (`npm run zip -w packages/extension`)

Les archives sont créées dans `packages/extension/.output/` :
- **Chrome Web Store** : `packages/extension/.output/claake-rat-0.1.0-chrome.zip`
- **Firefox Add-ons (AMO)** : `packages/extension/.output/claake-rat-0.1.0-firefox.zip`
- **Code source (revue AMO)** : `packages/extension/.output/claake-rat-0.1.0-sources.zip`
- **Capture d'écran 1280×800** : `packages/extension/.output/store-screenshot-1280x800.png`

---

## Fiche produit (français, « vous »)

- **Nom** : `Claake Rat`
- **Résumé court** (max 132 caractères) :
  `Explique le design d'un composant ou d'une page web à votre agent de code : mesures, couleurs, typographie, capture et ZIP.`
- **Catégorie** : Outils de développement (`Developer Tools`)
- **Site web** : `https://claakecode-web.vercel.app/claake-rat`
- **Politique de confidentialité** : `https://claakecode-web.vercel.app/confidentialite`
- **Code source** : `https://github.com/WilliamPeynichou/ClaakeRat`

### Description détaillée

```text
Claake Rat analyse un composant ou la zone visible d'une page web directement dans votre navigateur et génère une « fiche » structurée que vous pouvez donner à n'importe quel agent de code pour reproduire un design fidèlement.

Ce que contient une fiche :
• Un résumé Markdown concis (~1 000 tokens) à lire en premier par votre agent.
• Une spécification détaillée (structure DOM simplifiée, dimensions, espacements, couleurs, typographie, bordures, ombres, tokens et SVG extraits).
• La capture PNG recadrée exactement sur le composant sélectionné.
• Un export ZIP autonome prêt à être joint à votre outil de code.

Fonctionnement simple et respectueux de votre vie privée :
• Sélection visuelle précise : cliquez sur un composant, utilisez Flèche haut pour sélectionner son parent, ou Échap pour annuler.
• 100 % local par défaut : l'analyse s'exécute dans votre navigateur et rien n'est envoyé sans un clic explicite sur « Envoyer à Claake ».
• Les valeurs saisies dans les champs de formulaire ne sont jamais lues.
• Aucun compte requis, aucune police ni aucun script distant.
```

---

## Justifications des permissions (Chrome Web Store)

- **But unique (Single Purpose)** : Analyser un composant ou une page web choisie par l'utilisateur afin de produire une fiche technique de design (Markdown, capture PNG recadrée, archive ZIP) destinée à un agent de code.
- **`activeTab`** : Utilisée uniquement lorsque l'utilisateur clique sur l'icône Claake Rat puis lance une analyse, afin de lire les styles calculés de l'onglet actif et de capturer l'image de la zone visible (`captureVisibleTab`). Aucun accès en arrière-plan aux autres onglets.
- **`scripting`** : Injecte le sélecteur visuel et le moteur d'analyse local (`picker.js`) dans l'onglet actif uniquement à la demande de l'utilisateur depuis le popup.
- **`storage`** : Stocke temporairement le résultat de la dernière analyse (`storage.session`) pour l'afficher dans `result.html`, ainsi que l'URL du serveur configuré et la clé de bibliothèque locale (`storage.local`) uniquement si l'utilisateur clique sur « Envoyer à Claake ».
- **Code distant (Remote Code)** : **Non.** Tout le code JavaScript et CSS est embarqué dans l'extension ; aucune police ni aucun script distant n'est chargé.
- **Collecte de données (Data Usage)** : Aucune télémétrie, aucune donnée personnelle collectée automatiquement. L'analyse reste locale dans le navigateur ; l'envoi d'une fiche privée n'a lieu que sur clic explicite sur « Envoyer à Claake ».

---

## Notes pour les reviewers Firefox Add-ons (AMO)

```text
Build environment: Node.js 22+ (npm workspaces).
Source repository: https://github.com/WilliamPeynichou/ClaakeRat

Build commands from repository root:
  npm ci
  npm run build

Output for Firefox MV3:
  packages/extension/.output/firefox-mv3/

Notes:
- All analysis runs locally inside the active tab on explicit user action.
- Form input values are never read.
- No remote scripts, no remote fonts, no analytics or telemetry.
- Network requests occur only when the user explicitly clicks "Envoyer à Claake" on result.html.
```

---

## Publication automatisée (GitHub Actions)

Le workflow `.github/workflows/release-extension.yml` build, teste, génère les archives et soumet automatiquement la nouvelle version sur **Firefox Add-ons (AMO)**, **Chrome Web Store** et **GitHub Releases** à chaque tag `vX.Y.Z` (ou manuellement depuis l'onglet **Actions → Release Extension**, avec option `dry_run`).

### Secrets à configurer une seule fois dans GitHub (`Settings → Secrets and variables → Actions`)

**Firefox Add-ons (AMO) :** générer une clé API sur `https://addons.mozilla.org/developers/addon/api/key/` :
- `FIREFOX_JWT_ISSUER` (champ *JWT issuer*)
- `FIREFOX_JWT_SECRET` (champ *JWT secret*)

**Chrome Web Store (optionnel, API v2 recommandée) :**
- `CHROME_EXTENSION_ID`
- `CHROME_PUBLISHER_ID`
- `CHROME_SERVICE_ACCOUNT_CLIENT_EMAIL`
- `CHROME_SERVICE_ACCOUNT_PRIVATE_KEY`

*(L'ancienne API v1.1 est aussi prise en charge via `CHROME_CLIENT_ID`, `CHROME_CLIENT_SECRET`, `CHROME_REFRESH_TOKEN`.)*

### Publier une nouvelle version

```sh
# 1. Mettre à jour la version dans packages/extension/package.json (ex. 0.1.2)
git commit -am "chore(extension): bump v0.1.2"
git tag v0.1.2
git push origin main v0.1.2
```
