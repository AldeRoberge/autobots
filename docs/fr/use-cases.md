# Cas d'usage et recettes

Chaque recette part d'une situation réelle, montre quoi écrire ou configurer, et dit ce qui se passe ensuite. La configuration va dans `data/config.json` (créez-le s'il n'existe pas; chaque clé est facultative). La liste complète des clés est dans [Configuration](../configuration.md).

*[English version](../use-cases.md)*

- [Corriger une chose, tout de suite](#corriger-une-chose-tout-de-suite)
- [Vider une liste de tâches avec un fichier](#vider-une-liste-de-tâches-avec-un-fichier)
- [Faire le même changement dans tous les projets](#faire-le-même-changement-dans-tous-les-projets)
- [Tout relire avant que ça arrive sur main](#tout-relire-avant-que-ça-arrive-sur-main)
- [Laisser autobots réparer votre CI](#laisser-autobots-réparer-votre-ci)
- [Déployer chaque fusion, et réparer les déploiements ratés](#déployer-chaque-fusion-et-réparer-les-déploiements-ratés)
- [Voir un changement d'interface avant de le fusionner](#voir-un-changement-dinterface-avant-de-le-fusionner)
- [Un monorepo, ou des vérifications qu'autobots ne peut pas deviner](#un-monorepo-ou-des-vérifications-quautobots-ne-peut-pas-deviner)
- [Utiliser seulement des modèles gratuits ou locaux](#utiliser-seulement-des-modèles-gratuits-ou-locaux)
- [Se réveiller avec des améliorations](#se-réveiller-avec-des-améliorations)
- [Terminer une tâche bloquée avec une autre IA](#terminer-une-tâche-bloquée-avec-une-autre-ia)
- [Tenir autobots à l'écart de certains projets](#tenir-autobots-à-lécart-de-certains-projets)
- [Plafonner les dépenses](#plafonner-les-dépenses)
- [Écrire des tâches qui réussissent](#écrire-des-tâches-qui-réussissent)

---

## Corriger une chose, tout de suite

*Vous avez trouvé un bogue et vous savez où il est. Vous ne voulez pas arrêter ce que vous faites.*

Écrivez-le dans la zone en haut du tableau de bord et choisissez le projet, ou :

```sh
node src/cli.ts add mon-app "Les dates de l'export sont décalées d'un jour pour les utilisateurs à l'ouest d'UTC. Le bogue est dans src/export/csv.ts, qui utilise getDate() au lieu de getUTCDate(). Corrige-le et ajoute un test avec une date en UTC-5."
```

L'API HTTP accepte aussi une priorité (1 haute, 3 basse) et un moteur précis :

```sh
curl -X POST http://127.0.0.1:4790/api/tasks -H "content-type: application/json" -H "x-autobots: 1" \
  -d '{ "repo": "mon-app", "prompt": "…", "priority": 1, "engine": "codex" }'
```

Suivez-la avec `node src/cli.ts tasks`, ou ouvrez-la dans l'onglet **Tasks** pour voir le journal du moteur en direct. Une fois finie, `node src/cli.ts why <id>` explique chaque tentative.

## Vider une liste de tâches avec un fichier

*Vous gardez une liste de choses à faire dans le dépôt et aimeriez qu'elle rapetisse toute seule.*

Mettez des cases Markdown non cochées dans `TASKS.md`, `docs/TASKS.md` ou `TODO.md` sur la branche par défaut du projet :

```markdown
# Tâches

- [ ] Ajouter une option --json à `monoutil list` qui affiche les mêmes lignes en JSON (p1)
- [ ] La page des réglages oublie le thème au rechargement. L'enregistrer dans localStorage
      et le relire au démarrage. Ajouter un test pour l'aller-retour.
- [ ] Traduire les messages d'erreur de src/errors.ts en anglais !low
- [x] Déjà fait, ignoré
```

- Chaque `- [ ]` devient une tâche. Les lignes indentées en dessous en font partie.
- Terminez la première ligne par `(p1)`, `(p2)`, `(p3)`, `!high` ou `!low` pour choisir la priorité (2 par défaut).
- Seule la branche par défaut est lue, telle qu'elle est sur `origin`. Les modifications non poussées ne comptent pas.
- autobots ne modifie jamais le fichier de tâches lui-même. Cochez la case vous-même, ou demandez-le dans la tâche.

Vous voulez approuver chacune d'abord? Avec `"autoqueue": false`, les tâches des fichiers attendent dans l'**inbox** jusqu'à ce que vous cliquiez *Approve* (ou *Approve all*).

## Faire le même changement dans tous les projets

*Node 18 n'est plus maintenu et il traîne dans une douzaine de workflows.*

Un **goal** (objectif) est une demande pour tous vos projets. autobots demande à un modèle, projet par projet, si ce projet a besoin du changement, et crée une tâche seulement là où c'est le cas.

```sh
node src/cli.ts goal "Chaque workflow GitHub Actions qui utilise Node 18 doit utiliser Node 22. Change seulement les valeurs de node-version, rien d'autre."
```

Ou choisissez *All projects* dans la zone en haut du tableau de bord. L'objectif montre chaque projet comme planifié (avec sa tâche), sauté (avec la raison) ou en échec. D'autres idées d'objectifs :

- « Chaque projet qui a un package.json doit avoir un champ `engines.node` qui correspond à la version de Node de sa CI. »
- « Remplacer le paquet obsolète `request` par `fetch` partout où il est utilisé. »
- « Chaque README doit commencer par une phrase de description identique à celle sur GitHub. »

Les projets dont l'interrupteur **Goals** est éteint dans l'onglet **Projects** sont toujours sautés.

## Tout relire avant que ça arrive sur main

*L'idée vous plaît, mais vous n'êtes pas prêt à laisser quoi que ce soit pousser sur `main`.*

```json
{
  "deliver": "pr",
  "autoqueue": false,
  "scout": { "autoQueue": false }
}
```

- `deliver: "pr"` : chaque changement terminé devient une pull request (projets GitHub avec `gh` connecté), ou reste sur une branche locale `autobots/<id>` sinon. Utilisez `"branch"` pour ne jamais rien pousser.
- `autoqueue: false` : les tâches trouvées dans les fichiers de tâches attendent votre approbation.
- `scout.autoQueue: false` : pareil pour les idées qu'autobots trouve lui-même.

Quand vous lui faites confiance pour un projet, activez son interrupteur **Merge** dans l'onglet **Projects**. Une branche ou une pull request livrée peut être fusionnée plus tard avec **Merge to main** dans le panneau de la tâche : elle est rebasée, revérifiée, puis poussée.

## Laisser autobots réparer votre CI

*Un workflow sur `main` est passé au rouge pendant la nuit.*

Avec `gh` installé et connecté, c'est actif par défaut (`"ci": true`). Quand la dernière exécution d'un workflow sur la branche par défaut échoue, autobots lit l'échec et crée une tâche de correction avec le journal. La correction passe par les mêmes vérifications que n'importe quelle tâche.

- Désactivez-le pour un projet avec son interrupteur **CI fixes**, ou `"repos": { "mon-app": { "ci": false } }`.
- Désactivez-le partout avec `"ci": false`.
- Les workflows de déploiement sont laissés à la recette suivante.

## Déployer chaque fusion, et réparer les déploiements ratés

*Votre site se déploie avec un workflow GitHub Actions nommé « Deploy ». Vous voulez savoir quand une fusion casse la production, et idéalement la voir réparée.*

```json
{
  "repos": {
    "site-web": {
      "deploy": {
        "workflow": "Deploy",
        "healthUrl": "https://example.com/health",
        "timeoutMinutes": 20,
        "maxFixes": 2
      }
    }
  }
}
```

Après chaque fusion, autobots trouve l'exécution du workflow pour ce commit, la suit jusqu'au bout, puis interroge `healthUrl` jusqu'à ce qu'elle réponde. Si le déploiement échoue, il crée une tâche de correction prioritaire avec le journal, et cette correction est fusionnée dès que ses vérifications passent, donc déployée à son tour. Après `maxFixes` corrections ratées d'affilée, il s'arrête et vous demande.

Pas de workflow? Utilisez une commande, lancée dans une copie propre du commit fusionné :

```json
"deploy": { "command": "npm run deploy", "healthUrl": "https://example.com" }
```

Tous les champs sont dans [Configuration : deploy](../configuration.md#deploy).

## Voir un changement d'interface avant de le fusionner

*Les tests passent, mais vous voulez voir la page.*

```json
{
  "repos": {
    "site-web": {
      "preview": { "command": "npm run dev", "url": "http://localhost:5173", "waitMs": 30000 }
    }
  }
}
```

Une fois les vérifications passées, autobots lance `command` dans le worktree terminé, attend que `url` réponde, et prend une capture 1280x900 avec Edge ou Chrome sans fenêtre. L'image est affichée sur la tâche. Une capture ratée ne fait jamais échouer la tâche.

## Un monorepo, ou des vérifications qu'autobots ne peut pas deviner

autobots détecte seul les vérifications : les scripts `typecheck`, `lint` et `test` de `package.json`, `pytest`, `go test` et `cargo test`. Quand ce n'est pas le bon choix, dites exactement quoi lancer :

```json
{
  "repos": {
    "plateforme": {
      "verify": ["pnpm -r build", "pnpm -r test", "dotnet test backend/Backend.sln"]
    }
  }
}
```

Toutes les commandes doivent passer pour qu'un changement soit fusionné. Un projet sans aucune vérification n'est jamais fusionné directement dans la branche par défaut : ses changements restent sur une branche ou une pull request.

## Utiliser seulement des modèles gratuits ou locaux

*Vous ne voulez rien payer.*

L'agent intégré d'autobots (le moteur `api`) fonctionne avec n'importe quel fournisseur compatible OpenAI et passe de l'un à l'autre en cas d'échec. Donnez-lui quelques clés d'offres gratuites dans l'onglet **Setup** ou **Providers**, puis gardez seulement ce moteur :

```json
{ "engines": { "order": ["api"] } }
```

Un modèle sur votre propre machine marche aussi. Démarrez le serveur local de [LM Studio](https://lmstudio.ai) (il écoute sur `http://localhost:1234/v1`), chargez un modèle de code, et le fournisseur `lmstudio` le trouve sans clé. Autre port ou autre hôte : définissez `LMSTUDIO_BASE_URL` dans `.env`.

Les offres gratuites sont petites. Attendez-vous à un travail plus lent et plus simple qu'avec Claude Code ou Codex, et gardez les tâches précises. Voir [Engines and providers](../engines-and-providers.md).

## Se réveiller avec des améliorations

*Vous aimeriez qu'autobots trouve du travail utile tout seul pendant que vous dormez.*

C'est l'**exploration** (scouting), active par défaut. Quand un projet est inactif, trois personas (un penseur produit, un designer UX et un utilisateur avancé) proposent chacun des changements qu'un utilisateur remarquerait, puis notent les propositions des autres sur la valeur, le risque et l'effort. Seule une proposition utile, peu risquée et approuvée devient une tâche. Les renommages, déplacements de fichiers, tâches d'entretien et tout ce qui demande une personne sont refusés avant le vote.

- L'onglet **Ideas** liste chaque proposition avec ses notes. Cliquez **Veto** et elle ne devient jamais une tâche (et les personas en sont informés la fois suivante).
- Limitez-la : `"scout": { "maxPerDay": 5, "repoHours": 24 }`.
- Tenez-la loin d'un projet avec son interrupteur **Ideas**, ou partout avec le bouton d'exploration du tableau de bord (`POST /api/scout`).

## Terminer une tâche bloquée avec une autre IA

*Une tâche est bloquée, et vous préférez la finir vous-même, ou dans une fenêtre de discussion sur un autre ordinateur.*

Ouvrez la tâche et cliquez **Copy prompt**. Le texte contient tout ce qu'autobots a appris (la demande, les échecs, les vérifications) et demande à l'IA de terminer son message de commit par :

```text
Autobots-Task: <id de la tâche>
```

Poussez la correction comme vous voulez : directement sur `main`, sur une branche, ou dans une pull request. Toutes les 5 minutes, autobots cherche cette ligne, lance les vérifications du projet sur ce commit, et ferme la tâche quand elles passent. L'autre IA peut joindre votre autobots? Elle peut alors le signaler tout de suite :

```sh
curl -X POST -H "x-autobots: 1" "http://127.0.0.1:4790/api/tasks/<id de la tâche>/done?commit=<sha>"
```

## Tenir autobots à l'écart de certains projets

```json
{
  "repos": {
    "projet-client-confidentiel": { "ignore": true },
    "vieille-experience": { "scout": false, "ci": false }
  }
}
```

`ignore` cache complètement le projet. Pour un contrôle plus fin, utilisez les six interrupteurs par projet de l'onglet **Projects** : Ideas, Goals, Task files, CI fixes, Run tasks (mettre le projet en pause) et Merge. Le nom du projet est le nom de son dossier, ou `parent/dossier` quand deux clones portent le même nom.

## Plafonner les dépenses

Dans l'onglet **Providers**, *Set a cap* écrit `data/limits.json` :

```json
{ "monthlyUsd": { "total": 100, "claude": 60 }, "warnPercent": 80 }
```

Un plafond atteint met en pause les moteurs qu'il couvre jusqu'au premier du mois suivant; les moteurs gratuits ne sont jamais plafonnés. Par ailleurs, quand tous les comptes derrière un moteur sont à 100 % d'une fenêtre d'utilisation (par exemple la fenêtre de 5 heures de Claude), ce moteur est mis en pause jusqu'à la réinitialisation et les tâches passent au moteur suivant. Détails dans [Engines and providers](../engines-and-providers.md#usage-limits-and-spend-caps).

## Écrire des tâches qui réussissent

Le moteur part de vos mots et du code, rien d'autre. Les tâches qui réussissent du premier coup :

- **Disent ce qui ne va pas et à quoi ressemble le bon résultat.** « Le total est faux » est difficile. « Le total du panier ignore le rabais; avec un code de 10 % sur un panier de 50 $, il devrait afficher 45 $ » est facile.
- **Indiquent l'endroit** quand vous le connaissez : un fichier, une fonction, un message d'erreur.
- **Disent comment le confirmer.** « Ajoute un test qui échoue sans la correction » rend le changement vérifiable.
- **Font un seul changement.** Trois corrections sans rapport, ce sont trois tâches; elles tournent en parallèle de toute façon.
- **Évitent « réécris », « améliore tout » et les tâches d'un seul mot.** L'orchestrateur signale les tâches vagues ou trop grosses, et annule celles qu'autobots a trouvées lui-même.
