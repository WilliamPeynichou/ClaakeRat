# Tests manuels — Claake Rat

Ce document recense les parcours qui ne sont pas encore couverts par les tests automatisés (`npm test` et `cargo test`) et qui doivent être vérifiés manuellement avant publication.

## Prérequis

Depuis `/Users/williampeynichou/ClaakeCode/claake-rat` :

```sh
npm run build
```

Les deux paquets générés sont :
- Chrome / Chromium MV3 : `packages/extension/.output/chrome-mv3`
- Firefox MV3 : `packages/extension/.output/firefox-mv3`

Pour le parcours « Envoyer à Claake », lancer aussi le serveur Rust en local (avec une base PostgreSQL locale) :

```sh
cd backend
export DATABASE_URL=postgres://localhost/claake_rat
cargo run
```

---

## 1. Popup qui injecte le sélecteur (Chrome / Chromium)

Les tests automatisés injectent `picker.js` directement dans une page ; le clic réel sur l'icône de barre d'outils et `chrome.scripting.executeScript` depuis le popup restent à vérifier manuellement.

1. Ouvrir `chrome://extensions`, activer le mode développeur, puis cliquer sur **Charger l'extension non empaquetée** et sélectionner `packages/extension/.output/chrome-mv3`.
2. Vérifier dans les détails de l'extension les permissions demandées : uniquement l'onglet actif au clic (`activeTab`), l'injection de script (`scripting`) et le stockage (`storage`), **aucune permission d'accès permanent aux sites**.
3. Ouvrir une page web classique (ex. `https://example.com` ou un site riche en composants) et cliquer sur l'icône **Claake Rat**.
   - Attendu : le popup s'affiche en français (« vous »), dans la DA Vert Noisette, sans appel réseau.
4. Cliquer sur **Choisir un composant**.
   - Attendu : le popup se ferme et le cadre de sélection apparaît au survol des éléments de la page.
5. Tester la navigation clavier :
   - Survoler un enfant (ex. un bouton ou un titre dans une carte), appuyer sur **Flèche haut** plusieurs fois.
   - Attendu : la sélection remonte proprement vers le conteneur parent.
   - Appuyer sur **Échap**.
   - Attendu : le sélecteur disparaît complètement et cliquer sur la page n'ouvre rien.
6. Relancer le popup → **Choisir un composant** → cliquer sur un composant visible.
   - Attendu : un nouvel onglet `result.html` s'ouvre avec le titre, les métadonnées, la capture et le résumé Markdown.
7. Relancer le popup → **Analyser la zone visible de la page**.
   - Attendu : l'analyse démarre sans attendre de clic et ouvre `result.html` en mode `Page`.
8. Ouvrir une page restreinte (`chrome://extensions` ou une page de la boutique Chrome), ouvrir le popup et cliquer sur **Choisir un composant**.
   - Attendu : un message d'erreur clair en français s'affiche dans le popup (« Cette page ne peut pas être analysée… »), sans erreur silencieuse.

---

## 2. Capture de l'onglet visible et recadrage (`captureVisibleTab` + `OffscreenCanvas`)

Les tests automatisés injectent une capture simulée dans `storage.session` ; le pipeline réel `browser.tabs.captureVisibleTab` → `crop()` dans `entrypoints/background.ts` reste à vérifier manuellement.

1. Sur un écran Retina / HiDPI (`devicePixelRatio = 2`, ex. écran intégré MacBook), sélectionner un composant de taille moyenne (carte, barre de navigation ou bloc tarifaire).
   - Attendu : la capture affichée dans `result.html` correspond exactement au composant sélectionné, sans décalage ni coupure, et **sans aucune trace du cadre ou de l'infobulle du sélecteur**.
2. Vérifier sur une page contenant des champs `<input>` ou `<textarea>` remplis avec du texte sensible (ex. mot de passe ou texte saisi) :
   - Attendu : le résumé Markdown et `fiche.json` (dans le ZIP téléchargé) ne contiennent **aucune valeur saisie** dans les champs de formulaire.
3. Tester avec un zoom navigateur différent de 100 % (ex. 125 %) ou sur un écran externe `devicePixelRatio = 1` si disponible.
   - Attendu : le recadrage reste aligné sur le composant.
4. Tester **Copier le résumé**, **Copier la fiche complète** et **Télécharger le ZIP**.
   - Attendu : le presse-papiers reçoit le Markdown attendu et le ZIP contient `fiche.json`, `resume.md`, `fiche.md` et `images/capture.png` (ouvrable et lisible).

---

## 3. Bouton « Envoyer à Claake » et association par code à usage unique

