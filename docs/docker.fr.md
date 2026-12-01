# Faire tourner autobots dans Docker

[🇬🇧 English](docker.md) · 🇫🇷 Français · [Toute la documentation](fr/README.md)

autobots peut tourner dans un conteneur sous Windows, macOS et Linux. L'image contient Node, git, la CLI GitHub et les moteurs `claude` et `codex`. Vos dépôts sont montés depuis votre ordinateur, et tout ce qu'autobots écrit (état, journaux, worktrees, connexions) reste dans des volumes Docker.

- [Démarrage rapide](#démarrage-rapide)
- [Contenu de l'image](#contenu-de-limage)
- [Volumes : dépôts, données et connexions](#volumes--dépôts-données-et-connexions)
- [Réglages par variables d'environnement](#réglages-par-variables-denvironnement)
- [Identifiants des moteurs](#identifiants-des-moteurs)
- [Ce qui marche dans un conteneur, et ce qui ne marche pas](#ce-qui-marche-dans-un-conteneur-et-ce-qui-ne-marche-pas)
- [Commandes courantes](#commandes-courantes)
- [Personnaliser l'image](#personnaliser-limage)
- [Dépannage](#dépannage)

## Démarrage rapide

Il vous faut [Docker Desktop](https://www.docker.com/products/docker-desktop/) (Windows, macOS) ou Docker Engine avec le plugin Compose (Linux).

1. Copiez les réglages d'exemple à côté de `docker-compose.yml` :

   ```sh
   cp .env.docker.example .env        # Windows (cmd) : copy .env.docker.example .env
   ```

   Si vous avez déjà un `.env` pour une installation de bureau, ajoutez-y plutôt les lignes Docker : les deux installations lisent les mêmes clés.

2. Dans `.env`, mettez dans `REPOS_DIR` le dossier qui contient vos clones git, et décommentez les clés que vous utilisez :

   | hôte | exemple |
   | --- | --- |
   | Windows | `REPOS_DIR=C:/Users/vous/Documents/GitHub` (barres obliques) |
   | macOS | `REPOS_DIR=/Users/vous/code` |
   | Linux | `REPOS_DIR=/home/vous/code`, plus `AUTOBOTS_UID` et `AUTOBOTS_GID` donnés par `id -u` et `id -g` |

   Par défaut, `REPOS_DIR` vaut `../` : le dossier qui contient autobots, comme pour une installation de bureau.

3. Construisez et démarrez :

   ```sh
   docker compose up -d --build
   docker compose logs -f
   ```

4. Ouvrez http://127.0.0.1:4790. Si vous n'avez pas défini `AUTOBOTS_TOKEN`, le premier démarrage affiche un jeton dans le journal ; collez-le quand le tableau de bord le demande. Il est enregistré dans le volume de données et reste le même d'un redémarrage à l'autre.

Le conteneur redémarre tout seul après un plantage ou un redémarrage de l'ordinateur (`restart: unless-stopped`), ce qui remplace les scripts de barre des tâches et de démarrage automatique de Windows.

## Contenu de l'image

| élément | notes |
| --- | --- |
| Node 22 sur Debian (bookworm-slim) | lance `src/cli.ts` directement, comme sur le bureau |
| git, openssh-client, curl | git est obligatoire ; ssh seulement pour les remotes `git@` |
| `gh` | pull requests et suivi de la CI (`INSTALL_GH`) |
| `claude` (Claude Code) | le moteur `claude` (`INSTALL_CLAUDE`) |
| `codex` | le moteur `codex` (`INSTALL_CODEX`) |
| tini | transmet `docker stop`, pour qu'autobots finisse d'écrire son état avant de quitter |

Chromium (pour les captures d'écran) et les chaînes d'outils des langages sont exclus pour garder l'image légère. Voir [Personnaliser l'image](#personnaliser-limage).

## Volumes : dépôts, données et connexions

| dans le conteneur | source | contenu |
| --- | --- | --- |
| `/repos` | `REPOS_DIR` sur votre ordinateur | vos clones git. autobots ne modifie jamais vos copies de travail : il ajoute des worktrees et des branches, et fusionne avec git |
| `/data` | le volume `autobots-data` | `config.json`, `keys.json`, `state.json`, journaux, `wt/` (worktrees), captures, plugins. C'est le `data/` d'une installation de bureau |
| `/home/autobots` | le volume `autobots-home` | les connexions faites dans le conteneur : `~/.claude`, `~/.codex`, `~/.config/gh` |

**Plusieurs dossiers de dépôts.** Montez chacun d'eux et listez-les dans `AUTOBOTS_ROOTS`, séparés par `:` :

```yaml
    volumes:
      - ${REPOS_DIR:-../}:/repos
      - D:/work:/repos-work
    environment:
      AUTOBOTS_ROOTS: /repos:/repos-work
```

**Voir le dossier de données.** Les volumes nommés sont rapides sur tous les hôtes. Pour ouvrir les fichiers depuis votre ordinateur, remplacez `autobots-data:/data` par `./docker-data:/data` (ignoré par git). Ne le faites pas pointer vers le `data/` d'une installation de bureau : les chemins de dépôts de son état sont des chemins Windows ou macOS, et deux runners se disputeraient le même fichier d'état.

**Entrées de worktree dans vos dépôts.** autobots enregistre ses worktrees dans le `.git/worktrees` de chaque dépôt, avec des chemins sous `/data/wt` qui n'existent que dans le conteneur. Depuis votre ordinateur, `git worktree list` les affiche comme *prunable*. C'est normal. Ne lancez pas `git worktree prune` pendant qu'autobots travaille ; il nettoie ses propres worktrees.

**Performances sous Windows.** Les dépôts sur un disque Windows sont partagés avec la VM Linux, ce qui ralentit les gros contrôles (`npm install`, builds). Si c'est lent, gardez les dépôts dans le système de fichiers WSL (par exemple `\\wsl$\Ubuntu\home\vous\code`) et faites pointer `REPOS_DIR` dessus.

## Réglages par variables d'environnement

Ces variables ont été ajoutées pour les conteneurs et marchent aussi sur une installation de bureau. `docker-compose.yml` définit les trois premières pour vous.

| variable | effet |
| --- | --- |
| `AUTOBOTS_HOME` | le dossier de données (`/data` dans l'image) |
| `AUTOBOTS_HOST` | adresse d'écoute. Elle l'emporte sur `host` dans `config.json`, car un conteneur doit écouter sur `0.0.0.0` pour être joignable par le port publié. Tout autre chose que la boucle locale exige un jeton |
| `AUTOBOTS_ROOTS` | dossiers de projets par défaut, séparés comme `PATH` (`:` sous Linux et macOS, `;` sous Windows). `roots` dans `config.json` (ce qu'enregistre l'onglet Setup) l'emporte toujours |
| `AUTOBOTS_NAME` | le nom affiché dans les tableaux de bord. `name` dans `config.json` l'emporte |
| `AUTOBOTS_TOKEN` | secret partagé pour le tableau de bord et les autres ordinateurs. Créé pour vous au premier démarrage s'il est vide |
| `AUTOBOTS_PORT` | port sur votre ordinateur (compose seulement ; dans le conteneur c'est toujours 4790) |
| `AUTOBOTS_UID`, `AUTOBOTS_GID` | Linux : l'utilisateur du conteneur, pour que les fichiers écrits dans vos dépôts restent à vous |
| `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `GIT_COMMITTER_NAME`, `GIT_COMMITTER_EMAIL` | identité des commits faits par autobots |
| `BIONIC_BASE_URL`, `LMSTUDIO_BASE_URL`, `OLLAMA_BASE_URL`, `LMLINK_BASE_URL` | un serveur de modèles sur votre ordinateur, via `host.docker.internal` |

Tous les autres réglages restent dans `/data/config.json`, que le tableau de bord modifie pour vous. Pour le modifier à la main, utilisez le dossier monté ci-dessus, ou copiez-le aller-retour : `docker compose cp autobots:/data/config.json .`, modifiez, `docker compose cp config.json autobots:/data/config.json`, `docker compose restart`.

Le port publié est lié à `127.0.0.1` : seul votre ordinateur atteint le tableau de bord. Pour l'ouvrir à votre réseau ou à un autre autobots, remplacez la ligne du port par `"4790:4790"` ; le jeton le protège toujours.

## Identifiants des moteurs

Les clés vont dans `.env` (lu par compose et transmis au conteneur), ou dans l'onglet Setup, qui les enregistre dans `/data/keys.json`.

| moteur ou outil | dans un conteneur |
| --- | --- |
| `claude` | `ANTHROPIC_API_KEY`, ou un abonnement Claude : lancez `claude setup-token` sur un ordinateur où vous êtes connecté et mettez le jeton dans `CLAUDE_CODE_OAUTH_TOKEN`. Vous pouvez aussi vous connecter dans le conteneur : `docker compose exec -it autobots claude`, puis `/login`, et collez le code obtenu dans le navigateur. La connexion est gardée dans le volume `autobots-home` |
| `codex` | `CODEX_API_KEY`, ou un forfait ChatGPT : `docker compose exec -it autobots codex login --device-auth` puis ouvrez le lien affiché |
| `gh` et push en HTTPS | `GH_TOKEN` (un jeton à portée fine avec Contents, Pull requests et Actions en lecture). Le conteneur le branche sur git. Ou `docker compose exec -it autobots gh auth login` |
| remotes `git@` | préférez HTTPS avec `GH_TOKEN`. Pour utiliser des clés SSH, ajoutez `- ~/.ssh:/home/autobots/.ssh:ro` sous `volumes` (Linux et macOS ; sous Windows, les permissions des clés copiées sont souvent trop ouvertes pour ssh) |
| `api`, éclaireurs, objectifs | n'importe quelle clé de fournisseur (`GROQ_API_KEY`, `GEMINI_API_KEY`, ...) dans `.env` ou l'onglet Setup |
| `bionic`, `lmlink`, LM Studio | déjà dirigés vers `host.docker.internal`. Docker Desktop (Windows, macOS) atteint un serveur sur le `localhost` de votre ordinateur ; sous Linux, le serveur doit écouter au-delà de `127.0.0.1` (LM Studio : *Serve on local network*) |

Monter le `~/.claude` de votre bureau dans le conteneur est déconseillé : sous macOS la connexion est dans le trousseau, pas dans ce dossier, et sur tous les hôtes le conteneur renouvellerait le jeton de la CLI de bureau.

## Ce qui marche dans un conteneur, et ce qui ne marche pas

| fonction | dans Docker |
| --- | --- |
| Tableau de bord, runner, tâches, objectifs, éclaireurs, orchestrateur | ✅ |
| Moteurs `claude`, `codex`, `api`, `bionic`, `lmlink` et personnalisés | ✅ avec les identifiants ci-dessus |
| Fusion, pull requests, suivi de la CI | ✅ avec `GH_TOKEN` |
| Recherche de code locale et outils MCP | ✅ |
| Copie hébergée (`publish.url`) et ordinateurs ajoutés par adresse | ✅ |
| Barres d'utilisation des connexions CLI faites dans le conteneur | ✅ |
| Contrôles de vos dépôts (`npm test`, `pytest`, `go test`, ...) | ⚠️ seulement pour les outils présents dans l'image. Node y est ; ajoutez le reste avec `EXTRA_APT_PACKAGES` |
| Captures d'écran d'aperçu | ⚠️ construisez avec `INSTALL_CHROMIUM=true` |
| Commandes de déploiement (`repos.<nom>.deploy`) | ⚠️ elles tournent dans le conteneur et y ont besoin de leurs outils et connexions. Les scripts PowerShell ne tournent pas |
| Découverte des autres ordinateurs du réseau | ⚠️ la diffusion ne sort pas du réseau Docker. Ajoutez les ordinateurs par adresse, ou utilisez `network_mode: host` sous Linux |
| Recherche de dossiers de l'onglet Setup | ⚠️ ne voit que ce qui est monté (`/repos`) |
| Moteur `antigravity` | ❌ demande une connexion dans un navigateur de bureau ; non installé |
| Connexion **Add account** dans le navigateur (onglet Providers, `signin`) | ❌ son retour écoute dans le conteneur. Connectez plutôt les CLI (ci-dessus) ; les cookies Cursor marchent toujours |
| **Install now** de l'onglet Setup, `setup.bat`, icône, démarrage auto, notifications Windows | ❌ Windows seulement. Reconstruisez l'image pour ajouter des outils ; la politique de redémarrage remplace le démarrage auto |

## Commandes courantes

```sh
docker compose logs -f                                   # suivre le journal
docker compose exec autobots autobots doctor            # bilan de l'environnement
docker compose exec autobots autobots add mon-app "corrige le test de connexion"
docker compose exec autobots autobots tasks --all
docker compose exec -it autobots sh                     # un shell à l'intérieur
docker compose restart                                   # redémarrer après avoir modifié .env
docker compose down                                      # arrêter (les volumes sont gardés)
git pull && docker compose up -d --build                 # mettre à jour
```

`docker run` marche aussi sans compose :

```sh
docker build -t autobots .
docker run -d --name autobots -p 127.0.0.1:4790:4790 \
  -v /chemin/vers/depots:/repos -v autobots-data:/data -v autobots-home:/home/autobots \
  --env-file .env --add-host host.docker.internal:host-gateway autobots
```

## Personnaliser l'image

Modifiez les arguments de build dans `docker-compose.yml`, puis `docker compose up -d --build` :

| argument | défaut | effet |
| --- | --- | --- |
| `INSTALL_CLAUDE` | `true` | installe Claude Code |
| `INSTALL_CODEX` | `true` | installe Codex |
| `INSTALL_GH` | `true` | installe la CLI GitHub |
| `INSTALL_CHROMIUM` | `false` | installe Chromium pour les captures (environ 300 Mo) |
| `EXTRA_APT_PACKAGES` | vide | paquets Debian pour les contrôles de vos dépôts, par ex. `python3 python3-pip golang-go` |
| `EXTRA_NPM_PACKAGES` | vide | outils npm globaux, par ex. `pnpm @google/gemini-cli` |
| `NODE_VERSION` | `22` | version majeure de Node (22.18 ou plus) |

Pour plus gros (.NET, Rust, un moteur personnalisé), écrivez un petit Dockerfile qui part de `FROM autobots:local` et l'installe.

## Dépannage

- **Le tableau de bord demande un jeton** : il est dans `AUTOBOTS_TOKEN`, ou dans le journal du premier démarrage (`docker compose logs | grep -A1 token`), ou dans `/data/config.json`.
- **`permission denied` en écrivant dans un dépôt (Linux)** : mettez dans `AUTOBOTS_UID` et `AUTOBOTS_GID` le propriétaire de vos dépôts (`id -u`, `id -g`), puis `docker compose up -d`. Gardez ensuite les mêmes identifiants, car le volume de données leur appartient.
- **`0 repos found`** : `REPOS_DIR` est faux ou ne contient pas de clones à deux niveaux de profondeur. `docker compose exec autobots ls /repos` montre ce que voit le conteneur.
- **La page ne se charge pas (réponse vide ou connexion réinitialisée)** : `AUTOBOTS_HOST` vaut `127.0.0.1` dans le conteneur, qui ne répond alors qu'à lui-même. Laissez `0.0.0.0`, comme le fait compose.
- **Un modèle local est injoignable** : dans le conteneur, `localhost` est le conteneur. Utilisez `host.docker.internal` et, sous Linux, faites écouter le serveur au-delà de `127.0.0.1`.
- **Le port 4790 est pris** : définissez `AUTOBOTS_PORT` dans `.env`.
- **Le build échoue sur `apt-get` ou `npm`** derrière un proxy d'entreprise : passez `--build-arg http_proxy=... --build-arg https_proxy=...` au build.
