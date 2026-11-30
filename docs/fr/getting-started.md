# Premiers pas

Cette page vous mène de rien à votre premier changement livré. Comptez une dizaine de minutes, surtout pour les installations.

*[English version](../getting-started.md)*

## 1. Ce qu'il vous faut

| | Obligatoire? | Pourquoi |
| --- | --- | --- |
| [Node.js](https://nodejs.org) 22.18 ou plus récent | oui | autobots est écrit en TypeScript et Node l'exécute directement, sans étape de compilation. |
| [Git](https://git-scm.com) | oui | Chaque tâche travaille dans son propre worktree git. |
| Au moins un moteur de code **ou** une clé de fournisseur | oui, l'un des deux | Il faut bien que quelque chose écrive le code. Voir l'[étape 4](#4-donnez-lui-de-quoi-coder). |
| [GitHub CLI](https://cli.github.com) (`gh`), connecté | facultatif | Pull requests, suivi de la CI, workflows de déploiement, tableau des projets. |
| Edge ou Chrome | facultatif | Captures d'écran d'un changement, pour les projets qui définissent un `preview`. |

Vérifiez ce que vous avez :

```sh
node --version   # v22.18.0 ou plus récent
git --version
gh auth status   # facultatif
```

### Installer Node et Git

<details>
<summary><b>Windows</b></summary>

```powershell
winget install OpenJS.NodeJS.LTS Git.Git GitHub.cli
```

Ouvrez ensuite un nouveau terminal pour que le nouveau `PATH` soit pris en compte.
</details>

<details>
<summary><b>macOS</b></summary>

Avec [Homebrew](https://brew.sh) :

```sh
brew install node git gh
```
</details>

<details>
<summary><b>Linux</b></summary>

Le Node de votre distribution est souvent trop ancien. Utilisez [nvm](https://github.com/nvm-sh/nvm) ou les [paquets NodeSource](https://github.com/nodesource/distributions) :

```sh
nvm install 22
sudo apt install git gh   # Debian/Ubuntu; gh peut demander le dépôt apt de GitHub
```
</details>

## 2. Récupérer autobots

```sh
git clone https://github.com/AldeRoberge/autobots
cd autobots
npm install
```

L'endroit où vous le clonez compte un peu : tant que vous n'avez pas choisi vos dossiers de projets, autobots cherche les projets git à côté de son propre dossier. Le cloner dans le même dossier que vos autres projets (par exemple `~/code` ou `Documents\GitHub`) lui permet de les trouver sans aucun réglage.

## 3. Le lancer

```sh
npm start
```

La première fois, il vous guide dans la configuration directement dans le terminal (les mêmes étapes que l'onglet **Setup** du tableau de bord, plus bas). Ensuite, il lance autobots et ouvre le tableau de bord, **http://127.0.0.1:4790**, dans votre navigateur. Les fois suivantes, il va droit au tableau de bord; si autobots tourne déjà, il se contente de l'ouvrir.

`npm start -- --no-setup` saute la configuration dans le terminal (faites-la dans le tableau de bord), et `--no-open` n'ouvre pas le navigateur. `npm run up` lance autobots sans configuration ni navigateur, pour les serveurs et les scripts. Il y a aussi des lanceurs : double-cliquez sur **`run.bat`** sous Windows ou **`run.command`** sous macOS, ou lancez **`./run.sh`** sous Linux. Ils vérifient votre installation, redémarrent un autobots plus ancien et ouvrent le tableau de bord.


> Par défaut, autobots n'écoute que sur `127.0.0.1` : rien sur votre réseau ne peut l'atteindre. Voir [Multiple computers](../multiple-computers.md) pour changer cela.

## 4. Donnez-lui de quoi coder

La configuration est une liste de six étapes : **Basics** (Node, Git, gh), **Project folders**, **AI engines**, **API keys**, **Subscriptions** et un **First task**. Seuls les basics et les dossiers sont obligatoires, plus un moteur ou une clé; le reste peut attendre. Tant qu'elle n'est pas terminée, le tableau de bord s'ouvre sur l'onglet **Setup**. Les étapes qui demandent un choix :

1. **Dossiers de projets.** Cliquez sur *Scan this computer*. autobots cherche aux endroits habituels (Documents, Bureau, GitHub, source, code, projects, etc.) et propose les dossiers qui contiennent vos projets git. Cochez ceux que vous voulez, puis *Add*. Le choix est enregistré dans `roots`, dans `data/config.json`.
2. **Moteurs et comptes.** Un *moteur* est l'outil qui écrit le code. Les meilleurs résultats viennent d'un outil en ligne de commande auquel vous êtes déjà connecté :

   | Moteur | Installer | Se connecter |
   | --- | --- | --- |
   | Claude Code | `npm install -g @anthropic-ai/claude-code` | lancez `claude` une fois |
   | Codex | `npm install -g @openai/codex` | lancez `codex` une fois |
   | Antigravity | voir [Engines](../engines-and-providers.md#antigravity) | lancez `agy` une fois |

   L'onglet Setup offre un bouton *Install now* pour chacun. Pour installer d'un coup tous les outils pris en charge, lancez `setup.bat` sous Windows ou `./setup.sh` sous macOS et Linux.
3. **Clés d'API.** Pas d'outil en ligne de commande? autobots a aussi son propre agent de code, qui fonctionne avec n'importe quel fournisseur compatible OpenAI, dont plusieurs ont une offre gratuite (Groq, Cerebras, Gemini, Mistral, OpenRouter et d'autres). Collez une clé : elle est testée tout de suite et enregistrée dans `data/keys.json`. Les clés ne sont jamais renvoyées au navigateur ni écrites dans un journal.

**Subscriptions** est facultatif : connectez-vous à Claude ou ChatGPT pour voir quelle part de votre forfait est utilisée. `npm run onboard` relance la configuration dans le terminal quand vous voulez.

Vérifiez ensuite le tout :

```sh
npm run doctor
```

Chaque ligne dit `OK`, `MISSING` ou `ERROR`, et chaque ligne qui n'est pas OK dit comment corriger. Seuls Node, Git et vos dossiers de projets sont obligatoires.

## 5. Votre première tâche

Choisissez une petite chose réelle dans un de vos projets. Les bonnes premières tâches sont précises et faciles à vérifier :

- « La sortie de `--help` ne mentionne pas l'option `--verbose`. Ajoute-la. »
- « `formatDate` dans `src/util.ts` plante sur une chaîne vide. Fais-lui renvoyer une chaîne vide, et ajoute un test. »
- « La section d'installation du README parle encore de Node 18. Il faut Node 22. »

Écrivez-la dans la zone en haut du tableau de bord et choisissez le projet, ou depuis un deuxième terminal :

```sh
node src/cli.ts add mon-app "formatDate dans src/util.ts plante sur une chaîne vide. Fais-lui renvoyer '' et ajoute un test."
```

Suivez ensuite l'onglet **Tasks**. La tâche passe de *queued* à *running* (ouvrez-la pour suivre le journal du moteur en direct), puis les vérifications du projet tournent. Une fois terminée, elle est *delivered* :

- Si le projet a des vérifications (tests, typecheck, lint) et qu'elles passent, le changement est **fusionné** dans la branche par défaut et poussé.
- Si le projet n'a pas de vérifications, ou qu'elles échouent déjà sans le changement, il reste sur une branche `autobots/<id de la tâche>` (ou devient une pull request), pour que vous le regardiez.
- Si les vérifications échouent à cause du changement, autobots réessaie avec l'échec en main. Quand ses essais sont épuisés (deux par défaut, plus une dernière tentative de récupération si ce sont les vérifications qui échouent), la tâche est *blocked* et explique pourquoi.

Votre propre copie de travail n'est jamais touchée : le travail se fait dans un worktree séparé, sous `data/wt/`.

Vous voulez chaque changement en pull request plutôt qu'en fusion, au moins pour commencer? Ajoutez ceci dans `data/config.json` (créez le fichier s'il n'existe pas) :

```json
{ "deliver": "pr" }
```

## 6. Pour aller plus loin

- **[Cas d'usage et recettes](use-cases.md)** : ce qu'on fait vraiment avec autobots, étape par étape.
- **[How it works](../how-it-works.md)** : le parcours d'une tâche et les règles de sécurité.
- **[Configuration](../configuration.md)** : tous les réglages.
- **[Running 24/7](../multiple-computers.md#running-247)** : lancer autobots au démarrage de l'ordinateur.
