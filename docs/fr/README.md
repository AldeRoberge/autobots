# Documentation d'autobots

autobots est un programme que vous laissez tourner. Vous lui dites ce que vous voulez changer dans vos projets git; il fait le travail dans une copie séparée de chaque projet, lance les vérifications du projet, et ne livre que les changements qui passent.

*[English version](../README.md)*

## Pour commencer

| | |
| --- | --- |
| **[Premiers pas](getting-started.md)** | Installer, lancer, et voir votre première tâche livrée, en une dizaine de minutes. Windows, macOS et Linux. |
| **[Docker](../docker.fr.md)** | Faire tourner autobots dans un conteneur sous Windows, macOS ou Linux : volumes, connexions des moteurs, et ce qui marche dans un conteneur. |
| **[Cas d'usage et recettes](use-cases.md)** | Des exemples concrets : corriger un test qui échoue, mettre à jour dix dépôts d'un coup, laisser autobots réparer votre CI, déployer à chaque fusion, et plus. |

## Référence (en anglais)

| | |
| --- | --- |
| **[How it works](../how-it-works.md)** | Le parcours d'une tâche, de son ajout à sa livraison, et les règles de sécurité. |
| **[Configuration](../configuration.md)** | Chaque clé de `data/config.json`, les réglages par projet, les variables d'environnement. |
| **[Engines and providers](../engines-and-providers.md)** | Les outils de code (Claude Code, Codex, Antigravity, l'agent intégré), les fournisseurs de modèles, les clés, les limites et les plafonds de dépenses. |
| **[Multiple computers and running 24/7](../multiple-computers.md)** | Un tableau de bord pour plusieurs ordinateurs, et lancer autobots au démarrage. |
| **[Hosting](../hosting.md)** | Publier une copie en lecture seule du tableau de bord sur le web, avec un Worker Cloudflare et une connexion Google. |
| **[Reference](../reference.md)** | Tout sur une seule longue page : chaque fonction, onglet, interrupteur et route. |
| **[CLI and HTTP API](../cli-and-api.md)** | Toutes les commandes et toutes les routes. |
| **[Troubleshooting](../troubleshooting.md)** | Ce que veut dire une erreur et comment la corriger. |
| **[Development](../development.md)** | Pour contribuer : installation en une commande, organisation du code, tests et CI. |

## La version en dix secondes

```sh
git clone https://github.com/AldeRoberge/autobots
cd autobots
npm install
npm start
```

Répondez aux questions de configuration, et le tableau de bord s'ouvre dans votre navigateur. Écrivez ensuite ce que vous voulez faire.