1. Ouvrir les DevTools (onglet Réseau) sur la page de résultat `result.html` juste après une analyse.
   - Attendu : **aucune requête réseau** n'a été envoyée avant un clic.
2. Vérifier le bloc **Serveur Claake Rat** (par défaut `http://localhost:8787`), puis cliquer sur **Envoyer à Claake** avec le serveur local démarré.
   - Attendu :
     - Une fiche **privée** est créée (`POST /v1/private/fiches`, aucun lien `/f/...` généré).
     - Un bloc « Transfert privé vers Claake Code » apparaît avec un **code d'association à usage unique** au format `XXXX-XXXX-XXXX` (valable 5 min) et un lien **Ouvrir dans Claake Code** (`claake://rat/open?fiche=...&server=...&pair=...`).
     - Le navigateur propose d'ouvrir l'application associée au protocole `claake://`.
     - La clé personnelle (`rat_...`) n'apparaît **jamais** dans la page ni dans le presse-papiers.
3. Vérifier l'isolation privée dans un terminal (en remplaçant `<ID>` par l'identifiant affiché) :
   - `curl -i http://localhost:8787/f/<ID>` → doit répondre `404 Not Found`.
4. Simuler la validation du code à usage unique côté Claake :
   - `curl -i -X POST http://localhost:8787/v1/pairings/claim -H "Content-Type: application/json" -d '{"code":"<CODE>"}'` → doit répondre `200 OK` avec `Cache-Control: no-store` et une clé `rat_...`.
   - Rejouer la même commande une seconde fois → doit répondre `404 Not Found`.
   - Vérifier la lecture privée avec la clé reçue : `curl -i http://localhost:8787/v1/private/fiches/<ID> -H "Authorization: Bearer <CLE>"` → doit répondre `200 OK` avec `Cache-Control: no-store`.
5. Cliquer de nouveau sur **Envoyer à Claake** depuis l'extension :
   - Attendu : aucune nouvelle boîte de code d'association n'est affichée (l'extension détecte `paired: true`), et le lien `claake://rat/open?fiche=...&server=...` ne contient plus le paramètre `pair`.
6. Couper le serveur local et cliquer sur **Envoyer à Claake** :
   - Attendu : message d'erreur clair en français indiquant que le serveur n'est pas joignable.

---

## 4. Firefox réel (`about:debugging`)

Les tests automatisés tournent uniquement dans le Chromium de Playwright ; Firefox MV3 réel doit être vérifié à la main.

1. Ouvrir Firefox et accéder à `about:debugging#/runtime/this-firefox`.
2. Cliquer sur **Charger un module complémentaire temporaire…** et sélectionner `packages/extension/.output/firefox-mv3/manifest.json`.
   - Attendu : l'extension **Claake Rat** (`claake-rat@claakecode`) se charge sans avertissement de manifeste ni d'autorisation invalide.
3. Répéter sur une page web classique les vérifications essentielles :
   - Ouverture du popup en français (« vous »), DA Vert Noisette, aucune erreur dans la console du module (`Inspecter` dans `about:debugging`).
   - **Choisir un composant** : survol, **Flèche haut** (parent), **Échap** (annulation), puis clic de sélection.
   - Capture de l'onglet visible (`captureVisibleTab`) et recadrage (`OffscreenCanvas`) : image nette dans `result.html`.
   - **Analyser la zone visible de la page** : mode `Page` fonctionnel.
   - **Copier le résumé**, **Copier la fiche complète**, **Télécharger le ZIP**.
   - **Envoyer à Claake** avec le serveur local : création privée, code à usage unique, lien `claake://rat/open?...`.
4. Ouvrir une page interne Firefox (`about:debugging` ou `about:preferences`) et tenter une analyse depuis le popup :
   - Attendu : message d'erreur clair dans le popup, pas d'exception non gérée.

---

## 5. Points d'entrée dans Claake Code (`sinew`)

1. Site `claakecode-web` : ouvrir `claakecode-web/index.html` et `claakecode-web/claake-rat.html` via un serveur statique local (ex. `python3 -m http.server` dans `claakecode-web/`).
   - Attendu : lien **Claake Rat** visible dans l'en-tête et le pied de page de l'accueil ; sur `/claake-rat.html`, contenu en français (« vous »), boutons **Chrome Web Store** et **Firefox Add-ons** désactivés avec le libellé **Bientôt disponible** et aucun lien externe inventé.
2. Application desktop Claake Code : ouvrir **Réglages → Claake Rat** en français puis en anglais.
   - Attendu : traductions complètes en FR (« vous ») et EN, boutons stores désactivés (« Bientôt disponible » / « Coming soon »), et le bouton **Ouvrir la page Claake Rat** ouvre l'URL dans le navigateur par défaut via `api.openExternalUrl`.
