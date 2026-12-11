# Changelog

## 2026-12-11
- Local models no longer pile up on your computer: Ollama, LM Studio and Bionic calls now share one queue (one at a time, with a short rest between calls), wait while the CPU or memory is nearly full, and go to a free hosted provider when the queue is long. Paid providers are never used for this. Tune it with `localModels` in the config; the Requests page shows the queue.
  fr: Les modèles locaux n'accaparent plus votre ordinateur : les appels à Ollama, LM Studio et Bionic partagent une seule file (un à la fois, avec une courte pause), attendent quand le processeur ou la mémoire est presque plein, et passent à un fournisseur gratuit en ligne quand la file s'allonge. Les fournisseurs payants ne servent jamais à cela. Réglage : `localModels` dans la configuration ; la page Requêtes montre la file.

## 2026-12-10
- Settings has an About section (version, commit, build time, start time), and there are now Status and Changelog pages at `/status/` and `/changelog/`. The API is described in `docs/openapi.json` (also at `/api/openapi.json`), pages carry OpenGraph tags, and `launch.bat` starts the dashboard.
  fr: Les Réglages ont une section À propos (version, commit, heure de compilation, heure de démarrage), et les pages État et Journal des changements existent à `/status/` et `/changelog/`. L'API est décrite dans `docs/openapi.json` (aussi à `/api/openapi.json`), les pages portent des balises OpenGraph et `launch.bat` démarre le tableau de bord.
- Subscriptions cards: the weekly and 5-hour usage bars now sit together under the headline, in the same format.
  fr: Cartes Abonnements : les barres d'utilisation de la semaine et des 5 heures sont maintenant côte à côte sous le titre, avec le même format.
- Subscriptions page: account emails and chart labels no longer get cut off or overlap, the forecast headline stands out more, and the usage line is easier to follow.
  fr: Page Abonnements : les courriels et les étiquettes des graphiques ne sont plus coupés ni superposés, le titre de prévision ressort davantage et la courbe d'utilisation se suit mieux.
- GPT 6.2 Astra and Sol (and GPT 6 Astra, 6.1 Sol) are in the model list for Codex chats, with OpenAI list prices for cost estimates.
  fr: GPT 6.2 Astra et Sol (ainsi que GPT 6 Astra et 6.1 Sol) figurent dans la liste des modèles des conversations Codex, avec les tarifs publics d'OpenAI pour les estimations de coût.
- A task whose project is gone shows Cancel as its main action (and Cancel all in Needs your attention); empty Projects, Branches and IDE pages offer a Find my projects button.
  fr: Une tâche dont le projet a disparu propose Annuler comme action principale (et Tout annuler dans À traiter) ; les pages Projets, Branches et IDE vides offrent un bouton Trouver mes projets.

## 2026-12-09

- Labels in the dashboard are written in sentence case, never forced to capitals.
  fr: Les étiquettes du tableau de bord s'écrivent en casse de phrase, sans majuscules forcées.
- `GET /api/health` reports the app version, start time and uptime.
  fr: `GET /api/health` indique la version de l'application, l'heure de démarrage et le temps de fonctionnement.
