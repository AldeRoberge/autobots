<p align="center">
  <img src="ui/favicon.svg" width="88" alt="Logo d'autobots">
</p>

<h1 align="center">autobots</h1>

<p align="center"><b>Décrivez-le. C'est construit.</b><br>
Vos agents de code IA, sur tous vos dépôts, jour et nuit.</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-blue.svg" alt="Licence MIT"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A522.18-339933?logo=node.js&logoColor=white" alt="Node 22.18 ou plus récent">
  <img src="https://img.shields.io/badge/Windows%20%7C%20macOS%20%7C%20Linux-pris%20en%20charge-555" alt="Windows, macOS et Linux">
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/PR-bienvenues-brightgreen.svg" alt="PR bienvenues"></a>
</p>

<p align="center">
  <a href="docs/fr/README.md">Documentation</a> ·
  <a href="docs/reference.md">Référence (anglais)</a> ·
  <a href="CONTRIBUTING.md">Contribuer</a> ·
  <a href="README.md">English</a>
</p>

<p align="center">
  <img src="docs/images/agents.png" width="820" alt="Le tableau de bord d'autobots montrant des agents au travail sur plusieurs projets et ordinateurs">
</p>

## Démarrer

```sh
git clone https://github.com/AldeRoberge/autobots
cd autobots
npm install
npm start
```

Ouvrez **http://127.0.0.1:4790**. Une courte configuration trouve vos projets et vos outils d'IA. C'est tout.

Ou double-cliquez simplement sur `run.bat` (Windows) ou `run.command` (macOS), ou lancez `./run.sh` (Linux).

Pas de git clone ? Téléchargez le [lanceur](launcher/README.md) pour votre système depuis la dernière version et double-cliquez dessus : il installe, met à jour et démarre autobots.

Vous préférez les conteneurs ? Voir [Docker](docs/docker.fr.md).

## Ce que ça fait

✍️ **Vous écrivez une tâche.** « Ajoute un mode sombre à la page des réglages. »

🤖 **Un agent s'en charge.** Claude Code, Codex, Antigravity ou n'importe quelle API d'IA, chacun dans sa propre copie sûre de votre dépôt.

✅ **C'est vérifié.** Vos tests s'exécutent. Seul le travail qui passe est fusionné, sinon vous recevez une pull request.

🌙 **Toute la journée, tous les jours.** Plusieurs projets à la fois, sur un ou plusieurs ordinateurs.

<p align="center">
  <img src="docs/images/dreams.png" width="400" alt="Don't let your dreams be dreams."><br>
  <sub><i>Vous avez déjà eu un, euh…</i></sub>
</p>

## En savoir plus

- 📘 [Documentation](docs/fr/README.md) : guides, exemples et cas d'usage
- 🧭 [Référence](docs/reference.md) (en anglais) : chaque réglage, commande et API
- 🤝 [Contribuer](CONTRIBUTING.md) · 🔒 [Sécurité](SECURITY.md) · 📜 [Licence MIT](LICENSE)
